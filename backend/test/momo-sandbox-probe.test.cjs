const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { assess, qrFormat, sign, createKeys, queryKeys, render } = require('../../scripts/momo-sandbox-probe.cjs');

const keys = { partnerCode: 'TEST', accessKey: 'fixture-access', secretKey: 'fixture-secret' };
const order = { orderId: 'fixture-order', amount: 1000 };
const data = { ...order, partnerCode: keys.partnerCode, requestId: 'req', resultCode: 0, message: 'OK' };
function check(operation, changes = {}, receiptId, http = 200) {
  return assess(operation, keys, order, 'req', { http, data: { ...data, ...changes } }, receiptId);
}

test('Create and Query use the V2 canonical field orders and UTF-8', () => {
  const fields = { ...data, extraData: '', ipnUrl: 'i', redirectUrl: 'r', requestType: 'captureWallet', orderInfo: 'thử' };
  const digest = raw => createHmac('sha256', keys.secretKey).update(raw, 'utf8').digest('hex');
  assert.equal(sign(keys, fields, createKeys), digest('accessKey=fixture-access&amount=1000&extraData=&ipnUrl=i&orderId=fixture-order&orderInfo=thử&partnerCode=TEST&redirectUrl=r&requestId=req&requestType=captureWallet'));
  assert.equal(sign(keys, fields, queryKeys), digest('accessKey=fixture-access&orderId=fixture-order&partnerCode=TEST&requestId=req'));
});

test('A payment link and a successful Create do not establish QR or settlement', () => {
  const result = check('create', { payUrl: 'https://test-payment.momo.vn/v2/gateway/pay?t=example' });
  assert.equal(result.created, true);
  assert.equal(result.payUrl, 'sandbox-url');
  assert.equal(result.qrCodeUrl, 'absent');
  assert.equal(result.verifiedByQuery, undefined);
  assert.equal(check('create', { qrCodeUrl: 'new format' }).qrCodeUrl, 'unrecognized');
  assert.throws(() => check('create', { signature: 'invalid' }), /signature/);
});

test('Recognizes the documented dynamic EMV sample and rejects altered amounts and checksums', () => {
  // Public payload in the MoMo One-Time Payments documentation, never sent to a service.
  const payload = '00020101021226110007vn.momo38260010A0000007270208QRIBFTTA5303704540410005802VN62480515MMTCfKWQmuH5nQR0825Thank you for your purcha6304B293';
  assert.equal(qrFormat(payload, 1000), 'dynamic-emv');
  assert.equal(qrFormat(payload, 50000), 'unrecognized');
  assert.equal(qrFormat(payload.slice(0, -1) + '0', 1000), 'unrecognized');
  assert.equal(qrFormat('https://payment.momo.vn/v2/gateway/pay', 1000), 'unrecognized');
});

test('Query requires a successful correlated response, a positive transId and an agreeing receipt if supplied', () => {
  const transId = '123456789012345678';
  for (const changes of [{ resultCode: 1000 }, { orderId: 'other' }, { partnerCode: 'OTHER' },
    { requestId: 'different' }, { amount: 999 }, { transId: 0 }, { transId: Number(transId) }]) {
    assert.equal(check('query', { transId, ...changes }).verifiedByQuery, false);
  }
  assert.equal(check('query', { transId }, undefined, 503).verifiedByQuery, false);
  assert.equal(check('query', { transId }, '987').verifiedByQuery, false);
  assert.equal(check('query', { transId }).verifiedByQuery, false);
  const expired = check('query', { resultCode: 1005, amount: undefined });
  assert.equal(expired.references.amount, 'missing');
  assert.equal(expired.referencesMatch, false);
  assert.equal(expired.verifiedByQuery, false);
  const confirmed = check('query', { transId, payType: 'qr' }, transId);
  assert.equal(confirmed.verifiedByQuery, true);
  assert.equal(confirmed.receiptMatches, true);
  assert.equal(confirmed.payType, 'qr');
});

test('Only the scan URI in qrCodeUrl bound to this partner and order is eligible', () => {
  const sid = Buffer.from(keys.partnerCode + '|' + order.orderId).toString('base64url');
  const qr = 'momo://app?action=payWithApp&serviceType=qr&isScanQR=true&v=3.0&sid=' + sid;
  assert.equal(check('create', { qrCodeUrl: qr }).qrCodeUrl, 'momo-scan');
  assert.equal(check('create', { deeplink: qr, payUrl: qr }).qrCodeUrl, 'absent');
  for (const invalid of [qr + '&sid=' + sid, qr + 'x', qr.replace('=true', '=false'), qr + '#other']) {
    assert.equal(check('create', { qrCodeUrl: invalid }).qrCodeUrl, 'unrecognized');
  }
});

