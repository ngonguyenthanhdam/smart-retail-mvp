const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID, randomBytes } = require('node:crypto');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate, addDays } = require('../dist/src/inventory/expiry.js');

// Mock of the Gemini REST API (never the real one in tests). `next` decides the reply of the next call.
const seen = [];
let next = () => ({ reply: 'Dạ.' });
let status = 200;
const gemini = http.createServer(async (req, res) => {
  let raw = '';
  for await (const part of req) raw += part;
  res.setHeader('Content-Type', 'application/json');
  if (req.url.startsWith('/models?')) return res.end(JSON.stringify({ models: [{ name: 'models/gemini-test-flash-lite', supportedGenerationMethods: ['generateContent'] }] }));
  const body = JSON.parse(raw);
  seen.push(body);
  if (status !== 200) {
    res.statusCode = status;
    return res.end(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '20s' }] } }));
  }
  const prompt = body.contents.at(-1).parts[0].text;
  res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(next(prompt)) }] }, finishReason: 'STOP' }] }));
});

test('Customer shopping assistant: own orders only, backend-priced basket, role checks, quota fallback', async (t) => {
  await new Promise((r) => gemini.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => gemini.close(r)));
  process.env.AI_PROVIDER = 'gemini';
  process.env.GEMINI_API_KEY = 'AQ.integration-test-key-000000000000';
  process.env.GEMINI_MODEL = 'gemini-test-flash-lite';
  process.env.GEMINI_API_BASE = `http://127.0.0.1:${gemini.address().port}`;
  const f = await catalogFixture(t);
  const { STORE_MANAGER: manager, STAFF: staff, ADMIN: admin } = f.cookies;
  const today = businessDate();
  const unit = await f.fixture('unit', { code: f.code(), name: 'Hộp', allowFraction: false });
  const name = `Sữa tươi kiểm thử ${f.code()}`;
  const milk = await f.fixture('product', { sku: f.code(), name, baseUnitId: unit.id, purchaseUnitId: unit.id, createdAt: new Date() });
  await f.fixture('storeProduct', { locationId: f.storeA.id, productId: milk.id, sellingPrice: '20000' });
  await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: milk.id, lotNumber: f.code(), quantityOnHand: 4321, unitCost: '13579',
    receivedDate: new Date(addDays(today, -1)), createdAt: new Date() });
  const register = async (email) => {
    const r = await f.request('/auth/register', null, 'POST', { fullName: 'Khách Kiểm Thử', email, password: randomBytes(12).toString('hex') });
    const body = await r.json();
    if (r.status === 201) f.ids.user.push(body.id);
    return r.headers.get('set-cookie')?.split(';')[0];
  };
  const tag = f.code().replace(/_/g, '-');
  const alice = await register(`alice.${tag}@example.test`);
  const bob = await register(`bob.${tag}@example.test`);
  const order = async (cookie, extra = {}) => {
    const r = await f.request('/orders', cookie, 'POST', { requestId: randomUUID(), storeId: f.storeA.id, fulfillmentMethod: 'PICKUP', paymentMethod: 'CASH',
      items: [{ productId: milk.id, quantity: '1' }], ...extra });
    assert.equal(r.status, 201);
    return r.json();
  };
  const aliceOrder = await order(alice);
  const bobOrder = await order(bob, { fulfillmentMethod: 'DELIVERY', contactName: 'Bob Riêng Tư', contactPhone: '0912345678', deliveryAddress: '99 Đường Bí Mật, Quận 1, TP.HCM' });
  const ask = async (cookie, message, extra = {}) => {
    const r = await f.request('/shop/assistant/messages', cookie, 'POST', { message, storeId: f.storeA.id, ...extra });
    return { status: r.status, body: await r.json() };
  };

  await t.test('Only CUSTOMER sessions may use it; forged fields are rejected', async () => {
    for (const cookie of [admin, manager, staff]) assert.equal((await ask(cookie, 'Doanh thu hôm nay?')).status, 403);
    assert.equal((await ask(null, 'hi')).status, 401);
    assert.equal((await ask(alice, 'Đơn của tôi?', { customerId: randomUUID() })).status, 400);
    assert.equal((await f.request('/ai-center/chat/status', alice)).status, 403);
  });

  await t.test('Order lookup reads only the signed-in customer\'s orders and sends no personal data to Gemini', async () => {
    next = () => ({ reply: `Đơn ${aliceOrder.orderNumber} đang chờ cửa hàng xác nhận.` });
    const before = seen.length;
    const mine = await ask(alice, 'Đơn hàng của tôi đang ở giai đoạn nào?');
    assert.equal(mine.status, 200);
    assert.equal(mine.body.mode, 'AI');
    assert.deepEqual(mine.body.orders.map((o) => o.orderNumber), [aliceOrder.orderNumber]);
    assert.match(mine.body.orders[0].fulfillment, /Chờ cửa hàng xác nhận/);
    const prompt = JSON.stringify(seen.slice(before));
    assert.ok(prompt.includes(aliceOrder.orderNumber));
    for (const secret of [bobOrder.orderNumber, 'Bob Riêng Tư', '0912345678', 'Bí Mật', '13579', '13.579']) assert.equal(prompt.includes(secret), false, secret);
    next = () => ({ reply: 'Mình không tìm thấy đơn này trong tài khoản của bạn.' });
    const other = await ask(alice, `Đơn ${bobOrder.orderNumber} của tôi đang ở đâu?`);
    assert.equal(other.body.orders, undefined);
    assert.equal(JSON.stringify(seen.at(-1)).includes('Bí Mật'), false);
  });

  await t.test('Budget basket: prices, totals and stock limits come from the backend, never over budget', async () => {
    next = (prompt) => {
      const code = prompt.split('\n').find((l) => l.includes(name))?.split(' | ')[0];
      assert.ok(code, 'the product is listed for the model');
      assert.equal(/4\.?321/.test(prompt), false, 'exact stock is not sent');
      const storeCode = prompt.match(/Cửa hàng khách đang chọn: (S\d+)/)[1];
      return { reply: 'Gợi ý cho bạn nè!', storeCode, basket: [{ code, quantity: 9 }] };
    };
    const r = await ask(alice, 'Với 50.000 đồng tôi có thể mua gì cho bữa sáng?');
    assert.equal(r.status, 200);
    const line = r.body.basket.lines.find((l) => l.name === name);
    assert.equal(line.unitPrice, '20000');
    assert.equal(line.quantity, 2);
    assert.equal(r.body.basket.total, '40000');
    assert.equal(r.body.basket.remaining, '10000');
    assert.equal(r.body.basket.trimmed, true);
  });

  await t.test('Quota exhausted: no retry, basic questions answered from the backend', async () => {
    status = 429;
    const before = seen.length;
    const r = await ask(bob, `Cửa hàng nào còn ${name}?`);
    assert.equal(r.status, 200);
    assert.equal(r.body.mode, 'BACKEND');
    assert.ok(r.body.notice);
    assert.equal(r.body.products[0].name, name);
    assert.equal(r.body.products[0].offers.find((o) => o.storeId === f.storeA.id).available, true);
    assert.equal(/4\.?321/.test(JSON.stringify(r.body)), false);
    const again = await ask(bob, 'Đơn hàng của tôi đang ở giai đoạn nào?');
    assert.equal(again.body.orders[0].orderNumber, bobOrder.orderNumber);
    assert.equal(seen.length, before + 1, 'one request to Gemini, then cool-down without new requests');
    const basket = await ask(bob, 'Tôi có 100.000 đồng nên mua gì cho gia đình?');
    assert.equal(basket.body.basket, undefined);
    assert.match(basket.body.notice, /cần trợ lý AI/);
    status = 200;
  });
});
