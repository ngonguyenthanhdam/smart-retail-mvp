'use strict';

// One sandbox order, entirely separate from Nest, its .env files, callbacks and database.
const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const path = require('node:path');

const { qrFormat, sandboxUrl } = require('../backend/src/payments/momo-qr.cjs');
const { callbackUrls } = require('../backend/src/payments/momo-callbacks.cjs');

const root = path.resolve(__dirname, '..');
const directory = path.join(root, '.local', 'momo-public-sandbox-probe');
const sample = 'https://raw.githubusercontent.com/momo-wallet/payment/255f34027f3494c16018babb79dc1fc12dbe8e52/nodejs/MoMo.js';
const origin = 'https://test-payment.momo.vn';
const amount = 7500;
const currentRun = '7500';
const createKeys = ['accessKey', 'amount', 'extraData', 'ipnUrl', 'orderId', 'orderInfo', 'partnerCode', 'redirectUrl', 'requestId', 'requestType'];
const responseKeys = ['accessKey', 'amount', 'message', 'orderId', 'partnerCode', 'payUrl', 'requestId', 'responseTime', 'resultCode'];
const queryKeys = ['accessKey', 'orderId', 'partnerCode', 'requestId'];
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function publicExampleKeys() {
  const response = await fetch(sample, { redirect: 'error', signal: AbortSignal.timeout(32000) });
  if (!response.ok) throw new Error('GitHub sample HTTP ' + response.status);
  const source = await response.text();
  // Read only the three literals in the pinned example. Never execute downloaded JavaScript.
  function literal(name) {
    const match = source.match(new RegExp('^var ' + name + ' = "([A-Za-z0-9_-]+)";', 'm'));
    if (!match) throw new Error('Unexpected format in the official sample.');
    return match[1];
  }
  const partnerCode = literal('partnerCode');
  if (partnerCode !== 'MOMO') throw new Error('Unexpected sample partner.');
  return { partnerCode, accessKey: literal('accessKey'), secretKey: literal('secretkey') };
}

function sign(keys, fields, names) {
  const values = { ...fields, accessKey: keys.accessKey };
  const raw = names.map(name => {
    if (typeof values[name] !== 'string' && !Number.isSafeInteger(values[name])) {
      throw new Error('Invalid signature field: ' + name);
    }
    return name + '=' + values[name];
  }).join('&');
  return createHmac('sha256', keys.secretKey).update(raw, 'utf8').digest('hex');
}

async function post(operation, keys, fields, names) {
  const response = await fetch(origin + '/v2/gateway/api/' + operation, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(32000),
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ ...fields, lang: 'vi', signature: sign(keys, fields, names) }),
  });
  let data;
  try {
    data = JSON.parse(await response.text(), (name, value, context) =>
      name === 'transId' && typeof value === 'number' ? context.source : value);
  } catch {
    throw new Error('HTTP ' + response.status + ' without readable MoMo JSON. Outcome unknown.');
  }
  if (!data || !Number.isInteger(data.resultCode)) {
    throw new Error('HTTP ' + response.status + ' without a MoMo resultCode. Outcome unknown.');
  }
  return { http: response.status, data };
}