test('The documented QR data renders as a 480px PNG offline', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'retailsense-qr-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'qr.png');
  await render('https://test-payment.momo.vn/v2/gateway/app?t=fixture', filename);
  const meta = await require('sharp')(filename).metadata();
  assert.equal(meta.format, 'png');
  assert.equal(meta.width, 480);
  assert.equal(meta.height, 480);
});

test('CLI preserves an unfamiliar QR offline and prevents a second Create', async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'retailsense-probe-test-'));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const scripts = path.join(workspace, 'scripts');
  await fs.mkdir(scripts);
  const script = path.join(scripts, 'momo-sandbox-probe.cjs');
  const paymentDir = path.join(workspace, 'backend/src/payments');
  await fs.mkdir(paymentDir, { recursive: true });
  await fs.copyFile(require.resolve('../src/payments/momo-qr.cjs'), path.join(paymentDir, 'momo-qr.cjs'));
  await fs.copyFile(require.resolve('../src/payments/momo-callbacks.cjs'), path.join(paymentDir, 'momo-callbacks.cjs'));
  await fs.copyFile(require.resolve('../../scripts/momo-sandbox-probe.cjs'), script);
  const { main } = require(script);
  const qrCodeUrl = 'fixture-unknown-format';
  const requests = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.startsWith('https://raw.githubusercontent.com/momo-wallet/payment/')) {
      return new Response('var partnerCode = "MOMO";\nvar accessKey = "fixture-access";\nvar secretkey = "fixture-secret";');
    }
    assert.equal(url, 'https://test-payment.momo.vn/v2/gateway/api/create');
    const { orderId, requestId, amount, partnerCode } = JSON.parse(options.body);
    requests.push(requestId);
    return Response.json({ orderId, requestId, amount, partnerCode, resultCode: 0, qrCodeUrl });
  });
  const output = t.mock.method(console, 'log', () => {});
  const history = path.join(workspace, '.local/momo-public-sandbox-probe');
  await fs.mkdir(history, { recursive: true });
  const oldOrder = { orderId: 'previous-order', amount: 50000 };
  await fs.writeFile(path.join(history, 'order.json'), JSON.stringify(oldOrder));
  const terminal = { ...oldOrder, checkedAt: '2026-11-25T15:00:00Z', http: 200, resultCode: 1005 };
  await fs.writeFile(path.join(history, 'query-1.json'), JSON.stringify(terminal));
  await assert.rejects(main(['create']), /no correlated terminal Query/);
  assert.equal(requests.length, 0);
  await fs.writeFile(path.join(history, 'query-2.json'), JSON.stringify({ ...terminal, checkedAt: '2026-11-25T16:00:00Z',
    references: { partnerCode: 'match', orderId: 'match', requestId: 'match', amount: 'missing' } }));
  const savedCallback = process.env.MOMO_IPN_URL;
  const savedRedirect = process.env.MOMO_REDIRECT_URL;
  t.after(() => {
    if (savedCallback === undefined) delete process.env.MOMO_IPN_URL;
    else process.env.MOMO_IPN_URL = savedCallback;
    if (savedRedirect === undefined) delete process.env.MOMO_REDIRECT_URL;
    else process.env.MOMO_REDIRECT_URL = savedRedirect;
  });
  process.env.MOMO_IPN_URL = 'https://unroutable.invalid/payments/momo/ipn';
  process.env.MOMO_REDIRECT_URL = 'http://127.0.0.1:3100/sales';
  await assert.rejects(main(['create']), /public HTTPS/);
  assert.equal(requests.length, 0);
  process.env.MOMO_IPN_URL = 'https://checkout.example.org/payments/momo/ipn';
  await main(['create']);
  await assert.rejects(main(['create']), { code: 'EEXIST' });
  await assert.rejects(main(['qr']), /no validated QR/);
  const result = JSON.parse(await fs.readFile(path.join(workspace, '.local/momo-public-sandbox-probe/7500/create.json'), 'utf8'));
  assert.deepEqual(requests, [result.requestId]);
  assert.equal(result.qrCodeUrl, 'unrecognized');
  assert.equal(result.amount, 7500);
  assert.equal(result.qrPayload, qrCodeUrl);
  assert.doesNotMatch(JSON.stringify(output.mock.calls.map(call => call.arguments)), /fixture-(access|secret|unknown)/);
  await assert.rejects(main(['create-acceptance']), /no correlated terminal Query/);
  await fs.writeFile(path.join(history, '7500/query-terminal.json'), JSON.stringify({
    ...terminal, orderId: result.orderId, references: { partnerCode: 'match', orderId: 'match', requestId: 'match', amount: 'missing' },
  }));
  await main(['create-acceptance']);
  await assert.rejects(main(['create-acceptance']), { code: 'EEXIST' });
  const later = JSON.parse(await fs.readFile(path.join(history, 'acceptance/order.json'), 'utf8'));
  assert.notEqual(later.orderId, result.orderId);
  assert.equal(requests.length, 2);
});
