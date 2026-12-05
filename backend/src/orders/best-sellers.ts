import { Prisma } from '../../generated/prisma/client';
import { validSaleSql } from '../reports/valid-sale';

export const BEST_SELLER_LIMIT = 6;
export const BEST_SELLER_DAYS = 30;

/**
 * Best sellers of one store (Task 02): products currently on sale there, ranked by the number of
 * distinct valid completed invoices of that store in the last 30 days that contain them.
 * - Valid = the Dashboard revenue rule (cash, or a ZaloPay Sandbox sale with its verified payment);
 *   failed, pending, cancelled or voided payments/sales never count.
 * - A product counts once per invoice; an online order counts through its single handover invoice
 *   (orders without an invoice are not sales yet), so an order is never counted twice.
 * - No quantity or revenue weighting; ties: most recent sale, then product id. At most 6 rows.
 */
export async function bestSellers(db: Prisma.TransactionClient, storeId: string, now = new Date()) {
  const since = new Date(now.getTime() - BEST_SELLER_DAYS * 86_400_000);
  const rows = await db.$queryRaw<{ productId: string; invoices: number }[]>(Prisma.sql`
    SELECT i.product_id AS "productId", COUNT(DISTINCT s.id)::int AS invoices
    FROM sales s JOIN sale_items i ON i.sale_id = s.id
    JOIN store_products sp ON sp.location_id = s.location_id AND sp.product_id = i.product_id
    JOIN products p ON p.id = i.product_id
    WHERE s.location_id = ${storeId}::uuid AND s.sold_at >= ${since.toISOString()}::timestamptz
      AND s.sold_at <= ${now.toISOString()}::timestamptz AND ${validSaleSql('s')}
      AND sp.is_active = true AND sp.selling_price > 0 AND p.is_active = true AND p.deleted_at IS NULL
    GROUP BY i.product_id
    ORDER BY invoices DESC, MAX(s.sold_at) DESC, i.product_id
    LIMIT ${BEST_SELLER_LIMIT}`);
  return rows.map((r, index) => ({ ...r, rank: index + 1 }));
}
