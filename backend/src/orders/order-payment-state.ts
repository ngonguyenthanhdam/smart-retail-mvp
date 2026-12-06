import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { openRefunds, orderRefunds, refundPaymentStatus } from '../payments/order-refunds';

const OPEN = ['CREATING', 'VERIFYING', 'PENDING'];

/**
 * Derive a wallet order's payment_status from its payment rows (the only evidence):
 *  - a verified receipt (paid_at + trans_id, status PAID)  -> PAID; once the order is cancelled a
 *    ZaloPay refund is opened and the status follows it: REFUNDING -> REFUNDED | REFUND_FAILED
 *    (REFUND_REQUIRED remains only on orders cancelled before refunds existed);
 *  - money seen but not settled, or provider data mismatch -> REVIEW_REQUIRED;
 *  - a request still open at the provider                  -> PENDING;
 *  - otherwise                                             -> UNPAID.
 * Call it inside the transaction that changed a payment row. Completed orders never change here.
 */
export async function syncOrderPayment(tx: Prisma.TransactionClient, orderId: string, actorId: string | null) {
  await tx.$queryRaw`SELECT id FROM customer_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  const order = await tx.customerOrder.findUniqueOrThrow({ where: { id: orderId } });
  if (order.paymentMethod !== 'ZALOPAY' || order.status === 'COMPLETED') return order;
  const payments = await tx.payment.findMany({
    where: { customerOrderId: orderId },
    select: { status: true, paidAt: true, transId: true },
  });
  const paid = payments.some((p) => p.status === 'PAID' && p.paidAt && p.transId);
  const review = payments.some((p) => p.status === 'REVIEW_REQUIRED' || (p.paidAt && p.status !== 'PAID'));
  const pending = payments.some((p) => OPEN.includes(p.status) && !p.paidAt);
  let next = paid ? 'PAID' : review ? 'REVIEW_REQUIRED' : pending ? 'PENDING' : 'UNPAID';
  if (paid && order.status === 'CANCELLED') {
    const legacy = order.paymentStatus === 'REFUND_REQUIRED' && !(await orderRefunds(tx, orderId)).length;
    if (!legacy) await openRefunds(tx, orderId, actorId, order.cancelReason);
    next = legacy ? 'REFUND_REQUIRED' : refundPaymentStatus(await orderRefunds(tx, orderId)) ?? 'REFUND_REQUIRED';
  }
  if (next === order.paymentStatus) return order;
  const updated = await tx.customerOrder.update({
    where: { id: orderId },
    data: {
      paymentStatus: next,
      // A verified prepayment keeps its hold for the whole fulfilment lifecycle.
      ...(next === 'PAID' || next === 'REVIEW_REQUIRED' ? { holdExpiresAt: null } : {}),
      version: { increment: 1 },
    },
  });
  await tx.customerOrderEvent.create({
    data: {
      id: randomUUID(), orderId, actorId, action: 'PAYMENT_' + next,
      fromState: order.paymentStatus, toState: next,
    },
  });
  return updated;
}