function assess(operation, keys, order, requestId, { http, data }, receiptId) {
  let message = typeof data.message === 'string' ? data.message : '';
  for (const key of [keys.accessKey, keys.secretKey]) message = message.replaceAll(key, '[redacted]');
  message = message.replace(/https?:\/\/\S+|\b[\da-f]{64}\b/gi, '[redacted]').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 320);
  const expected = { partnerCode: keys.partnerCode, orderId: order.orderId, requestId, amount: order.amount };
  const references = Object.fromEntries(Object.entries(expected).map(([name, value]) => {
    if (data[name] == null) return [name, 'missing'];
    const match = data[name] === value || (name === 'amount' && data[name] === String(value));
    return [name, match ? 'match' : 'mismatch'];
  }));
  const referencesMatch = Object.values(references).every(status => status === 'match');
  const result = { http, resultCode: data.resultCode, message, references, referencesMatch };
  if (operation === 'create') {
    result.payUrl = data.payUrl ? (sandboxUrl(data.payUrl) ? 'sandbox-url' : 'unrecognized') : 'absent';
    result.qrCodeUrl = qrFormat(data.qrCodeUrl, order.amount, order.orderId, keys.partnerCode);
  } else {
    result.verifiedByQuery = false;
  }
  if (data.signature !== undefined) {
    if (operation !== 'create' || typeof data.signature !== 'string' || !/^[0-9a-f]{64}$/i.test(data.signature)
        || !timingSafeEqual(Buffer.from(data.signature, 'hex'), Buffer.from(sign(keys, data, responseKeys), 'hex'))) {
      throw new Error('Unverified response signature. HTTP ' + http + ', resultCode ' + data.resultCode);
    }
  }
  if (http < 200 || http >= 300 || data.resultCode !== 0 || !referencesMatch) return result;
  if (operation === 'create') {
    result.created = true;
  } else {
    const id = String(data.transId ?? '');
    if (!/^[1-9]\d{0,18}$/.test(id) || (typeof data.transId === 'number' && !Number.isSafeInteger(data.transId))) return result;
    result.transId = id;
    result.payType = data.payType === 'qr' ? 'qr' : data.payType === 'web' ? 'web' : 'other/unspecified';
    if (receiptId) result.receiptMatches = receiptId === id;
    result.verifiedByQuery = result.receiptMatches === true;
  }
  return result;
}

async function save(name, data) {
  await fs.writeFile(path.join(directory, name), JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
async function read(name) {
  return JSON.parse(await fs.readFile(path.join(directory, name), 'utf8'));
}

async function render(payload, filename = path.join(directory, 'qr.png')) {
  const frontend = createRequire(path.join(root, 'frontend/package.json'));
  const { QRCodeSVG } = frontend('qrcode.react');
  const svg = frontend('react-dom/server').renderToStaticMarkup(frontend('react').createElement(QRCodeSVG, {
    value: payload, size: 480, level: 'M', marginSize: 4,
  }));
  const sharp = createRequire(path.join(root, 'backend/package.json'))('sharp');
  await sharp(Buffer.from(svg)).png().toFile(filename);
  console.log(filename);
}

async function checkPreviousOrder(folder, required) {
  let previous;
  try { previous = await read(path.join(folder, 'order.json')); }
  catch (error) { if (!required && error.code === 'ENOENT') return; throw error; }
  const reports = (await fs.readdir(path.join(directory, folder))).filter(name => name.startsWith('query-') && name.endsWith('.json'));
  const results = await Promise.all(reports.map(name => read(path.join(folder, name))));
  const [last] = results.filter(result => result.orderId === previous.orderId)
    .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt));
  // An expired order may omit amount. Require all three identifiers for this terminal observation.
  if (last?.http !== 200 || last.resultCode !== 1005 || last.references?.partnerCode !== 'match'
      || last.references.orderId !== 'match' || last.references.requestId !== 'match'
      || !['missing', 'match'].includes(last.references.amount)) {
    throw new Error('Previous sandbox order has no correlated terminal Query.');
  }
}

