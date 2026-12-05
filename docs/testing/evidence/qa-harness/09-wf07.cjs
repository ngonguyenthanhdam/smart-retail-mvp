// Workflow 07: customer delivery order paid by ZaloPay Sandbox (mock gateway) → staff confirm → dispatch → handover.
const { req, login, record, save, sql, sleep } = require('./lib.cjs');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const PW = process.env.QA_PASSWORD;
(async () => {
  const A = sql("select id from locations where code='FC-ST01'");
  const P = sql("select id from products where name='QA Sữa hộp kiểm thử' order by created_at desc limit 1");
  const admin = await login('qa.admin', process.env.QA_ADMIN_PASSWORD);
  const c1 = await login('qa.customer1@retailsense.test', PW), staff = await login('qa_staff_a4', PW);
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const rev = async () => Number((await req('GET', `/reports/dashboard?from=${today}&to=${today}&locationId=${A}`, { cookie: admin.cookie })).body.metrics.revenue);
  const r0 = await rev();
  let r = await req('POST', '/orders', { cookie: c1.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'DELIVERY', paymentMethod: 'ZALOPAY', contactName: 'QA Người nhận', contactPhone: '0912345678', deliveryAddress: '12 Đường QA, Phường 1, Quận 1', items: [{ productId: P, quantity: '2' }] } });
  const O = r.body;
  const pay = (await req('POST', `/orders/${O.id}/payments`, { cookie: c1.cookie, body: { requestId: randomUUID() } })).body.payment;
  const ref = sql(`select to_char(created_at at time zone 'UTC' + interval '7 hours','YYMMDD') || '_' || replace(request_id::text,'-','') from payments where id='${pay.id}'`);
  fs.writeFileSync('/root/qa/zp-state.json', JSON.stringify({ [ref]: 'paid' }));
  let ps = ''; for (let i = 0; i < 25; i++) { await sleep(1000); ps = sql(`select payment_status || '/' || fulfillment_status from customer_orders where id='${O.id}'`); if (ps.startsWith('PAID')) break; }
  fs.writeFileSync('/root/qa/zp-state.json', '{}');
  const midRev = await rev();
  record('WF07-01', 'Customer orders', 'Delivery + ZaloPay: payment verified, order still PLACED, no revenue yet', 'CUSTOMER', 'E2E (mock gateway)', 'place DELIVERY/ZALOPAY, pay', 'PAID/PLACED, revenue unchanged', `${ps} rev+${midRev - r0}`, ps === 'PAID/PLACED' && midRev === r0);
  const steps = [];
  for (const a of ['CONFIRM', 'DISPATCH', 'HANDOVER']) { const cur = (await req('GET', `/orders/${O.id}`, { cookie: staff.cookie })).body; steps.push(a + ':' + (await req('PATCH', `/orders/${O.id}/status`, { cookie: staff.cookie, body: { action: a, expectedVersion: cur.version } })).status); }
  const fin = (await req('GET', `/orders/${O.id}`, { cookie: c1.cookie })).body;
  const r1 = await rev();
  const sale = sql(`select s.payment_method || '/' || s.total_amount::int from customer_orders o join sales s on s.id=o.sale_id where o.id='${O.id}'`);
  record('WF07-02', 'Customer orders', 'Delivery + ZaloPay: confirm → dispatch → handover creates one ZALOPAY invoice; revenue once', 'STAFF', 'E2E', 'CONFIRM, DISPATCH, HANDOVER', 'COMPLETED/HANDED_OVER/PAID, 1 sale, revenue +2×price', `${steps.join(' ')} → ${fin.status}/${fin.fulfillmentStatus}/${fin.paymentStatus} sale=${sale} rev+${r1 - r0}`, fin.status === 'COMPLETED' && fin.fulfillmentStatus === 'HANDED_OVER' && sale.startsWith('ZALOPAY/') && r1 - r0 === Number(sale.split('/')[1]));
  save();
})().catch((e) => { console.error(e); save(); process.exit(1); });
