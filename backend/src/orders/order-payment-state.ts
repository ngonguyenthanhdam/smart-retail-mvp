import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';

const OPEN = ['CREATING', 'VERIFYING', 'PENDING'];

/**
 * Derive a wallet order's payment_status from its payment rows (the only evidence):
 *  - a verified receipt (paid_at + trans_id, status PAID)  -> PAID, or REFUND_REQUIRED once cancelled;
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
  const next = paid
    ? order.status === 'CANCELLED' ? 'REFUND_REQUIRED' : 'PAID'
    : review ? 'REVIEW_REQUIRED' : pending ? 'PENDING' : 'UNPAID';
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
      id: randomUUID(), orderId, actorId, action: next === 'REFUND_REQUIRED' ? 'LATE_PAYMENT_REFUND_REQUIRED' : 'PAYMENT_' + next,
      fromState: order.paymentStatus, toState: next,
    },
  });
  return updated;
}
