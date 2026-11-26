import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type MomoPayment } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { resolveLocationScope } from '../auth/location-scope';
import { databaseError, serializable } from '../common/database-errors';
import { uuidValue } from '../common/validation';
import { PaymentLedger } from './payment-ledger';
import { consumeStock } from '../inventory/consume-stock';
import { businessDate } from '../inventory/expiry';
import { parseCheckout, checkoutContext, priceCheckout, type SaleQuote } from '../sales/checkout';
import { openPaymentStatuses } from '../sales/sales.service';
import { MomoGateway, validateResult } from './momo-gateway';

function terminalFailure(code: number) {
  if (code === 1005) return 'EXPIRED';
  if ([1003, 1006, 1017].includes(code)) return 'CANCELLED';
  if ([98, 1001, 1002, 1004, 1007, 1026].includes(code)) return 'FAILED';
  return null;
}
const conflict = () =>
  new ConflictException({ code: 'OPEN_MOMO_PAYMENT', message: 'Check the existing checkout.' });
const location = { select: { id: true, name: true } } as const;
type LocatedPayment = MomoPayment & { location: { id: string; name: string } };
function present(row: LocatedPayment) {
  const quote = row.snapshot as unknown as SaleQuote;
  return {
    id: row.id,
    location: row.location,
    amount: row.amount,
    status: row.status,
    qr: row.status === 'PENDING' ? row.qrData : null,
    saleId: row.saleId,
    paidAt: row.paidAt,
    transId: row.transId,
    resultCode: row.resultCode,
    missingQr: !row.paidAt && row.status === 'REVIEW_REQUIRED' && row.resultCode === 0,
    subtotal: quote.subtotal,
    prices: quote.lines.map((l) => ({
      productId: l.productId,
      name: l.product.name,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
    })),
    items: quote.lines.map(({ productId, quantity }) => ({ productId, quantity })),
    discountAmount: quote.discountAmount,
  };
}

