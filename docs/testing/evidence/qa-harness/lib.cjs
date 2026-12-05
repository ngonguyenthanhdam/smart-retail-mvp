// QA harness: minimal API client + result recorder for the isolated QA environment.
const fs = require('node:fs');
const path = require('node:path');
const API = process.env.QA_API || 'http://localhost:3001';
const ORIGIN = 'http://localhost:3000';
const results = [];
const outFile = process.env.QA_OUT;
async function req(method, p, { body, cookie, origin = ORIGIN, headers = {}, raw = false } = {}) {
  const h = { ...headers };
  if (origin) h.origin = origin;
  if (cookie) h.cookie = cookie;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = typeof body === 'string' ? body : JSON.stringify(body); }
  const t0 = performance.now();
  const r = await fetch(API + p, { method, headers: h, body: payload, redirect: 'manual' });
  const ms = Math.round(performance.now() - t0);
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  const setCookie = r.headers.getSetCookie?.() ?? [];
  return { status: r.status, body: json, ms, headers: r.headers, setCookie, raw: raw ? text : undefined };
}
async function login(identifier, password) {
  const r = await req('POST', '/auth/login', { body: { identifier, password } });
  if (r.status !== 200) throw new Error(`login ${identifier} -> ${r.status} ${JSON.stringify(r.body)}`);
  const c = r.setCookie.map((s) => s.split(';')[0]).join('; ');
  return { cookie: c, user: r.body };
}
function record(id, module, feature, role, type, steps, expected, actual, pass, evidence = 'API (isolated QA env)', bug = '') {
  const status = pass === null ? 'BLOCKED' : pass ? 'PASS' : 'FAIL';
  results.push({ id, module, feature, role, type, steps, expected, actual: typeof actual === 'string' ? actual : JSON.stringify(actual).slice(0, 300), status, evidence, bug });
  console.log(`${status.padEnd(5)} ${id} ${feature} :: ${typeof actual === 'string' ? actual : JSON.stringify(actual).slice(0, 160)}`);
}
function save() { if (outFile) fs.writeFileSync(outFile, JSON.stringify(results, null, 1)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { execFileSync } = require('node:child_process');
function sql(q, db = 'retailsense_qa') {
  return execFileSync('psql', ['-h', 'localhost', '-U', 'postgres', '-d', db, '-tAF', '\t', '-c', q], { encoding: 'utf8' }).trim();
}
module.exports = { req, login, record, save, results, sleep, sql, API };
