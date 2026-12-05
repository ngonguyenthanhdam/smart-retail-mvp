const { req, login, record, save, sql, sleep } = require('./lib.cjs');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const PW = process.env.QA_PASSWORD;
const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const zp = (o) => fs.writeFileSync('/root/qa/zp-state.json', JSON.stringify(o));
const zpState = () => JSON.parse(fs.readFileSync('/root/qa/zp-state.json', 'utf8'));
(async () => {
  const L = Object.fromEntries(sql("select code,id from locations").split('\n').map((l) => l.split('\t')));
  const admin = await login('qa.admin', process.env.QA_ADMIN_PASSWORD);
  const mgrA = await login('qa_mgr_a', PW), mgrB = await login('qa_mgr_b', PW);
  const staffA = await login('qa_staff_a', PW), staffA2 = await login('qa_staff_a2', PW), staffB = await login('qa_staff_b', PW);
  const cust1 = await login('qa.customer1@retailsense.test', PW), cust2 = await login('qa.customer2@retailsense.test', PW);
  const A = L['FC-ST01'], B = L['FC-ST02'];
  const stock = async (loc, pid) => {
    const r = sql(`select coalesce(sum(quantity_on_hand),0)::numeric(14,4), (select coalesce(sum(h.quantity),0) from (select quantity from payment_reservations pr join inventory_lots l2 on l2.id=pr.lot_id where l2.location_id='${loc}' and l2.product_id='${pid}' union all select quantity from customer_order_holds ch join inventory_lots l3 on l3.id=ch.lot_id where l3.location_id='${loc}' and l3.product_id='${pid}') h)::numeric(14,4) from inventory_lots where location_id='${loc}' and product_id='${pid}'`);
    const [onHand, held] = r.split('\t').map(Number); return { onHand, held, sellable: onHand - held };
  };
  const dash = async (loc, cookie = admin.cookie, extra = '') => (await req('GET', `/reports/dashboard?from=${today}&to=${today}&locationId=${loc}${extra}`, { cookie })).body;
  // ---------------- Units
  let r = await req('POST', '/units', { cookie: admin.cookie, body: { code: 'QA-HOP', name: 'Hộp QA', symbol: 'hộp', allowFraction: false } });
  const unitId = r.body.id;
  record('UNIT-01', 'Units', 'Create unit', 'ADMIN', 'Functional', 'POST /units', '201', `${r.status}`, r.status === 201);
  r = await req('POST', '/units', { cookie: admin.cookie, body: { code: 'qa-hop', name: 'Hộp QA 2', symbol: 'h', allowFraction: false } });
  record('UNIT-02', 'Units', 'Unit code differing only by letter case', 'ADMIN', 'Negative', 'POST /units "qa-hop" after "QA-HOP"', '409: codes differing only by letter case are refused (OBS-03 fix)', `${r.status}`, r.status === 409, 'API', '');
  r = await req('POST', '/units', { cookie: admin.cookie, body: { code: 'QA-HOP', name: 'Hộp QA 3', symbol: 'h', allowFraction: false } });
  record('UNIT-02b', 'Units', 'Exact duplicate unit code rejected', 'ADMIN', 'Negative', 'POST /units same code', '409', `${r.status}`, r.status === 409);
  r = await req('PATCH', `/units/${unitId}`, { cookie: admin.cookie, body: { name: 'Hộp QA (sửa)' } });
  record('UNIT-03', 'Units', 'Edit unit', 'ADMIN', 'Functional', 'PATCH /units/:id', '200', `${r.status} ${r.body.name}`, r.status === 200);
  r = await req('GET', '/units?search=QA-HOP', { cookie: admin.cookie });
  record('UNIT-04', 'Units', 'Search units', 'ADMIN', 'Functional', 'GET /units?search', 'finds QA-HOP', `${r.status} n=${r.body.items?.length}`, r.status === 200 && r.body.items?.some((u) => u.id === unitId));
  const unused = await req('POST', '/units', { cookie: admin.cookie, body: { code: 'QA-DEL', name: 'Xóa QA', symbol: 'x', allowFraction: true } });
  r = await req('DELETE', `/units/${unused.body.id}`, { cookie: admin.cookie });
  record('UNIT-05', 'Units', 'Delete unused unit', 'ADMIN', 'Functional', 'DELETE /units/:unused', '2xx', `${r.status}`, r.status < 300);
  // ---------------- Product create defaults & validation
  const base = { name: 'QA Sữa hộp kiểm thử', baseUnitId: unitId, defaultSellingPrice: '20000', defaultCost: '12000', storeIds: [A, B] };
  for (const [id, extra, label] of [
    ['PROD-01', { defaultMinStockLevel: '10', defaultSafetyStock: '5' }, 'min >= safety'],
    ['PROD-02', { defaultMinStockLevel: '-1' }, 'negative min'],
    ['PROD-03', { defaultMinStockLevel: '2.5', defaultSafetyStock: '10' }, 'decimal threshold'],
    ['PROD-04', { purchaseToBaseRatio: '24' }, 'ratio != 1 for new product'],
    ['PROD-05', { defaultSellingPrice: '0' }, 'zero selling price'],
    ['PROD-06', { isActive: false }, 'inactive on create'],
    ['PROD-07', { name: '' }, 'blank name']]) {
    const x = await req('POST', '/products', { cookie: admin.cookie, body: { ...base, ...extra } });
    record(id, 'Products', `Create rejects ${label}`, 'ADMIN', 'Validation', 'POST /products', '400', `${x.status} ${x.body.code ?? ''} ${x.body.message ?? ''}`, x.status === 400);
  }
  r = await req('POST', '/products', { cookie: admin.cookie, body: { ...base, defaultCost: '25000' } });
  record('PROD-08', 'Products', 'Price below cost requires confirmLoss', 'ADMIN', 'Business rule', 'cost 25000 > price 20000', '409/400 price risk', `${r.status} ${r.body.code ?? ''}`, r.status >= 400 && r.status < 500);
  r = await req('POST', '/products', { cookie: admin.cookie, body: base });
  const P = r.body.id;
  const prow = sql(`select sku, purchase_to_base_ratio, is_active, default_min_stock_level, default_safety_stock, purchase_unit_id=base_unit_id, track_expiry from products where id='${P}'`).split('\t');
  record('PROD-09', 'Products', 'Create: auto SKU, ratio 1, active, defaults 5/10, one unit, no expiry', 'ADMIN', 'Business rule', 'POST /products minimal', 'SKU SP######, ratio 1, active, 5/10', prow.join(' '), r.status === 201 && /^SP\d{6}$/.test(prow[0]) && Number(prow[1]) === 1 && prow[2] === 't' && Number(prow[3]) === 5 && Number(prow[4]) === 10 && prow[5] === 't' && prow[6] === 'f');
  const sps = sql(`select location_id, selling_price, min_stock_level, safety_stock, is_active from store_products where product_id='${P}' order by location_id`);
  record('PROD-10', 'Products', 'Selected stores receive defaults', 'ADMIN', 'Functional', 'storeIds [A,B]', '2 rows price 20000 min 5 safety 10', sps.replace(/\n/g, ' | '), sps.split('\n').length === 2 && sps.split('\n').every((l) => /\t20000\.00\t5\.0000\t10\.0000\tt$/.test(l)));
  const r2 = await req('POST', '/products', { cookie: admin.cookie, body: { ...base, name: 'QA Sản phẩm 2', storeIds: [A] } });
  const P2 = r2.body.id;
  record('PROD-11', 'Products', 'Sequential SKU unique', 'ADMIN', 'Business rule', 'create 2nd product', 'different SKU', `${prow[0]} vs ${r2.body.sku}`, r2.body.sku && r2.body.sku !== prow[0]);
  r = await req('POST', '/products', { cookie: admin.cookie, body: { ...base, name: 'QA dup sku', sku: prow[0] } });
  record('PROD-12', 'Products', 'Duplicate SKU rejected', 'ADMIN', 'Negative', 'POST with existing sku', '409', `${r.status}`, r.status === 409);
  r = await req('GET', `/products?search=${encodeURIComponent('QA Sữa')}`, { cookie: mgrA.cookie });
  record('PROD-13', 'Products', 'Manager can list/search catalog', 'STORE_MANAGER', 'Functional', 'GET /products?search', 'finds product', `${r.status} n=${r.body.items?.length}`, r.status === 200 && r.body.items.some((p) => p.id === P));
  r = await req('PATCH', `/products/${P}`, { cookie: mgrA.cookie, body: { name: 'hacked' } });
  record('PROD-14', 'Products', 'Manager cannot edit global product', 'STORE_MANAGER', 'Authorization', 'PATCH /products/:id', '403', `${r.status}`, r.status === 403);
  const SPA = sql(`select id from store_products where product_id='${P}' and location_id='${A}'`), SPB = sql(`select id from store_products where product_id='${P}' and location_id='${B}'`);
  // ---------------- Store product price independence
  r = await req('PATCH', `/store-products/${SPB}`, { cookie: mgrB.cookie, body: { sellingPrice: '25000' } });
  const pa = sql(`select selling_price from store_products where id='${SPA}'`), pb = sql(`select selling_price from store_products where id='${SPB}'`);
  record('SP-01', 'Store products', 'Manager B changes own price; store A unchanged', 'STORE_MANAGER', 'Business rule', 'PATCH B=25000', 'A=20000, B=25000', `${r.status} A=${pa} B=${pb}`, r.status === 200 && Number(pa) === 20000 && Number(pb) === 25000);
  for (const [id, body, label] of [['SP-02', { minStockLevel: '10', safetyStock: '10' }, 'min == safety'], ['SP-03', { minStockLevel: '-1' }, 'negative min'], ['SP-04', { safetyStock: '7.5' }, 'decimal safety'], ['SP-05', { sellingPrice: '-1' }, 'negative price'], ['SP-06', { sellingPrice: 'NaN' }, 'NaN price'], ['SP-07', { sellingPrice: 'Infinity' }, 'Infinity price'], ['SP-08', { sellingPrice: '1e309' }, 'overflow price']]) {
    const x = await req('PATCH', `/store-products/${SPA}`, { cookie: mgrA.cookie, body });
    record(id, 'Store products', `Threshold/price validation: ${label}`, 'STORE_MANAGER', 'Validation', 'PATCH /store-products/:id', '400', `${x.status} ${x.body.code ?? ''}`, x.status === 400);
  }
  r = await req('PATCH', `/store-products/${SPA}`, { cookie: mgrA.cookie, body: { minStockLevel: '0', safetyStock: '10' } });
  record('SP-09', 'Store products', 'min = 0 accepted', 'STORE_MANAGER', 'Business rule', 'min 0 safety 10', '200', `${r.status}`, r.status === 200);
  await req('PATCH', `/store-products/${SPA}`, { cookie: mgrA.cookie, body: { minStockLevel: '5', safetyStock: '10' } });
  // ---------------- Purchase & receive
  r = await req('POST', '/purchases', { cookie: mgrA.cookie, body: { locationId: A, orderedAt: new Date().toISOString(), note: 'QA', items: [{ productId: P, purchaseQuantity: '10', unitCost: '12000' }] } });
  const PO = r.body.id;
  record('PUR-01', 'Purchases', 'Create draft, total computed', 'STORE_MANAGER', 'Functional', 'POST /purchases 10 x 12000', '201 total 120000 DRAFT', `${r.status} ${r.body.status} total=${r.body.totalCost} code=${r.body.displayCode}`, r.status === 201 && Number(r.body.totalCost) === 120000 && r.body.status === 'DRAFT');
  r = await req('PATCH', `/purchases/${PO}`, { cookie: mgrA.cookie, body: { locationId: A, orderedAt: new Date().toISOString(), items: [{ productId: P, purchaseQuantity: '12', unitCost: '12000' }] } });
  record('PUR-02', 'Purchases', 'Edit draft quantity', 'STORE_MANAGER', 'Functional', 'PATCH qty 12', 'total 144000', `${r.status} total=${r.body.totalCost}`, r.status === 200 && Number(r.body.totalCost) === 144000);
  for (const [id, item, label] of [['PUR-03', { productId: P, purchaseQuantity: '0', unitCost: '1' }, 'zero qty'], ['PUR-04', { productId: P, purchaseQuantity: '-3', unitCost: '1' }, 'negative qty'], ['PUR-05', { productId: P, purchaseQuantity: '1.5', unitCost: '1' }, 'fraction for whole unit'], ['PUR-06', { productId: P, purchaseQuantity: '1', unitCost: '-5' }, 'negative cost'], ['PUR-07', { productId: P, purchaseQuantity: '1', unitCost: '1', expiryDate: '2027-01-01' }, 'retired expiry field']]) {
    const x = await req('POST', '/purchases', { cookie: mgrA.cookie, body: { locationId: A, orderedAt: new Date().toISOString(), items: [item] } });
    record(id, 'Purchases', `Reject ${label}`, 'STORE_MANAGER', 'Validation', 'POST /purchases', '400', `${x.status} ${x.body.code ?? ''}`, x.status === 400);
  }
  const before = await stock(A, P);
  const rec = await Promise.all([1, 2, 3].map(() => req('POST', `/purchases/${PO}/receive`, { cookie: mgrA.cookie, body: {} })));
  const afterRec = await stock(A, P);
  record('PUR-08', 'Purchases', 'Concurrent triple "receive" adds stock once', 'STORE_MANAGER', 'Concurrency/Idempotency', '3 parallel POST /receive', 'stock +12 exactly', `statuses=${rec.map((x) => x.status)} stock ${before.onHand}->${afterRec.onHand}`, afterRec.onHand - before.onHand === 12);
  r = await req('PATCH', `/purchases/${PO}`, { cookie: mgrA.cookie, body: { note: 'x' } });
  record('PUR-09', 'Purchases', 'Received purchase cannot be edited as draft', 'STORE_MANAGER', 'Business rule', 'PATCH received', '409/400', `${r.status}`, r.status === 409 || r.status === 400);
  r = await req('DELETE', `/purchases/${PO}`, { cookie: mgrA.cookie });
  record('PUR-10', 'Purchases', 'Received purchase cannot be deleted', 'STORE_MANAGER', 'Business rule', 'DELETE received', '409', `${r.status} ${r.body.code}`, r.status === 409);
  // ---------------- POS cash sale
  const dash0 = await dash(A);
  const cid = randomUUID();
  const saleBody = { clientRequestId: cid, items: [{ productId: P, quantity: '3' }], expectedTotal: '60000' };
  r = await req('POST', '/sales', { cookie: staffA.cookie, body: saleBody });
  const S1 = r.body.id;
  record('POS-01', 'POS', 'Cash sale creates invoice', 'STAFF', 'Functional', 'POST /sales 3 x 20000', '201 total 60000, CASH, short code', `${r.status} total=${r.body.totalAmount} method=${r.body.paymentMethod} code=${r.body.displayCode}`, r.status === 201 && Number(r.body.totalAmount) === 60000 && r.body.paymentMethod === 'CASH');
  const reps = await Promise.all([1, 2, 3].map(() => req('POST', '/sales', { cookie: staffA.cookie, body: saleBody })));
  const cnt = sql(`select count(*) from sales where client_request_id='${cid}'`);
  record('POS-02', 'POS', 'Repeated/parallel submit of same checkout → one invoice', 'STAFF', 'Idempotency', '3 parallel replays same clientRequestId', 'same sale id, 1 row', `statuses=${reps.map((x) => x.status)} ids_same=${reps.every((x) => x.body.id === S1)} rows=${cnt}`, cnt === '1' && reps.every((x) => x.status < 300 && x.body.id === S1));
  r = await req('POST', '/sales', { cookie: staffA.cookie, body: { ...saleBody, items: [{ productId: P, quantity: '1' }], expectedTotal: '20000' } });
  record('POS-03', 'POS', 'Same reference with different content', 'STAFF', 'Idempotency', 'reuse clientRequestId different cart', '409', `${r.status} ${r.body.code}`, r.status === 409);
  const afterSale = await stock(A, P);
  record('POS-04', 'POS', 'Stock decreases by sold quantity once', 'STAFF', 'Data integrity', 'compare inventory', '12 → 9', `${afterRec.onHand} → ${afterSale.onHand}`, afterRec.onHand - afterSale.onHand === 3);
  const dash1 = await dash(A);
  const dRev = Number(dash1.metrics.revenue) - Number(dash0.metrics.revenue), dCogs = Number(dash1.metrics.cogs) - Number(dash0.metrics.cogs);
  record('DASH-01', 'Dashboard', 'Revenue/COGS/invoices reflect the cash sale exactly once', 'ADMIN', 'Reconciliation', 'dashboard today store A before/after', '+60000 revenue, +36000 COGS, +1 invoice', `rev+${dRev} cogs+${dCogs} inv+${dash1.metrics.invoices - dash0.metrics.invoices}`, dRev === 60000 && dCogs === 36000 && dash1.metrics.invoices - dash0.metrics.invoices === 1);
  for (const [id, items, extra, label, codes] of [
    ['POS-05', [{ productId: P, quantity: '0' }], {}, 'quantity 0', [400]],
    ['POS-06', [{ productId: P, quantity: '-1' }], {}, 'negative quantity', [400]],
    ['POS-07', [{ productId: P, quantity: '1.5' }], {}, 'fraction for whole unit', [400]],
    ['POS-08', [{ productId: P, quantity: '1000' }], {}, 'more than available stock', [409, 400]],
    ['POS-09', [{ productId: P2, quantity: '1' }], {}, 'product with no stock', [409, 400]],
    ['POS-10', [{ productId: P, quantity: '1' }], { expectedTotal: '1' }, 'client total does not match server price', [409]],
    ['POS-11', [{ productId: P, quantity: '1' }], { discountAmount: '5000' }, 'manual discount by staff', [403]],
    ['POS-12', [{ productId: P, quantity: '1', unitPrice: '1' }], {}, 'client-supplied unit price (mass assignment)', [400]],
    ['POS-13', [{ productId: P, quantity: '1' }], { locationId: B }, 'sell at another store', [403]],
    ['POS-14', [{ productId: P, quantity: 'NaN' }], {}, 'NaN quantity', [400]],
    ['POS-15', [{ productId: P, quantity: 1e400 }], {}, 'Infinity quantity', [400]],
    ['POS-16', [], {}, 'empty cart', [400]],
    ['POS-17', [{ productId: P, quantity: '1' }, { productId: P, quantity: '1' }], {}, 'duplicate product lines', [400]]]) {
    const x = await req('POST', '/sales', { cookie: staffA.cookie, body: { clientRequestId: randomUUID(), items, ...extra } });
    record(id, 'POS', `Reject ${label}`, 'STAFF', 'Validation', 'POST /sales', codes.join('/'), `${x.status} ${x.body.code ?? ''} ${String(x.body.message ?? '').slice(0, 60)}`, codes.includes(x.status));
  }
  // concurrency: two staff each sell 5 when 9 left (A, same store)
  const cc = await Promise.all([staffA, staffA2].map((s) => req('POST', '/sales', { cookie: s.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '5' }] } })));
  const afterCc = await stock(A, P);
  record('POS-18', 'POS', 'Two cashiers sell the last units concurrently', 'STAFF', 'Concurrency', 'parallel 5+5 when stock 9', 'one 201, one rejected, stock never negative', `statuses=${cc.map((x) => x.status)} stock=${afterCc.onHand}`, cc.filter((x) => x.status === 201).length === 1 && afterCc.onHand === 4);
  // discontinued at store
  const mgrDisc = await req('PATCH', `/store-products/${SPA}`, { cookie: mgrA.cookie, body: { isActive: false, confirmDiscontinue: true } });
  record('SP-11', 'Store products', 'Manager cannot discontinue at store (ADMIN-only per accepted rule)', 'STORE_MANAGER', 'Authorization', 'PATCH isActive=false as manager', '403', `${mgrDisc.status}`, mgrDisc.status === 403);
  const disc = await req('PATCH', `/store-products/${SPA}`, { cookie: admin.cookie, body: { isActive: false, confirmDiscontinue: true } });
  r = await req('POST', '/sales', { cookie: staffA.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } });
  record('POS-19', 'POS', 'Sale of product discontinued at store', 'STAFF', 'Business rule', 'ADMIN discontinues store product (stock remains, confirmed) then sell', '400 PRODUCT_NOT_AVAILABLE_AT_STORE', `disc=${disc.status} sale=${r.status} ${r.body.code}`, disc.status === 200 && r.status === 400);
  const reAct = await req('PATCH', `/store-products/${SPA}`, { cookie: admin.cookie, body: { isActive: true } });
  record('SP-10', 'Store products', 'Discontinue and reactivate at store', 'ADMIN', 'Functional', 'isActive false→true', '200', `${reAct.status}`, reAct.status === 200);
  // ---------------- Threshold replenishment after sale (stock 4 <= min 5)
  await sleep(300);
  const recRow = sql(`select source, recommended_quantity, current_stock_snapshot, incoming_stock_snapshot, decision_status, id from replenishment_recommendations where location_id='${A}' and product_id='${P}' and decision_status='PENDING'`);
  const [src, qty, cur, inc, , RID] = recRow.split('\t');
  const stNow = (await stock(A, P)).onHand;
  record('REPL-01', 'Replenishment', 'Threshold recommendation after stock ≤ min', 'STAFF→MANAGER', 'Business rule', `stock ${stNow}, min 5, safety 10, incoming 0`, `PENDING STOCK_THRESHOLD qty ${10 - stNow}`, recRow.replace(/\t[0-9a-f-]{36}$/, ''), src === 'STOCK_THRESHOLD' && Number(qty) === 10 - stNow && Number(cur) === stNow && Number(inc) === 0);
  r = await req('GET', `/replenishment?locationId=${B}`, { cookie: mgrA.cookie });
  record('REPL-02', 'Replenishment', 'Manager cannot see other store recommendations', 'STORE_MANAGER', 'Store scope', 'GET /replenishment?locationId=B', '403', `${r.status}`, r.status === 403);
  const decs = await Promise.all([1, 2].map(() => req('POST', `/replenishment/${RID}/decision`, { cookie: mgrA.cookie, body: { decision: 'ACCEPTED', unitCost: '12000', expectedQuantity: qty } })));
  const drafts = sql(`select count(*), coalesce(sum(i.base_quantity),0) from purchase_orders po join purchase_order_items i on i.purchase_order_id=po.id where po.replenishment_recommendation_id='${RID}'`);
  record('REPL-03', 'Replenishment', 'Approving twice in parallel creates one purchase draft', 'STORE_MANAGER', 'Concurrency/Idempotency', '2 parallel ACCEPTED', `1 draft for ${qty} units`, `statuses=${decs.map((x) => x.status)} drafts(count,qty)=${drafts}`, drafts.split('\t')[0] === '1' && Number(drafts.split('\t')[1]) === Number(qty));
  // sell 1 more -> stock 3, incoming 6 committed → threshold max(0,10-3-6)=1
  await req('POST', '/sales', { cookie: staffA.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } });
  const rec2 = sql(`select recommended_quantity, incoming_stock_snapshot, current_stock_snapshot from replenishment_recommendations where location_id='${A}' and product_id='${P}' and decision_status='PENDING'`);
  const [q2, inc2, cur2] = (rec2 || '0\t0\t0').split('\t').map(Number);
  record('REPL-04', 'Replenishment', 'Incoming committed quantity is subtracted (no double ordering)', 'STORE_MANAGER', 'Business rule', `stock ${cur2}, incoming ${inc2}, safety 10`, 'pending qty = max(0, 10 − stock − incoming)', rec2 || '(no pending)', !!rec2 && q2 === Math.max(0, 10 - cur2 - inc2) && inc2 === Number(qty));
  const draftPO = sql(`select id from purchase_orders where replenishment_recommendation_id='${RID}'`);
  r = await req('POST', `/purchases/${draftPO}/receive`, { cookie: mgrA.cookie, body: {} });
  const afterRepl = await stock(A, P);
  const rec3 = sql(`select recommended_quantity from replenishment_recommendations where location_id='${A}' and product_id='${P}' and decision_status='PENDING'`);
  record('REPL-05', 'Replenishment', 'Receiving the recommended draft raises stock and clears the need', 'STORE_MANAGER', 'Workflow', 'receive draft 6', 'stock +approved qty, pending need 0/none', `receive=${r.status} stock ${cur2}→${afterRepl.onHand} pending=${rec3 || 'none'}`, r.status < 300 && afterRepl.onHand === cur2 + Number(qty) && (!rec3 || Number(rec3) === 0));
  // ---------------- ZaloPay POS (mocked gateway)
  zp({});
  const dz0 = await dash(A);
  const zcid = randomUUID();
  r = await req('POST', '/payments/zalopay', { cookie: staffA2.cookie, body: { clientRequestId: zcid, items: [{ productId: P, quantity: '2' }], expectedTotal: '40000' } });
  const pay = r.body;
  const heldNow = await stock(A, P);
  record('ZP-01', 'ZaloPay POS', 'Create Sandbox QR; amount = cart total; stock held not removed', 'STAFF', 'Functional (mock gateway)', 'POST /payments/zalopay 2 x 20000', 'PENDING, amount 40000, QR url, held 2', `${r.status} ${pay.status} amount=${pay.amount} qr=${!!pay.qr} onHand=${heldNow.onHand} held=${heldNow.held}`, r.status === 201 && pay.status === 'PENDING' && pay.amount === 40000 && !!pay.qr && heldNow.onHand === 9 && heldNow.held === 2);
  r = await req('POST', '/sales', { cookie: staffA2.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } });
  record('ZP-02', 'ZaloPay POS', 'Register locked while a wallet payment is open', 'STAFF', 'Business rule', 'cash sale during open QR', '409 OPEN_PAYMENT', `${r.status} ${r.body.code}`, r.status === 409);
  r = await req('POST', '/sales', { cookie: staffA.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '8' }] } });
  record('ZP-03', 'ZaloPay POS', 'Held units cannot be sold by another cashier', 'STAFF', 'Data integrity', 'sell 8 while 9 on hand, 2 held', 'rejected', `${r.status} ${r.body.code ?? ''}`, r.status >= 400);
  const regResume = await req('GET', '/payments/zalopay/register', { cookie: staffA2.cookie });
  record('ZP-04', 'ZaloPay POS', 'Refresh restores open payment and cart', 'STAFF', 'Recovery', 'GET /payments/zalopay/register', 'active payment + items', `${regResume.status} active=${regResume.body.active?.id === pay.id} items=${JSON.stringify(regResume.body.items)}`, regResume.body.active?.id === pay.id && regResume.body.items?.[0]?.quantity === '2');
  await sleep(7000);
  const stillPending = sql(`select status, sale_id is null from payments where id='${pay.id}'`);
  const dzPend = await dash(A);
  record('ZP-05', 'ZaloPay POS', 'Unpaid (pending) wallet order adds no revenue and no invoice', 'STAFF', 'Business rule', 'gateway reports pending', 'PENDING, no sale, revenue unchanged', `${stillPending} rev+${Number(dzPend.metrics.revenue) - Number(dz0.metrics.revenue)}`, stillPending === 'PENDING\tt' && Number(dzPend.metrics.revenue) === Number(dz0.metrics.revenue));
  // now the gateway reports paid
  const ref = pay.reference;
  zp({ [ref]: 'paid' });
  let st = '';
  for (let i = 0; i < 20; i++) { await sleep(1000); st = sql(`select status from payments where id='${pay.id}'`); if (st === 'PAID') break; }
  const saleZ = sql(`select s.id, s.total_amount, s.payment_method, s.is_sandbox from sales s join payments p on p.sale_id=s.id where p.id='${pay.id}'`);
  const afterZ = await stock(A, P);
  record('ZP-06', 'ZaloPay POS', 'Verified payment creates exactly one invoice and captures the held stock', 'STAFF', 'Workflow (mock gateway)', 'gateway query → paid', 'PAID, 1 ZALOPAY sale 40000, onHand 7, held 0', `${st} sale=${saleZ.split('\t').slice(1).join(',')} onHand=${afterZ.onHand} held=${afterZ.held}`, st === 'PAID' && /40000\.00\tZALOPAY\tt/.test(saleZ) && afterZ.onHand === 7 && afterZ.held === 0);
  await sleep(6000);
  const nSales = sql(`select count(*) from sales s join payments p on p.sale_id=s.id where p.id='${pay.id}'`) + '/' + sql(`select count(*) from sales where client_request_id='${zcid}' or id in (select sale_id from payments where id='${pay.id}')`);
  const dz1 = await dash(A);
  record('ZP-07', 'ZaloPay POS', 'Further reconciliation ticks do not record revenue twice', 'STAFF', 'Idempotency', 'wait for more ticks', 'revenue +40000 once', `rev+${Number(dz1.metrics.revenue) - Number(dz0.metrics.revenue)} sales=${nSales}`, Number(dz1.metrics.revenue) - Number(dz0.metrics.revenue) === 40000);
  const zm = await dash(A, admin.cookie, '&paymentMethod=ZALOPAY'), cm = await dash(A, admin.cookie, '&paymentMethod=CASH');
  record('DASH-02', 'Dashboard', 'Payment-method filter splits revenue; operating profit hidden with method filter', 'ADMIN', 'Reconciliation', 'dashboard paymentMethod=ZALOPAY/CASH', 'CASH+ZALOPAY = total; opProfit null', `cash=${cm.metrics.revenue} zalo=${zm.metrics.revenue} total=${dz1.metrics.revenue} opProfit=${zm.metrics.estimatedOperatingProfit}`, Number(cm.metrics.revenue) + Number(zm.metrics.revenue) === Number(dz1.metrics.revenue) && zm.metrics.estimatedOperatingProfit === null);
  r = await req('POST', '/payments/zalopay', { cookie: staffA2.cookie, body: { clientRequestId: zcid, items: [{ productId: P, quantity: '2' }], expectedTotal: '40000' } });
  record('ZP-08', 'ZaloPay POS', 'Re-sending a completed wallet checkout returns the same payment (no 2nd charge)', 'STAFF', 'Idempotency', 'replay POST same clientRequestId', 'same id, PAID', `${r.status} same=${r.body.id === pay.id} ${r.body.status}`, r.body.id === pay.id && r.body.status === 'PAID');
  // amount mismatch → review
  const p2 = (await req('POST', '/payments/zalopay', { cookie: staffA2.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } })).body;
  zp({ [p2.reference]: 'mismatch' });
  for (let i = 0; i < 15; i++) { await sleep(1000); st = sql(`select status from payments where id='${p2.id}'`); if (st !== 'PENDING') break; }
  const held2 = await stock(A, P);
  record('ZP-09', 'ZaloPay POS', 'Provider amount mismatch → REVIEW_REQUIRED, no invoice, stock kept on hold', 'STAFF', 'Security/Payment', 'gateway returns amount+1000', 'REVIEW_REQUIRED, no sale', `${st} sale=${sql(`select sale_id from payments where id='${p2.id}'`) || 'none'} held=${held2.held}`, st === 'REVIEW_REQUIRED' && !sql(`select sale_id from payments where id='${p2.id}'`));
  r = await req('POST', '/payments/zalopay', { cookie: staffA2.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } });
  record('ZP-10', 'ZaloPay POS', 'Register stays locked while a payment is under review', 'STAFF', 'Business rule', 'new payment while REVIEW_REQUIRED', '409', `${r.status} ${r.body.code ?? ''}`, r.status === 409);
  // cancel flow by another cashier (staffA)
  const p3 = (await req('POST', '/payments/zalopay', { cookie: staffA.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } })).body;
  r = await req('POST', `/payments/zalopay/${p3.id}/cancel`, { cookie: staffA.cookie, body: {} });
  for (let i = 0; i < 15; i++) { st = sql(`select status from payments where id='${p3.id}'`); if (st === 'CANCELLED') break; await sleep(1000); }
  record('ZP-11', 'ZaloPay POS', 'Cancel releases the hold, no invoice', 'STAFF', 'Workflow', 'POST /cancel', 'CANCELLED, reservations 0', `${st} reservations=${sql(`select count(*) from payment_reservations where payment_id='${p3.id}'`)}`, st === 'CANCELLED' && sql(`select count(*) from payment_reservations where payment_id='${p3.id}'`) === '0');
  r = await req('GET', `/payments/zalopay/${p3.id}`, { cookie: staffA2.cookie });
  record('ZP-12', 'ZaloPay POS', 'Another cashier cannot read/cancel my payment', 'STAFF', 'IDOR', 'GET /payments/zalopay/:id of other staff', '404', `${r.status}`, r.status === 404);
  // expiry: create, then age the row past 5 minutes (test DB only)
  const p4 = (await req('POST', '/payments/zalopay', { cookie: staffA.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } })).body;
  sql(`update payments set created_at = created_at - interval '6 minutes', next_check = now() where id='${p4.id}'`);
  for (let i = 0; i < 15; i++) { await sleep(1000); st = sql(`select status from payments where id='${p4.id}'`); if (st === 'EXPIRED') break; }
  record('ZP-13', 'ZaloPay POS', 'Expired unpaid QR → EXPIRED, hold released, no revenue', 'STAFF', 'Workflow', 'age payment > 5 min (test DB)', 'EXPIRED, reservations 0', `${st} reservations=${sql(`select count(*) from payment_reservations where payment_id='${p4.id}'`)}`, st === 'EXPIRED' && sql(`select count(*) from payment_reservations where payment_id='${p4.id}'`) === '0');
  // paid right at expiry: gateway says paid although window passed -> must settle (money received)
  const p5 = (await req('POST', '/payments/zalopay', { cookie: staffA.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } })).body;
  zp({ [p5.reference]: 'paid' });
  sql(`update payments set created_at = created_at - interval '6 minutes', next_check = now() where id='${p5.id}'`);
  for (let i = 0; i < 15; i++) { await sleep(1000); st = sql(`select status from payments where id='${p5.id}'`); if (st === 'PAID' || st === 'EXPIRED') break; }
  record('ZP-14', 'ZaloPay POS', 'Payment confirmed by gateway near/after expiry is honoured (no lost money)', 'STAFF', 'Edge case', 'gateway paid + window passed', 'PAID with invoice', `${st} sale=${!!sql(`select sale_id from payments where id='${p5.id}'`)}`, st === 'PAID' && !!sql(`select sale_id from payments where id='${p5.id}'`));
  // network error on query → stays pending, nothing released
  const p6 = (await req('POST', '/payments/zalopay', { cookie: staffA.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: P, quantity: '1' }] } })).body;
  zp({ [p6.reference]: 'error' });
  await sleep(8000);
  st = sql(`select status from payments where id='${p6.id}'`);
  record('ZP-15', 'ZaloPay POS', 'Gateway network error keeps payment open and stock held (no false success/failure)', 'STAFF', 'Recovery', 'query throws', 'still PENDING with hold', `${st} reservations=${sql(`select count(*) from payment_reservations where payment_id='${p6.id}'`)}`, st === 'PENDING' && sql(`select count(*) from payment_reservations where payment_id='${p6.id}'`) !== '0');
  await req('POST', `/payments/zalopay/${p6.id}/cancel`, { cookie: staffA.cookie, body: {} });
  zp({});
  for (let i = 0; i < 15; i++) { await sleep(1000); st = sql(`select status from payments where id='${p6.id}'`); if (st === 'CANCELLED') break; }
  r = await req('GET', `/payments/zalopay/history?locationId=${A}&status=REVIEW_REQUIRED`, { cookie: mgrA.cookie });
  record('ZP-16', 'ZaloPay POS', 'Ledger filter finds non-successful payments server-side', 'STORE_MANAGER', 'Functional', 'history status=REVIEW_REQUIRED', 'contains review row', `${r.status} n=${r.body.items?.length}`, r.status === 200 && r.body.items.some((x) => x.id === p2.id));
  r = await req('GET', `/payments/zalopay/history?locationId=${A}&search=${p2.reference}`, { cookie: mgrA.cookie });
  record('ZP-17', 'ZaloPay POS', 'Ledger search by reference', 'STORE_MANAGER', 'Functional', 'history search=reference', '1 row', `${r.status} n=${r.body.items?.length}`, r.status === 200 && r.body.items.length === 1);
  fs.writeFileSync('/root/qa/ctx.json', JSON.stringify({ P, P2, SPA, SPB, unitId, PO, S1, payId: pay.id, reviewId: p2.id }));
  save();
})().catch((e) => { console.error(e); save(); process.exit(1); });
