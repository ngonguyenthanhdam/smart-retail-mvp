import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { serializable } from '../common/database-errors';
import { PrismaService } from '../database/prisma.service';
import { syncOrderPayment } from '../orders/order-payment-state';
import { vnDate, ZaloPayGateway } from './zalopay-gateway';

/**
 * ZaloPay Sandbox refunds of cancelled ONLINE orders (counter/POS sales are never refunded here).
 * payment_refunds is read and written with parameterised SQL so this code does not depend on a
 * regenerated Prisma client.
 *
 * Life cycle of one refund (one full refund per verified payment):
 *   PENDING     waiting to be sent; m_refund_id of the next attempt is stored BEFORE calling ZaloPay
 *   PROCESSING  sent; ZaloPay only acknowledges a refund, so query_refund gives the result.
 *               A lost reply is resolved by query_refund, never by sending a second refund.
 *   SUCCEEDED   money returned to the customer's wallet
 *   FAILED      ZaloPay refused MAX_ATTEMPTS times; a store manager can retry
 */
export const MAX_REFUND_ATTEMPTS = 3;
type Tx = Prisma.TransactionClient;
export type RefundRow = {
  id: string; payment_id: string; customer_order_id: string; amount: number; status: string;
  m_refund_id: string | null; provider_refund_id: string | null; attempts: number; last_error: string | null;
  created_at: Date; completed_at: Date | null; trans_id?: string | null;
};
export type OrderRefund = {
  status: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED'; amount: number; attempts: number;
  lastError: string | null; createdAt: Date; completedAt: Date | null;
};

/** Opens a full refund for every verified, not invoiced wallet payment of a cancelled order. */
export async function openRefunds(tx: Tx, orderId: string, actorId: string | null, reason: string | null) {
  const paid = await tx.payment.findMany({
    where: { customerOrderId: orderId, status: 'PAID', paidAt: { not: null }, transId: { not: null }, saleId: null },
    select: { id: true, amount: true },
  });
  for (const payment of paid) {
    await tx.$executeRaw`
      INSERT INTO payment_refunds (id, payment_id, customer_order_id, amount, reason, requested_by)
      VALUES (${randomUUID()}::uuid, ${payment.id}::uuid, ${orderId}::uuid, ${payment.amount}, ${reason?.slice(0, 300) ?? null},
              ${actorId}::uuid)
      ON CONFLICT (payment_id) DO NOTHING`;
  }
}

export async function orderRefunds(tx: Tx | PrismaService, orderId: string) {
  return tx.$queryRaw<RefundRow[]>`
    SELECT id, payment_id, customer_order_id, amount, status, m_refund_id, provider_refund_id, attempts, last_error,
           created_at, completed_at
    FROM payment_refunds WHERE customer_order_id = ${orderId}::uuid ORDER BY created_at`;
}

/** Order payment status implied by its refunds, or null when there are none. */
export function refundPaymentStatus(rows: Pick<RefundRow, 'status'>[]) {
  if (!rows.length) return null;
  if (rows.some((r) => r.status === 'PENDING' || r.status === 'PROCESSING')) return 'REFUNDING';
  if (rows.some((r) => r.status === 'FAILED')) return 'REFUND_FAILED';
  return 'REFUNDED';
}

/** Short summary for order screens (several payments of one order are summed). */
export function summarizeRefunds(rows: RefundRow[]): OrderRefund | null {
  const status = refundPaymentStatus(rows);
  if (!status) return null;
  const last = rows[rows.length - 1]!;
  return {
    status: status === 'REFUNDED' ? 'SUCCEEDED' : status === 'REFUND_FAILED' ? 'FAILED' : rows.some((r) => r.status === 'PROCESSING') ? 'PROCESSING' : 'PENDING',
    amount: rows.reduce((sum, r) => sum + r.amount, 0),
    attempts: Math.max(...rows.map((r) => r.attempts)),
    lastError: rows.find((r) => r.status === 'FAILED')?.last_error ?? last.last_error,
    createdAt: rows[0]!.created_at,
    completedAt: status === 'REFUNDED' ? last.completed_at : null,
  };
}

/** Store manager: send failed refunds again (or start one for an order cancelled before refunds existed). */
export async function retryRefunds(tx: Tx, orderId: string, actorId: string, reason: string | null) {
  await openRefunds(tx, orderId, actorId, reason);
  await tx.$executeRaw`
    UPDATE payment_refunds SET status = 'PENDING', attempts = 0, m_refund_id = NULL, last_error = NULL,
           completed_at = NULL, next_check = now(), updated_at = now()
    WHERE customer_order_id = ${orderId}::uuid AND status = 'FAILED'`;
}

@Injectable()
export class OrderRefunds {
  private logger = new Logger(OrderRefunds.name);
  constructor(private db: PrismaService, private gateway: ZaloPayGateway) {}

  /** Called by the ZaloPay background loop. */
  async tick() {
    if (!this.gateway.enabled) return;
    const due = await this.db.$queryRaw<RefundRow[]>`
      SELECT r.id, r.payment_id, r.customer_order_id, r.amount, r.status, r.m_refund_id, r.provider_refund_id,
             r.attempts, r.last_error, r.created_at, r.completed_at, p.trans_id
      FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
      WHERE r.status IN ('PENDING', 'PROCESSING') AND r.next_check <= now() AND p.partner_code = ${this.gateway.appId}
      ORDER BY r.next_check LIMIT 6`;
    for (const row of due) await this.process(row);
  }

