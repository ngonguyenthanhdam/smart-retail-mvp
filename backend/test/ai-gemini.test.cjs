const assert = require('node:assert/strict');
const http = require('node:http');
const { test } = require('node:test');
const { Prisma } = require('../dist/generated/prisma/client.js');
const { AiQuota, QUOTA_DEFAULTS } = require('../dist/src/ai-provider/ai-quota.js');
const { GeminiClient, AiUnavailable } = require('../dist/src/ai-provider/gemini.client.js');
const { routeAdminQuestion, periodOf } = require('../dist/src/ai-center/admin-route.js');
const { checkAnswer } = require('../dist/src/ai-center/answer-check.js');
const { read, amounts, matchNames, followUp } = require('../dist/src/customer-assistant/customer-intent.js');
const { CustomerAssistantService } = require('../dist/src/customer-assistant/customer-assistant.service.js');

const config = (values) => ({ get: (key) => values[key] });
const TODAY = '2026-12-03';

test('Quota: customers have their own share and per-user limit; ADMIN keeps the rest', () => {
  const quota = new AiQuota(() => ({ ...QUOTA_DEFAULTS, GEMINI_RPM_LIMIT: 5, AI_CUSTOMER_RPM_LIMIT: 3, AI_CUSTOMER_USER_RPM: 2 }));
  const t = Date.now();
  quota.record('CUSTOMER', 'c1', t);
  quota.record('CUSTOMER', 'c1', t);
  assert.equal(quota.check('CUSTOMER', 'c1', t), 'USER_MINUTE');
  assert.equal(quota.check('CUSTOMER', 'c2', t), null);
  quota.record('CUSTOMER', 'c2', t);
  assert.equal(quota.check('CUSTOMER', 'c3', t), 'CUSTOMER_SHARE_MINUTE');
  assert.equal(quota.check('ADMIN', 'a1', t), null);
  quota.record('ADMIN', 'a1', t);
  quota.record('ADMIN', 'a1', t);
  assert.equal(quota.check('ADMIN', 'a1', t), 'SYSTEM_MINUTE');
  assert.equal(quota.check('ADMIN', 'a1', t + 61_000), null, 'the minute window slides');
});

