// Read-only reconciliation for Prompt 01 (revenue contract + replenishment rules) and Prompt 03 (customer orders).
// Usage (from backend/):  node ../scripts/business-reconciliation.cjs [from=YYYY-MM-DD] [to=YYYY-MM-DD] [locationId=<uuid>]
// Prints only counts and totals: no customer, account, transaction id or secret values.
// Runs in a READ ONLY transaction and never writes. DATABASE_URL comes from backend/.env.
const { connect } = require('./database-runtime.cjs');

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const shift = (date, days) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const from = args.from ?? shift(today, -29);
const to = args.to ?? today;
if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new Error('Use from=YYYY-MM-DD to=YYYY-MM-DD.');
if (args.locationId && !/^[0-9a-f-]{36}$/i.test(args.locationId)) throw new Error('locationId must be a UUID.');

// Same predicate as backend/src/reports/valid-sale.ts.
const VALID = `s.status = 'COMPLETED' AND (NOT s.is_sandbox OR EXISTS (SELECT 1 FROM payments vp WHERE vp.sale_id = s.id
  AND vp.status = 'PAID' AND vp.paid_at IS NOT NULL AND vp.trans_id IS NOT NULL
  AND vp.provider = s.payment_method AND vp.amount = s.total_amount))`;

(async () => {
  const db = connect();
  await db.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const params = [from, to, args.locationId ?? null];
    const range = `s.sold_at >= ($1::date - interval '7 hours') AND s.sold_at < ($2::date + interval '17 hours')
      AND ($3::uuid IS NULL OR s.location_id = $3::uuid)`;
    const out = { range: { from, to, locationId: args.locationId ?? 'ALL', timezone: 'Asia/Ho_Chi_Minh' } };
    out.revenueByMethod = (await db.query(`WITH v AS (SELECT s.id, COALESCE(s.payment_method,'NULL (legacy)') AS method, s.total_amount
        FROM sales s WHERE ${VALID} AND ${range})
      SELECT v.method, COUNT(*)::int AS invoices, SUM(v.total_amount)::text AS revenue,
        (SELECT COALESCE(SUM(i.cost_of_goods_sold),0) FROM sale_items i JOIN v w ON w.id = i.sale_id WHERE w.method = v.method)::text AS cogs
      FROM v GROUP BY v.method ORDER BY v.method`, params)).rows;
    out.revenueByDay = (await db.query(`SELECT (s.sold_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS day,
        COUNT(*)::int AS invoices, SUM(s.total_amount)::text AS revenue
      FROM sales s WHERE ${VALID} AND ${range} GROUP BY 1 ORDER BY 1`, params)).rows;
    out.previousRuleExcluded = (await db.query(`SELECT COUNT(*)::int AS invoices, COALESCE(SUM(s.total_amount),0)::text AS revenue
      FROM sales s WHERE ${VALID} AND s.is_sandbox AND ${range}`, params)).rows[0];
    out.sandboxNotCounted = (await db.query(`SELECT COUNT(*)::int AS invoices FROM sales s
      WHERE s.status = 'COMPLETED' AND s.is_sandbox AND NOT (${VALID}) AND ${range}`, params)).rows[0];
    out.walletPaymentsByStatus = (await db.query(`SELECT p.provider, p.status, COUNT(*)::int AS n,
        COUNT(*) FILTER (WHERE p.sale_id IS NOT NULL)::int AS with_sale
      FROM payments p WHERE ($3::uuid IS NULL OR p.location_id = $3::uuid)
        AND p.created_at >= ($1::date - interval '7 hours') AND p.created_at < ($2::date + interval '17 hours')
      GROUP BY 1, 2 ORDER BY 1, 2`, params)).rows;
    const pairScope = `($1::uuid IS NULL OR sp.location_id = $1::uuid)`;
    const active = `sp.is_active AND p.is_active AND p.deleted_at IS NULL AND l.is_active AND l.deleted_at IS NULL AND l.location_type = 'STORE'`;
    out.thresholdContract = (await db.query(`SELECT
        COUNT(*) FILTER (WHERE NOT (sp.min_stock_level = trunc(sp.min_stock_level) AND sp.safety_stock = trunc(sp.safety_stock)
          AND sp.min_stock_level >= 0 AND sp.min_stock_level < sp.safety_stock))::int AS store_pairs_outside_contract,
        COUNT(*)::int AS store_pairs
      FROM store_products sp JOIN products p ON p.id = sp.product_id JOIN locations l ON l.id = sp.location_id
      WHERE ${active} AND ${pairScope}`, [args.locationId ?? null])).rows[0];
    out.storePairsOutsideContract = (await db.query(`SELECT l.code AS store, p.sku, sp.min_stock_level::text AS min, sp.safety_stock::text AS safety
      FROM store_products sp JOIN products p ON p.id = sp.product_id JOIN locations l ON l.id = sp.location_id
      WHERE ${active} AND ${pairScope} AND NOT (sp.min_stock_level = trunc(sp.min_stock_level) AND sp.safety_stock = trunc(sp.safety_stock)
        AND sp.min_stock_level >= 0 AND sp.min_stock_level < sp.safety_stock) ORDER BY 1, 2 LIMIT 200`, [args.locationId ?? null])).rows;
    out.productDefaultsOutsideContract = (await db.query(`SELECT p.sku, p.default_min_stock_level::text AS min, p.default_safety_stock::text AS safety
      FROM products p WHERE p.deleted_at IS NULL AND NOT (p.default_min_stock_level = trunc(p.default_min_stock_level)
        AND p.default_safety_stock = trunc(p.default_safety_stock) AND p.default_min_stock_level >= 0
        AND p.default_min_stock_level < p.default_safety_stock) ORDER BY 1 LIMIT 200`)).rows;
    out.lowPairsWithoutAnyRecommendation = (await db.query(`SELECT l.code AS store, p.sku, COALESCE(b.current_quantity,0)::text AS stock,
        sp.min_stock_level::text AS min, sp.safety_stock::text AS safety
      FROM store_products sp JOIN products p ON p.id = sp.product_id JOIN locations l ON l.id = sp.location_id
      LEFT JOIN v_inventory_balance b ON b.location_id = sp.location_id AND b.product_id = sp.product_id
      WHERE ${active} AND ${pairScope} AND COALESCE(b.current_quantity,0) <= COALESCE(sp.min_stock_level,0)
        AND NOT EXISTS (SELECT 1 FROM replenishment_recommendations r WHERE r.location_id = sp.location_id AND r.product_id = sp.product_id)
      ORDER BY 1, 2 LIMIT 200`, [args.locationId ?? null])).rows;
    const hasBasis = (await db.query(`SELECT to_regclass('public.replenishment_monthly_bases') IS NOT NULL AS ok`)).rows[0].ok;
    out.monthlyBases = hasBasis ? (await db.query(`SELECT period_start::text AS period, rule, COUNT(*)::int AS pairs,
        COUNT(*) FILTER (WHERE revised_at IS NOT NULL)::int AS revised, SUM(receipts_without_date)::int AS receipt_lines_without_date
      FROM replenishment_monthly_bases GROUP BY 1, 2 ORDER BY 1 DESC, 2 LIMIT 24`)).rows : 'migration 20261201010000 not applied yet';
    out.actionablePending = (await db.query(`SELECT COUNT(*)::int AS rows, COUNT(DISTINCT (location_id, product_id))::int AS pairs
      FROM replenishment_recommendations WHERE decision_status = 'PENDING' AND hidden_at IS NULL AND recommended_quantity > 0
        AND pending_key IS NOT NULL`)).rows[0];
    // Prompt 03: customer orders. Money and stock only move at handover (one sale per order).
    const hasOrders = (await db.query(`SELECT to_regclass('public.customer_orders') IS NOT NULL AS ok`)).rows[0].ok;
    out.customerOrders = !hasOrders ? 'migration 20261203010000 not applied yet' : {
      byState: (await db.query(`SELECT status, fulfillment_method AS channel, payment_method AS method, payment_status AS payment,
          COUNT(*)::int AS orders, SUM(total_amount)::text AS amount
        FROM customer_orders o WHERE ($1::uuid IS NULL OR o.location_id = $1::uuid) GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`, [args.locationId ?? null])).rows,
      heldUnits: (await db.query(`SELECT COUNT(DISTINCT h.order_id)::int AS orders, COALESCE(SUM(h.quantity),0)::text AS units
        FROM customer_order_holds h JOIN customer_orders o ON o.id = h.order_id
        WHERE ($1::uuid IS NULL OR o.location_id = $1::uuid)`, [args.locationId ?? null])).rows[0],
      // Each must be 0: completed without exactly one sale, open/cancelled with a sale, holds on closed orders,
      // paid wallet order without a verified receipt, sale total different from order total.
      violations: (await db.query(`SELECT
          (SELECT COUNT(*) FROM customer_orders WHERE status = 'COMPLETED' AND sale_id IS NULL)::int AS completed_without_sale,
          (SELECT COUNT(*) FROM customer_orders WHERE status <> 'COMPLETED' AND sale_id IS NOT NULL)::int AS sale_before_handover,
          (SELECT COUNT(*) FROM customer_order_holds h JOIN customer_orders o ON o.id = h.order_id WHERE o.status <> 'OPEN')::int AS holds_on_closed_orders,
          (SELECT COUNT(*) FROM customer_orders o WHERE o.payment_method = 'ZALOPAY' AND o.payment_status IN ('PAID','REFUND_REQUIRED')
            AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.customer_order_id = o.id AND p.status = 'PAID' AND p.paid_at IS NOT NULL AND p.trans_id IS NOT NULL))::int AS paid_without_receipt,
          (SELECT COUNT(*) FROM customer_orders o JOIN sales s ON s.id = o.sale_id WHERE s.total_amount <> o.total_amount)::int AS sale_total_mismatch,
          (SELECT COUNT(*) FROM (SELECT customer_order_id FROM payments WHERE customer_order_id IS NOT NULL AND paid_at IS NOT NULL
            GROUP BY 1 HAVING COUNT(*) > 1) d)::int AS orders_with_two_receipts`)).rows[0],
    };
    await db.query('ROLLBACK');
    console.log(JSON.stringify(out, null, 2));
  } finally {
    await db.end();
  }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
