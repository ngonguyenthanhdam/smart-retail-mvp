import { Prisma } from '../../generated/prisma/client';

/**
 * Single rule for the price a store charges (Task 02). Shop list, cart/checkout, POS, wallet
 * snapshots, invoices (through the locked quote) and the customer assistant all read it here:
 *   effective price = the lower of the regular store price and a promotion in effect at that store.
 * A promotion is in effect while starts_at <= t < ends_at and it was not ended early (t < ended_early_at).
 * Other stores' promotions never apply; the regular price is never overwritten.
 */
export function promotionInEffectSql(alias: string, at: Date) {
  const pr = Prisma.raw(alias);
  const t = Prisma.sql`${at.toISOString()}::timestamptz`;
  return Prisma.sql`${pr}.starts_at <= ${t} AND ${pr}.ends_at > ${t}
    AND (${pr}.ended_early_at IS NULL OR ${pr}.ended_early_at > ${t})`;
}

/** LATERAL join exposing `promo` (id, promo_price, ends_at) for store_products alias `sp`. */
export function promotionJoinSql(at: Date, sp = 'sp') {
  const s = Prisma.raw(sp);
  return Prisma.sql`LEFT JOIN LATERAL (
    SELECT pr.id, pr.promo_price, LEAST(pr.ends_at, COALESCE(pr.ended_early_at, pr.ends_at)) AS ends_at
    FROM store_promotions pr
    WHERE pr.location_id = ${s}.location_id AND pr.product_id = ${s}.product_id AND ${promotionInEffectSql('pr', at)}
    ORDER BY pr.starts_at DESC, pr.id LIMIT 1) promo ON true`;
}

/** Effective price expression (needs promotionJoinSql). */
export function effectivePriceSql(sp = 'sp') {
  const s = Prisma.raw(sp);
  return Prisma.sql`LEAST(${s}.selling_price, COALESCE(promo.promo_price, ${s}.selling_price))`;
}

/** The promotion actually lowers the price (needs promotionJoinSql). */
export function onPromotionSql(sp = 'sp') {
  const s = Prisma.raw(sp);
  return Prisma.sql`(promo.promo_price IS NOT NULL AND promo.promo_price < ${s}.selling_price)`;
}

export type EffectivePrice = {
  regular: Prisma.Decimal;
  effective: Prisma.Decimal;
  promotionId: string | null;
  promotionEndsAt: Date | null;
};

/** Effective prices of active store settings for the given products at one store. */
export async function effectivePrices(
  tx: Prisma.TransactionClient,
  locationId: string,
  productIds: string[],
  at = new Date(),
): Promise<Map<string, EffectivePrice>> {
  if (!productIds.length) return new Map();
  const rows = await tx.$queryRaw<{ productId: string; regular: string; effective: string; promotionId: string | null; endsAt: Date | null }[]>(Prisma.sql`
    SELECT sp.product_id AS "productId", sp.selling_price::text AS regular, ${effectivePriceSql()}::text AS effective,
      CASE WHEN ${onPromotionSql()} THEN promo.id END AS "promotionId",
      CASE WHEN ${onPromotionSql()} THEN promo.ends_at END AS "endsAt"
    FROM store_products sp ${promotionJoinSql(at)}
    WHERE sp.location_id = ${locationId}::uuid AND sp.product_id IN (${Prisma.join(productIds.map((id) => Prisma.sql`${id}::uuid`))})`);
  return new Map(rows.map((r) => [r.productId, {
    regular: new Prisma.Decimal(r.regular),
    effective: new Prisma.Decimal(r.effective),
    promotionId: r.promotionId,
    promotionEndsAt: r.endsAt,
  }]));
}

/** Whole-number percentage saved, computed from the real prices (never stored). */
export function percentOff(regular: Prisma.Decimal, effective: Prisma.Decimal) {
  if (!regular.greaterThan(0) || !effective.lessThan(regular)) return 0;
  return regular.sub(effective).div(regular).mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN).toNumber();
}
