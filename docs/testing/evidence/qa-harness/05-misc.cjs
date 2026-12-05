const { req, login, record, save, sql, sleep } = require('./lib.cjs');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const PW = process.env.QA_PASSWORD;
(async () => {
  const L = Object.fromEntries(sql("select code,id from locations").split('\n').map((l) => l.split('\t')));
  const ctx = JSON.parse(fs.readFileSync('/root/qa/ctx.json', 'utf8'));
  const A = L['FC-ST01'];
  // ---------------- Business rule unit checks (pure functions from the build)
  const rules = require('/root/qa/repo/backend/dist/src/replenishment/replenishment-rules.js');
  const monthly = [[100, 100, 110], [100, 80, 70], [100, 60, 50], [100, 20, 10], [100, 10, 0], [100, 5, 0], [100, 0, 0], [100, 130, 140], [0, 15, null]];
  for (const [i, [r, s, exp]] of monthly.entries()) {
    const out = rules.monthlyBase(r, s);
    const got = out.base === null ? null : Number(out.base);
    record(`MON-${String(i + 1).padStart(2, '0')}`, 'Replenishment', `Monthly basis received ${r}, sold ${s}`, 'System', 'Business rule (unit)', 'monthlyBase(R,S)', String(exp), `${got} (${out.rule})`, got === exp, 'Automated unit check on compiled rule');
  }
  const thr = [[5, 5, 10, 0, 5], [3, 5, 10, 0, 7], [0, 5, 10, 0, 10], [3, 5, 10, 4, 3], [3, 5, 10, 7, 0], [6, 5, 10, 0, 0]];
  for (const [i, [c, min, safety, inc, exp]] of thr.entries()) {
    const got = Number(rules.thresholdNeed(min, safety, c, inc));
    record(`THR-${String(i + 1).padStart(2, '0')}`, 'Replenishment', `Threshold need C=${c}, min=${min}, safety=${safety}, incoming=${inc}`, 'System', 'Business rule (unit)', 'thresholdNeed', String(exp), String(got), got === exp, 'Automated unit check on compiled rule');
  }
  const D = (v) => rules.monthlyBase(1, 1).base.constructor ? new (rules.monthlyBase(1, 1).base.constructor)(v) : v;
  const comb = rules.combinedNeed({ monthlyBase: D(20), receivedSincePeriodStart: 5, incoming: 3, threshold: 7 });
  record('THR-07', 'Replenishment', 'Monthly + threshold needs combined by max, incoming subtracted once', 'System', 'Business rule (unit)', 'combinedNeed(B=20, received 5, incoming 3, T=7)', 'monthly remaining 12, final 12 (not 19)', `remaining=${comb.monthlyRemaining} final=${comb.final}`, Number(comb.monthlyRemaining) === 12 && Number(comb.final) === 12, 'Automated unit check');
  // ---------------- Password reset
  const emails = () => fs.readdirSync('/root/qa/mail').sort();
  const n0 = emails().length;
  let r = await req('POST', '/auth/forgot-password', { body: { email: 'qa.customer2@retailsense.test' } });
  const r0 = await req('POST', '/auth/forgot-password', { body: { email: 'nobody@retailsense.test' } });
  await sleep(1500);
  const mails = emails().slice(n0);
  record('PWD-01', 'Auth', 'Forgot password: identical answer for known/unknown email; mail sent only for known', 'Anonymous', 'Security', 'POST /auth/forgot-password x2', 'same 200 message, 1 email', `${r.status}/${r0.status} same=${r.body.message === r0.body.message} mails=${mails.length}`, r.status === 200 && r0.status === 200 && r.body.message === r0.body.message && mails.length === 1);
  const mail = mails.length ? fs.readFileSync('/root/qa/mail/' + mails[0], 'utf8') : '';
  const token = (mail.replace(/=\r?\n/g, '').replace(/=3D/g, '=').match(/token=([0-9a-f]{64})/) || [])[1];
  const c2 = await login('qa.customer2@retailsense.test', PW);
  r = await req('POST', '/auth/reset-password', { body: { token, newPassword: 'short' } });
  record('PWD-02', 'Auth', 'Reset rejects weak password', 'Anonymous', 'Validation', 'newPassword short', '400', `${r.status}`, r.status === 400);
  r = await req('POST', '/auth/reset-password', { body: { token, newPassword: process.env.QA_PASSWORD + '2' } });
  const replay = await req('POST', '/auth/reset-password', { body: { token, newPassword: process.env.QA_PASSWORD + '3' } });
  record('PWD-03', 'Auth', 'Reset with emailed token; token single-use', 'Anonymous', 'Security', 'reset then replay', '200 then 400', `${r.status} → ${replay.status}`, r.status === 200 && replay.status === 400);
  const oldPw = await req('POST', '/auth/login', { body: { identifier: 'qa.customer2@retailsense.test', password: PW } });
  const newPw = await req('POST', '/auth/login', { body: { identifier: 'qa.customer2@retailsense.test', password: process.env.QA_PASSWORD + '2' } });
  record('PWD-04', 'Auth', 'Old password stops working, new works', 'CUSTOMER', 'Functional', 'login old/new', '401 / 200', `${oldPw.status} / ${newPw.status}`, oldPw.status === 401 && newPw.status === 200);
  const oldSession = await req('GET', '/auth/me', { cookie: c2.cookie });
  record('PWD-05', 'Auth', 'Sessions opened before a password reset', 'CUSTOMER', 'Security', 'reuse pre-reset cookie', 'Ideally 401 (session revocation); documented', `status=${oldSession.status}`, oldSession.status === 401 ? true : false, 'API', oldSession.status === 401 ? '' : 'BUG-SEC-02');
  r = await req('POST', '/auth/reset-password', { body: { token: 'f'.repeat(64), newPassword: process.env.QA_PASSWORD + '9' } });
  record('PWD-06', 'Auth', 'Forged token rejected', 'Anonymous', 'Security', 'random token', '400', `${r.status}`, r.status === 400);
  // ---------------- Two customers race for the last units
  const pq = Number(sql(`select coalesce(sum(quantity_on_hand),0) - coalesce((select sum(r.quantity) from payment_reservations r join inventory_lots l on l.id=r.lot_id where l.location_id='${A}' and l.product_id='${ctx.P}'),0) - coalesce((select sum(h.quantity) from customer_order_holds h join inventory_lots l on l.id=h.lot_id where l.location_id='${A}' and l.product_id='${ctx.P}'),0) from inventory_lots where location_id='${A}' and product_id='${ctx.P}'`));
  const c1 = await login('qa.customer1@retailsense.test', PW), c2b = await login('qa.customer2@retailsense.test', process.env.QA_PASSWORD + '2');
  const half = Math.floor(pq / 2) + 1;
  const race = await Promise.all([c1, c2b].map((c) => req('POST', '/orders', { cookie: c.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'PICKUP', paymentMethod: 'CASH', items: [{ productId: ctx.P, quantity: String(half) }] } })));
  const neg = sql(`select count(*) from inventory_lots l where l.quantity_on_hand < coalesce((select sum(quantity) from payment_reservations r where r.lot_id=l.id),0) + coalesce((select sum(quantity) from customer_order_holds h where h.lot_id=l.id),0)`);
  record('ORD-40', 'Customer orders', 'Two customers order more than the remaining stock at the same time', 'CUSTOMER', 'Concurrency', `available ${pq}, each orders ${half}`, 'exactly one succeeds, no over-hold', `statuses=${race.map((x) => x.status)} overHeld=${neg}`, race.filter((x) => x.status === 201).length === 1 && neg === '0');
  for (const x of race.filter((y) => y.status === 201)) await req('POST', `/orders/${x.body.id}/cancel`, { cookie: (x === race[0] ? c1 : c2b).cookie, body: {} });
  // price change between cart and order
  const mgrA = await login('qa_mgr_a', PW);
  const before = (await req('GET', `/shop/products?storeId=${A}&search=${encodeURIComponent('QA Sữa')}`)).body.items[0].price;
  await req('PATCH', `/store-products/${ctx.SPA}`, { cookie: mgrA.cookie, body: { sellingPrice: '21000' } });
  r = await req('POST', '/orders', { cookie: c1.cookie, body: { requestId: randomUUID(), storeId: A, fulfillmentMethod: 'PICKUP', paymentMethod: 'CASH', items: [{ productId: ctx.P, quantity: '1' }], expectedTotal: before } });
  record('ORD-41', 'Customer orders', 'Price changed after item was put in cart → customer must confirm new total', 'CUSTOMER', 'Business rule', 'cart at old price, manager raises price', '409 PRICE_CHANGED', `old=${before} ${r.status} ${r.body.code}`, r.status === 409 && r.body.code === 'PRICE_CHANGED');
  await req('PATCH', `/store-products/${ctx.SPA}`, { cookie: mgrA.cookie, body: { sellingPrice: '20000' } });
  // ---------------- ML service direct
  const ml = async (body) => { const x = await fetch('http://localhost:8000/predict', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: x.status, body: await x.json() }; };
  const sid = randomUUID(), pid = randomUUID();
  const hist = Array.from({ length: 60 }, (_, i) => ({ date: new Date(Date.UTC(2026, 7, 1 + i)).toISOString().slice(0, 10), quantity: 5 + (i % 7) }));
  r = await ml({ usage_mode: 'STORE_HISTORY', origin: hist.at(-1).date, horizon_days: 30, series: [{ store_id: sid, product_id: pid, history: hist }] });
  const q = r.body.predictions?.[0]?.daily ?? [];
  record('ML-01', 'ML service', 'Predict 30 days from 60 days of history (origin = last observed day)', 'System', 'Integration', 'POST /predict STORE_HISTORY', '200, 30 non-negative daily values', `${r.status} n=${q.length} min=${Math.min(...q.map((d) => d.quantity))} model=${r.body.model_version}`, r.status === 200 && q.length === 30 && q.every((d) => d.quantity >= 0));
  for (const [id, body, label] of [
    ['ML-02', { usage_mode: 'STORE_HISTORY', origin: '2026-09-30', horizon_days: 500, series: [{ store_id: sid, product_id: pid, history: hist }] }, 'horizon > 124'],
    ['ML-03', { usage_mode: 'STORE_HISTORY', origin: '2026-02-30', horizon_days: 30, series: [{ store_id: sid, product_id: pid, history: hist }] }, 'invalid origin date'],
    ['ML-04', { usage_mode: 'STORE_HISTORY', origin: '2026-09-30', horizon_days: 30, series: [{ store_id: sid, product_id: pid, history: [{ date: '2026-09-01', quantity: -5 }] }] }, 'negative quantity'],
    ['ML-05', { usage_mode: 'STORE_HISTORY', origin: '2026-09-30', horizon_days: 30, series: [{ store_id: 'x', product_id: pid, history: hist }] }, 'invalid UUID'],
    ['ML-06', { usage_mode: 'STORE_HISTORY', origin: '2026-09-30', horizon_days: 30, series: [{ store_id: sid, product_id: pid, history: hist }], extra: 1 }, 'unknown field'],
    ['ML-07', { usage_mode: 'STORE_HISTORY', origin: '2026-09-30', horizon_days: 30, series: [{ store_id: sid, product_id: pid, history: hist }, { store_id: sid, product_id: pid, history: hist }] }, 'duplicate series']]) {
    const x = await ml(body);
    record(id, 'ML service', `Reject ${label}`, 'System', 'Validation', 'POST /predict', '422 INVALID_FORECAST_INPUT', `${x.status} ${x.body.code}`, x.status === 422);
  }
  r = await ml({ usage_mode: 'STORE_HISTORY', origin: '2026-09-30', horizon_days: 30, series: [{ store_id: sid, product_id: pid, history: hist.slice(-3) }] });
  record('ML-08', 'ML service', 'Too little history handled explicitly', 'System', 'Edge', '3 days history', '422 INSUFFICIENT_HISTORY or valid output', `${r.status} ${r.body.code ?? 'ok'}`, r.status === 422 || r.status === 200);
  const info = await (await fetch('http://localhost:8000/model-info')).json();
  record('ML-09', 'ML service', 'Model metadata', 'System', 'Integration', 'GET /model-info', 'version, algorithm', JSON.stringify(info).slice(0, 160), !!(info.model_version || info.quantity_model || info.version));
  save();
})().catch((e) => { console.error(e); save(); process.exit(1); });
