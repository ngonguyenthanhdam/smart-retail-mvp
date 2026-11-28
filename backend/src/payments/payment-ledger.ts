import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { databaseError, serializable } from '../common/database-errors';
import { uuidValue } from '../common/validation';
import { PrismaService } from '../database/prisma.service';
import { consumeStock } from '../inventory/consume-stock';
import { businessDate } from '../inventory/expiry';
import { assertRegisterAvailable, checkoutContext, parseCheckout, priceCheckout, type SaleQuote } from '../sales/checkout';
import { SalesService } from '../sales/sales.service';

// Only a verified provider receipt may settle a payment.
type Provider = 'ZALOPAY';
type Receipt = { provider: Provider; id: string; amount: number; transId: string };

@Injectable()
export class PaymentLedger {
  constructor(private readonly db: PrismaService, private readonly sales: SalesService) {}

  async reserve(provider: Provider, input: unknown, user: AuthenticatedUser, partnerCode?: string) {
    const checkout = parseCheckout(input);
    const id = uuidValue(checkout.clientRequestId);
    const conflict = () => new ConflictException('Checkout reference is already in use.');
    const reserve = () => serializable(this.db, async tx => {
      const { locationId, requestHash, actor } = await checkoutContext(tx, user, checkout);
      const previous = await tx.payment.findUnique({ where: { id } });
      if (previous) {
        if (previous.provider !== provider || previous.userId !== user.id ||
            previous.locationId !== locationId || previous.requestHash !== requestHash) throw conflict();
        return previous;
      }
      if (await tx.sale.findUnique({ where: { clientRequestId: id } })) throw conflict();
      await assertRegisterAvailable(tx, user.id);
      const snapshot = await priceCheckout(tx, locationId, actor.role, checkout);
      const amount = Number(snapshot.total);
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647)
        throw new BadRequestException('Payment requires a positive whole VND amount.');
      const payment = await tx.payment.create({ data: {
        id, provider, partnerCode, requestId: randomUUID(), userId: user.id, locationId, requestHash, amount, snapshot,
      } });
      for (const line of snapshot.lines) {
        await consumeStock(tx, locationId, line.product, new Prisma.Decimal(line.quantity),
          new Date(businessDate()), { reserveFor: id });
      }
      return payment;
    });
    try {
      return await reserve();
    } catch (error) {
      // A concurrent identical request can win the unique index before its row becomes visible.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' &&
          await this.db.payment.findUnique({ where: { id } })) return reserve();
      databaseError(error, 'This register already has an open payment.');
    }
  }

  async release(provider: Provider, id: string, status: 'FAILED' | 'EXPIRED' | 'CANCELLED') {
    return serializable(this.db, async tx => {
      const row = await tx.payment.findUniqueOrThrow({ where: { id, provider } });
      if (row.paidAt) throw new ConflictException('Payment already received.');
      if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(row.status)) return;
      await tx.paymentReservation.deleteMany({ where: { paymentId: id } });
      await tx.payment.update({ where: { id }, data: { status, qrData: null } });
    });
  }

  async settle(receipt: Receipt) {
    const { id, provider, amount, transId } = receipt;
    if (!transId.trim()) throw new BadRequestException('Missing transaction reference.');
    // Commit payment evidence first so an invoice/stock failure remains available for review.
    await serializable(this.db, async tx => {
      const row = await tx.payment.findUniqueOrThrow({ where: { id, provider } });
      if (row.amount !== amount || (row.paidAt && row.transId !== transId))
        throw new ConflictException('Payment receipt does not match.');
      if (!row.paidAt) await tx.payment.update({ where: { id }, data: {
        transId, paidAt: new Date(), status: 'REVIEW_REQUIRED', qrData: null,
      } });
    });
    return serializable(this.db, async tx => {
      const row = await tx.payment.findUniqueOrThrow({ where: { id, provider } });
      if (row.saleId) return row.saleId;
      const sale = await this.sales.record(tx, row.locationId, row.userId,
        row.snapshot as unknown as SaleQuote, provider, id, row.requestHash, row.paidAt!, id);
      await tx.paymentReservation.deleteMany({ where: { paymentId: id } });
      await tx.payment.update({ where: { id }, data: { status: 'PAID', saleId: sale.id } });
      return sale.id;
    });
  }
}
