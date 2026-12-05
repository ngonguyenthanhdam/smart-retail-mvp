// Prompt example (15.000 cash + 7.500 + 7.500 ZaloPay = 30.000), multi-store isolation, stock ledger reconciliation.
const { req, login, record, save, sql, sleep } = require('./lib.cjs');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const PW = process.env.QA_PASSWORD;
const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const zp = (o) => fs.writeFileSync('/root/qa/zp-state.json', JSON.stringify(o));
(async () => {
  const L = Object.fromEntries(sql("select code,id from locations").split('\n').map((l) => l.split('\t')));
  const C = L['FC-ST03'], B = L['FC-ST02'];
  const admin = await login('qa.admin', process.env.QA_ADMIN_PASSWORD);
  const unitId = sql("select id from units where code='QA-HOP'");
  const P = (await req('POST', '/products', { cookie: admin.cookie, body: { name: 'QA Nước 7.500', baseUnitId: unitId, defaultSellingPrice: '7500', defaultCost: '5000', storeIds: [C, B] } })).body.id;
  await req('POST', '/users', { cookie: admin.cookie, body: { username: 'qa_mgr_c', password: PW, email: 'qa_mgr_c@retailsense.test', fullName: 'QA mgr C', role: 'STORE_MANAGER', locationId: C } });
  const mgrC = await login('qa_mgr_c', PW), staffC = await login('qa_staff_c', PW), mgrB = await login('qa_mgr_b', PW), staffB = await login('qa_staff_b', PW);
  for (const [m, loc] of [[mgrC, C], [mgrB, B]]) {
    const po = (await req('POST', '/purchases', { cookie: m.cookie, body: { locationId: loc, orderedAt: new Date().toISOString(), items: [{ productId: P, purchaseQuantity: '20', unitCost: '5000' }] } })).body;
    await req('POST', `/purchases/${po.id}/receive`, { cookie: m.cookie, body: {} });
  }
  const d = async (loc, extra = '') => (await req('GET', `/reports/dashboard?from=${today}&to=${today}&locationId=${loc}${extra}`, { cookie: admin.cookie })).body.metrics;
  const c0 = await d(C), b0 = await d(B);
  zp({});
  await req('POST', '/sales', { cookie: staffC.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '2' }], expectedTotal: '15000' } });
  const pays = [];
  for (let i = 0; i < 2; i++) {
    const p = (await req('POST', '/payments/zalopay', { cookie: staffC.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }], expectedTotal: '7500' } })).body;
    zp({ [p.reference]: 'paid' });
    let st = ''; for (let k = 0; k < 25; k++) { await sleep(1000); st = sql(`select status from payments where id='${p.id}'`); if (st === 'PAID') break; }
    pays.push(st);
  }
  // one failed wallet attempt that must not count
  const f = (await req('POST', '/payments/zalopay', { cookie: staffC.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } })).body;
  zp({ [f.reference]: 'failed' });
  let fst = ''; for (let k = 0; k < 25; k++) { await sleep(1000); fst = sql(`select status from payments where id='${f.id}'`); if (fst !== 'PENDING') break; }
  zp({});
  const c1 = await d(C), cz = await d(C, '&paymentMethod=ZALOPAY'), cc = await d(C, '&paymentMethod=CASH');
  record('BIZ-01', 'Business logic', 'Prompt example: cash 15.000 + ZaloPay 7.500 + ZaloPay 7.500 = 30.000; failed wallet excluded', 'ADMIN', 'Reconciliation', 'store C today; 1 cash, 2 verified wallet, 1 failed wallet', 'revenue +30000 (cash +15000, ZaloPay +15000), invoices +3', `wallet=${pays.join(',')} failed=${fst} rev+${Number(c1.revenue) - Number(c0.revenue)} inv+${c1.invoices - c0.invoices} cash=${cc.revenue} zalo=${cz.revenue}`, Number(c1.revenue) - Number(c0.revenue) === 30000 && c1.invoices - c0.invoices === 3 && ['FAILED', 'EXPIRED', 'CANCELLED'].includes(fst));
  record('BIZ-02', 'Business logic', 'COGS and gross profit of the example', 'ADMIN', 'Reconciliation', 'cost 5.000/unit, 4 units sold', 'COGS +20000, gross profit +10000', `cogs+${Number(c1.cogs) - Number(c0.cogs)} gp+${Number(c1.grossProfit) - Number(c0.grossProfit)}`, Number(c1.cogs) - Number(c0.cogs) === 20000 && Number(c1.grossProfit) - Number(c0.grossProfit) === 10000);
  const b1 = await d(B);
  record('BIZ-03', 'Multi-store', 'Sales at store C do not touch store B revenue', 'ADMIN', 'Isolation', 'dashboard B before/after', 'B unchanged', `B rev ${b0.revenue}→${b1.revenue}`, b0.revenue === b1.revenue);
  const onC = Number(sql(`select sum(quantity_on_hand) from inventory_lots where location_id='${C}' and product_id='${P}'`)), onB = Number(sql(`select sum(quantity_on_hand) from inventory_lots where location_id='${B}' and product_id='${P}'`));
  record('BIZ-04', 'Multi-store', 'Stock deducted only at the selling store', 'STAFF', 'Isolation', 'received 20 at C and B; 4 sold at C', 'C 16, B 20', `C=${onC} B=${onB}`, onC === 16 && onB === 20);
  await req('POST', '/sales', { cookie: staffB.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }], expectedTotal: '7500' } });
  const recs = sql(`select l.code || ':' || r.recommended_quantity::int || '@' || r.current_stock_snapshot::int from replenishment_recommendations r join locations l on l.id=r.location_id where r.product_id='${P}' and r.decision_status='PENDING' order by 1`).split('\n').join(' ');
  const actionable = sql(`select count(*) from replenishment_recommendations where product_id='${P}' and decision_status='PENDING' and recommended_quantity > 0`);
  record('BIZ-05', 'Multi-store', 'Recommendations follow each store\'s own stock (no cross-store effect)', 'System', 'Isolation', 'C 16 / B 19 on hand, min 5', 'no actionable (qty > 0) recommendation; each pending row snapshots its own store stock', `${recs} actionable=${actionable}`, actionable === '0' && /FC-ST02:0@19/.test(recs) && /FC-ST03:0@16/.test(recs));
  // stock ledger reconciliation for all QA-created products: received − sold − reversed = on hand
  const rows = sql(`with qa as (select id from products where sku like 'SP%'),
    recv as (select po.location_id, i.product_id, sum(i.base_quantity) q from purchase_order_items i join purchase_orders po on po.id=i.purchase_order_id where po.status='RECEIVED' and i.reversed_at is null and i.product_id in (select id from qa) group by 1,2),
    sold as (select s.location_id, si.product_id, sum(si.quantity) q from sale_items si join sales s on s.id=si.sale_id where s.status='COMPLETED' and si.product_id in (select id from qa) group by 1,2),
    hand as (select location_id, product_id, sum(quantity_on_hand) q from inventory_lots where product_id in (select id from qa) group by 1,2)
    select h.location_id, h.product_id, coalesce(r.q,0), coalesce(s.q,0), h.q, coalesce(r.q,0)-coalesce(s.q,0)-h.q diff from hand h left join recv r using (location_id, product_id) left join sold s using (location_id, product_id)`);
  const bad = rows.split('\n').filter((l) => l && Number(l.split('\t')[5]) !== 0);
  record('INV-02', 'Inventory', 'Stock ledger reconciles: received (net of reversals) − sold = on hand, per store/product', 'System', 'Reconciliation', 'SQL over all QA products', 'diff 0 for every pair', `${rows.split('\n').length} pairs, mismatches=${bad.length} ${bad.slice(0, 2).join(' | ')}`, bad.length === 0);
  save();
})().catch((e) => { console.error(e); save(); process.exit(1); });