  async process(row: RefundRow) {
    // One process owns the remote call for this attempt (same pattern as payments).
    const claimed = await this.db.$executeRaw`
      UPDATE payment_refunds SET next_check = now() + interval '30 seconds', updated_at = now()
      WHERE id = ${row.id}::uuid AND status = ${row.status} AND attempts = ${row.attempts}
        AND m_refund_id IS NOT DISTINCT FROM ${row.m_refund_id} AND next_check <= now()`;
    if (!claimed) return;
    try {
      if (row.status === 'PENDING') await this.submit(row);
      else await this.check(row);
    } catch {
      // Timeout or network error: the outcome is unknown. Keep the attempt; query_refund decides later.
      this.logger.warn('Refund ' + (row.m_refund_id ?? row.id) + ' will be checked again.');
      await this.db.$executeRaw`
        UPDATE payment_refunds SET next_check = now() + interval '10 seconds', updated_at = now()
        WHERE id = ${row.id}::uuid AND status IN ('PENDING', 'PROCESSING')`;
    }
  }

  private async submit(row: RefundRow) {
    if (!row.trans_id) return this.failAttempt(row, row.attempts, 'Missing ZaloPay transaction code.', true);
    const attempt = row.attempts + 1;
    const mRefundId = `${vnDate()}_${this.gateway.appId}_${row.id.replaceAll('-', '').slice(0, 16)}${attempt}`;
    const stored = await this.db.$executeRaw`
      UPDATE payment_refunds SET status = 'PROCESSING', m_refund_id = ${mRefundId}, attempts = ${attempt},
             last_error = NULL, next_check = now() + interval '3 seconds', updated_at = now()
      WHERE id = ${row.id}::uuid AND status = 'PENDING' AND attempts = ${row.attempts}`;
    if (!stored) return;
    const reply = await this.gateway.refund({
      mRefundId, zpTransId: row.trans_id, amount: row.amount, description: 'RetailSense hoan tien don huy ' + mRefundId,
    });
    if (reply.return_code === 1) return this.complete(row, 'SUCCEEDED', reply.refund_id ?? null, null);
    if (reply.return_code === 3) {
      await this.db.$executeRaw`
        UPDATE payment_refunds SET provider_refund_id = ${reply.refund_id ?? null}, updated_at = now()
        WHERE id = ${row.id}::uuid AND status = 'PROCESSING'`;
      return;
    }
    return this.failAttempt(row, attempt, describe(reply));
  }

  private async check(row: RefundRow) {
    const reply = await this.gateway.queryRefund(row.m_refund_id!);
    if (reply.return_code === 1) return this.complete(row, 'SUCCEEDED', reply.refund_id ?? row.provider_refund_id, null);
    if (reply.return_code === 3) {
      const slow = Date.now() - row.created_at.getTime() > 10 * 60_000;
      await this.db.$executeRaw`
        UPDATE payment_refunds SET next_check = now() + ${slow ? '60 seconds' : '5 seconds'}::interval, updated_at = now()
        WHERE id = ${row.id}::uuid AND status = 'PROCESSING'`;
      return;
    }
    if (reply.sub_return_code === -101) {
      // ZaloPay never received this attempt: send it again (counts as an attempt).
      if (row.attempts >= MAX_REFUND_ATTEMPTS) return this.failAttempt(row, row.attempts, describe(reply));
      await this.db.$executeRaw`
        UPDATE payment_refunds SET status = 'PENDING', next_check = now(), updated_at = now()
        WHERE id = ${row.id}::uuid AND status = 'PROCESSING' AND m_refund_id = ${row.m_refund_id}`;
      return;
    }
    return this.failAttempt(row, row.attempts, describe(reply));
  }

  /** A definitive refusal of one attempt: try again later, or stop after MAX_REFUND_ATTEMPTS. */
  private async failAttempt(row: RefundRow, attempts: number, message: string, final = false) {
    if (final || attempts >= MAX_REFUND_ATTEMPTS) return this.complete(row, 'FAILED', null, message);
    const wait = `${30 * attempts} seconds`;
    await this.db.$executeRaw`
      UPDATE payment_refunds SET status = 'PENDING', last_error = ${message.slice(0, 300)},
             next_check = now() + ${wait}::interval, updated_at = now()
      WHERE id = ${row.id}::uuid AND status IN ('PENDING', 'PROCESSING')`;
  }

  private async complete(row: RefundRow, status: 'SUCCEEDED' | 'FAILED', providerRefundId: string | null, error: string | null) {
    await serializable(this.db, async (tx) => {
      const changed = await tx.$executeRaw`
        UPDATE payment_refunds SET status = ${status}, completed_at = now(), updated_at = now(),
               provider_refund_id = COALESCE(${providerRefundId}, provider_refund_id),
               last_error = ${error?.slice(0, 300) ?? null}
        WHERE id = ${row.id}::uuid AND status IN ('PENDING', 'PROCESSING')`;
      if (changed) await syncOrderPayment(tx, row.customer_order_id, null);
    });
  }
}

function describe(reply: { return_code: number; sub_return_code: number; return_message?: string }) {
  return `ZaloPay ${reply.return_code}/${reply.sub_return_code}${reply.return_message ? ': ' + reply.return_message : ''}`;
}
