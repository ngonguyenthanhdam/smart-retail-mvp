const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHmac } = require('node:crypto');
require('./test-database.cjs').prepareTestEnvironment();
const { ConfigService } = require('@nestjs/config');
const { catalogFixture } = require('./catalog-fixture.cjs');
const { MomoService } = require('../dist/src/payments/momo.service');
const { PaymentLedger } = require('../dist/src/payments/payment-ledger');
const { MomoGateway } = require('../dist/src/payments/momo-gateway');
const { SalesService } = require('../dist/src/sales/sales.service');
const { momoConfig } = require('../dist/src/payments/momo-config');

test('Sandbox config fails closed and keeps the ordinary POS available', () => {
  assert.equal(momoConfig({}), null);
  const { validateEnvironment } = require('../dist/src/config/environment');
  assert.equal(validateEnvironment({ DATABASE_URL: 'postgresql://localhost/retail', JWT_SECRET: randomUUID(),
    MOMO_ENABLED: 'true' }).MOMO_CONFIG, null);
  const config = {
    MOMO_ENABLED: 'true',
    DATABASE_URL: 'postgresql://localhost/retail_momo_sandbox',
    MOMO_PARTNER_CODE: randomUUID(),
    MOMO_ACCESS_KEY: randomUUID(),
    MOMO_SECRET_KEY: randomUUID(),
    MOMO_IPN_URL: 'https://checkout.example.org/payments/momo/ipn',
    MOMO_REDIRECT_URL: 'http://localhost:3000/sales',
  };
  assert.ok(momoConfig(config));
  const approved = { ...config, MOMO_MODE: 'public_sandbox', MOMO_PARTNER_CODE: 'MOMO',
    FRONTEND_ORIGIN: 'http://127.0.0.1:3100' };
  assert.equal(momoConfig(approved).mode, 'public_sandbox');
  const split = { ...approved, DATABASE_URL: 'postgresql://localhost/retailsense',
    POS_DEMO_DATABASE_URL: 'postgresql://localhost/retailsense_momo_sandbox', JWT_SECRET: randomUUID() };
  const validated = validateEnvironment(split);
  assert.equal(validated.MOMO_CONFIG.mode, 'public_sandbox');
  assert.equal(validated.DATABASE_URL, split.DATABASE_URL);
  for (const override of [{ POS_DEMO_DATABASE_URL: split.DATABASE_URL }, { DATABASE_URL: split.POS_DEMO_DATABASE_URL },
    { POS_DEMO_DATABASE_URL: split.POS_DEMO_DATABASE_URL + '?schema=other' }, { MOMO_MODE: 'merchant_sandbox' },
    { NODE_ENV: 'production' }]) assert.throws(() => validateEnvironment({ ...split, ...override }));
  for (const change of [{ MOMO_PARTNER_CODE: 'other' },
    { FRONTEND_ORIGIN: 'https://remote.example.org' }, { NODE_ENV: 'production' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { DATABASE_URL: 'postgresql://remote.example.org/test_momo_sandbox' }, { DATABASE_URL: 'postgresql://localhost/retailsense' }])
    assert.throws(() => momoConfig({ ...approved, ...change }));
  const disabled = validateEnvironment({ ...config, MOMO_PARTNER_CODE: 'MOMO', JWT_SECRET: randomUUID() });
  assert.equal(disabled.MOMO_CONFIG, null);
  const publicGateway = new MomoGateway(new ConfigService(disabled));
  assert.throws(() => publicGateway.notification({ partnerCode: 'MOMO' }), /unavailable/i);
  for (const change of [
    { MOMO_ENV: 'production' },
    { MOMO_API_URL: 'https://payment.momo.vn' },
    { MOMO_SECRET_KEY: '' },
    { MOMO_IPN_URL: 'http://localhost:3001/payments/momo/ipn' },
    { MOMO_IPN_URL: 'https://test.example.org/admin' },
    { DATABASE_URL: 'postgresql://localhost/retailsense' },
  ])
    assert.throws(() => momoConfig({ ...config, ...change }));
});

test('Query preserves the exact digits of a numeric 64-bit wallet receipt', async t => {
  const partnerCode = 'TEST';
  const row = { partnerCode, id: randomUUID(), amount: 7500 };
  const gateway = new MomoGateway(new ConfigService({ MOMO_CONFIG: { partnerCode,
    mode: 'public_sandbox', accessKey: randomUUID(), secretKey: randomUUID() } }));
  t.mock.method(global, 'fetch', async (_, request) => {
    const { requestId } = JSON.parse(request.body);
    const fields = JSON.stringify({ partnerCode, orderId: row.id, requestId, amount: row.amount, resultCode: 0 });
    return new Response(fields.slice(0, -1) + ',"transId":9007199254740993}');
  });
  assert.deepEqual(await gateway.query(row), { code: 0, transId: '9007199254740993' });
});

test('Real PostgreSQL checkout, simulated MoMo transport and signed callbacks', async (t) => {
  const f = await catalogFixture(t);
  const service = f.app.get(MomoService);
  // Control worker ticks deterministically. HTTP handling and database transactions are real.
  t.mock.method(service, 'wake', () => {});
  const config = {
    partnerCode: randomUUID(),
    secretKey: randomBytes(32).toString('hex'),
    accessKey: randomUUID(),
    redirectUrl: 'http://localhost:3000/sales',
    ipnUrl: 'https://example.test/payments/momo/ipn',
  };
  const calls = [];
  let queryCode = 1000,
    noQr = false,
    interrupt = false,
    queryTrans = 9876543,
    wrongQueryAmount = false, wrongQueryOrder = false;
  const network = global.fetch;
  function sign(fields, keys) {
    const data = { ...fields, accessKey: config.accessKey };
    return createHmac('sha256', config.secretKey)
      .update(keys.map((k) => k + '=' + data[k]).join('&'))
      .digest('hex');
  }
  const amount = 15000;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (new URL(url).hostname !== 'test-payment.momo.vn') {
      assert.equal(new URL(url).hostname, '127.0.0.1');
      return network(url, options);
    }
    const body = JSON.parse(options.body);
    const create = url.endsWith('/create');
    const keys = create
      ? [
          'accessKey',
          'amount',
          'extraData',
          'ipnUrl',
          'orderId',
          'orderInfo',
          'partnerCode',
          'redirectUrl',
          'requestId',
          'requestType',
        ]
      : ['accessKey', 'orderId', 'partnerCode', 'requestId'];
    assert.equal(body.signature, sign(body, keys));
    calls.push({ create, body });
    if (interrupt) throw new Error('simulated network interruption');
    if (create) {
      assert.equal(body.amount, amount);
      assert.equal(body.requestType, 'captureWallet');
      return Response.json({
        ...body,
        signature: undefined,
        resultCode: 0,
        qrCodeUrl: noQr ? undefined : 'momo://app?action=payWithApp&serviceType=qr&isScanQR=true&v=3.0&sid=' +
          Buffer.from(config.partnerCode + '|' + body.orderId).toString('base64url'),
        payUrl: 'https://example.test/must-never-be-rendered',
      });
    }
    return Response.json({
      ...body,
      orderId: wrongQueryOrder ? randomUUID() : body.orderId,
      amount: wrongQueryAmount ? 1 : queryCode === 1005 ? undefined : amount,
      resultCode: queryCode,
      transId: queryTrans,
    });
  });
  const staff = f.cookies.STAFF;
  const actor = await (await f.request('/auth/me', staff)).json();
  const unit = await f.fixture('unit', { code: f.code(), name: 'Piece', allowFraction: false });
  const product = await f.fixture('product', {
    sku: f.code(),
    name: f.code(),
    trackExpiry: false,
    purchaseToBaseRatio: 1,
    baseUnitId: unit.id,
    purchaseUnitId: unit.id,
    createdAt: new Date(),
  });
  const setting = await f.fixture('storeProduct', {
    productId: product.id,
    locationId: f.storeA.id,
    sellingPrice: amount,
    minStockLevel: 1,
  });
  const lot = await f.fixture('inventoryLot', {
    productId: product.id,
    locationId: f.storeA.id,
    quantityOnHand: 2,
    unitCost: 5000,
    receivedDate: new Date(),
    createdAt: new Date(),
  });
  const payload = () => ({
    clientRequestId: randomUUID(),
    items: [{ productId: product.id, quantity: '1' }],
    expectedTotal: String(amount),
  });
  const post = (input, cookie = staff) => f.request('/payments/momo', cookie, 'POST', input);
  const get = (id) => f.prisma.momoPayment.findUniqueOrThrow({ where: { id } });
  const held = (id) => f.prisma.paymentReservation.count({ where: { paymentId: id } });
  const physical = async () =>
    Number(
      (await f.prisma.inventoryLot.findUniqueOrThrow({ where: { id: lot.id } })).quantityOnHand,
    );
  const tick = async (id, worker = service) => {
    await f.prisma.momoPayment.update({ where: { id }, data: { nextCheck: new Date(0) } });
    await worker.runDue();
  };
  const events = async (row, code, overrides = {}, badSignature = false) => {
    const body = {
      partnerCode: config.partnerCode,
      amount,
      orderId: row.id,
      requestId: row.requestId,
      orderType: 'momo_wallet',
      orderInfo: 'RetailSense ' + row.id,
      extraData: '',
      payType: 'qr',
      transId: queryTrans,
      responseTime: Date.now(),
      resultCode: code,
      message: 'notification',
      ...overrides,
    };
    body.signature = badSignature
      ? '0'.repeat(64)
      : sign(body, [
          'accessKey',
          'amount',
          'extraData',
          'message',
          'orderId',
          'orderInfo',
          'orderType',
          'partnerCode',
          'payType',
          'requestId',
          'responseTime',
          'resultCode',
          'transId',
        ]);
    return f.request('/payments/momo/ipn', null, 'POST', body);
  };
  const register = async () => (await f.request('/payments/momo/register', staff)).json();
  assert.deepEqual(await register(), { enabled: false, environment: 'sandbox', active: null });
  assert.equal((await post(payload())).status, 503);
  f.app.get(ConfigService).set('MOMO_CONFIG', { ...config, mode: 'public_sandbox' });
  assert.equal((await register()).enabled, true);
  assert.equal((await post(payload(), f.cookies.STORE_MANAGER)).status, 403);
  assert.equal((await post({ ...payload(), amount: 1 })).status, 400);
  assert.equal((await post({ ...payload(), expectedTotal: '1' })).status, 409);

  const body = payload();
  const duplicate = await Promise.all([post(body), post(body)]);
  assert.deepEqual(
    duplicate.map((r) => r.status),
    [201, 201],
  );
  await service.runDue();
  const row = await get(body.clientRequestId);
  assert.equal(row.status, 'PENDING');
  assert.equal(row.qrData, 'momo://app?action=payWithApp&serviceType=qr&isScanQR=true&v=3.0&sid=' +
    Buffer.from(config.partnerCode + '|' + row.id).toString('base64url'));
  assert.equal(row.amount, amount);
  assert.equal(calls.filter((c) => c.create).length, 1);
  assert.equal(await held(row.id), 1);
  assert.equal(await physical(), 2);
  assert.equal(await f.prisma.sale.count({ where: { createdBy: actor.id } }), 0);
  const stock = await (await f.request('/inventory?productId=' + product.id, staff)).json();
  assert.equal(Number(stock.items[0].sellableQuantity), 1);
  assert.equal((await post({ ...body, expectedTotal: '2' })).status, 409);
  assert.equal((await post(payload())).status, 409);
  const other = await f.fixture('user', {
    roleId: (await f.prisma.role.findUniqueOrThrow({ where: { code: 'STAFF' } })).id,
    locationId: f.storeA.id,
    username: f.code(),
    email: f.code() + '@example.test',
    fullName: 'Other cashier',
    passwordHash: 'disabled-fixture',
    createdAt: new Date(),
  });
  const otherUser = { ...actor, id: other.id, role: 'STAFF', locationId: f.storeA.id };
  await assert.rejects(
    f.app
      .get(SalesService)
      .create({ items: [{ productId: product.id, quantity: '2' }] }, otherUser),
    (err) => err.getResponse().code === 'INSUFFICIENT_STOCK',
  );
  await assert.rejects(
    service.detail(row.id, { ...otherUser, locationId: f.storeB.id }),
    (err) => err.getStatus() === 404,
  );
  assert.equal((await events(row, 0, {}, true)).status, 403);
  assert.equal((await events(row, 0, { amount: 1 })).status, 400);
  assert.equal((await events(row, 0, { requestId: randomUUID() })).status, 400);
  const unknown = randomUUID();
  assert.equal(
    (await events(row, 0, { orderId: unknown, orderInfo: 'RetailSense ' + unknown })).status,
    404,
  );
  assert.equal(await held(row.id), 1);

  // Public-mode notifications cannot settle or release a hold, even when correctly signed.
  assert.equal((await events(row, 0)).status, 204);
  assert.equal((await events(row, 1005)).status, 204);
  await tick(row.id);
  assert.equal((await get(row.id)).paidAt, null);
  assert.equal((await get(row.id)).saleId, null);
  assert.equal(await held(row.id), 1);
  interrupt = true;
  await tick(row.id);
  interrupt = false;
  assert.equal(await held(row.id), 1);
  assert.equal((await get(row.id)).paidAt, null);
  queryCode = 0;
  wrongQueryOrder = true;
  await tick(row.id);
  wrongQueryOrder = false;
  assert.equal((await get(row.id)).paidAt, null);
  wrongQueryAmount = true;
  await tick(row.id);
  wrongQueryAmount = false;
  assert.equal((await get(row.id)).paidAt, null);
  await f.prisma.storeProduct.update({ where: { id: setting.id }, data: { sellingPrice: 20000 } });
  // A fresh worker has no process memory of this checkout.
  const restarted = new MomoService(f.app.get(PaymentLedger), f.app.get(MomoGateway));
  const [ipn] = await Promise.all([events(row, 0), tick(row.id, restarted)]);
  assert.equal(ipn.status, 204);
  const recordSale = f.app.get(SalesService);
  const failOnce = t.mock.method(recordSale, 'record', () => {
    throw new Error('invoice unavailable');
  });
  await tick(row.id);
  failOnce.mock.restore();
  assert.ok((await get(row.id)).paidAt);
  assert.equal((await get(row.id)).saleId, null);
  assert.equal(await held(row.id), 1);
  assert.equal(await physical(), 2);
  assert.equal((await post(payload())).status, 409);
  await Promise.all([tick(row.id, restarted), events(row, 0)]);
  const paid = await get(row.id);
  assert.equal(paid.status, 'PAID');
  assert.equal(await held(row.id), 0);
  assert.equal(await physical(), 1);
  const invoice = await (await f.request('/sales/' + paid.saleId, staff)).json();
  assert.equal((await (await f.request('/payments/momo/receipts/' + paid.saleId, staff)).json()).id, invoice.id);
  assert.equal(invoice.totalAmount, String(amount));
  assert.equal(invoice.momoPayment.transId, String(queryTrans));
  assert.equal(invoice.paymentMethod, 'MOMO');
  for (const path of [`/payments/momo/${row.id}`, `/sales/${paid.saleId}`]) {
    for (const method of ['PATCH', 'DELETE'])
      assert.equal((await f.request(path, f.cookies.ADMIN, method)).status, 404);
  }
  assert.equal((await get(row.id)).status, 'PAID');
  assert.equal(await physical(), 1);
  assert.equal(
    await f.prisma.replenishmentRecommendation.count({
      where: { locationId: f.storeA.id, productId: product.id },
    }),
    1,
  );
  assert.equal((await events(row, 1005)).status, 204);
  assert.equal((await get(row.id)).status, 'PAID');
  assert.equal((await (await f.request('/sales?paymentMethod=MOMO', staff)).json()).total, 1);
  assert.equal((await (await f.request('/sales?paymentMethod=CASH', staff)).json()).total, 0);

  await f.prisma.storeProduct.update({ where: { id: setting.id }, data: { sellingPrice: amount } });
  // Two different registers compete for the last sellable unit.
  f.app.get(ConfigService).set('MOMO_CONFIG', config); // Remaining scenarios exercise merchant IPN.
  const competitors = await Promise.allSettled([
    service.create(payload(), actor),
    service.create(payload(), otherUser),
  ]);
  assert.equal(competitors.filter((r) => r.status === 'fulfilled').length, 1);
  const heldOrder = competitors.find((r) => r.status === 'fulfilled').value;
  assert.equal(await physical(), 1);
  assert.equal(await held(heldOrder.id), 1);
  assert.equal((await events(await get(heldOrder.id), 1006)).status, 204);
  assert.equal(await held(heldOrder.id), 0);

  // A crash after dispatch may lose Create's response. Query + replay uses the same provider IDs.
  interrupt = true;
  const interrupted = payload();
  assert.equal((await post(interrupted)).status, 201);
  await service.runDue();
  interrupt = false;
  queryCode = 1000;
  await tick(interrupted.clientRequestId, restarted);
  const attempts = calls.filter((c) => c.create && c.body.orderId === interrupted.clientRequestId);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].body.requestId, attempts[1].body.requestId);
  assert.equal((await get(interrupted.clientRequestId)).status, 'PENDING');
  queryCode = 1001;
  await tick(interrupted.clientRequestId, restarted);
  assert.equal((await get(interrupted.clientRequestId)).status, 'FAILED');
  assert.equal(await held(interrupted.clientRequestId), 0);
  noQr = true;
  const next = payload();
  assert.equal((await post(next)).status, 201);
  await tick(next.clientRequestId);
  const absentQr = await service.detail(next.clientRequestId, actor);
  assert.equal(absentQr.qr, null);
  assert.equal(absentQr.missingQr, true);
  queryCode = 1005;
  wrongQueryAmount = true;
  await tick(next.clientRequestId);
  assert.equal(await held(next.clientRequestId), 1);
  wrongQueryAmount = false;
  await tick(next.clientRequestId);
  assert.equal((await get(next.clientRequestId)).status, 'EXPIRED');
  assert.equal(await held(next.clientRequestId), 0);
  const cash = await f.create('/sales', 'sale', staff, payload());
  assert.equal(cash.body.paymentMethod, 'CASH');
  assert.equal(await physical(), 0);
  queryTrans++;
  assert.equal((await events(await get(next.clientRequestId), 0)).status, 204);
  await tick(next.clientRequestId);
  const late = await get(next.clientRequestId);
  assert.equal(late.status, 'REVIEW_REQUIRED');
  assert.ok(late.paidAt);
  assert.equal(late.saleId, null);
  assert.equal(await physical(), 0);
});