@Injectable()
export class MomoService implements OnModuleInit, OnModuleDestroy {
  constructor(
    private readonly ledger: PaymentLedger,
    private readonly gateway: MomoGateway,
  ) {}
  private get db() { return this.ledger.db; }
  private timer?: NodeJS.Timeout;
  private working = false;
  private readonly logger = new Logger(MomoService.name);
  onModuleInit() {
    if (this.gateway.config) {
      this.timer = setInterval(() => this.wake(), 3000);
      this.timer.unref();
      this.wake();
    }
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  // A DB lease covers network I/O. Identical Create IDs survive a crash at any point.
  private wake() {
    if (this.working) return;
    this.working = true;
    void this.runDue()
      .catch(() => this.logger.warn('Payment reconciliation will retry.'))
      .finally(() => {
        this.working = false;
      });
  }
  async runDue() {
    const partnerCode = this.gateway.ready().partnerCode;
    const rows = await this.db.momoPayment.findMany({
      where: { partnerCode, status: { in: openPaymentStatuses }, nextCheck: { lte: new Date() } },
      orderBy: { nextCheck: 'asc' },
      take: 8,
    });
    await Promise.all(rows.map((row) => this.process(row)));
  }
  async create(input: unknown, authenticated: AuthenticatedUser) {
    const config = this.gateway.ready();
    const user = this.ledger.actor(authenticated);
    const checkout = parseCheckout(input);
    const id = uuidValue(checkout.clientRequestId);
    let submittedHash: string | undefined;
    try {
      await serializable(this.db, async (tx) => {
        const { locationId, requestHash, actor } = await checkoutContext(tx, user, checkout,
          this.ledger.separate ? authenticated : undefined);
        if (this.ledger.separate) await this.ledger.recordCashier(tx, user);
        submittedHash = requestHash;
        const existing = await tx.momoPayment.findUnique({ where: { id } });
        if (existing) {
          if (
            existing.userId !== user.id ||
            existing.locationId !== locationId ||
            existing.requestHash !== requestHash
          )
            throw conflict();
          return;
        }
        if (
          (await tx.momoPayment.findFirst({
            where: { userId: user.id, status: { in: openPaymentStatuses } },
          })) ||
          (await tx.sale.findUnique({ where: { clientRequestId: id } }))
        )
          throw conflict();
        const snapshot = await priceCheckout(tx, locationId, actor.role, checkout);
        const amount = Number(snapshot.total);
        if (!Number.isInteger(amount) || amount < 1000 || amount > 50000000)
          throw new BadRequestException({
            code: 'MOMO_AMOUNT',
            message: 'Amount outside the wallet payment limits.',
          });
        await tx.momoPayment.create({
          data: {
            id,
            requestId: randomUUID(),
            requestHash,
            userId: user.id,
            locationId,
            amount,
            snapshot,
            partnerCode: config.partnerCode,
            redirectUrl: config.redirectUrl,
            ipnUrl: config.ipnUrl,
          },
        });
        for (const line of snapshot.lines) {
          await consumeStock(
            tx,
            locationId,
            line.product,
            new Prisma.Decimal(line.quantity),
            new Date(businessDate()),
            id,
          );
        }
      });
    } catch (error) {
      // Two simultaneous requests can reach the same unique index before either commit is visible.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const replay = await this.db.momoPayment.findUnique({ where: { id } });
        if (
          replay?.userId === user.id &&
          replay.locationId === user.locationId &&
          replay.requestHash === submittedHash
        ) {
          return this.detail(id, authenticated);
        }
        throw conflict();
      }
      databaseError(error);
    }
    this.wake();
    return this.detail(id, authenticated);
  }
  async register(authenticated: AuthenticatedUser) {
    const user = this.ledger.actor(authenticated);
    const locationId = resolveLocationScope(user);
    const storeAvailable = !this.ledger.separate || !!await this.db.location.findFirst({
      where: { id: locationId, locationType: 'STORE', isActive: true, deletedAt: null }, select: { id: true },
    });
    const row = await this.db.momoPayment.findFirst({
      where: { userId: user.id, locationId, status: { in: openPaymentStatuses } },
      include: { location },
      orderBy: { createdAt: 'desc' },
    });
    return {
      enabled: !!this.gateway.config && storeAvailable,
      environment: 'sandbox',
      ...this.gateway.registerInfo(),
      active: row ? present(row) : null,
    };
  }
  async detail(rawId: string, authenticated: AuthenticatedUser) {
    const user = this.ledger.actor(authenticated);
    const row = await this.db.momoPayment.findFirst({
      where: {
        id: uuidValue(rawId),
        locationId: resolveLocationScope(user),
        ...(user.role === 'STAFF' ? { userId: user.id } : {}),
      },
      include: { location },
    });
    if (!row) throw new NotFoundException();
    return present(row);
  }
  async reviews(authenticated: AuthenticatedUser) {
    const user = this.ledger.actor(authenticated);
    const rows = await this.db.momoPayment.findMany({
      where: {
        locationId: resolveLocationScope(user),
        ...(user.role === 'STAFF' ? { userId: user.id } : {}),
        status: 'REVIEW_REQUIRED',
      },
      include: { location },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    return rows.map(present);
  }
  async ipn(input: unknown) {
    const data = this.gateway.notification(input);
    const row = await this.db.momoPayment.findUnique({ where: { id: uuidValue(data.orderId) } });
    if (!row) throw new NotFoundException();
    const observation = validateResult(row, data, row.requestId);
    if (this.gateway.config?.mode !== 'public_sandbox') await this.observe(row.id, observation);
    // Acknowledge durable evidence promptly. Sale finalization has its own retryable transaction.
    this.wake();
  }
  private async observe(id: string, result: { code: number; transId: string | null }) {
    await serializable(this.db, async (tx) => {
      const row = await tx.momoPayment.findUniqueOrThrow({ where: { id } });
      const { code, transId } = result;
      if (row.paidAt) {
        if (transId && row.transId !== transId)
          throw new ConflictException('Payment reference mismatch.');
        return;
      }
      if (code === 0 && transId) {
        await tx.momoPayment.update({
          where: { id },
          data: {
            status: 'REVIEW_REQUIRED',
            resultCode: 0,
            transId,
            paidAt: new Date(),
            qrData: null,
            nextCheck: new Date(),
            attempts: 0,
          },
        });
        return;
      }
      if (!openPaymentStatuses.includes(row.status)) return;
      const failure = terminalFailure(code);
      if (failure) {
        await tx.paymentReservation.deleteMany({ where: { paymentId: id } });
        await tx.momoPayment.update({
          where: { id },
          data: { status: failure, resultCode: code, qrData: null },
        });
      } else if (!(row.status === 'REVIEW_REQUIRED' && row.resultCode === 0)) {
        const status = code === 1000 && row.qrData ? 'PENDING' : 'REVIEW_REQUIRED';
        await tx.momoPayment.update({ where: { id }, data: { status, resultCode: code } });
      }
    });
  }
  private async finalize(id: string) {
    await serializable(this.db, async (tx) => {
      const row = await tx.momoPayment.findUniqueOrThrow({
        where: { id },
        include: {
          reservations: { include: { lot: { select: { productId: true, locationId: true } } } },
        },
      });
      if (row.saleId || !row.paidAt) return;
      const quote = row.snapshot as unknown as SaleQuote;
      // Released or inconsistent holds (including contradictory, late success) require operator review.
      for (const line of quote.lines) {
        const held = row.reservations
          .filter((r) => r.lot.productId === line.productId && r.lot.locationId === row.locationId)
          .reduce((n, r) => n.add(r.quantity), new Prisma.Decimal(0));
        if (!held.equals(line.quantity)) throw new ConflictException('Stock hold requires review.');
      }
      await tx.paymentReservation.deleteMany({ where: { paymentId: id } });
      const sale = await this.ledger.sales.record(
        tx,
        row.locationId,
        row.userId,
        quote,
        'MOMO',
        id,
        row.requestHash,
        row.paidAt,
      );
      await tx.momoPayment.update({ where: { id }, data: { status: 'PAID', saleId: sale.id } });
    });
  }
  private async process(row: MomoPayment) {
    // The minimum interval exceeds the provider timeout, even across backend instances.
    const delay = Math.min(300000, 45000 * 2 ** Math.min(row.attempts, 3));
    const claim = await this.db.momoPayment.updateMany({
      where: {
        id: row.id,
        status: row.status,
        nextCheck: { lte: new Date() },
        attempts: row.attempts,
        paidAt: row.paidAt ? { not: null } : null,
      },
      data: {
        nextCheck: new Date(Date.now() + delay),
        attempts: { increment: 1 },
        ...(row.status === 'CREATING' ? { status: 'VERIFYING' } : {}),
      },
    });
    if (!claim.count) return;
    try {
      if (row.paidAt) return await this.finalize(row.id);
      if (row.status !== 'CREATING') {
        const result = await this.gateway.query(row);
        const missingCreateResponse =
          !row.qrData && row.resultCode !== 0 && [42, 1000].includes(result.code);
        if (!missingCreateResponse || Date.now() - row.createdAt.getTime() > 86400000)
          return await this.observe(row.id, result);
      }
      const { code, qr } = await this.gateway.create(row);
      if (code !== 0) return await this.observe(row.id, { code, transId: null });
      await this.db.momoPayment.updateMany({
        where: { id: row.id, paidAt: null, status: { in: openPaymentStatuses } },
        data: { qrData: qr, status: qr ? 'PENDING' : 'REVIEW_REQUIRED', resultCode: code },
      });
    } catch {
      // A timeout, ambiguous response or failed invoice is never proof of failure.
      await this.db.momoPayment.updateMany({
        where: { id: row.id, status: { in: openPaymentStatuses }, nextCheck: { gt: new Date() } },
        data: { status: row.paidAt || row.attempts >= 2 ? 'REVIEW_REQUIRED' : 'VERIFYING' },
      });
    }
  }
}
