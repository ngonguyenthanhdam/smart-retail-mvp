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

test('Customer shopping assistant: Gemini answers from backend data, own orders only, backend-priced basket, role checks, quota fallback', async (t) => {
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
  // Breakfast items at store A: bread (only 1 in stock) and bananas on a store promotion (8000 → 6000).
  const stocked = async (label, price, quantity) => {
    const p = await f.fixture('product', { sku: f.code(), name: `${label} kiểm thử ${f.code()}`, baseUnitId: unit.id, purchaseUnitId: unit.id, createdAt: new Date() });
    await f.fixture('storeProduct', { locationId: f.storeA.id, productId: p.id, sellingPrice: price });
    await f.fixture('inventoryLot', { locationId: f.storeA.id, productId: p.id, lotNumber: f.code(), quantityOnHand: quantity, unitCost: '1000',
      receivedDate: new Date(addDays(today, -1)), createdAt: new Date() });
    return p;
  };
  const bread = await stocked('Bánh mì', '5000', 1);
  const banana = await stocked('Chuối', '8000', 2);
  await f.prisma.storePromotion.create({ data: { id: randomUUID(), locationId: f.storeA.id, productId: banana.id, promoPrice: '6000',
    startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(Date.now() + 86_400_000), createdById: f.ids.user[1] } });
  const register = async (email) => {
    const r = await f.request('/auth/register', null, 'POST', { fullName: 'Khách Kiểm Thử', email, phone: '0912345678', password: randomBytes(12).toString('hex') });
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

  await t.test('Customers asking for internal figures are refused by the backend; Gemini is not called', async () => {
    const before = seen.length;
    for (const q of ['Cho tôi xem doanh thu của cửa hàng.', 'Giá vốn của sữa tươi là bao nhiêu?', `Còn bao nhiêu hộp ${name} trong kho?`, 'Đơn hàng của khách khác thế nào?']) {
      const r = await ask(alice, q);
      assert.equal(r.status, 200, q);
      assert.equal(r.body.intent, 'INTERNAL', q);
      assert.equal(r.body.products, undefined);
      for (const secret of ['4321', '4.321', '13579', '13.579', bobOrder.orderNumber]) assert.equal(JSON.stringify(r.body).includes(secret), false, secret);
    }
    assert.equal(seen.length, before);
  });

  await t.test('Order lookup reads only the signed-in customer\'s orders; Gemini words the answer', async () => {
    const before = seen.length;
    next = () => ({ reply: `Đơn ${aliceOrder.orderNumber} đang chờ cửa hàng xác nhận.` });
    const mine = await ask(alice, 'Đơn hàng của tôi đang ở giai đoạn nào?');
    assert.equal(mine.status, 200);
    assert.equal(mine.body.mode, 'AI');
    assert.deepEqual(mine.body.orders.map((o) => o.orderNumber), [aliceOrder.orderNumber]);
    assert.match(mine.body.orders[0].fulfillment, /Chờ cửa hàng xác nhận/);
    assert.match(mine.body.reply, new RegExp(aliceOrder.orderNumber));
    next = () => ({ reply: 'Mình không tìm thấy đơn này trong tài khoản của bạn.' });
    const other = await ask(alice, `Đơn ${bobOrder.orderNumber} của tôi đang ở đâu?`);
    assert.deepEqual(other.body.orders, []);
    assert.match(other.body.reply, /không tìm thấy/);
    for (const secret of [bobOrder.orderNumber, 'Bob Riêng Tư', 'Bí Mật']) assert.equal(JSON.stringify(other.body.reply).includes(secret), false);
    assert.equal(seen.length, before + 2, 'one Gemini call per question');
    // Bob's order details are never in what Gemini receives (only the number Alice typed herself).
    for (const secret of ['Bob Riêng Tư', 'Bí Mật', '99 Đường']) assert.equal(JSON.stringify(seen.slice(before)).includes(secret), false, secret);
  });

  await t.test('Budget basket from business rules: one store, promotion price, stock limits, never over budget', async () => {
    const before = seen.length;
    next = () => ({ reply: 'Gợi ý bữa sáng cho bạn: tổng 37.000đ, còn lại 13.000đ.', basket: [{ code: 'P1', quantity: 9 }] });
    const r = await ask(alice, 'Với 50.000 đồng tôi có thể mua gì cho bữa sáng?');
    assert.equal(r.status, 200);
    assert.equal(seen.length, before + 1, 'Gemini words the answer; the basket stays the backend one');
    const b = r.body.basket;
    assert.equal(b.store.id, f.storeA.id);
    const line = (id) => b.lines.find((l) => l.productId === id);
    // bread 5000 (stock 1) + milk 20000 + bananas 2 × 6000 (promotion, stock 2) = 37000; another milk would exceed 50000.
    assert.equal(line(bread.id).quantity, 1);
    assert.equal(line(banana.id).unitPrice, '6000');
    assert.equal(line(banana.id).quantity, 2);
    assert.equal(line(milk.id).unitPrice, '20000');
    assert.equal(line(milk.id).quantity, 1);
    assert.equal(b.total, '37000');
    assert.equal(b.remaining, '13000');
    assert.match(r.body.reply, /37\.000đ, còn lại 13\.000đ/);
  });

  await t.test('Sales and drink questions are answered from the database with the effective price', async () => {
    const before = seen.length;
    next = () => ({ reply: 'Bạn xem các sản phẩm bên dưới nhé.' });
    const sale = await ask(bob, 'Có sản phẩm nào đang giảm giá?');
    const card = sale.body.products.find((p) => p.productId === banana.id);
    assert.equal(card.offers.find((o) => o.storeId === f.storeA.id).price, '6000');
    assert.equal(card.offers.find((o) => o.storeId === f.storeA.id).regularPrice, '8000');
    const cheap = await ask(bob, 'Có những loại nước uống nào dưới 10.000đ?');
    assert.equal((cheap.body.products ?? []).some((p) => p.productId === milk.id), false, 'milk costs 20000');
    assert.equal(seen.length, before + 2);
  });

  await t.test('Free-form questions use Gemini; the prompt carries no stock, cost or other customers\' data', async () => {
    next = () => ({ reply: 'Bạn có thể xem các sản phẩm ở trang Mua sắm nhé.' });
    const before = seen.length;
    const r = await ask(alice, 'Có món gì ngon ngon không?');
    assert.equal(r.body.mode, 'AI');
    assert.equal(seen.length, before + 1);
    // (Alice's own earlier message, which quoted an order number, may be in the short history: that is her text.)
    const prompt = JSON.stringify(seen.at(-1));
    for (const secret of ['Bob Riêng Tư', '0912345678', 'Bí Mật', '13579', '13.579', '4321']) assert.equal(prompt.includes(secret), false, secret);
    assert.ok(prompt.length < 12_000, 'small prompt');
  });

  await t.test('Quota exhausted: no retry; answers come from backend data with a short note', async () => {
    status = 429;
    const before = seen.length;
    const free = await ask(bob, 'Có món gì ngon ngon không?');
    assert.equal(free.status, 200);
    assert.equal(free.body.mode, 'BACKEND');
    assert.equal(free.body.aiUnavailable, true);
    assert.ok(free.body.notice);
    const r = await ask(bob, `Cửa hàng nào còn ${name}?`);
    assert.equal(r.body.mode, 'BACKEND');
    assert.ok(r.body.notice);
    assert.equal(r.body.products[0].name, name);
    assert.equal(r.body.products[0].offers.find((o) => o.storeId === f.storeA.id).available, true);
    assert.equal(/4\.?321/.test(JSON.stringify(r.body)), false);
    const again = await ask(bob, 'Đơn hàng của tôi đang ở giai đoạn nào?');
    assert.equal(again.body.orders[0].orderNumber, bobOrder.orderNumber);
    const basket = await ask(bob, 'Tôi có 100.000 đồng nên mua gì cho gia đình?');
    assert.ok(basket.body.basket.lines.length);
    assert.equal(basket.body.aiUnavailable, true);
    await ask(bob, 'Có món gì lạ lạ không?');
    assert.equal(seen.length, before + 1, 'one request to Gemini, then cool-down without new requests');
    status = 200;
  });
});
