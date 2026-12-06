import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { resolveLocationScope } from '../auth/location-scope';
import { databaseError, serializable } from '../common/database-errors';
import { listQuery, uuidValue } from '../common/validation';
import { PrismaService } from '../database/prisma.service';
import { consumeStock } from '../inventory/consume-stock';
import { businessDate } from '../inventory/expiry';
import { ZaloPayService } from '../payments/zalopay.service';
import { orderRefunds, retryRefunds, summarizeRefunds } from '../payments/order-refunds';
import { syncOrderPayment } from './order-payment-state';
import { paymentWindow, orderId as providerOrderId } from '../payments/zalopay-gateway';
import { priceCheckout, type SaleQuote } from '../sales/checkout';
import { SalesService } from '../sales/sales.service';
import {
  CASH_CONFIRM_WINDOW_MS,
  WALLET_PAY_WINDOW_MS,
  maskReference,
  orderNumber,
  parseCustomerCancel,
  parseOrder,
  parseStaffAction,
  type StaffAction,
} from './order-rules';

type Tx = Prisma.TransactionClient;
type Order = Prisma.CustomerOrderGetPayload<object>;
const OPEN_PAYMENT = ['CREATING', 'VERIFYING', 'PENDING', 'REVIEW_REQUIRED'];

const orderInclude = {
  location: { select: { id: true, code: true, name: true, address: true, district: true, city: true } },
  items: { orderBy: { productName: 'asc' } },
  customer: { select: { id: true, fullName: true, email: true } },
  cancelledBy: { select: { id: true, fullName: true } },
  cashCollectedBy: { select: { id: true, fullName: true } },
  handedOverBy: { select: { id: true, fullName: true } },
  sale: { select: { id: true, invoiceNumber: true, displayCode: true, soldAt: true, totalAmount: true, paymentMethod: true } },
  payments: { orderBy: { createdAt: 'desc' } },
  events: { orderBy: { createdAt: 'asc' }, include: { actor: { select: { fullName: true, role: { select: { code: true } } } } } },
} satisfies Prisma.CustomerOrderInclude;
type OrderDetail = Prisma.CustomerOrderGetPayload<{ include: typeof orderInclude }>;

/**
 * Transition table (fulfilment). Store staff/managers of the order's store run every step;
 * ADMIN may cancel and add notes but never hands over goods or collects cash.
 *   CONFIRM          PLACED                         (wallet orders: only once PAID)
 *   READY            CONFIRMED                      (pickup)
 *   DISPATCH         CONFIRMED | DELIVERY_FAILED    (delivery)
 *   DELIVERY_FAILED  OUT_FOR_DELIVERY               (delivery)
 *   HANDOVER         READY | OUT_FOR_DELIVERY       (cash counted now, or wallet already PAID)
 *   CANCEL           any open step, STORE_MANAGER only (blocked while a wallet payment is open or under review)
 *   CONFIRM_CANCEL   after the customer asked to cancel: STAFF or STORE_MANAGER; the only step left then
 *   RETRY_REFUND     cancelled order whose ZaloPay refund failed (or predates refunds): STORE_MANAGER
 * A verified ZaloPay payment of a cancelled order is refunded to the wallet automatically (OrderRefunds).
 * ADMIN reads orders only.
 */
const NEXT: Partial<Record<StaffAction, { from: string[]; to: string; channel?: 'PICKUP' | 'DELIVERY' }>> = {
  CONFIRM: { from: ['PLACED'], to: 'CONFIRMED' },
  READY: { from: ['CONFIRMED'], to: 'READY', channel: 'PICKUP' },
  DISPATCH: { from: ['CONFIRMED', 'DELIVERY_FAILED'], to: 'OUT_FOR_DELIVERY', channel: 'DELIVERY' },
  DELIVERY_FAILED: { from: ['OUT_FOR_DELIVERY'], to: 'DELIVERY_FAILED', channel: 'DELIVERY' },
  HANDOVER: { from: ['READY', 'OUT_FOR_DELIVERY'], to: 'HANDED_OVER' },
};
/** Steps that move the goods on; none is allowed once the customer asked to cancel. */
const FULFIL: StaffAction[] = ['CONFIRM', 'READY', 'DISPATCH', 'DELIVERY_FAILED', 'HANDOVER'];
const REFUND_RETRYABLE = ['REFUND_FAILED', 'REFUND_REQUIRED'];