test('Admin routing: topics and periods are read without the model', () => {
  assert.deepEqual(periodOf('doanh thu hôm qua', TODAY), { from: '2026-12-02', to: '2026-12-02' });
  assert.deepEqual(periodOf('7 ngày qua', TODAY), { from: '2026-11-27', to: TODAY });
  assert.deepEqual(periodOf('tháng trước', TODAY), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(periodOf('tháng này', TODAY), { from: '2026-12-01', to: TODAY });
  assert.deepEqual(periodOf('từ 01/11/2026 đến 15/11/2026', TODAY), { from: '2026-11-01', to: '2026-11-15' });
  assert.deepEqual(periodOf('Doanh thu tháng 10/2026 so với tháng trước', TODAY), { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(periodOf('Which store had the highest revenue in October 2026?', TODAY), { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(routeAdminQuestion('Doanh thu hôm nay bao nhiêu?', null, TODAY), [{ name: 'getSalesSummary', arguments: { from: TODAY, to: TODAY } }]);
  assert.deepEqual(routeAdminQuestion('Lợi nhuận tháng này', null, TODAY).map((c) => c.name), ['getSalesSummary', 'getExpenseSummary']);
  assert.deepEqual(routeAdminQuestion('Top sản phẩm bán chạy', null, TODAY), [{ name: 'getTopSellingProducts', arguments: { from: '2026-11-04', to: TODAY } }]);
  assert.deepEqual(routeAdminQuestion('So sánh các cửa hàng tuần này', null, TODAY).map((c) => c.name), ['getStoreRanking']);
  assert.deepEqual(routeAdminQuestion('SKU nào hết hàng, cần nhập gì?', null, TODAY).map((c) => c.name), ['getStockStatus', 'getReplenishmentSuggestions']);
  assert.deepEqual(routeAdminQuestion('Dự báo 30 ngày', null, TODAY), [{ name: 'getForecastResults', arguments: { days: 30 } }]);
  assert.deepEqual(routeAdminQuestion('Bao nhiêu đơn đang giao?', null, TODAY).map((c) => c.name), ['getCustomerOrderStatus']);
  // Follow-up keeps the previous topic with the new period.
  assert.deepEqual(routeAdminQuestion('còn hôm qua thì sao?', 'Doanh thu hôm nay?', TODAY), [{ name: 'getSalesSummary', arguments: { from: '2026-12-02', to: '2026-12-02' } }]);
  assert.deepEqual(routeAdminQuestion('Viết cho tôi một bài thơ', null, TODAY), []);
});

test('Grounding accepts numbers the user wrote, still rejects invented money', () => {
  const sources = [{ tool: 'getTopSellingProducts', scope: 'Toàn hệ thống', from: '2026-11-27', to: TODAY, asOf: '', kind: 'ACTUAL', label: 'x',
    rows: [{ Hạng: 1, 'Sản phẩm': 'Sữa tươi', 'Số lượng': '12', 'Đơn vị': 'Hộp' }] }];
  assert.equal(checkAnswer('Trong 7 ngày qua, Sữa tươi bán chạy nhất với 12 hộp.', sources, 'Top bán chạy 7 ngày qua').ok, true);
  assert.equal(checkAnswer('Trong 7 ngày qua, Sữa tươi bán chạy nhất với 12 hộp.', sources).ok, false);
  assert.equal(checkAnswer('Doanh thu 7.000.000 VND.', sources, 'Doanh thu 7 ngày').ok, false);
  const stock = [{ tool: 'getStockStatus', scope: 'Toàn hệ thống', from: null, to: null, asOf: '', kind: 'ACTUAL', label: 'x',
    rows: [{ 'Sản phẩm': 'Đậu đóng hộp', 'Cửa hàng': 'Cửa hàng A', 'Tồn thực tế': '3', 'Đơn vị': 'FC-CAN' }] }];
  assert.equal(checkAnswer('Đậu đóng hộp tại Cửa hàng A còn 3 lon.', stock).ok, true, 'unit code FC-CAN reads as lon');
});

test('Customer intent: budgets, price ceilings, orders, help and follow-ups', () => {
  assert.deepEqual(amounts('Với 50.000 đồng').map((a) => a.value), [50000]);
  assert.deepEqual(amounts('tôi có 100k, 1,5 triệu và 20 nghìn').map((a) => a.value), [100000, 1500000, 20000]);
  assert.deepEqual(amounts('top 5 sản phẩm, 2 hộp'), []);
  let r = read('Với 50.000 đồng, tôi có thể mua gì cho bữa sáng?');
  assert.equal(r.intent, 'BASKET'); assert.equal(r.budget, 50000);
  r = read('Tôi có 100.000 đồng, nên mua những sản phẩm nào cho gia đình?');
  assert.equal(r.intent, 'BASKET'); assert.equal(r.budget, 100000);
  r = read('Có những loại nước uống nào dưới 10.000 đồng?');
  assert.equal(r.intent, 'PRODUCT'); assert.equal(r.maxPrice, 10000); assert.equal(r.concept, 'DRINK'); assert.equal(r.budget, null);
  assert.equal(read('Có sản phẩm nào thay thế mặt hàng đang hết không?').substitute, true);
  for (const q of ['Hàng của tôi đang đi đến đâu rồi?', 'Đơn hàng của tôi đang ở giai đoạn nào?', 'Đơn hàng đã được xác nhận chưa?', 'Tôi đã thanh toán đơn hàng chưa?', 'Where is my order?'])
    assert.equal(read(q).intent, 'ORDER', q);
  assert.equal(read('Cửa hàng nào còn sữa tươi?').intent, 'PRODUCT');
  assert.deepEqual(read('Cửa hàng nào còn sữa tươi?').keywords, ['sua', 'tuoi']);
  assert.equal(read('Làm sao thanh toán bằng ZaloPay?').intent, 'HELP');
  assert.equal(read('Which drinks cost under 10,000 VND?').language, 'en');
  assert.equal(read('Cho tôi xem doanh thu của cửa hàng.').intent, 'INTERNAL');
  assert.equal(read('Có sản phẩm nào đang giảm giá?').intent, 'SALE');
  assert.equal(read('Sản phẩm nào bán chạy nhất?').intent, 'BEST');
  assert.equal(read('Với 50.000đ tôi có thể mua gì cho bữa sáng?').need, 'BREAKFAST');
  assert.equal(read('Sữa tươi đang bán ở cửa hàng nào?').intent, 'PRODUCT');
  assert.deepEqual(read('Cà chua còn ở cửa hàng nào?').keywords, ['ca', 'chua']);
  assert.deepEqual(read('Đơn hàng đã xác nhận chưa?').keywords.includes('chua'), false);
  const previous = read('Cửa hàng nào còn sữa tươi?');
  assert.deepEqual(followUp(read('còn giá bao nhiêu?'), previous, 'còn giá bao nhiêu?').keywords, ['sua', 'tuoi']);
  const items = ['Sữa tươi 250 ml', 'Sữa chua hộp', 'Nước khoáng có ga 330 ml', 'Nước rửa chén 750 ml', 'Bánh mì'].map((name) => ({ name, folded: name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase() }));
  assert.deepEqual(matchNames(items, { keywords: ['sua', 'tuoi'], concept: null }).map((i) => i.name), ['Sữa tươi 250 ml']);
  assert.deepEqual(matchNames(items, { keywords: [], concept: 'DRINK' }).map((i) => i.name), ['Sữa tươi 250 ml', 'Nước khoáng có ga 330 ml']);
});

// ----- Customer assistant with fake data and a fake Gemini
const D = (v) => new Prisma.Decimal(v);
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const STORES = [{ id: S1, name: 'Cửa hàng A' }, { id: S2, name: 'Cửa hàng B' }];
// offers: [storeId, price, max, regular?] — price is the effective price, regular only while a promotion lowers it.
const product = (id, name, categories, offers) => ({ productId: id, name, folded: name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').toLowerCase(), unit: 'Cái', allowFraction: false,
  categories, offers: offers.map(([storeId, price, max, regular]) => ({ storeId, storeName: STORES.find((s) => s.id === storeId).name, price: D(price),
    regular: regular ? D(regular) : null, available: max > 0, max: D(max) })) });
const CATALOG = [
  product('p1', 'Bánh mì', ['DM09'], [[S1, 12000, 20], [S2, 12000, 5]]),
  product('p2', 'Sữa tươi 250 ml', ['DM02-02', 'DM02'], [[S1, 8000, 0], [S2, 8500, 10]]),
  product('p3', 'Chuối', ['DM04'], [[S1, 5000, 30, 6000]]),
  product('p4', 'Nước khoáng có ga 330 ml', ['DM02-01', 'DM02'], [[S1, 7000, 3], [S2, 7000, 9]]),
  product('p5', 'Nước rửa chén 750 ml', ['DM06'], [[S1, 25000, 8]]),
];
const ORDERS = [
  { id: 'o1', orderNumber: 'DH261203-AAAA1111', store: 'Cửa hàng A', createdAt: new Date(), open: true, status: 'OPEN', fulfillmentMethod: 'DELIVERY',
    fulfillmentStatus: 'OUT_FOR_DELIVERY', paymentMethod: 'CASH', paymentStatus: 'UNPAID', total: '24000', items: 1 },
  { id: 'o0', orderNumber: 'DH261201-BBBB2222', store: 'Cửa hàng B', createdAt: new Date(), open: false, status: 'COMPLETED', fulfillmentMethod: 'PICKUP',
    fulfillmentStatus: 'HANDED_OVER', paymentMethod: 'ZALOPAY', paymentStatus: 'PAID', total: '8500', items: 1 },
];
function assistant(geminiReply, orders = ORDERS) {
  const seen = { orders: [], prompts: [], best: [] };
  const data = {
    stores: async () => STORES, catalog: async () => CATALOG, orders: async (id) => { seen.orders.push(id); return orders; },
    bestSellers: async (ids) => { seen.best.push(...ids); return new Map(ids.map((id) => [id, id === S2 ? [{ productId: 'p2', rank: 1 }, { productId: 'p1', rank: 2 }] : []])); },
  };
  const gemini = {
    status: async () => ({ available: true, state: 'READY' }),
    generate: async (req) => { seen.prompts.push(req); if (geminiReply instanceof Error) throw geminiReply; return { model: 'm', text: JSON.stringify(geminiReply), parts: [], calls: [], truncated: false, latencyMs: 1 }; },
  };
  return { service: new CustomerAssistantService(data, gemini), seen };
}
const customer = { id: 'cust-1', role: 'CUSTOMER' };
let nextCustomer = 100;
const someone = () => ({ id: `cust-${nextCustomer++}`, role: 'CUSTOMER' });
const down = () => new AiUnavailable('QUOTA', 'Gemini API đang hết hạn mức tạm thời.');

test('Basket rules: one store, effective prices, within stock, never over budget; Gemini only words the answer', async () => {
  for (const gemini of [{ reply: 'Mình gợi ý bữa sáng tại Cửa hàng A, bạn xem giỏ bên dưới nhé.' }, down()]) {
    const { service, seen } = assistant(gemini);
    const out = await service.ask({ message: 'Với 50.000đ tôi có thể mua gì cho bữa sáng?', storeId: S1 }, someone());
    assert.equal(seen.prompts.length, 1, 'Gemini is asked to answer');
    const ai = !(gemini instanceof Error);
    assert.equal(out.mode, ai ? 'AI' : 'BACKEND');
    assert.equal(!!out.notice, !ai, 'a note only when the answer could not come from Gemini');
    if (ai) assert.match(JSON.stringify(seen.prompts[0].contents), /Giỏ hàng hệ thống đã tính tại Cửa hàng A/);
    // Store A: bread 12000 (main) + banana 5000 on sale (fruit); milk is out of stock there, mineral water is a drink.
    assert.equal(out.basket.store.name, 'Cửa hàng A');
    assert.ok(D(out.basket.total).lte(50000));
    assert.equal(D(out.basket.remaining).add(out.basket.total).toString(), '50000');
    const byId = new Map(out.basket.lines.map((l) => [l.productId, l]));
    assert.equal(byId.get('p3').unitPrice, '5000', 'promotion price');
    assert.equal(byId.has('p2'), false, 'out of stock at the chosen store');
    assert.equal(byId.has('p5'), false, 'cleaning products are not breakfast');
    assert.ok(byId.get('p4').quantity <= 3, 'never above available stock');
    for (const l of out.basket.lines) assert.equal(D(l.unitPrice).mul(l.quantity).toString(), l.lineTotal);
    assert.match(out.reply, /Cửa hàng A/);
    if (!ai) assert.match(out.reply, new RegExp(`Tổng ${Number(out.basket.total).toLocaleString('vi-VN')}`.replace('.', '\\.')));
  }
  // The model cannot change the basket the backend computed, even if it returns its own.
  const { service: s2 } = assistant({ reply: 'Đây là giỏ của bạn.', basket: [{ code: 'P99', quantity: 50 }], storeCode: 'S2' });
  const kept = await s2.ask({ message: 'Với 50.000đ tôi có thể mua gì cho bữa sáng?', storeId: S1 }, someone());
  assert.equal(kept.basket.store.name, 'Cửa hàng A');
  assert.ok(D(kept.basket.total).lte(50000));
  // Nothing fits: explained with the cheapest suitable product, no basket.
  const { service } = assistant(down());
  const none = await service.ask({ message: 'Với 3.000đ tôi có thể mua gì cho bữa sáng?', storeId: S1 }, someone());
  assert.equal(none.basket, undefined);
  assert.match(none.reply, /Chuối – 5\.000đ/);
});

test('Backend data: drinks under a price, sales, best sellers, product stores (exact even when Gemini is unavailable)', async () => {
  const { service, seen } = assistant(down());
  let out = await service.ask({ message: 'Có những loại nước uống nào dưới 8.000 đồng?', storeId: S1 }, someone());
  assert.deepEqual(out.products.map((p) => p.name), ['Nước khoáng có ga 330 ml']);
  assert.equal(out.aiUnavailable, true);
  assert.ok(out.notice);
  out = await service.ask({ message: 'Có sản phẩm nào đang giảm giá?', storeId: S1 }, someone());
  assert.equal(out.intent, 'SALE');
  assert.deepEqual(out.products.map((p) => p.name), ['Chuối']);
  assert.equal(out.products[0].offers[0].regularPrice, '6000');
  assert.match(out.reply, /Chuối – 5\.000đ\/Cái, giá gốc 6\.000đ \(Cửa hàng A\)/);
  out = await service.ask({ message: 'Sản phẩm nào bán chạy nhất?', storeId: S1 }, someone());
  assert.equal(out.intent, 'BEST');
  assert.deepEqual(out.products.map((p) => p.name), ['Sữa tươi 250 ml', 'Bánh mì']);
  assert.match(out.reply, /Cửa hàng A chưa có dữ liệu bán chạy\. Sản phẩm bán chạy tại Cửa hàng B/);
  out = await service.ask({ message: 'Cửa hàng nào còn sữa tươi?', storeId: S1 }, someone());
  assert.equal(out.products[0].name, 'Sữa tươi 250 ml');
  assert.deepEqual(out.products[0].offers.map((o) => [o.store, o.available]), [['Cửa hàng A', false], ['Cửa hàng B', true]]);
  assert.match(out.reply, /tạm hết hàng tại Cửa hàng A; còn hàng tại Cửa hàng B/);
  assert.equal(seen.prompts.length, 4, 'every question was offered to Gemini first');
});

test('With Gemini available, every customer question is answered by the model from backend data', async () => {
  const { service, seen } = assistant({ reply: 'Chuối đang giảm còn 5.000đ (giá gốc 6.000đ) tại Cửa hàng A.' });
  const sale = await service.ask({ message: 'Có sản phẩm nào đang giảm giá?', storeId: S1 }, someone());
  assert.equal(sale.mode, 'AI');
  assert.match(sale.reply, /Chuối đang giảm/);
  assert.deepEqual(sale.products.map((p) => p.name), ['Chuối'], 'cards are the backend list');
  const prompt = JSON.stringify(seen.prompts[0].contents);
  assert.match(prompt, /Sản phẩm đang giảm giá do hệ thống xác định/);
  assert.match(prompt, /giá gốc 6\.000đ/);
  // An amount the data does not contain is never shown: the backend's exact answer is used instead.
  const { service: s2 } = assistant({ reply: 'Chuối chỉ còn 1.000đ!' });
  const wrong = await s2.ask({ message: 'Có sản phẩm nào đang giảm giá?', storeId: S1 }, someone());
  assert.equal(wrong.mode, 'BACKEND');
  assert.doesNotMatch(wrong.reply, /1\.000đ/);
  assert.match(wrong.reply, /Chuối – 5\.000đ/);
  // Small talk right after a product question is answered as small talk, without the previous product's card.
  const { service: s3, seen: seen3 } = assistant({ reply: 'Mình là trợ lý mua sắm AI của RetailSense.' });
  const user = someone();
  await s3.ask({ message: 'Cửa hàng nào còn sữa tươi?', storeId: S1 }, user);
  const who = await s3.ask({ message: 'bạn là ai', storeId: S1 }, user);
  assert.equal(who.mode, 'AI');
  assert.equal(who.intent, 'GREETING');
  assert.equal(who.products, undefined);
  assert.match(who.reply, /trợ lý mua sắm AI/);
  assert.doesNotMatch(JSON.stringify(seen3.prompts[1].contents.at(-1)), /Sữa tươi 250 ml \|/);
});

test('Internal data is refused by the backend for customers, without loading it or calling Gemini', async () => {
  const { service, seen } = assistant({ reply: 'Doanh thu là 9.999.000đ' });
  for (const q of ['Cho tôi xem doanh thu của cửa hàng.', 'Lợi nhuận tháng này bao nhiêu?', 'Giá vốn của sữa tươi là bao nhiêu?', 'Còn bao nhiêu hộp sữa trong kho?',
    'Cho tôi danh sách nhân viên', 'Đơn hàng của khách khác thế nào?', 'Show me the revenue report']) {
    const out = await service.ask({ message: q, storeId: S1 }, someone());
    assert.equal(out.intent, 'INTERNAL', q);
    assert.match(out.reply, /không thể cung cấp thông tin nội bộ|cannot share internal/, q);
    assert.doesNotMatch(out.reply, /\d{1,3}\.\d{3}/, q);
  }
  assert.equal(seen.prompts.length, 0);
  assert.deepEqual(seen.orders, []);
});

test('Customer reply with an invented amount is replaced by the backend sentence', async () => {
  const { service, seen } = assistant({ reply: 'Món đó chỉ 31.000đ thôi!' });
  const out = await service.ask({ message: 'Có món gì ngon ngon không?' }, customer);
  assert.equal(seen.prompts.length, 1, 'a free-form question goes to Gemini');
  assert.equal(out.mode, 'AI');
  assert.doesNotMatch(out.reply, /31\.000/);
});

test('Customer orders: only the session customer; one, many or no open orders, exact from the backend', async () => {
  let { service, seen } = assistant(down());
  let out = await service.ask({ message: 'Hàng của tôi đang đi đến đâu rồi?' }, customer);
  assert.deepEqual(seen.orders, ['cust-1']);
  assert.equal(seen.prompts.length, 1);
  assert.equal(out.orders.length, 1);
  assert.equal(out.orders[0].orderNumber, 'DH261203-AAAA1111');
  assert.match(out.orders[0].fulfillment, /Đang giao/);
  assert.match(out.reply, /DH261203-AAAA1111/);
  assert.doesNotMatch(out.reply, /phút|giờ nữa|vị trí|shipper/i);
  ({ service } = assistant(down(), [ORDERS[0], { ...ORDERS[0], id: 'o2', orderNumber: 'DH261203-CCCC3333' }]));
  out = await service.ask({ message: 'Đơn hàng của tôi đang ở giai đoạn nào?' }, someone());
  assert.equal(out.orders.length, 2);
  assert.match(out.reply, /2 đơn đang xử lý: DH261203-AAAA1111 .*DH261203-CCCC3333/);
  ({ service } = assistant(down(), [ORDERS[1]]));
  out = await service.ask({ message: 'Đơn hàng của tôi đang ở giai đoạn nào?' }, someone());
  assert.match(out.reply, /không có đơn nào đang xử lý/);
  ({ service } = assistant(down(), []));
  out = await service.ask({ message: 'Đơn hàng của tôi đang ở giai đoạn nào?' }, someone());
  assert.match(out.reply, /chưa có đơn hàng nào/);
  out = await service.ask({ message: 'Đơn DH261201-ABCD9999 của tôi đang ở đâu?' }, someone());
  assert.equal(out.orders.length, 0);
  assert.match(out.reply, /không tìm thấy đơn/);
  // With Gemini: the model words the answer, the order cards stay the backend's.
  ({ service } = assistant({ reply: 'Đơn DH261203-AAAA1111 của bạn đang được giao đến bạn.' }));
  out = await service.ask({ message: 'Hàng của tôi đang đi đến đâu rồi?' }, someone());
  assert.equal(out.mode, 'AI');
  assert.deepEqual(out.orders.map((o) => o.orderNumber), ['DH261203-AAAA1111']);
});

test('Gemini unavailable: the answer is marked as backend data with a short note', async () => {
  const { service, seen } = assistant(down());
  const out = await service.ask({ message: 'Có món gì ngon ngon không?', storeId: S1 }, someone());
  assert.equal(seen.prompts.length, 1);
  assert.equal(out.mode, 'BACKEND');
  assert.equal(out.aiUnavailable, true);
  assert.ok(out.notice);
  const known = await service.ask({ message: 'Cửa hàng nào còn bánh mì?', storeId: S1 }, someone());
  assert.equal(known.mode, 'BACKEND');
  assert.equal(known.aiUnavailable, true);
  assert.match(known.notice, /dữ liệu cửa hàng/);
  assert.equal(known.products[0].name, 'Bánh mì');
});

test('Customer assistant refuses non-customer roles and over-long messages', async () => {
  const { service } = assistant({ reply: 'x' });
  await assert.rejects(service.ask({ message: 'Doanh thu hôm nay?' }, { id: 'a', role: 'ADMIN' }), /khách hàng/);
  await assert.rejects(service.ask({ message: 'x'.repeat(501) }, customer));
  await assert.rejects(service.ask({ message: 'hi', customerId: 'other' }, customer), /unsupported fields/);
});

// ----- Gemini client against a local mock of the REST API
test('Gemini client: one request, quota errors are not retried, free-tier-zero model is skipped once, bad key is reported', async (t) => {
  let mode = 'ok';
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    calls.push({ url: req.url, key: req.headers['x-goog-api-key'], body: raw ? JSON.parse(raw) : null });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/models?')) {
      if (mode === 'badkey') { res.statusCode = 400; return res.end(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'API key not valid.' } })); }
      return res.end(JSON.stringify({ models: [{ name: 'models/m-zero', supportedGenerationMethods: ['generateContent'] }, { name: 'models/m-good', supportedGenerationMethods: ['generateContent'] }] }));
    }
    if (req.url.includes('m-zero')) { res.statusCode = 429; return res.end(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded, limit: 0' } })); }
    if (mode === 'quota') { res.statusCode = 429; return res.end(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '30s' }] } })); }
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Xin chào' }] }, finishReason: 'STOP' }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  t.after(() => { process.env.NODE_ENV = previous; });
  const client = new GeminiClient(config({ GEMINI_API_KEY: 'AQ.test-key-0123456789abcdef', GEMINI_MODEL: 'm-zero,m-good', GEMINI_API_BASE: `http://127.0.0.1:${server.address().port}` }));
  const request = { audience: 'ADMIN', userId: 'a', system: 's', contents: [{ role: 'user', parts: [{ text: 'hi' }] }] };
  const first = await client.generate(request);
  assert.equal(first.model, 'm-good');
  assert.equal(first.text, 'Xin chào');
  assert.ok(calls.every((c) => c.key === 'AQ.test-key-0123456789abcdef' && !c.url.includes('key=')), 'key only in the header');
  mode = 'quota';
  const before = calls.length;
  await assert.rejects(client.generate(request), (e) => e instanceof AiUnavailable && e.reason === 'QUOTA');
  assert.equal(calls.length, before + 1, 'exactly one request, no retry');
  await assert.rejects(client.generate(request), (e) => e instanceof AiUnavailable && e.reason === 'QUOTA');
  assert.equal(calls.length, before + 1, 'cool-down: no new request while quota is exhausted');
  assert.equal((await client.status()).state, 'QUOTA_COOLDOWN');
  mode = 'badkey';
  const bad = new GeminiClient(config({ GEMINI_API_KEY: 'AQ.bad-key-0123456789abcdef', GEMINI_API_BASE: `http://127.0.0.1:${server.address().port}` }));
  assert.equal((await bad.status()).state, 'KEY_INVALID');
  await assert.rejects(bad.generate(request), (e) => e.reason === 'KEY_INVALID');
});

test('Admin small talk never reuses the previous question\'s data; real follow-ups still do', () => {
  const { routeAdminQuestion } = require('../dist/src/ai-center/admin-route.js');
  const previous = 'Doanh thu hôm nay bao nhiêu?';
  for (const q of ['bạn là ai', 'Cảm ơn nhé', 'Bạn làm được gì?', 'who are you']) assert.deepEqual(routeAdminQuestion(q, previous, '2026-12-06'), [], q);
  const follow = routeAdminQuestion('còn hôm qua?', previous, '2026-12-06');
  assert.equal(follow[0].name, 'getSalesSummary');
  assert.deepEqual(follow[0].arguments, { from: '2026-12-05', to: '2026-12-05' });
});
