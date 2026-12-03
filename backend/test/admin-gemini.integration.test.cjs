const assert = require('node:assert/strict');
const http = require('node:http');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessDate } = require('../dist/src/inventory/expiry.js');

// Mock Gemini REST API: `next(body)` returns the parts of the next answer.
const seen = [];
let next = () => [{ text: 'Dạ.' }];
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
    return res.end(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }));
  }
  res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: next(body) }, finishReason: 'STOP' }] }));
});
const userText = (body) => body.contents.at(-1).parts.map((p) => p.text ?? '').join('');

test('Admin assistant on Gemini: prefetched data in one call, function calling, grounding and quota fallback', async (t) => {
  await new Promise((r) => gemini.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => gemini.close(r)));
  process.env.AI_PROVIDER = 'gemini';
  process.env.GEMINI_API_KEY = 'AQ.integration-test-key-000000000000';
  process.env.GEMINI_MODEL = 'gemini-test-flash-lite';
  process.env.GEMINI_API_BASE = `http://127.0.0.1:${gemini.address().port}`;
  const f = await catalogFixture(t);
  const { ADMIN: admin } = f.cookies;
  const today = businessDate();
  // One valid cash sale today so the revenue source has a figure.
  const unit = await f.fixture('unit', { code: f.code(), name: 'Cái', allowFraction: false });
  const product = await f.fixture('product', { sku: f.code(), name: `Kiểm thử ${f.code()}`, baseUnitId: unit.id, purchaseUnitId: unit.id, createdAt: new Date() });
  await f.fixture('storeProduct', { locationId: f.storeA.id, productId: product.id, sellingPrice: 400 });
  await f.fixture('sale', {
    invoiceNumber: f.code(), locationId: f.storeA.id, soldAt: new Date(`${today}T05:00:00Z`), subtotal: 400, totalAmount: 400, discountAmount: 0,
    status: 'COMPLETED', paymentMethod: 'CASH', isSandbox: false, createdBy: f.ids.user[0], createdAt: new Date(),
    items: { create: { productId: product.id, quantity: 1, unitPrice: 400, lineTotal: 400, costOfGoodsSold: 100 } },
  });
  const call = async (path, method = 'GET', body) => {
    const r = await f.request(path, admin, method, body);
    return { status: r.status, body: await r.json() };
  };
  const status0 = await call('/ai-center/chat/status');
  assert.equal(status0.body.provider, 'GEMINI');
  assert.equal(status0.body.state, 'READY');
  assert.equal(status0.body.available, true);
  const session = (await call('/ai-center/chat/sessions', 'POST', {})).body;
  const ask = async (message) => {
    const r = await call(`/ai-center/chat/sessions/${session.id}/messages`, 'POST', { message });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const audit = await f.prisma.aiAuditEvent.findFirst({ where: { recordId: session.id, action: 'CHAT_ANSWERED' }, orderBy: { createdAt: 'desc' } });
    return { answer: r.body.messages.at(-1), mode: audit.detail.mode, detail: audit.detail };
  };

  await t.test('A routed question is answered with ONE Gemini call from the backend data', async () => {
    let revenue;
    next = (body) => {
      const text = userText(body);
      assert.match(text, /<du_lieu_he_thong>/);
      assert.match(text, /getSalesSummary/);
      revenue = JSON.parse(text.split('\n').find((l) => l.includes('getSalesSummary'))).rows[0]['Doanh thu (VND)'];
      return [{ text: `Doanh thu hôm nay ${today} là ${revenue} VND.` }];
    };
    const before = seen.length;
    const r = await ask('Doanh thu hôm nay là bao nhiêu?');
    assert.equal(seen.length, before + 1);
    assert.equal(r.mode, 'MODEL');
    assert.equal(r.answer.content, `Doanh thu hôm nay ${today} là ${revenue} VND.`);
    assert.deepEqual(r.answer.sources.map((s) => s.tool), ['getSalesSummary']);
    assert.equal(r.detail.provider, 'GEMINI');
  });

  await t.test('Unrouted question: Gemini calls a read-only tool; the thought signature is sent back', async () => {
    let round = 0;
    next = (body) => {
      round++;
      if (round === 1) return [{ functionCall: { name: 'getStockStatus', args: {} }, thoughtSignature: 'sig-123' }];
      const modelTurn = body.contents.at(-2);
      assert.equal(modelTurn.role, 'model');
      assert.equal(modelTurn.parts[0].thoughtSignature, 'sig-123');
      assert.equal(body.contents.at(-1).parts[0].functionResponse.name, 'getStockStatus');
      return [{ text: 'Tình hình hàng hóa đã được tổng hợp ở bảng nguồn bên dưới.' }];
    };
    const r = await ask('Tình hình hàng hóa của chuỗi ra sao?');
    assert.equal(round, 2);
    assert.equal(r.mode, 'MODEL');
    assert.deepEqual(r.answer.sources.map((s) => s.tool), ['getStockStatus']);
  });

  await t.test('An invented number is replaced by the verified source summary', async () => {
    next = () => [{ text: 'Doanh thu hôm qua là 987.654.321 VND.' }];
    const r = await ask('Doanh thu hôm qua bao nhiêu?');
    assert.equal(r.mode, 'VERIFIED_FALLBACK');
    assert.doesNotMatch(r.answer.content, /987/);
  });

  await t.test('Gemini quota exhausted: no retry; routed questions answered from the source tables, others say AI is needed', async () => {
    status = 429;
    const before = seen.length;
    const a = await ask('Doanh thu hôm nay là bao nhiêu?');
    assert.equal(a.mode, 'BACKEND_FALLBACK');
    assert.match(a.answer.content, /AI tạm thời không khả dụng/);
    assert.match(a.answer.content, /doanh thu/i);
    const b = await ask('Phân tích xu hướng giúp tôi');
    assert.equal(b.mode, 'AI_UNAVAILABLE');
    assert.equal(seen.length, before + 1, 'cool-down: no second request to Gemini');
    const st = await call('/ai-center/chat/status');
    assert.equal(st.body.available, true);
    assert.equal(st.body.state, 'QUOTA_COOLDOWN');
    status = 200;
  });
});
