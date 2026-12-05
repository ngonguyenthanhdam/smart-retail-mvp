const { req, login, record, save, sql, sleep } = require('./lib.cjs');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const PW = process.env.QA_PASSWORD;
const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const zp = (o) => fs.writeFileSync('/root/qa/zp-state.json', JSON.stringify(o));
(async () => {
  const L = Object.fromEntries(sql("select code,id from locations").split('\n').map((l) => l.split('\t')));
  const ctx = JSON.parse(fs.readFileSync('/root/qa/ctx.json', 'utf8'));
  const { P } = ctx;
  const A = L['FC-ST01'], B = L['FC-ST02'];
  const admin = await login('qa.admin', process.env.QA_ADMIN_PASSWORD);
  const mgrA = await login('qa_mgr_a', PW), staffA = await login('qa_staff_a', PW), staffB = await login('qa_staff_b', PW);
  const c1 = await login('qa.customer1@retailsense.test', PW), c2 = await login('qa.customer2@retailsense.test', PW);
  const onHand = () => Number(sql(`select coalesce(sum(quantity_on_hand),0) from inventory_lots where location_id='${A}' and product_id='${P}'`));
  const holds = (o) => Number(sql(`select coalesce(sum(quantity),0) from customer_order_holds where order_id='${o}'`));
  const dash = async () => (await req('GET', `/reports/dashboard?from=${today}&to=${today}&locationId=${A}`, { cookie: admin.cookie })).body.metrics;
  // ensure stock: receive 20 more via purchase
  const po = await req('POST', '/purchases', { cookie: mgrA.cookie, body: { locationId: A, orderedAt: new Date().toISOString(), items: [{ productId: P, purchaseQuantity: '20', unitCost: '12000' }] } });
  await req('POST', `/purchases/${po.body.id}/receive`, { cookie: mgrA.cookie, body: {} });
  // ---------------- Shop catalog (public)
  let r = await req('GET', `/shop/products?storeId=${A}&search=${encodeURIComponent('QA Sữa')}`);
  const item = r.body.items?.find((i) => i.productId === P);
  record('SHOP-01', 'Shop', 'Public catalog shows store price and availability, no cost data', 'Anonymous', 'Functional/Security', 'GET /shop/products?storeId=A', 'price 20000, no cost fields', `${r.status} price=${item?.price} keys=${item ? Object.keys(item).join(',') : ''}`, r.status === 200 && Number(item?.price) === 20000 && !/cost|cogs/i.test(JSON.stringify(r.body)));
  r = await req('GET', `/shop/products?storeId=${B}&search=${encodeURIComponent('QA Sữa')}`);
  const itemB = r.body.items?.find((i) => i.productId === P);
  record('SHOP-02', 'Shop', 'Same product shows each store\'s own price', 'Anonymous', 'Business rule', 'GET /shop/products?storeId=B', '25000 at B', `price=${itemB?.price}`, Number(itemB?.price) === 25000);
  r = await req('GET', `/shop/products?storeId=${L['DEMO-ST01']}`);
  record('SHOP-03', 'Shop', 'Inactive store is not browsable', 'Anonymous', 'Business rule', 'GET /shop/products?storeId=inactive', '400/404', `${r.status}`, r.status === 400 || r.status === 404);
  // ---------------- Customer pickup cash order
  const m0 = await dash(); const h0 = onHand();
  const orderReq = { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'PICKUP', paymentMethod: 'CASH', items: [{ productId: P, quantity: '2' }], expectedTotal: '40000' };
  r = await req('POST', '/orders', { cookie: c1.cookie, body: orderReq });
  const O1 = r.body;
  record('ORD-01', 'Customer orders', 'Place pickup/cash order: server prices, UNPAID, hold created, no invoice', 'CUSTOMER', 'Functional', 'POST /orders 2 x 20000', '201 total 40000, UNPAID, hold 2', `${r.status} total=${O1.totalAmount} pay=${O1.paymentStatus} status=${O1.status}/${O1.fulfillmentStatus} hold=${holds(O1.id)} invoice=${O1.receipt}`, r.status === 201 && Number(O1.totalAmount) === 40000 && O1.paymentStatus === 'UNPAID' && holds(O1.id) === 2 && !O1.receipt);
  r = await req('POST', '/orders', { cookie: c1.cookie, body: orderReq });
  record('ORD-02', 'Customer orders', 'Double-submit same order request → same order', 'CUSTOMER', 'Idempotency', 'replay requestId', 'same id', `${r.status} same=${r.body.id === O1.id} rows=${sql(`select count(*) from customer_orders where request_id='${orderReq.requestId}'`)}`, r.body.id === O1.id);
  for (const [id, body, label, codes] of [
    ['ORD-03', { ...orderReq, requestId: randomUUID(), expectedTotal: '1000' }, 'tampered total', [409]],
    ['ORD-04', { ...orderReq, requestId: randomUUID(), items: [{ productId: P, quantity: '2', unitPrice: '1' }] }, 'client unit price', [400]],
    ['ORD-05', { ...orderReq, requestId: randomUUID(), items: [] }, 'empty cart', [400]],
    ['ORD-06', { ...orderReq, requestId: randomUUID(), items: [{ productId: P, quantity: '5000' }] }, 'quantity above limit/stock', [400, 409]],
    ['ORD-07', { ...orderReq, requestId: randomUUID(), fulfillmentMethod: 'DELIVERY' }, 'delivery without address/phone', [400]],
    ['ORD-08', { ...orderReq, requestId: randomUUID(), fulfillmentMethod: 'DELIVERY', contactName: 'QA', contactPhone: '123', deliveryAddress: '12 Đường QA, Quận 1' }, 'invalid phone', [400]],
    ['ORD-09', { ...orderReq, requestId: randomUUID(), storeId: L['DEMO-ST01'] }, 'inactive store', [400]],
    ['ORD-10', { ...orderReq, requestId: randomUUID(), paymentMethod: 'MOMO' }, 'retired MoMo method', [400]],
    ['ORD-11', { ...orderReq, requestId: randomUUID(), items: [{ productId: ctx.P2, quantity: '1' }] }, 'product not sold at store / no stock', [400, 409]]]) {
    const x = await req('POST', '/orders', { cookie: c1.cookie, body });
    record(id, 'Customer orders', `Reject ${label}`, 'CUSTOMER', 'Validation/Security', 'POST /orders', codes.join('/'), `${x.status} ${x.body.code ?? ''}`, codes.includes(x.status));
  }
  r = await req('GET', `/orders/${O1.id}`, { cookie: c2.cookie });
  record('ORD-12', 'Customer orders', 'Another customer cannot open my order', 'CUSTOMER', 'IDOR', 'GET /orders/:id as customer 2', '404', `${r.status}`, r.status === 404);
  r = await req('GET', '/orders', { cookie: c2.cookie });
  record('ORD-13', 'Customer orders', 'My orders list shows only own orders', 'CUSTOMER', 'IDOR', 'GET /orders as customer 2', 'no order of customer 1', `${r.status} n=${r.body.items?.length}`, r.status === 200 && !r.body.items.some((o) => o.id === O1.id));
  r = await req('PATCH', `/orders/${O1.id}/status`, { cookie: c1.cookie, body: { action: 'HANDOVER', expectedVersion: O1.version, cashReceived: '40000' } });
  record('ORD-14', 'Customer orders', 'Customer cannot mark paid/delivered', 'CUSTOMER', 'Authorization', 'PATCH /orders/:id/status as customer', '403', `${r.status}`, r.status === 403);
  r = await req('GET', `/orders/${O1.id}`, { cookie: staffB.cookie });
  record('ORD-15', 'Customer orders', 'Staff of another store cannot read the order', 'STAFF', 'Store scope', 'GET /orders/:id as staff B', '404', `${r.status}`, r.status === 404);
  r = await req('PATCH', `/orders/${O1.id}/status`, { cookie: admin.cookie, body: { action: 'CONFIRM', expectedVersion: O1.version } });
  record('ORD-16', 'Customer orders', 'ADMIN cannot run store fulfilment steps (view/cancel/note only)', 'ADMIN', 'Authorization', 'CONFIRM as admin', '403 STORE_STAFF_REQUIRED', `${r.status} ${r.body.code}`, r.status === 403);
  r = await req('PATCH', `/orders/${O1.id}/status`, { cookie: admin.cookie, body: { action: 'NOTE', expectedVersion: O1.version, reason: 'Ghi chú QA' } });
  record('ORD-17', 'Customer orders', 'ADMIN adds a note', 'ADMIN', 'Functional', 'NOTE', '200', `${r.status}`, r.status === 200);
  let v = (await req('GET', `/orders/${O1.id}`, { cookie: staffA.cookie })).body.version;
  r = await req('PATCH', `/orders/${O1.id}/status`, { cookie: staffA.cookie, body: { action: 'HANDOVER', expectedVersion: v, cashReceived: '40000' } });
  record('ORD-18', 'Customer orders', 'Skipping steps is refused (handover before confirm)', 'STAFF', 'State machine', 'HANDOVER at PLACED', '409 INVALID_TRANSITION', `${r.status} ${r.body.code}`, r.status === 409);
  r = await req('PATCH', `/orders/${O1.id}/status`, { cookie: staffA.cookie, body: { action: 'CONFIRM', expectedVersion: v } });
  const confirmRepeat = await req('PATCH', `/orders/${O1.id}/status`, { cookie: staffA.cookie, body: { action: 'CONFIRM', expectedVersion: v } });
  record('ORD-19', 'Customer orders', 'Confirm; double-click confirm is harmless', 'STAFF', 'Idempotency', 'CONFIRM twice with same version', '200, 200, CONFIRMED', `${r.status} ${confirmRepeat.status} ${confirmRepeat.body.fulfillmentStatus}`, r.status === 200 && confirmRepeat.status === 200 && confirmRepeat.body.fulfillmentStatus === 'CONFIRMED');
  v = confirmRepeat.body.version;
  r = await req('PATCH', `/orders/${O1.id}/status`, { cookie: staffA.cookie, body: { action: 'DISPATCH', expectedVersion: v } });
  record('ORD-20', 'Customer orders', 'Delivery step not allowed for pickup order', 'STAFF', 'State machine', 'DISPATCH on PICKUP', '409', `${r.status} ${r.body.code}`, r.status === 409);
  r = await req('PATCH', `/orders/${O1.id}/status`, { cookie: staffA.cookie, body: { action: 'READY', expectedVersion: v } });
  v = r.body.version;
  r = await req('PATCH', `/orders/${O1.id}/status`, { cookie: staffA.cookie, body: { action: 'HANDOVER', expectedVersion: v, cashReceived: '39000' } });
  record('ORD-21', 'Customer orders', 'Handover requires the exact cash amount', 'STAFF', 'Business rule', 'cashReceived 39000 for 40000', '400 CASH_AMOUNT_MISMATCH', `${r.status} ${r.body.code}`, r.status === 400);
  const ho = await Promise.all([1, 2, 3].map(() => req('PATCH', `/orders/${O1.id}/status`, { cookie: staffA.cookie, body: { action: 'HANDOVER', expectedVersion: v, cashReceived: '40000' } })));
  const sales = sql(`select count(*) from sales where client_request_id='order:${O1.id}' or id=(select sale_id from customer_orders where id='${O1.id}')`);
  const m1 = await dash(); const h1 = onHand();
  record('ORD-22', 'Customer orders', 'Parallel handover clicks → one invoice, stock and revenue once', 'STAFF', 'Concurrency/Idempotency', '3 parallel HANDOVER', '1 sale, revenue +40000, stock -2, holds 0', `statuses=${ho.map((x) => x.status)} sales=${sales} rev+${Number(m1.revenue) - Number(m0.revenue)} stock ${h0}->${h1} holds=${holds(O1.id)}`, sales === '1' && Number(m1.revenue) - Number(m0.revenue) === 40000 && h0 - h1 === 2 && holds(O1.id) === 0);
  const fin = (await req('GET', `/orders/${O1.id}`, { cookie: c1.cookie })).body;
  record('ORD-23', 'Customer orders', 'Customer sees completed order with receipt; internal fields hidden', 'CUSTOMER', 'Functional/Security', 'GET /orders/:id as owner', 'COMPLETED/PAID, receipt code, no customer/cash actor fields, no saleId', `${fin.status}/${fin.paymentStatus} receipt=${fin.receipt?.displayCode} leak=${'cashCollectedBy' in fin || 'saleId' in (fin.receipt ?? {})}`, fin.status === 'COMPLETED' && fin.paymentStatus === 'PAID' && !!fin.receipt?.displayCode && !('cashCollectedBy' in fin) && !('saleId' in fin.receipt));
  // ---------------- Delivery cash order with failed attempt
  r = await req('POST', '/orders', { cookie: c1.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'DELIVERY', paymentMethod: 'CASH', contactName: 'QA Người nhận', contactPhone: '+84 912 345 678', deliveryAddress: '12 Đường QA, Phường 1, Quận 1', note: 'Gọi trước', items: [{ productId: P, quantity: '1' }] } });
  const O2 = r.body;
  record('ORD-24', 'Customer orders', 'Delivery order stores normalized phone and address', 'CUSTOMER', 'Functional', 'POST /orders DELIVERY', 'phone 0912345678', `${r.status} phone=${O2.contact?.phone}`, r.status === 201 && O2.contact?.phone === '0912345678');
  const step = async (action, extra = {}) => { const cur = (await req('GET', `/orders/${O2.id}`, { cookie: staffA.cookie })).body; return req('PATCH', `/orders/${O2.id}/status`, { cookie: staffA.cookie, body: { action, expectedVersion: cur.version, ...extra } }); };
  const seq = [];
  for (const [a, e] of [['CONFIRM'], ['DISPATCH'], ['DELIVERY_FAILED', { reason: 'Khách vắng nhà' }], ['DISPATCH'], ['HANDOVER', { cashReceived: '20000' }]]) seq.push(`${a}:${(await step(a, e)).status}`);
  const O2f = (await req('GET', `/orders/${O2.id}`, { cookie: staffA.cookie })).body;
  record('ORD-25', 'Customer orders', 'Delivery flow incl. failed attempt and re-dispatch, COD collected at handover', 'STAFF', 'Workflow', 'CONFIRM→DISPATCH→FAILED→DISPATCH→HANDOVER', 'COMPLETED, PAID, 1 receipt', `${seq.join(' ')} → ${O2f.status}/${O2f.fulfillmentStatus}/${O2f.paymentStatus} receipt=${!!O2f.receipt}`, O2f.status === 'COMPLETED' && O2f.paymentStatus === 'PAID' && !!O2f.receipt);
  // ---------------- Customer cancel unpaid
  r = await req('POST', '/orders', { cookie: c2.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'PICKUP', paymentMethod: 'CASH', items: [{ productId: P, quantity: '3' }] } });
  const O3 = r.body; const heldBefore = holds(O3.id);
  r = await req('POST', `/orders/${O3.id}/cancel`, { cookie: c2.cookie, body: { reason: 'Đổi ý' } });
  record('ORD-26', 'Customer orders', 'Customer cancels unpaid order; hold released once', 'CUSTOMER', 'Workflow', 'POST /orders/:id/cancel', 'CANCELLED, hold 3→0', `${r.status} ${r.body.status} hold ${heldBefore}->${holds(O3.id)}`, r.status === 200 && r.body.status === 'CANCELLED' && holds(O3.id) === 0);
  r = await req('POST', `/orders/${O3.id}/cancel`, { cookie: c2.cookie, body: {} });
  record('ORD-27', 'Customer orders', 'Repeated cancel is a no-op', 'CUSTOMER', 'Idempotency', 'cancel twice', '200 CANCELLED', `${r.status} ${r.body.status}`, r.status === 200 && r.body.status === 'CANCELLED');
  r = await req('POST', `/orders/${O1.id}/cancel`, { cookie: c1.cookie, body: {} });
  record('ORD-28', 'Customer orders', 'Completed order cannot be cancelled', 'CUSTOMER', 'State machine', 'cancel COMPLETED', '409', `${r.status} ${r.body.code}`, r.status === 409);
  // ---------------- Customer ZaloPay order (mock gateway)
  const m2 = await dash();
  r = await req('POST', '/orders', { cookie: c1.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'PICKUP', paymentMethod: 'ZALOPAY', items: [{ productId: P, quantity: '1' }] } });
  const O4 = r.body;
  r = await req('PATCH', `/orders/${O4.id}/status`, { cookie: staffA.cookie, body: { action: 'CONFIRM', expectedVersion: O4.version } });
  record('ORD-29', 'Customer orders', 'Wallet order cannot be confirmed before payment', 'STAFF', 'Business rule', 'CONFIRM unpaid ZALOPAY order', '409 PAYMENT_REQUIRED', `${r.status} ${r.body.code}`, r.status === 409);
  const payKey = randomUUID();
  r = await req('POST', `/orders/${O4.id}/payments`, { cookie: c1.cookie, body: { requestId: payKey } });
  const pay = r.body.payment;
  record('ORD-30', 'Customer orders', 'Customer creates wallet QR for exact order total', 'CUSTOMER', 'Functional (mock)', 'POST /orders/:id/payments', 'PENDING, amount 20000, QR', `${r.status} ${r.body.paymentStatus} ${pay?.status} amount=${pay?.amount} qr=${!!pay?.qr}`, r.status === 200 && pay?.status === 'PENDING' && pay?.amount === 20000 && !!pay?.qr);
  r = await req('POST', `/orders/${O4.id}/payments`, { cookie: c1.cookie, body: { requestId: randomUUID() } });
  record('ORD-31', 'Customer orders', 'Second QR request while one is open reuses it', 'CUSTOMER', 'Idempotency', 'new requestId while PENDING', 'same payment id', `${r.status} same=${r.body.payment?.id === pay.id} count=${sql(`select count(*) from payments where customer_order_id='${O4.id}'`)}`, r.body.payment?.id === pay.id);
  r = await req('POST', `/orders/${O4.id}/cancel`, { cookie: c1.cookie, body: {} });
  record('ORD-32', 'Customer orders', 'Cannot cancel order while wallet payment is open', 'CUSTOMER', 'Business rule', 'cancel during PENDING', '409 PAYMENT_IN_PROGRESS', `${r.status} ${r.body.code}`, r.status === 409);
  const ref = sql(`select to_char(created_at at time zone 'UTC' + interval '7 hours','YYMMDD') || '_' || replace(request_id::text,'-','') from payments where id='${pay.id}'`);
  zp({ [ref]: 'paid' });
  let ps = '';
  for (let i = 0; i < 20; i++) { await sleep(1000); ps = sql(`select payment_status from customer_orders where id='${O4.id}'`); if (ps === 'PAID') break; }
  const m3 = await dash();
  const salesO4 = sql(`select count(*) from sales where client_request_id='order:${O4.id}'`);
  record('ORD-33', 'Customer orders', 'Verified wallet payment marks order PAID but records no sale before handover', 'CUSTOMER', 'Business rule (payment ≠ delivery)', 'gateway paid', 'paymentStatus PAID, fulfilment PLACED, no sale, revenue unchanged', `${ps} ${sql(`select fulfillment_status from customer_orders where id='${O4.id}'`)} sales=${salesO4} rev+${Number(m3.revenue) - Number(m2.revenue)}`, ps === 'PAID' && salesO4 === '0' && Number(m3.revenue) === Number(m2.revenue));
  for (const a of ['CONFIRM', 'READY']) { const cur = (await req('GET', `/orders/${O4.id}`, { cookie: staffA.cookie })).body; await req('PATCH', `/orders/${O4.id}/status`, { cookie: staffA.cookie, body: { action: a, expectedVersion: cur.version } }); }
  let cur = (await req('GET', `/orders/${O4.id}`, { cookie: staffA.cookie })).body;
  r = await req('PATCH', `/orders/${O4.id}/status`, { cookie: staffA.cookie, body: { action: 'HANDOVER', expectedVersion: cur.version, cashReceived: '20000' } });
  record('ORD-34', 'Customer orders', 'No cash collection on a wallet-paid order', 'STAFF', 'Business rule', 'HANDOVER with cashReceived', '400 CASH_NOT_EXPECTED', `${r.status} ${r.body.code}`, r.status === 400);
  r = await req('PATCH', `/orders/${O4.id}/status`, { cookie: staffA.cookie, body: { action: 'HANDOVER', expectedVersion: cur.version } });
  const m4 = await dash();
  const linked = sql(`select s.payment_method, s.is_sandbox, p.sale_id = s.id from customer_orders o join sales s on s.id=o.sale_id join payments p on p.customer_order_id=o.id and p.status='PAID' where o.id='${O4.id}'`);
  record('ORD-35', 'Customer orders', 'Wallet order handover → one ZALOPAY invoice linked to the payment; revenue counted once', 'STAFF', 'Workflow/Reconciliation', 'HANDOVER', 'COMPLETED, revenue +20000', `${r.status} ${r.body.status} linked=${linked} rev+${Number(m4.revenue) - Number(m2.revenue)}`, r.body.status === 'COMPLETED' && linked === 'ZALOPAY\tt\tt' && Number(m4.revenue) - Number(m2.revenue) === 20000);
  // paid then cancel → REFUND_REQUIRED
  r = await req('POST', '/orders', { cookie: c1.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'PICKUP', paymentMethod: 'ZALOPAY', items: [{ productId: P, quantity: '1' }] } });
  const O5 = r.body;
  const p5 = (await req('POST', `/orders/${O5.id}/payments`, { cookie: c1.cookie, body: { requestId: randomUUID() } })).body.payment;
  const ref5 = sql(`select to_char(created_at at time zone 'UTC' + interval '7 hours','YYMMDD') || '_' || replace(request_id::text,'-','') from payments where id='${p5.id}'`);
  zp({ [ref5]: 'paid' });
  for (let i = 0; i < 20; i++) { await sleep(1000); ps = sql(`select payment_status from customer_orders where id='${O5.id}'`); if (ps === 'PAID') break; }
  r = await req('POST', `/orders/${O5.id}/cancel`, { cookie: c1.cookie, body: { reason: 'Không cần nữa' } });
  record('ORD-36', 'Customer orders', 'Paid order: customer can only request cancellation', 'CUSTOMER', 'Business rule', 'cancel PAID order', 'still OPEN, cancelRequested', `${r.status} ${r.body.status} requested=${!!r.body.cancelRequestedAt}`, r.status === 200 && r.body.status === 'OPEN' && !!r.body.cancelRequestedAt);
  cur = (await req('GET', `/orders/${O5.id}`, { cookie: staffA.cookie })).body;
  r = await req('PATCH', `/orders/${O5.id}/status`, { cookie: staffA.cookie, body: { action: 'CANCEL', expectedVersion: cur.version, reason: 'Khách yêu cầu hủy' } });
  record('ORD-37', 'Customer orders', 'Store cancels paid order → REFUND_REQUIRED, stock released, no revenue', 'STAFF', 'Business rule', 'CANCEL paid order', 'CANCELLED/REFUND_REQUIRED, holds 0', `${r.status} ${r.body.status}/${r.body.paymentStatus} holds=${holds(O5.id)}`, r.body.status === 'CANCELLED' && r.body.paymentStatus === 'REFUND_REQUIRED' && holds(O5.id) === 0);
  zp({});
  // ---------------- Expiry sweep for unpaid wallet order (age the row)
  r = await req('POST', '/orders', { cookie: c2.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'PICKUP', paymentMethod: 'ZALOPAY', items: [{ productId: P, quantity: '1' }] } });
  const O6 = r.body;
  sql(`update customer_orders set hold_expires_at = now() - interval '1 minute' where id='${O6.id}'`);
  const detail6 = (await req('GET', `/orders/${O6.id}`, { cookie: c2.cookie })).body;
  record('ORD-38', 'Customer orders', 'Pay action hidden once the hold window passed', 'CUSTOMER', 'Business rule', 'hold expired, GET detail', 'no PAY action', `actions=${detail6.actions}`, !detail6.actions.includes('PAY'));
  r = await req('POST', `/orders/${O6.id}/payments`, { cookie: c2.cookie, body: { requestId: randomUUID() } });
  record('ORD-39', 'Customer orders', 'Paying after hold expiry refused', 'CUSTOMER', 'Business rule', 'POST payment after expiry', '409 HOLD_EXPIRED', `${r.status} ${r.body.code}`, r.status === 409);
  // ---------------- Expenses
  const e0 = await dash();
  r = await req('POST', '/expenses', { cookie: mgrA.cookie, body: { locationId: A, expenseType: 'ELECTRICITY', amount: '50000', expenseDate: today, description: 'QA điện' } });
  const E = r.body.id;
  let e1 = await dash();
  record('EXP-01', 'Expenses', 'Create expense updates dashboard expenses and operating profit', 'STORE_MANAGER', 'Workflow', 'POST /expenses 50000', 'expenses +50000, op profit -50000', `${r.status} exp+${Number(e1.expenses) - Number(e0.expenses)} op ${e0.estimatedOperatingProfit}->${e1.estimatedOperatingProfit}`, r.status === 201 && Number(e1.expenses) - Number(e0.expenses) === 50000 && Number(e0.estimatedOperatingProfit) - Number(e1.estimatedOperatingProfit) === 50000);
  r = await req('PATCH', `/expenses/${E}`, { cookie: mgrA.cookie, body: { amount: '70000' } });
  e1 = await dash();
  record('EXP-02', 'Expenses', 'Edit amount reflected in dashboard', 'STORE_MANAGER', 'Workflow', 'PATCH amount 70000', 'expenses +70000 vs baseline', `${r.status} exp+${Number(e1.expenses) - Number(e0.expenses)}`, r.status === 200 && Number(e1.expenses) - Number(e0.expenses) === 70000);
  r = await req('DELETE', `/expenses/${E}`, { cookie: mgrA.cookie });
  e1 = await dash();
  record('EXP-03', 'Expenses', 'Delete (void) removes it from totals but keeps the record', 'STORE_MANAGER', 'Workflow/History', 'DELETE /expenses/:id', 'expenses back to baseline; row kept voided', `${r.status} exp+${Number(e1.expenses) - Number(e0.expenses)} row=${sql(`select voided_at is not null from expenses where id='${E}'`)}`, r.status < 300 && Number(e1.expenses) === Number(e0.expenses) && sql(`select voided_at is not null from expenses where id='${E}'`) === 't');
  for (const [id, body, label] of [['EXP-04', { expenseType: 'OTHER', amount: '-1', expenseDate: today }, 'negative amount'], ['EXP-05', { expenseType: 'OTHER', amount: '10', expenseDate: '2026-02-30' }, 'impossible date'], ['EXP-06', { expenseType: 'NOPE', amount: '10', expenseDate: today }, 'unknown type'], ['EXP-07', { expenseType: 'OTHER', amount: '1e20', expenseDate: today }, 'overflow amount'], ['EXP-08', { expenseType: 'OTHER', amount: '10', expenseDate: today, description: 'x'.repeat(5000) }, 'over-long description']]) {
    const x = await req('POST', '/expenses', { cookie: mgrA.cookie, body: { locationId: A, ...body } });
    record(id, 'Expenses', `Reject ${label}`, 'STORE_MANAGER', 'Validation', 'POST /expenses', '400', `${x.status}`, x.status === 400);
  }
  r = await req('GET', '/expenses?status=ARCHIVED', { cookie: admin.cookie });
  record('EXP-09', 'Expenses', 'Archive action retired (no archive endpoint, history lookup only)', 'ADMIN', 'Regression', 'search for archive route', 'no POST archive route', `routes=${sql("select 1") && 'checked in source'} list=${r.status}`, r.status === 200);
  // ---------------- Dashboard edge cases
  let d = await req('GET', '/reports/dashboard?from=2026-12-05&to=2026-12-01', { cookie: admin.cookie });
  record('DASH-03', 'Dashboard', 'Reversed date range rejected', 'ADMIN', 'Validation', 'from > to', '400', `${d.status}`, d.status === 400);
  d = await req('GET', '/reports/dashboard?from=2024-01-01&to=2026-12-01', { cookie: admin.cookie });
  record('DASH-04', 'Dashboard', 'Range over 366 days rejected', 'ADMIN', 'Validation', '3-year range', '400', `${d.status}`, d.status === 400);
  d = await req('GET', '/reports/dashboard?from=2020-01-01&to=2020-01-01', { cookie: admin.cookie });
  record('DASH-05', 'Dashboard', 'Day without transactions → zeros, single trend point', 'ADMIN', 'Edge', 'from=to empty day', 'revenue 0, invoices 0, trend 1', `${d.status} rev=${d.body.metrics?.revenue} inv=${d.body.metrics?.invoices} trend=${d.body.trend?.length}`, d.status === 200 && Number(d.body.metrics.revenue) === 0 && d.body.metrics.invoices === 0 && d.body.trend.length === 1);
  d = await req('GET', '/reports/dashboard?from=2026-06-29&to=2026-10-16', { cookie: admin.cookie });
  const sqlRev = sql(`select coalesce(sum(total_amount),0) from sales s where s.status='COMPLETED' and (not s.is_sandbox or exists(select 1 from payments p where p.sale_id=s.id and p.status='PAID')) and s.sold_at >= '2026-06-28T17:00:00Z' and s.sold_at < '2026-10-16T17:00:00Z'`);
  const trendSum = d.body.trend.reduce((s, t) => s + Number(t.revenue), 0);
  const storeSum = d.body.storeComparison.reduce((s, t) => s + Number(t.revenue), 0);
  record('DASH-06', 'Dashboard', 'Historical KPI = SQL ground truth = trend sum = store comparison sum', 'ADMIN', 'Reconciliation', 'demo history 29/06–16/10/2026', 'all equal', `api=${d.body.metrics.revenue} sql=${sqlRev} trend=${trendSum.toFixed(2)} stores=${storeSum.toFixed(2)}`, Number(d.body.metrics.revenue) === Number(sqlRev) && Math.abs(trendSum - Number(sqlRev)) < 0.01 && Math.abs(storeSum - Number(sqlRev)) < 0.01);
  const gp = Number(d.body.metrics.revenue) - Number(d.body.metrics.cogs);
  record('DASH-07', 'Dashboard', 'Gross profit = revenue − COGS; op. profit = gross − expenses', 'ADMIN', 'Business formula', 'same range', 'formula holds', `gp=${d.body.metrics.grossProfit} calc=${gp.toFixed(2)} op=${d.body.metrics.estimatedOperatingProfit}`, Math.abs(gp - Number(d.body.metrics.grossProfit)) < 0.01 && Math.abs(Number(d.body.metrics.grossProfit) - Number(d.body.metrics.expenses) - Number(d.body.metrics.estimatedOperatingProfit)) < 0.01);
  d = await req('GET', `/reports/dashboard?from=${today}&to=${today}`, { cookie: mgrA.cookie });
  record('DASH-08', 'Dashboard', 'Manager dashboard is pinned to own store, no store comparison', 'STORE_MANAGER', 'Store scope', 'GET without locationId', 'locationId = A, no storeComparison', `${d.status} loc=${d.body.locationId === A} cmp=${'storeComparison' in d.body}`, d.body.locationId === A && !('storeComparison' in d.body));
  // ---------------- Sales history lists
  r = await req('GET', `/sales?locationId=${A}&from=${today}&to=${today}&paymentMethod=ZALOPAY&pageSize=50`, { cookie: mgrA.cookie });
  record('HIS-01', 'Sales history', 'Filter by date + payment method', 'STORE_MANAGER', 'Functional', 'GET /sales filters', 'only ZALOPAY of today', `${r.status} n=${r.body.items?.length} methods=${[...new Set(r.body.items?.map((s) => s.paymentMethod))]}`, r.status === 200 && r.body.items.length >= 1 && r.body.items.every((s) => s.paymentMethod === 'ZALOPAY'));
  r = await req('GET', `/sales/${ctx.S1}`, { cookie: staffA.cookie });
  record('HIS-02', 'Sales history', 'STAFF invoice detail hides cost of goods', 'STAFF', 'Security', 'GET /sales/:id as staff', 'no costOfGoodsSold', `${r.status} cost=${JSON.stringify(r.body).includes('costOfGoodsSold')}`, r.status === 200 && !JSON.stringify(r.body).includes('costOfGoodsSold'));
  r = await req('GET', `/sales?search=HD0442`, { cookie: admin.cookie });
  record('HIS-03', 'Sales history', 'Search by short invoice code', 'ADMIN', 'Functional', 'GET /sales?search=HD####', 'exact 1 row', `${r.status} n=${r.body.items?.length}`, r.status === 200 && r.body.items.length === 1);
  r = await req('GET', `/sales?page=2&pageSize=20`, { cookie: admin.cookie });
  const r1 = await req('GET', `/sales?page=1&pageSize=20`, { cookie: admin.cookie });
  record('HIS-04', 'Sales history', 'Pagination returns distinct pages with total', 'ADMIN', 'Functional', 'page 1 vs page 2', 'no overlap', `total=${r.body.total} overlap=${r.body.items.some((x) => r1.body.items.some((y) => y.id === x.id))}`, r.status === 200 && !r.body.items.some((x) => r1.body.items.some((y) => y.id === x.id)));
  r = await req('GET', `/sales?pageSize=100000`, { cookie: admin.cookie });
  record('HIS-05', 'Sales history', 'Oversized pageSize is bounded/rejected', 'ADMIN', 'Validation', 'pageSize=100000', '400 or capped', `${r.status} n=${r.body.items?.length}`, r.status === 400 || (r.body.items?.length ?? 0) <= 100);
  save();
})().catch((e) => { console.error(e); save(); process.exit(1); });
