import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Payment } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { resolveLocationScope } from '../auth/location-scope';
import { uuidValue } from '../common/validation';
import { operationQuery } from '../common/operations';
import { PrismaService } from '../database/prisma.service';
import type { SaleQuote } from '../sales/checkout';
import { PaymentLedger } from './payment-ledger';
import { OrderRefunds } from './order-refunds';
import { ZaloPayGateway, orderId, paymentWindow } from './zalopay-gateway';

const provider = 'ZALOPAY';
const open = ['CREATING', 'VERIFYING', 'PENDING', 'REVIEW_REQUIRED'];
/** Every status a Sandbox payment row can hold; the ledger filter accepts only these. */
export const historyStatuses = [...open, 'PAID', 'FAILED', 'EXPIRED', 'CANCELLED'] as const;
/**
 * Ledger search over identifiers that already exist: the request reference shown in the UI
 * (yymmdd_<request id without dashes>) or the bare request id, the provider transaction id, and
 * the short invoice code (HD0001) of a linked sale. Nothing personal is searched.
 */
function historySearch(search: string) {
  const text = search.trim();
  if (!text) return {};
  const hex = /^(?:\d{6}_)?([0-9a-f]{32})$/i.exec(text)?.[1];
  const requestId = hex
    ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toLowerCase()
    : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text) ? text.toLowerCase() : undefined;
  return {
    OR: [
      ...(requestId ? [{ requestId }] : []),
      { transId: { contains: text } },
      { sale: { is: { displayCode: { contains: text.toUpperCase(), mode: 'insensitive' as const } } } },
    ],
  };
}
function present(row: Payment) {
  return {
    id: row.id,
    reference: orderId(row),
    amount: row.amount,
    status: row.status,
    expiresAt: new Date(row.createdAt.getTime() + paymentWindow),
    cancelRequested: !!row.cancelRequestedAt,
    qr: row.status === 'PENDING' && !row.cancelRequestedAt ? row.qrData : null,
    saleId: row.saleId,
    createdAt: row.createdAt,
    transId: row.transId,
    paid: !!row.paidAt,
    resolution: resolutionOf(row),
  };
}
/** Manager's closing note of a reviewed payment (BUG-PAY-01), if any. */
function resolutionOf(row: Payment) {
  const value = (row.snapshot as { resolution?: { reason?: unknown; byName?: unknown; at?: unknown } } | null)?.resolution;
  return value && typeof value.reason === 'string'
    ? { reason: value.reason, byName: typeof value.byName === 'string' ? value.byName : '', at: typeof value.at === 'string' ? value.at : null }
    : null;
}
@Injectable()
export class ZaloPayService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private working = false;
  private logger = new Logger(ZaloPayService.name);
  constructor(
    private db: PrismaService,
    private ledger: PaymentLedger,
    private gateway: ZaloPayGateway,
    private refunds: OrderRefunds,
  ) {}
  onModuleInit() {
    if (this.gateway.enabled) {
      this.timer = setInterval(() => void this.tick(), 2000);
      this.timer.unref();
    }
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  private async tick() {
    if (this.working) return;
    this.working = true;
    try {
      const rows = await this.db.payment.findMany({
        where: {
          provider,
          partnerCode: this.gateway.appId,
          status: { in: open },
          nextCheck: { lte: new Date() },
        },
        orderBy: { nextCheck: 'asc' },
        take: 12,
      });
      await Promise.all(rows.map((row) => this.process(row)));
      // Refunds of cancelled online orders share the loop (never for counter sales).
      await this.refunds.tick();
    } catch {
      this.logger.warn('Sandbox reconciliation will retry.');
    } finally {
      this.working = false;
    }
  }
  private async owned(rawId: string, user: AuthenticatedUser) {
    const payment = await this.db.payment.findFirst({
      where: {
        id: uuidValue(rawId),
        provider,
        userId: user.id,
        locationId: resolveLocationScope(user),
        customerOrderId: null,
      },
    });
    if (!payment) throw new NotFoundException();
    return payment;
  }
  async register(user: AuthenticatedUser) {
    const row = await this.db.payment.findFirst({
      where: {
        provider,
        userId: user.id,
        locationId: resolveLocationScope(user),
        status: { in: open },
        customerOrderId: null,
      },
      orderBy: { createdAt: 'desc' },
    });
    const snapshot = row?.snapshot as SaleQuote | undefined;
    return {
      enabled: this.gateway.enabled,
      active: row ? present(row) : null,
      items: snapshot?.lines.map(({ productId, quantity }) => ({ productId, quantity })),
      discount: snapshot?.discountAmount,
    };
  }
  async history(user: AuthenticatedUser, input: unknown = {}) {
    // Same validation and Vietnam business-day bounds as the sales/purchases lists:
    // from = 00:00 (UTC+7) of that day, to = up to (not including) 00:00 of the next day.
    const q = operationQuery(input ?? {}, historyStatuses, ['cursor']);
    const cursor = q.query.cursor === undefined || q.query.cursor === '' ? undefined : uuidValue(q.query.cursor);
    const rows = await this.db.payment.findMany({
      where: {
        provider,
        // Store scope is unchanged: managers/staff are pinned to their store, a foreign store is 403.
        locationId: resolveLocationScope(user, q.requestedLocation),
        customerOrderId: null,
        ...(user.role === 'STAFF' ? { userId: user.id } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(Object.keys(q.timestampRange).length ? { createdAt: q.timestampRange } : {}),
        ...historySearch(q.search),
      },
      include: { location: { select: { name: true } }, sale: { select: { displayCode: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 26,
      ...(cursor ? { cursor: { id: uuidValue(cursor) }, skip: 1 } : {}),
    });
    return {
      items: rows.slice(0, 25).map((row) => ({
        ...present(row),
        locationName: row.location.name,
        saleCode: row.sale?.displayCode ?? null,
      })),
      next: rows.length > 25 ? rows[24]!.id : null,
    };
  }
  async create(input: unknown, user: AuthenticatedUser) {
    if (!this.gateway.enabled)
      throw new ServiceUnavailableException('ZaloPay Sandbox is disabled.');
    const row = await this.ledger.reserve(provider, input, user, this.gateway.appId);
    await this.process(row);
    return this.detail(row.id, user);
  }
  /** Customer wallet request for an order; the same reconciliation loop verifies it. */
  async createForOrder(orderId: string, requestKey: unknown, user: AuthenticatedUser) {
    if (!this.gateway.enabled)
      throw new ServiceUnavailableException({ code: 'WALLET_DISABLED', message: 'ZaloPay Sandbox is disabled.' });
    if (typeof requestKey !== 'string') throw new BadRequestException('A request key is required.');
    const row = await this.ledger.reserveOrderPayment(provider, orderId, requestKey, user, this.gateway.appId);
    await this.process(row);
    return row.id;
  }
  async cancelForOrder(orderId: string, paymentId: string, user: AuthenticatedUser) {
    const row = await this.db.payment.findFirst({
      where: { id: uuidValue(paymentId), provider, customerOrderId: orderId, customerOrder: { customerId: user.id } },
    });
    if (!row) throw new NotFoundException();
    if (!row.paidAt && open.includes(row.status)) {
      await this.db.payment.updateMany({
        where: { id: row.id, paidAt: null, status: { in: open }, cancelRequestedAt: null },
        data: { cancelRequestedAt: new Date() },
      });
      const current = await this.db.payment.findUniqueOrThrow({ where: { id: row.id } });
      await this.process(current);
    }
  }
  /** Query an order payment now (customer refresh); the timer does the same in the background. */
  async refreshOrderPayment(paymentId: string) {
    const row = await this.db.payment.findUnique({ where: { id: paymentId } });
    if (row?.customerOrderId && row.nextCheck <= new Date()) await this.process(row);
  }
  async detail(id: string, user: AuthenticatedUser) {
    return present(await this.owned(id, user));
  }
  /** Store manager / admin closes a counter payment stuck in review and returns its goods to stock. */
  async resolveReview(id: string, input: unknown, user: AuthenticatedUser) {
    const paymentId = await this.ledger.resolveReview(provider, id, input, user);
    const row = await this.db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    return present(row);
  }
  async cancel(id: string, user: AuthenticatedUser) {
    const row = await this.owned(id, user);
    if (!row.paidAt && open.includes(row.status)) {
      await this.db.payment.updateMany({
        where: { id: row.id, paidAt: null, status: { in: open }, cancelRequestedAt: null },
        data: { cancelRequestedAt: new Date() },
      });
      await this.process(await this.owned(id, user));
    }
    return this.detail(id, user);
  }
  private async process(row: Payment) {
    if (
      !this.gateway.enabled ||
      row.partnerCode !== this.gateway.appId ||
      !open.includes(row.status)
    )
      return;
    // One process owns remote I/O at a time. Absolute create time and merchant order ID survive restarts.
    const claim = await this.db.payment.updateMany({
      where: {
        id: row.id,
        status: row.status,
        attempts: row.attempts,
        nextCheck: { lte: new Date() },
      },
      data: {
        attempts: { increment: 1 },
        nextCheck: new Date(Date.now() + 30_000),
        ...(row.status === 'CREATING' ? { status: 'VERIFYING' } : {}),
      },
    });
    if (!claim.count) return;
    try {
      await this.reconcile(row);
    } catch {
      // A timeout is ambiguous. Keep holds until a definitive observation.
      this.logger.warn('Retrying Sandbox order ' + orderId(row));
    } finally {
      await this.db.payment.updateMany({
        where: { id: row.id, attempts: row.attempts + 1, status: { in: open } },
        data: { nextCheck: new Date(Date.now() + 5000) },
      });
    }
  }
  private async reconcile(row: Payment) {
    if (row.paidAt && row.transId) {
      await this.ledger.settle({ id: row.id, provider, amount: row.amount, transId: row.transId });
      return;
    }
    const expired = Date.now() >= row.createdAt.getTime() + paymentWindow;
    if (row.status === 'CREATING' && !row.cancelRequestedAt && !expired) return this.sendOrder(row);
    const reply = await this.gateway.status('query', row);
    if (reply.return_code === 1) {
      if (
        reply.amount !== row.amount ||
        !reply.zp_trans_id ||
        !/^[1-9]\d*$/.test(reply.zp_trans_id)
      ) {
        await this.ledger.requireReview(provider, row.id);
        return;
      }
      await this.ledger.settle({
        provider,
        id: row.id,
        amount: reply.amount,
        transId: reply.zp_trans_id,
      });
      return;
    }
    const terminal = row.cancelRequestedAt ? 'CANCELLED' : 'EXPIRED';
    if (reply.return_code === 4 && reply.is_processing === false)
      return this.ledger.release(
        provider,
        row.id,
        expired && !row.cancelRequestedAt ? 'EXPIRED' : 'CANCELLED',
      );
    if (reply.return_code === 2 && reply.sub_return_code === 0 && reply.is_processing === false)
      return this.ledger.release(provider, row.id, expired ? terminal : 'FAILED');
    if (reply.return_code === 2 && reply.sub_return_code === -54)
      return this.ledger.release(provider, row.id, terminal);
    if (reply.return_code === 2 && reply.sub_return_code === -101) {
      if (expired || row.cancelRequestedAt) return this.ledger.release(provider, row.id, terminal);
      if (!row.qrData) await this.sendOrder(row);
      return;
    }
    // A declined wallet attempt or a lost create response may leave a payable order
    // without a usable QR. Close it at the provider before freeing its stock.
    const pending =
      reply.return_code === 3 || (reply.return_code === 2 && reply.sub_return_code === -63);
    const declined =
      reply.return_code === 2 &&
      reply.is_processing === false &&
      [-217, -332, -333, -1330, -1331, -1332, -1333, -1340, -1341, -1342, -1343].includes(
        reply.sub_return_code,
      );
    if (row.cancelRequestedAt || expired || declined || (pending && row.status === 'VERIFYING' && !row.qrData)) {
      const stopped = await this.gateway.status('cancel', row);
      if (stopped.return_code === 1) {
        await this.ledger.release(
          provider,
          row.id,
          row.cancelRequestedAt || expired ? terminal : 'FAILED',
        );
      }
    }
  }
  private async sendOrder(row: Payment) {
    const reply = await this.gateway.create(row);
    if (reply.return_code === 1 && reply.order_url) {
      const url = new URL(reply.order_url);
      if (
        url.protocol !== 'https:' ||
        !['sbgateway.zalopay.vn', 'qcgateway.zalopay.vn'].includes(url.hostname)
      )
        throw new Error('Unexpected sandbox QR domain');
      await this.db.payment.updateMany({
        where: { id: row.id, paidAt: null, status: { in: open } },
        data: { qrData: reply.order_url, status: 'PENDING' },
      });
    } else if (reply.return_code === 2 && [-401, -402, -403, -54].includes(reply.sub_return_code)) {
      await this.ledger.release(
        provider,
        row.id,
        reply.sub_return_code === -54 ? 'EXPIRED' : 'FAILED',
      );
    }
  }
}
