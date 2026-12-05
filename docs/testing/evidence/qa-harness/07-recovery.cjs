const { req, login, record, save, sql, sleep } = require('./lib.cjs');
const { execSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const sh = (c) => { try { return execSync(c, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return String(e.stdout) + String(e.stderr); } };
const startBackend = () => { const p = spawn('bash', ['-c', 'cd /root/qa/repo/backend && exec node --require /root/qa/tools/zalopay-mock.cjs dist/src/main.js >> /root/qa/logs/svc-backend.log 2>&1'], { detached: true, stdio: 'ignore' }); p.unref(); };
const waitUp = async () => { for (let i = 0; i < 40; i++) { try { if ((await fetch('http://localhost:3001/health')).ok) return true; } catch {} await sleep(500); } return false; };
(async () => {
  const ctx = JSON.parse(fs.readFileSync('/root/qa/ctx.json', 'utf8'));
  let admin = await login('qa.admin', process.env.QA_ADMIN_PASSWORD);
  await req('POST', '/users', { cookie: admin.cookie, body: { username: 'qa_staff_a4', password: process.env.QA_PASSWORD, email: 'qa_staff_a4@retailsense.test', fullName: 'QA a4', role: 'STAFF', locationId: sql("select id from locations where code='FC-ST01'") } });
  // ML down
  sh("pkill -f 'uvicorn app:app'"); await sleep(1500);
  let r = await req('POST', '/forecasts/runs', { cookie: admin.cookie, body: { horizonMonths: 1 } });
  const m = await req('GET', '/forecasts/data/model', { cookie: admin.cookie });
  record('REC-01', 'Recovery', 'ML service down → forecast request fails cleanly, nothing half-saved', 'ADMIN', 'Fault injection', 'stop FastAPI; POST /forecasts/runs', 'Run stored as FAILED with errorCode MODEL_UNAVAILABLE; no RUNNING run left', `${r.status} ${r.body.status} ${r.body.errorCode ?? sql(`select metrics->>'errorCode' from forecast_runs where id='${r.body.id}'`)} running=${sql("select count(*) from forecast_runs where status not in ('COMPLETED','FAILED')")}`, r.body.status === 'FAILED' && sql("select count(*) from forecast_runs where status not in ('COMPLETED','FAILED')") === '0', 'API + fault injection');
  spawn('bash', ['-c', 'cd /root/qa/repo/ml-service && exec .venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8000 >> /root/qa/logs/svc-ml.log 2>&1'], { detached: true, stdio: 'ignore' }).unref();
  await sleep(4000);
  r = await req('POST', '/forecasts/runs', { cookie: admin.cookie, body: { horizonMonths: 1 } });
  record('REC-02', 'Recovery', 'Forecasting works again after ML restart (no backend restart)', 'ADMIN', 'Recovery', 'restart FastAPI; POST /forecasts/runs', '201', `${r.status}`, r.status === 201);
  // DB down
  sh("su postgres -c '/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pg/data stop -m fast'");
  r = await req('GET', '/products', { cookie: admin.cookie });
  const lg = await req('POST', '/auth/login', { body: { identifier: 'qa.admin', password: process.env.QA_ADMIN_PASSWORD } });
  record('REC-03', 'Recovery', 'Database down → clear 503, no stack trace or SQL leaked', 'ADMIN', 'Fault injection', 'stop PostgreSQL; GET /products; login', '503 DATABASE_UNAVAILABLE with generic message (OBS-05)', `${r.status} ${JSON.stringify(r.body).slice(0, 120)} | login ${lg.status} ${JSON.stringify(lg.body).slice(0, 80)}`, r.status === 503 && lg.status === 503 && !/ECONNREFUSED|prisma|at \w+/i.test(JSON.stringify(r.body)) && !/ECONNREFUSED|prisma/i.test(JSON.stringify(lg.body)));
  sh("su postgres -c \"/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pg/data -l /tmp/pg/log -o '-p 5432 -k /tmp' start\""); await sleep(2500);
  r = await req('GET', '/products', { cookie: admin.cookie });
  record('REC-04', 'Recovery', 'Backend recovers by itself when database returns', 'ADMIN', 'Recovery', 'start PostgreSQL; GET /products', '200', `${r.status}`, r.status === 200);
  // Backend restart during a pending ZaloPay payment
  const s3 = await login('qa_staff_a4', process.env.QA_PASSWORD);
  const pay = (await req('POST', '/payments/zalopay', { cookie: s3.cookie, body: { clientRequestId: randomUUID(), items: [{ productId: ctx.P, quantity: '1' }] } })).body;
  sh("pkill -f 'dist/src/main.js'"); await sleep(1500);
  fs.writeFileSync('/root/qa/zp-state.json', JSON.stringify({ [pay.reference]: 'paid' }));
  startBackend(); const up = await waitUp();
  let st = '';
  for (let i = 0; i < 25; i++) { await sleep(1000); st = sql(`select status from payments where id='${pay.id}'`); if (st === 'PAID') break; }
  record('REC-05', 'Recovery', 'Backend restart while QR is pending → payment reconciled after restart, one invoice', 'STAFF', 'Recovery', 'kill backend; gateway reports paid; restart', 'PAID with 1 sale', `up=${up} ${st} sales=${sql(`select count(*) from sales where id=(select sale_id from payments where id='${pay.id}')`)}`, st === 'PAID' && sql(`select count(*) from sales where id=(select sale_id from payments where id='${pay.id}')`) === '1');
  fs.writeFileSync('/root/qa/zp-state.json', '{}');
  // session survives backend restart (stateless JWT)
  r = await req('GET', '/auth/me', { cookie: s3.cookie });
  record('REC-06', 'Recovery', 'Logged-in session still valid after backend restart', 'STAFF', 'Recovery', 'GET /auth/me after restart', '200', `${r.status}`, r.status === 200);
  save();
})().catch((e) => { console.error(e); save(); process.exit(1); });