test('regular staff can settle a demo cart using only the dedicated ledger', async t => {
  const f = await catalogFixture(t);
  const user = await (await f.request('/auth/me', f.cookies.STAFF)).json();
  // Use only the test database. Accessing either ordinary ledger dependency must fail this test.
  const forbidden = new Proxy({}, { get() { throw new Error('Used the ordinary sales ledger'); } });
  const ledger = new PaymentLedger(new ConfigService({ POS_DEMO_DATABASE_URL: process.env.DATABASE_URL }), forbidden, forbidden);
  t.after(() => ledger.onModuleDestroy());
  const actor = ledger.actor(user);
  f.ids.user.push(actor.id);
  assert.notEqual(actor.id, user.id);
  assert.notEqual(actor.id, ledger.actor({ ...user, locationId: f.storeB.id }).id);
  const config = { mode: 'public_sandbox', partnerCode: f.code(), ipnUrl: 'https://sandbox.example.org/payments/momo/ipn',
    redirectUrl: 'http://localhost:3000/sales' };
  let paid = false;
  const gateway = { config, ready: () => config, registerInfo: () => ({}), create: async () => ({ code: 0, qr: 'fixture' }),
    query: async () => paid ? { code: 0, transId: String(Date.now()) } : { code: 1000, transId: null } };
  const service = new MomoService(ledger, gateway);
  t.mock.method(service, 'wake', () => {});
  const unit = await f.fixture('unit', { code: f.code(), name: 'Piece', allowFraction: false });
  const product = await f.fixture('product', { sku: f.code(), name: f.code(), trackExpiry: false, purchaseToBaseRatio: 1,
    baseUnitId: unit.id, purchaseUnitId: unit.id, createdAt: new Date() });
  await f.fixture('storeProduct', { productId: product.id, locationId: f.storeA.id, sellingPrice: 7500, minStockLevel: 0 });
  const lot = await f.fixture('inventoryLot', { productId: product.id, locationId: f.storeA.id, quantityOnHand: 3,
    unitCost: 200, receivedDate: new Date(), createdAt: new Date() });
  const body = { clientRequestId: randomUUID(), items: [{ productId: product.id, quantity: '1' }], expectedTotal: '7500' };
  const tick = async () => {
    await f.prisma.momoPayment.update({ where: { id: body.clientRequestId }, data: { nextCheck: new Date(0) } });
    await service.runDue();
  };
  assert.equal((await service.register(user)).enabled, true);
  await assert.rejects(service.create({ ...body, locationId: f.storeB.id }, user));
  const [first, replay] = await Promise.all([service.create(body, user), service.create(body, user)]);
  assert.equal(first.id, replay.id);
  assert.equal((await service.register(user)).active.id, first.id);
  assert.equal((await f.prisma.user.findUniqueOrThrow({ where: { id: actor.id } })).isActive, false);
  await assert.rejects(service.detail(first.id, { ...user, id: randomUUID() }));
  await tick();
  await tick();
  assert.equal((await service.detail(first.id, user)).saleId, null);
  paid = true;
  await tick();
  await tick();
  await tick();
  const receipt = await ledger.sales.detail((await service.detail(first.id, user)).saleId, user, 'MOMO');
  assert.equal(receipt.totalAmount.toString(), '7500');
  assert.equal(await f.prisma.sale.count({ where: { clientRequestId: first.id } }), 1);
  assert.equal((await f.prisma.inventoryLot.findUniqueOrThrow({ where: { id: lot.id } })).quantityOnHand.toString(), '2');
});