async function main([command, receiptId, ...extra]) {
  const old = command === 'query-old';
  const acceptance = ['create-acceptance', 'query-acceptance', 'qr-acceptance'].includes(command);
  const operation = old ? 'query' : acceptance ? command.split('-')[0] : command;
  const run = old ? '' : acceptance ? 'acceptance' : currentRun;
  if (extra.length || !['create', 'query', 'qr'].includes(operation)
      || (receiptId !== undefined && (operation !== 'query' || !/^[1-9]\d{0,18}$/.test(receiptId)))) {
    throw new Error('Use create, qr, query [walletTransId], query-old, or create/qr/query with the -acceptance suffix.');
  }
  if (operation === 'qr') {
    const evidence = await read(path.join(run, 'create.json'));
    const order = await read(path.join(run, 'order.json'));
    const format = qrFormat(evidence.qrPayload, order.amount, order.orderId, 'MOMO');
    if (!evidence.created || !evidence.referencesMatch || evidence.orderId !== order.orderId
        || evidence.requestId !== order.requestId || order.amount !== amount || evidence.amount !== amount
        || ['absent', 'unrecognized'].includes(format)) {
      throw new Error('This order has no validated QR payload.');
    }
    return render(evidence.qrPayload, path.join(directory, run, 'qr.png'));
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('TLS verification is required.');
  await fs.mkdir(path.join(directory, run), { recursive: true });
  let callbacks;
  let order;
  if (operation === 'create') {
    await checkPreviousOrder(acceptance ? currentRun : '', acceptance);
    callbacks = callbackUrls(process.env.MOMO_IPN_URL, process.env.MOMO_REDIRECT_URL);
  }
  const keys = await publicExampleKeys();
  if (operation === 'create') {
    order = { orderId: 'RS-Probe-' + randomUUID(), requestId: randomUUID(), amount, startedAt: new Date().toISOString() };
    // Claim before POST so a crash, timeout or concurrent invocation cannot create a second order.
    await save(path.join(run, 'order.json'), order);
  } else {
    order = await read(path.join(run, 'order.json'));
    if (order.amount !== (old ? 50000 : amount) || !order.orderId?.startsWith('RS-Probe-') || !uuidPattern.test(order.orderId.slice(9))) {
      throw new Error('Invalid local probe order.');
    }
  }
  const requestId = operation === 'create' ? order.requestId : randomUUID();
  const fields = { orderId: order.orderId, requestId, partnerCode: keys.partnerCode };
  if (operation === 'create') Object.assign(fields, {
    amount, orderInfo: 'RetailSense sandbox probe',
    ...callbacks,
    requestType: 'captureWallet', extraData: '', autoCapture: true,
  });
  console.log(JSON.stringify({ operation, orderId: order.orderId, requestId, amount: order.amount }));
  const response = await post(operation, keys, fields, operation === 'create' ? createKeys : queryKeys);
  const filename = operation === 'create' ? 'create.json' : 'query-' + requestId + '.json';
  // Keep provider fields separate from the local expectations, even for an error response.
  const names = ['partnerCode', 'orderId', 'requestId', 'amount', 'transId', 'payType', 'responseTime'];
  if (operation === 'create') names.push('qrCodeUrl', 'payUrl');
  const returned = Object.fromEntries(names.filter(name => Object.hasOwn(response.data, name)).map(name => [name, response.data[name]]));
  await save(path.join(run, 'response-' + filename), { http: response.http, resultCode: response.data.resultCode,
    receivedAt: new Date().toISOString(), requestId, returned });
  const result = assess(operation, keys, order, requestId, response, receiptId);
  console.log(JSON.stringify(result));
  // Retain even an unfamiliar QR for offline inspection. Only render recognized formats.
  const qrPayload = result.created && typeof response.data.qrCodeUrl === 'string' ? response.data.qrCodeUrl : undefined;
  await save(path.join(run, filename), { orderId: order.orderId, amount: order.amount, requestId, checkedAt: new Date().toISOString(), ...result, qrPayload });
  if (qrPayload && !['absent', 'unrecognized'].includes(result.qrCodeUrl))
    await render(qrPayload, path.join(directory, run, 'qr.png'));
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.code === 'EEXIST' ? 'Probe evidence already exists. Create will not be retried.' : error.message);
  if (error.cause?.code) console.error(error.cause.code);
  process.exitCode = 1;
});
module.exports = { assess, qrFormat, sign, createKeys, queryKeys, main, render };
