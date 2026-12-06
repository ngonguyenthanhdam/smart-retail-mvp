import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { databaseError, serializable } from '../common/database-errors';
import { requiredText, uuidValue } from '../common/validation';
import { resolveLocationScope } from '../auth/location-scope';
import { PrismaService } from '../database/prisma.service';
import { consumeStock } from '../inventory/consume-stock';
import { businessDate } from '../inventory/expiry';
import { assertRegisterAvailable, checkoutContext, parseCheckout, priceCheckout, type SaleQuote } from '../sales/checkout';
import { SalesService } from '../sales/sales.service';
import { syncOrderPayment } from '../orders/order-payment-state';

const OPEN = ['CREATING', 'VERIFYING', 'PENDING', 'REVIEW_REQUIRED'];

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

  /**
   * Wallet request for a customer order. The order keeps owning its stock hold, so this payment
   * reserves nothing; `user` is the customer who asked for the QR.
   */
  async reserveOrderPayment(provider: Provider, orderId: string, requestKey: string, user: AuthenticatedUser, partnerCode?: string) {
    const id = uuidValue(requestKey);
    const run = () => serializable(this.db, async tx => {
      await tx.$queryRaw`SELECT id FROM customer_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      const order = await tx.customerOrder.findFirst({ where: { id: orderId, customerId: user.id } });
      if (!order) throw new NotFoundException('Order not found.');
      const previous = await tx.payment.findUnique({ where: { id } });
      if (previous) {
        if (previous.customerOrderId !== order.id || previous.userId !== user.id || previous.provider !== provider)
          throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', message: 'This request key belongs to another payment.' });
        return previous;
      }
      if (order.paymentMethod !== provider || order.status !== 'OPEN')
        throw new ConflictException({ code: 'ORDER_NOT_PAYABLE', message: 'This order does not take a wallet payment now.' });
      const open = await tx.payment.findFirst({ where: { customerOrderId: order.id, status: { in: OPEN }, paidAt: null } });
      if (open) return open;
      if (order.paymentStatus !== 'UNPAID')
        throw new ConflictException({ code: 'ORDER_NOT_PAYABLE', message: 'This order is already paid or under review.' });
      if (order.holdExpiresAt && order.holdExpiresAt <= new Date())
        throw new ConflictException({ code: 'HOLD_EXPIRED', message: 'The reserved items were released. Place the order again.' });
      const amount = Number(order.totalAmount.toString());
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647)
        throw new BadRequestException({ code: 'WALLET_AMOUNT_INVALID', message: 'Wallet payment requires a positive whole VND amount.' });
      const requestHash = createHash('sha256').update(JSON.stringify({ order: order.id, amount })).digest('hex');
      const payment = await tx.payment.create({ data: {
        id, provider, partnerCode, requestId: randomUUID(), userId: user.id, locationId: order.locationId, requestHash,
        amount, snapshot: { orderId: order.id, orderNumber: order.orderNumber }, customerOrderId: order.id,
      } });
      await syncOrderPayment(tx, order.id, user.id);
      return payment;
    });
    try {
      return await run();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return run();
      databaseError(error, 'This order already has an open payment.');
    }
  }

  async release(provider: Provider, id: string, status: 'FAILED' | 'EXPIRED' | 'CANCELLED') {
    return serializable(this.db, async tx => {
      const row = await tx.payment.findUniqueOrThrow({ where: { id, provider } });
      if (row.paidAt) throw new ConflictException('Payment already received.');
      if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(row.status)) return;
      await tx.paymentReservation.deleteMany({ where: { paymentId: id } });
      await tx.payment.update({ where: { id }, data: { status, qrData: null } });
      if (row.customerOrderId) await syncOrderPayment(tx, row.customerOrderId, null);
    });
  }

  /** Provider answered with data that does not match the request: keep everything for review. */
  async requireReview(provider: Provider, id: string) {
    return serializable(this.db, async tx => {
      const changed = await tx.payment.updateMany({
        where: { id, provider, paidAt: null, status: { in: OPEN } },
        data: { status: 'REVIEW_REQUIRED', qrData: null },
      });
      const row = await tx.payment.findUniqueOrThrow({ where: { id } });
      if (changed.count && row.customerOrderId) await syncOrderPayment(tx, row.customerOrderId, null);
    });
  }

  /**
   * BUG-PAY-01: a counter (POS) payment stuck in review with no invoice is closed by a store manager
   * or an administrator: the reserved goods go back to stock, the payment ends as CANCELLED and the
   * reason, actor and time are kept in its snapshot. If money was received (paidAt), the refund is
   * done outside RetailSense; the ledger keeps paidAt and transId as evidence.
   */
  async resolveReview(provider: Provider, rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const body = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    const reason = requiredText(body.reason, 'Reason', 300);
    if (reason.length < 5) throw new BadRequestException({ code: 'REASON_TOO_SHORT', message: 'Reason must have at least 5 characters.' });
    const locationId = resolveLocationScope(user);
    return serializable(this.db, async tx => {
      const row = await tx.payment.findFirst({ where: { id, provider, customerOrderId: null, ...(locationId ? { locationId } : {}) } });
      if (!row) throw new NotFoundException();
      if (row.status !== 'REVIEW_REQUIRED' || row.saleId)
        throw new ConflictException({ code: 'PAYMENT_NOT_IN_REVIEW', message: 'Only a payment under review without an invoice can be closed.' });
      const resolution = { action: 'CANCELLED_RETURNED', reason, by: user.id, byName: user.fullName, at: new Date().toISOString(), paid: !!row.paidAt };
      const changed = await tx.payment.updateMany({
        where: { id, status: 'REVIEW_REQUIRED', saleId: null },
        data: { status: 'CANCELLED', qrData: null, snapshot: { ...(row.snapshot as Prisma.JsonObject), resolution } },
      });
      if (!changed.count) throw new ConflictException({ code: 'PAYMENT_NOT_IN_REVIEW', message: 'The payment changed. Refresh and try again.' });
      await tx.paymentReservation.deleteMany({ where: { paymentId: id } });
      return id;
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
      // Counter sales stay REVIEW_REQUIRED until their invoice exists (step 2). An online order creates
      // no invoice here, so its verified payment is PAID at once: the order timeline must not show a
      // "needs review" step for a normal payment.
      if (!row.paidAt) await tx.payment.update({ where: { id }, data: {
        transId, paidAt: new Date(), status: row.customerOrderId ? 'PAID' : 'REVIEW_REQUIRED', qrData: null,
      } });
      if (row.customerOrderId) await syncOrderPayment(tx, row.customerOrderId, null);
    });
    return serializable(this.db, async tx => {
      const row = await tx.payment.findUniqueOrThrow({ where: { id, provider } });
      if (row.saleId) return row.saleId;
      if (row.customerOrderId) {
        // Order channel: the money is verified, the goods are not handed over yet. No sale here;
        // the order keeps its hold and records exactly one sale at handover.
        if (row.status !== 'PAID') await tx.payment.update({ where: { id }, data: { status: 'PAID' } });
        await syncOrderPayment(tx, row.customerOrderId, null);
        return null;
      }
      const sale = await this.sales.record(tx, row.locationId, row.userId,
        row.snapshot as unknown as SaleQuote, provider, id, row.requestHash, row.paidAt!, { captureFor: id });
      await tx.paymentReservation.deleteMany({ where: { paymentId: id } });
      await tx.payment.update({ where: { id }, data: { status: 'PAID', saleId: sale.id } });
      return sale.id;
    });
  }
}