function conflict(code: string, message: string, extra: Record<string, unknown> = {}) {
  return new ConflictException({ code, message, ...extra });
}

@Injectable()
export class OrdersService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private logger = new Logger(OrdersService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly sales: SalesService,
    private readonly wallet: ZaloPayService,
  ) {}

  onModuleInit() {
    // Restart-safe: the sweep only reads durable state (hold_expires_at, payment rows).
    this.timer = setInterval(() => void this.expireStale().catch(() => this.logger.warn('Order hold sweep will retry.')), 60_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  // ---------------------------------------------------------------- customer
  async place(input: unknown, user: AuthenticatedUser) {
    const order = parseOrder(input);
    const run = () => serializable(this.db, async (tx) => {
      await this.requireCustomer(tx, user);
      const previous = await tx.customerOrder.findUnique({ where: { requestId: order.requestId } });
      if (previous) {
        if (previous.customerId !== user.id || previous.requestHash !== order.requestHash)
          throw conflict('IDEMPOTENCY_KEY_REUSED', 'This order request was already used for different content.');
        return previous.id;
      }
      const store = await tx.location.findFirst({
        where: { id: order.storeId, locationType: 'STORE', isActive: true, deletedAt: null },
        select: { id: true },
      });
      if (!store) throw new BadRequestException({ code: 'STORE_UNAVAILABLE', message: 'Select an open store.' });
      const quote = await priceCheckout(tx, store.id, 'CUSTOMER', order.checkout);
      if (order.paymentMethod === 'ZALOPAY' && !new Prisma.Decimal(quote.total).isInteger())
        throw new BadRequestException({ code: 'WALLET_AMOUNT_INVALID', message: 'Wallet payment requires a whole VND total.' });
      const units = await tx.product.findMany({
        where: { id: { in: quote.lines.map((l) => l.productId) } },
        select: { id: true, baseUnit: { select: { name: true } } },
      });
      const now = new Date();
      const id = randomUUID();
      await tx.customerOrder.create({
        data: {
          id, orderNumber: orderNumber(now), requestId: order.requestId, requestHash: order.requestHash,
          customerId: user.id, locationId: store.id, fulfillmentMethod: order.fulfillmentMethod,
          paymentMethod: order.paymentMethod, subtotal: quote.subtotal, totalAmount: quote.total,
          contactName: order.contactName, contactPhone: order.contactPhone, deliveryAddress: order.deliveryAddress,
          note: order.note, createdAt: now,
          holdExpiresAt: new Date(now.getTime() + (order.paymentMethod === 'CASH' ? CASH_CONFIRM_WINDOW_MS : WALLET_PAY_WINDOW_MS)),
          items: { create: quote.lines.map((line) => ({
            id: randomUUID(), productId: line.productId, productName: line.product.name,
            unitName: units.find((u) => u.id === line.productId)?.baseUnit?.name ?? null,
            quantity: line.quantity, unitPrice: line.unitPrice, lineTotal: line.lineTotal,
            promotionFlag: line.promotionFlag === true,
          })) },
        },
      });
      // One transaction: the order exists only if every line is held.
      const today = new Date(businessDate());
      for (const line of quote.lines)
        await consumeStock(tx, store.id, line.product, new Prisma.Decimal(line.quantity), today, { reserveForOrder: id });
      await this.event(tx, id, user.id, 'PLACED', null, 'OPEN/PLACED/UNPAID', {
        fulfillmentMethod: order.fulfillmentMethod, paymentMethod: order.paymentMethod, total: quote.total,
      });
      return id;
    });
    let id: string;
    try {
      id = await run();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') id = await run();
      else databaseError(error);
    }
    return this.detail(id!, user);
  }

  async customerCancel(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const { reason, expectedVersion } = parseCustomerCancel(input);
    await this.write(async (tx) => {
      await this.requireCustomer(tx, user);
      const order = await this.lock(tx, id);
      if (order.customerId !== user.id) throw new NotFoundException('Order not found.');
      if (order.status === 'CANCELLED' || order.cancelRequestedAt) return;
      if (order.status !== 'OPEN') throw conflict('ORDER_CLOSED', 'This order is already completed.');
      if (expectedVersion !== undefined && expectedVersion !== order.version)
        throw conflict('VERSION_CONFLICT', 'The order changed. Reload it.', { version: order.version });
      if (['OUT_FOR_DELIVERY', 'DELIVERY_FAILED'].includes(order.fulfillmentStatus))
        throw conflict('ORDER_IN_DELIVERY', 'The order is with the delivery staff. Contact the store.');
      if (order.paymentStatus === 'PENDING')
        throw conflict('PAYMENT_IN_PROGRESS', 'Cancel or finish the open wallet payment first.');
      if (order.paymentStatus === 'REVIEW_REQUIRED')
        throw conflict('PAYMENT_UNDER_REVIEW', 'The store is reconciling your payment. Contact the store.');
      if (order.paymentStatus === 'PAID') {
        // Money was verified: no instant cancel. The store reviews the request and the refund.
        await tx.customerOrder.update({ where: { id }, data: {
          cancelRequestedAt: new Date(), cancelRequestReason: reason ?? 'Customer request', version: { increment: 1 },
        } });
        await this.event(tx, id, user.id, 'CANCEL_REQUESTED', null, null, { reason });
        return;
      }
      await this.cancelUnpaid(tx, order, user.id, reason ? `CUSTOMER: ${reason}` : 'CUSTOMER_CANCELLED');
    });
    return this.detail(id, user);
  }

  async pay(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const body = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    if (Object.keys(body).some((k) => k !== 'requestId')) throw new BadRequestException('The request contains unsupported fields.');
    await this.wallet.createForOrder(id, body.requestId, user);
    return this.detail(id, user);
  }

  async cancelPayment(rawId: string, paymentId: string, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    await this.wallet.cancelForOrder(id, paymentId, user);
    return this.detail(id, user);
  }

  // ---------------------------------------------------------------- store
  async staffAction(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const { action, expectedVersion, reason, cashReceived } = parseStaffAction(input);
    await this.write(async (tx) => {
      const actor = await this.internalActor(tx, user);
      const order = await this.lock(tx, id);
      const scope = resolveLocationScope(actor);
      if (scope && scope !== order.locationId) throw new NotFoundException('Order not found.');
      if (actor.role === 'ADMIN')
        throw new ForbiddenException({ code: 'ADMIN_READ_ONLY', message: 'Administrators view customer orders only.' });
      if (action === 'NOTE') {
        await this.event(tx, id, user.id, 'NOTE', null, null, { note: reason });
        return;
      }
      const step = NEXT[action];
      // Retried click: the same action already produced the current state -> one result, no error.
      if (expectedVersion !== order.version) {
        const done = action === 'CANCEL' || action === 'CONFIRM_CANCEL' ? order.status === 'CANCELLED'
          : action === 'RETRY_REFUND' ? !REFUND_RETRYABLE.includes(order.paymentStatus)
          : step && order.fulfillmentStatus === step.to;
        if (done) return;
        throw conflict('VERSION_CONFLICT', 'The order changed. Reload it.', { version: order.version });
      }
      if (action === 'RETRY_REFUND') {
        if (actor.role !== 'STORE_MANAGER')
          throw new ForbiddenException({ code: 'MANAGER_REQUIRED', message: 'Only the store manager can retry a refund.' });
        if (order.status !== 'CANCELLED' || order.paymentMethod !== 'ZALOPAY' || !REFUND_RETRYABLE.includes(order.paymentStatus))
          throw conflict('REFUND_NOT_RETRYABLE', 'This order has no failed refund.');
        await retryRefunds(tx, id, user.id, order.cancelReason);
        await this.event(tx, id, user.id, 'REFUND_RETRY', order.paymentStatus, 'REFUNDING', reason ? { reason } : null);
        await syncOrderPayment(tx, id, user.id);
        return;
      }
      if (order.status !== 'OPEN') throw conflict('ORDER_CLOSED', 'This order is already closed.');
      if (order.cancelRequestedAt && FULFIL.includes(action))
        throw conflict('CANCEL_REQUESTED', 'The customer asked to cancel this order. Confirm the cancellation instead.');
      if (action === 'CONFIRM_CANCEL') {
        if (!order.cancelRequestedAt) throw conflict('NO_CANCEL_REQUEST', 'The customer has not asked to cancel this order.');
        return this.staffCancel(tx, order, user.id, reason ?? `CUSTOMER: ${order.cancelRequestReason ?? 'Customer request'}`);
      }
      if (action === 'CANCEL') {
        // Staff may only carry out a cancellation the customer asked for; the manager decides otherwise.
        if (actor.role !== 'STORE_MANAGER' && !order.cancelRequestedAt)
          throw new ForbiddenException({ code: 'MANAGER_REQUIRED', message: 'Only the store manager can cancel a customer order.' });
        return this.staffCancel(tx, order, user.id, reason!);
      }
      if (!step || !step.from.includes(order.fulfillmentStatus) || (step.channel && step.channel !== order.fulfillmentMethod))
        throw conflict('INVALID_TRANSITION', 'This step is not available for the order now.', { fulfillmentStatus: order.fulfillmentStatus });
      if (action === 'CONFIRM' && order.paymentMethod === 'ZALOPAY' && order.paymentStatus !== 'PAID')
        throw conflict('PAYMENT_REQUIRED', 'Confirm a wallet order after its payment is verified.');
      if (action === 'HANDOVER') return this.handover(tx, order, user.id, cashReceived);
      await tx.customerOrder.update({ where: { id }, data: {
        fulfillmentStatus: step.to, version: { increment: 1 },
        // Once the store accepts a cash order it owns the hold; no silent expiry after that.
        ...(action === 'CONFIRM' ? { holdExpiresAt: null } : {}),
      } });
      await this.event(tx, id, user.id, action, order.fulfillmentStatus, step.to, reason ? { reason } : null);
    });
    return this.detail(id, user);
  }

  private async handover(tx: Tx, order: Order, actorId: string, cashReceived?: Prisma.Decimal) {
    let payment: { id: string } | null = null;
    if (order.paymentMethod === 'CASH') {
      if (!cashReceived || !cashReceived.equals(order.totalAmount))
        throw new BadRequestException({ code: 'CASH_AMOUNT_MISMATCH', message: 'Confirm the exact cash amount collected.', total: order.totalAmount.toString() });
    } else {
      if (cashReceived !== undefined)
        throw new BadRequestException({ code: 'CASH_NOT_EXPECTED', message: 'This order was paid by wallet.' });
      payment = await tx.payment.findFirst({
        where: { customerOrderId: order.id, status: 'PAID', paidAt: { not: null }, transId: { not: null }, saleId: null },
        select: { id: true },
      });
      if (order.paymentStatus !== 'PAID' || !payment)
        throw conflict('PAYMENT_REQUIRED', 'Hand over a wallet order only after its payment is verified.');
    }
    const items = await tx.customerOrderItem.findMany({
      where: { orderId: order.id }, orderBy: { productId: 'asc' },
      include: { product: { select: { trackExpiry: true } } },
    });
    const quote: SaleQuote = {
      lines: items.map((i) => ({
        productId: i.productId, quantity: i.quantity.toString(), unitPrice: i.unitPrice.toString(),
        lineTotal: i.lineTotal.toString(), promotionFlag: i.promotionFlag,
        product: { id: i.productId, name: i.productName, trackExpiry: i.product.trackExpiry },
      })),
      subtotal: order.subtotal.toString(), discountAmount: '0', total: order.totalAmount.toString(),
    };
    const now = new Date();
    // Capture the order's own hold: exactly one sale, COGS from the held lots, evaluateStock inside record().
    const sale = await this.sales.record(tx, order.locationId, actorId, quote, order.paymentMethod,
      `order:${order.id}`, order.requestHash, now, { captureForOrder: order.id });
    await tx.customerOrderHold.deleteMany({ where: { orderId: order.id } });
    if (payment) await tx.payment.update({ where: { id: payment.id }, data: { saleId: sale.id } });
    await tx.customerOrder.update({ where: { id: order.id }, data: {
      status: 'COMPLETED', fulfillmentStatus: 'HANDED_OVER', paymentStatus: 'PAID', saleId: sale.id,
      handedOverById: actorId, handedOverAt: now, holdExpiresAt: null, version: { increment: 1 },
      ...(order.paymentMethod === 'CASH' ? { cashCollectedById: actorId, cashCollectedAt: now } : {}),
    } });
    await this.event(tx, order.id, actorId, 'HANDOVER', order.fulfillmentStatus, 'HANDED_OVER', {
      saleId: sale.id, invoiceNumber: sale.invoiceNumber, displayCode: sale.displayCode, ...(order.paymentMethod === 'CASH' ? { cashCollected: order.totalAmount.toString() } : {}),
    });
  }

  private async staffCancel(tx: Tx, order: Order, actorId: string, reason: string) {
    if (order.paymentStatus === 'PENDING')
      throw conflict('PAYMENT_IN_PROGRESS', 'A wallet payment is still open. Wait for it to finish or expire.');
    if (order.paymentStatus === 'REVIEW_REQUIRED')
      throw conflict('PAYMENT_UNDER_REVIEW', 'Reconcile the wallet payment before cancelling.');
    if (order.paymentStatus === 'PAID') {
      // Verified wallet money: release the goods and refund the full amount to the customer's
      // ZaloPay Sandbox wallet (OrderRefunds sends it in the background; no money stays with the store).
      const released = await tx.customerOrderHold.deleteMany({ where: { orderId: order.id } });
      await tx.customerOrder.update({ where: { id: order.id }, data: {
        status: 'CANCELLED', cancelReason: reason, cancelledById: actorId,
        cancelledAt: new Date(), holdExpiresAt: null, version: { increment: 1 },
      } });
      const paid = await tx.payment.findFirst({ where: { customerOrderId: order.id, status: 'PAID' }, select: { transId: true } });
      await this.event(tx, order.id, actorId, order.cancelRequestedAt ? 'CANCEL_CONFIRMED' : 'CANCELLED', order.fulfillmentStatus, 'CANCELLED',
        { reason, releasedLots: released.count, refund: order.totalAmount.toString(), reference: maskReference(paid?.transId) });
      await syncOrderPayment(tx, order.id, actorId);
      return;
    }
    await this.cancelUnpaid(tx, order, actorId, reason);
  }

  private async cancelUnpaid(tx: Tx, order: Order, actorId: string | null, reason: string) {
    // A conditional update makes a repeated cancel a no-op; holds are released at most once.
    const changed = await tx.customerOrder.updateMany({
      where: { id: order.id, status: 'OPEN', paymentStatus: 'UNPAID' },
      data: { status: 'CANCELLED', cancelReason: reason, cancelledById: actorId, cancelledAt: new Date(),
        holdExpiresAt: null, version: { increment: 1 } },
    });
    if (!changed.count) return;
    const released = await tx.customerOrderHold.deleteMany({ where: { orderId: order.id } });
    await this.event(tx, order.id, actorId, actorId ? 'CANCELLED' : 'EXPIRED', order.fulfillmentStatus, 'CANCELLED',
      { reason, releasedLots: released.count });
  }

  /** Cancel unpaid orders whose hold window passed and that have no open wallet request. */
  async expireStale(now = new Date()) {
    const due = await this.db.customerOrder.findMany({
      where: { status: 'OPEN', paymentStatus: 'UNPAID', fulfillmentStatus: 'PLACED', holdExpiresAt: { lte: now } },
      select: { id: true }, take: 50, orderBy: { holdExpiresAt: 'asc' },
    });
    let expired = 0;
    for (const { id } of due) {
      await this.write(async (tx) => {
        const order = await this.lock(tx, id);
        if (order.status !== 'OPEN' || order.paymentStatus !== 'UNPAID' || order.fulfillmentStatus !== 'PLACED' ||
            !order.holdExpiresAt || order.holdExpiresAt > now) return;
        if (await tx.payment.count({ where: { customerOrderId: id, status: { in: OPEN_PAYMENT } } })) return;
        await this.cancelUnpaid(tx, order, null, 'HOLD_EXPIRED');
        expired++;
      });
    }
    return expired;
  }

  // ---------------------------------------------------------------- reads
  async list(input: unknown, user: AuthenticatedUser) {
    const { query, search, page, pageSize } = listQuery(input, ['view', 'locationId']);
    const view = query.view;
    const where: Prisma.CustomerOrderWhereInput = user.role === 'CUSTOMER'
      ? { customerId: user.id }
      : (() => {
          const locationId = resolveLocationScope(user, query.locationId === undefined ? undefined : uuidValue(query.locationId));
          return locationId ? { locationId } : {};
        })();
    if (view === 'open') Object.assign(where, { status: 'OPEN' });
    else if (view === 'attention') Object.assign(where, { OR: [
      { paymentStatus: { in: ['REVIEW_REQUIRED', 'REFUND_REQUIRED', 'REFUND_FAILED'] } },
      { status: 'OPEN', cancelRequestedAt: { not: null } },
      { status: 'OPEN', fulfillmentStatus: 'DELIVERY_FAILED' },
    ] });
    else if (view === 'closed') Object.assign(where, { status: { in: ['COMPLETED', 'CANCELLED'] } });
    else if (view !== undefined && view !== 'all') throw new BadRequestException('Unknown view.');
    if (search) Object.assign(where, { orderNumber: { contains: search, mode: 'insensitive' } });
    const [rows, total] = await this.db.$transaction([
      this.db.customerOrder.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize,
        include: { location: { select: { id: true, name: true } }, _count: { select: { items: true } },
          ...(user.role === 'CUSTOMER' ? {} : { customer: { select: { fullName: true } } }) },
      }),
      this.db.customerOrder.count({ where }),
    ]);
    return {
      items: rows.map((o) => ({
        id: o.id, orderNumber: o.orderNumber, store: o.location, status: o.status,
        fulfillmentMethod: o.fulfillmentMethod, fulfillmentStatus: o.fulfillmentStatus,
        paymentMethod: o.paymentMethod, paymentStatus: o.paymentStatus, totalAmount: o.totalAmount.toString(),
        lineCount: o._count.items, createdAt: o.createdAt, cancelRequested: !!o.cancelRequestedAt,
        ...('customer' in o && o.customer ? { customerName: (o.customer as { fullName: string }).fullName } : {}),
      })),
      total, page, pageSize,
    };
  }

  async detail(rawId: string, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const order = await this.db.customerOrder.findUnique({ where: { id }, include: orderInclude });
    if (!order || !this.canRead(order, user)) throw new NotFoundException('Order not found.');
    const open = order.payments.find((p) => OPEN_PAYMENT.includes(p.status) && !p.paidAt);
    if (open && user.role === 'CUSTOMER') {
      // A customer refresh may query the provider now instead of waiting for the background loop.
      await this.wallet.refreshOrderPayment(open.id).catch(() => undefined);
      const fresh = await this.db.customerOrder.findUnique({ where: { id }, include: orderInclude });
      if (fresh) return this.present(fresh, user);
    }
    return this.present(order, user);
  }

  private canRead(order: OrderDetail, user: AuthenticatedUser) {
    if (user.role === 'CUSTOMER') return order.customerId === user.id;
    if (user.role === 'ADMIN') return true;
    return !!user.locationId && user.locationId === order.locationId;
  }

  private async present(order: OrderDetail, user: AuthenticatedUser) {
    const customer = user.role === 'CUSTOMER';
    const internal = !customer;
    const latest = order.payments[0] ?? null;
    const paid = order.payments.find((p) => p.status === 'PAID' && p.paidAt);
    const shown = paid ?? latest;
    const payment = shown && {
      id: shown.id,
      status: shown.status,
      amount: shown.amount,
      qr: shown.status === 'PENDING' && !shown.cancelRequestedAt && customer ? shown.qrData : null,
      expiresAt: new Date(shown.createdAt.getTime() + paymentWindow),
      cancelRequested: !!shown.cancelRequestedAt,
      paidAt: shown.paidAt,
      reference: maskReference(providerOrderId(shown)),
      transaction: maskReference(shown.transId),
      createdAt: shown.createdAt,
    };
    const refund = order.paymentMethod === 'ZALOPAY' ? summarizeRefunds(await orderRefunds(this.db, order.id)) : null;
    const actions: string[] = [];
    if (customer && order.status === 'OPEN') {
      if (order.paymentMethod === 'ZALOPAY' && order.paymentStatus === 'UNPAID' &&
          (!order.holdExpiresAt || order.holdExpiresAt > new Date())) actions.push('PAY');
      if (order.paymentStatus === 'PENDING' && shown && !shown.cancelRequestedAt) actions.push('CANCEL_PAYMENT');
      if (['PLACED', 'CONFIRMED', 'READY'].includes(order.fulfillmentStatus) && !order.cancelRequestedAt &&
          ['UNPAID', 'PAID'].includes(order.paymentStatus)) actions.push(order.paymentStatus === 'PAID' ? 'REQUEST_CANCEL' : 'CANCEL');
    }
    const storeUser = internal && user.role !== 'ADMIN' && user.locationId === order.locationId;
    if (storeUser && order.status === 'OPEN') {
      if (order.cancelRequestedAt) {
        // The customer asked to cancel: one decision only, for staff and manager alike.
        actions.push('CONFIRM_CANCEL');
      } else {
        for (const [action, step] of Object.entries(NEXT))
          if (step.from.includes(order.fulfillmentStatus) && (!step.channel || step.channel === order.fulfillmentMethod) &&
              !(action === 'CONFIRM' && order.paymentMethod === 'ZALOPAY' && order.paymentStatus !== 'PAID') &&
              !(action === 'HANDOVER' && order.paymentMethod === 'ZALOPAY' && order.paymentStatus !== 'PAID')) actions.push(action);
        if (user.role === 'STORE_MANAGER' && ['UNPAID', 'PAID'].includes(order.paymentStatus)) actions.push('CANCEL');
      }
    }
    if (storeUser && user.role === 'STORE_MANAGER' && order.status === 'CANCELLED' && order.paymentMethod === 'ZALOPAY' &&
        REFUND_RETRYABLE.includes(order.paymentStatus)) actions.push('RETRY_REFUND');
    if (storeUser) actions.push('NOTE');
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      version: order.version,
      store: order.location,
      status: order.status,
      fulfillmentMethod: order.fulfillmentMethod,
      fulfillmentStatus: order.fulfillmentStatus,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      subtotal: order.subtotal.toString(),
      totalAmount: order.totalAmount.toString(),
      contact: order.fulfillmentMethod === 'DELIVERY'
        ? { name: order.contactName, phone: order.contactPhone, address: order.deliveryAddress } : null,
      note: order.note,
      items: order.items.map((i) => ({
        productId: i.productId, productName: i.productName, unitName: i.unitName,
        quantity: i.quantity.toString(), unitPrice: i.unitPrice.toString(), lineTotal: i.lineTotal.toString(), promotionFlag: i.promotionFlag,
      })),
      createdAt: order.createdAt,
      holdExpiresAt: order.holdExpiresAt,
      cancelRequestedAt: order.cancelRequestedAt,
      cancelRequestReason: order.cancelRequestReason,
      cancelledAt: order.cancelledAt,
      cancelReason: order.cancelReason,
      handedOverAt: order.handedOverAt,
      payment,
      // ZaloPay refund of a cancelled order; the provider error text is for store staff only.
      refund: refund && (internal ? refund : { ...refund, lastError: null }),
      receipt: order.sale ? { invoiceNumber: order.sale.invoiceNumber, displayCode: order.sale.displayCode, soldAt: order.sale.soldAt, totalAmount: order.sale.totalAmount.toString(),
        ...(internal ? { saleId: order.sale.id } : {}) } : null,
      timeline: order.events
        .filter((e) => internal || e.action !== 'NOTE')
        .map((e) => ({
          action: e.action, at: e.createdAt, from: e.fromState, to: e.toState,
          ...(internal ? { actor: e.actor ? { name: e.actor.fullName, role: e.actor.role.code } : null, detail: e.detail } : {}),
        })),
      actions,
      ...(internal ? {
        customer: { fullName: order.customer.fullName, email: order.customer.email },
        cancelledBy: order.cancelledBy?.fullName ?? null,
        cashCollectedBy: order.cashCollectedBy?.fullName ?? null,
        cashCollectedAt: order.cashCollectedAt,
        handedOverBy: order.handedOverBy?.fullName ?? null,
      } : {}),
    };
  }

  // ---------------------------------------------------------------- helpers
  private async write(action: (tx: Tx) => Promise<unknown>) {
    try {
      await serializable(this.db, action);
    } catch (error) {
      databaseError(error);
    }
  }

  private async lock(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM customer_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const order = await tx.customerOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }

  private async requireCustomer(tx: Tx, user: AuthenticatedUser) {
    const row = await tx.user.findFirst({
      where: { id: user.id, isActive: true, deletedAt: null, role: { code: 'CUSTOMER' } }, select: { id: true },
    });
    if (!row) throw new ForbiddenException('Only customer accounts can place orders.');
  }

  private async internalActor(tx: Tx, user: AuthenticatedUser) {
    const row = await tx.user.findFirst({
      where: { id: user.id, isActive: true, deletedAt: null }, include: { role: true },
    });
    if (!row || !['ADMIN', 'STORE_MANAGER', 'STAFF'].includes(row.role.code))
      throw new ForbiddenException('Access to this operation is no longer available.');
    return { role: row.role.code as AuthenticatedUser['role'], locationId: row.locationId };
  }

  private event(tx: Tx, orderId: string, actorId: string | null, action: string, from: string | null, to: string | null,
    detail: Record<string, unknown> | null) {
    return tx.customerOrderEvent.create({
      data: { id: randomUUID(), orderId, actorId, action, fromState: from, toState: to, detail: detail ? (detail as Prisma.InputJsonObject) : Prisma.JsonNull },
    });
  }
}
