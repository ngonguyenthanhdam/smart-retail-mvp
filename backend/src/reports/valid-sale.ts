import { Prisma } from '../../generated/prisma/client';

/**
 * Business revenue contract shared by Dashboard, monthly replenishment and AI answers.
 * A sale counts once when it is COMPLETED and either
 *  - is not a Sandbox wallet sale (cash and legacy rows, including payment_method NULL), or
 *  - is a Sandbox wallet sale linked to exactly one verified PAID payment of the same provider
 *    and amount, with provider transaction id and paid time.
 * Pending, failed, cancelled, expired and review payments never have a linked COMPLETED sale.
 * The ML training view v_sales_daily_facts keeps its own policy and is not used here.
 */
export function validSaleSql(alias = 's') {
  const s = Prisma.raw(alias);
  return Prisma.sql`${s}.status = 'COMPLETED' AND (NOT ${s}.is_sandbox OR EXISTS (
    SELECT 1 FROM payments vp WHERE vp.sale_id = ${s}.id AND vp.status = 'PAID'
      AND vp.paid_at IS NOT NULL AND vp.trans_id IS NOT NULL
      AND vp.provider = ${s}.payment_method AND vp.amount = ${s}.total_amount))`;
}

/** Prisma filter equivalent of validSaleSql (amount equality is enforced at settlement). */
export const validSaleWhere: Prisma.SaleWhereInput = {
  status: 'COMPLETED',
  OR: [
    { isSandbox: false },
    { payment: { status: 'PAID', paidAt: { not: null }, transId: { not: null } } },
  ],
};

export const PAYMENT_METHODS = ['CASH', 'ZALOPAY'] as const;
export type PaymentMethodFilter = (typeof PAYMENT_METHODS)[number];
