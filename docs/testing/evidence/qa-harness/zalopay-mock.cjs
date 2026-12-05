// QA-ONLY MOCK (isolated cloud test environment). Intercepts calls to the ZaloPay Sandbox host
// (not reachable from this environment) so the POS/customer payment state machine can be exercised.
// Behaviour per app_trans_id is read from ~/qa/zp-state.json on every call:
//   { "<app_trans_id>": "paid" | "pending" | "mismatch" | "error" | "notfound" | "failed" }
// Default for query is "pending". Every call is appended to ~/qa/zp-calls.log.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const stateFile = path.join(os.homedir(), 'qa', 'zp-state.json');
const logFile = path.join(os.homedir(), 'qa', 'zp-calls.log');
const realFetch = globalThis.fetch;
const amountsFile = path.join(os.homedir(), 'qa', 'zp-amounts.json');
const amounts = { get: (k) => { try { return JSON.parse(fs.readFileSync(amountsFile, 'utf8'))[k]; } catch { return undefined; } }, set: (k, v) => { let o = {}; try { o = JSON.parse(fs.readFileSync(amountsFile, 'utf8')); } catch {} o[k] = v; fs.writeFileSync(amountsFile, JSON.stringify(o)); } };
let seq = 1000000;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith('https://sb-openapi.zalopay.vn/v2/')) return realFetch(url, init);
  const action = u.split('/').pop();
  const body = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')));
  let state = {};
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
  const id = body.app_trans_id;
  const mode = state[id] ?? 'pending';
  fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), action, id, mode, amount: body.amount }) + '\n');
  const reply = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  if (mode === 'error') throw new TypeError('fetch failed (QA mock: network error)');
  if (action === 'create') {
    amounts.set(id, Number(body.amount));
    if (state.__createFail) return reply({ return_code: 2, sub_return_code: -401, return_message: 'mock invalid' });
    return reply({ return_code: 1, sub_return_code: 1, order_url: 'https://qcgateway.zalopay.vn/openinapp?order=' + encodeURIComponent(id), zp_trans_token: 'mock' });
  }
  if (action === 'query') {
    const amount = amounts.get(id) ?? Number(state.__amount?.[id] ?? 0);
    if (mode === 'paid') return reply({ return_code: 1, sub_return_code: 1, is_processing: false, amount, zp_trans_id: String(state.__trans?.[id] ?? (Date.now() * 100 + (seq++ % 100))) });
    if (mode === 'mismatch') return reply({ return_code: 1, sub_return_code: 1, is_processing: false, amount: amount + 1000, zp_trans_id: String(Date.now() * 100 + (seq++ % 100)) });
    if (mode === 'notfound') return reply({ return_code: 2, sub_return_code: -101, is_processing: false });
    if (mode === 'failed') return reply({ return_code: 2, sub_return_code: 0, is_processing: false });
    return reply({ return_code: 3, sub_return_code: 0, is_processing: true });
  }
  if (action === 'cancel') return reply({ return_code: 1, sub_return_code: 1 });
  return reply({ return_code: 2, sub_return_code: -1 });
};
