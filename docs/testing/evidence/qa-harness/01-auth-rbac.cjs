// Auth, registration, RBAC matrix, store scope, IDOR, CSRF/origin, JWT, cookies, CORS, error leakage.
const { req, login, record, save, sql } = require('./lib.cjs');
const PW = process.env.QA_PASSWORD;
(async () => {
  const L = Object.fromEntries(sql("select code,id from locations").split('\n').map((l) => l.split('\t')));
  // ---------------- 5.1 login/logout
  let r = await req('POST', '/auth/login', { body: { identifier: 'qa.admin', password: process.env.QA_ADMIN_PASSWORD } });
  const cookieHdr = r.setCookie.join(' | ');
  record('AUTH-01', 'Auth', 'Login correct credentials', 'ADMIN', 'Functional', 'POST /auth/login', '200 + HttpOnly SameSite cookie', `${r.status} cookie=${/HttpOnly/i.test(cookieHdr)} samesite=${(cookieHdr.match(/SameSite=\w+/i) || [''])[0]}`, r.status === 200 && /HttpOnly/i.test(cookieHdr) && /SameSite=(Lax|Strict)/i.test(cookieHdr));
  const admin = await login('qa.admin', process.env.QA_ADMIN_PASSWORD);
  r = await req('POST', '/auth/login', { body: { identifier: 'qa.admin', password: 'wrong-password-123' } });
  record('AUTH-02', 'Auth', 'Wrong password', 'Anonymous', 'Negative', 'POST /auth/login wrong pw', '401 generic message', `${r.status} ${r.body.message}`, r.status === 401);
  const r2 = await req('POST', '/auth/login', { body: { identifier: 'no.such.user', password: 'wrong-password-123' } });
  record('AUTH-03', 'Auth', 'Unknown account — same message as wrong password (no enumeration)', 'Anonymous', 'Security', 'POST /auth/login unknown user', '401 identical message', `${r2.status} ${r2.body.message}`, r2.status === 401 && r2.body.message === r.body.message);
  for (const [id, body, label] of [['AUTH-04', {}, 'empty body'], ['AUTH-05', { identifier: '', password: '' }, 'blank fields'], ['AUTH-06', { identifier: 'x'.repeat(300), password: 'a' }, 'over-long identifier'], ['AUTH-07', { identifier: { $ne: null }, password: { $ne: null } }, 'object injection'], ['AUTH-08', { identifier: "' OR 1=1 --", password: "' OR 1=1 --" }, 'SQL injection string']]) {
    const x = await req('POST', '/auth/login', { body });
    record(id, 'Auth', `Login rejects ${label}`, 'Anonymous', 'Negative/Security', `POST /auth/login ${label}`, '401, no stack trace', `${x.status} ${JSON.stringify(x.body).slice(0, 120)}`, x.status === 401 && !/at |prisma|stack/i.test(JSON.stringify(x.body)));
  }
  const malformed = await req('POST', '/auth/login', { body: '{"identifier":', headers: {} });
  record('AUTH-09', 'Auth', 'Malformed JSON body', 'Anonymous', 'Negative', 'POST invalid JSON', '400 without internals', `${malformed.status} ${JSON.stringify(malformed.body).slice(0, 120)}`, malformed.status === 400 && !/SyntaxError|at JSON/i.test(JSON.stringify(malformed.body)));
  // inactive / soft-deleted accounts
  const tmp = await req('POST', '/users', { cookie: admin.cookie, body: { username: 'qa_tmp_inactive', password: PW, email: 'qa_tmp_inactive@retailsense.test', fullName: 'QA Tmp', role: 'STAFF', locationId: L['FC-ST03'] } });
  const tmpLogin = await login('qa_tmp_inactive', PW);
  await req('PATCH', `/users/${tmp.body.id}`, { cookie: admin.cookie, body: { isActive: false } });
  r = await req('POST', '/auth/login', { body: { identifier: 'qa_tmp_inactive', password: PW } });
  const me = await req('GET', '/auth/me', { cookie: tmpLogin.cookie });
  record('AUTH-10', 'Auth', 'Deactivated account cannot log in and its live session is revoked', 'STAFF', 'Security', 'deactivate user; login; reuse old cookie', '401 login, 401 /auth/me', `login=${r.status} me=${me.status}`, r.status === 401 && me.status === 401);
  const del = await req('DELETE', `/users/${tmp.body.id}`, { cookie: admin.cookie });
  r = await req('POST', '/auth/login', { body: { identifier: 'qa_tmp_inactive', password: PW } });
  record('AUTH-11', 'Auth', 'Deleted account cannot log in', 'STAFF', 'Security', 'DELETE /users/:id; login', '2xx delete, 401 login', `delete=${del.status} login=${r.status}`, del.status < 300 && r.status === 401);
  // logout
  const s = await login('qa_staff_a', PW);
  r = await req('POST', '/auth/logout', { cookie: s.cookie });
  const cleared = r.setCookie.some((c) => /Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(c));
  record('AUTH-12', 'Auth', 'Logout clears cookie', 'STAFF', 'Functional', 'POST /auth/logout', '204 + cookie cleared', `${r.status} cleared=${cleared}`, r.status === 204 && cleared);
  const after = await req('GET', '/auth/me', { cookie: s.cookie });
  record('AUTH-13', 'Auth', 'Token replay after logout', 'STAFF', 'Security', 'reuse pre-logout cookie on /auth/me', '401: signed-out token revoked on the server (BUG-SEC-02 fix)', `status=${after.status}`, after.status === 401, 'API', after.status === 401 ? '' : 'BUG-SEC-02');
  // invalid / tampered tokens
  const [h, p] = admin.cookie.split('=')[1].split('.');
  for (const [id, token, label] of [['AUTH-14', 'abc.def.ghi', 'garbage token'], ['AUTH-15', `${h}.${p}.invalidsig`, 'bad signature'], ['AUTH-16', Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url') + '.' + p + '.', 'alg=none']]) {
    const x = await req('GET', '/auth/me', { cookie: `${admin.cookie.split('=')[0]}=${token}` });
    record(id, 'Auth', `Reject ${label}`, 'Anonymous', 'Security', 'GET /auth/me with forged cookie', '401', String(x.status), x.status === 401);
  }
  // expired token: sign with real secret, exp in past
  const jwt = require('/root/qa/repo/backend/node_modules/@nestjs/jwt');
  const svc = new jwt.JwtService({ secret: 'qa-local-only-0123456789abcdef0123456789abcdef0123456789abcdef' });
  const expired = svc.sign({ sub: admin.user.id, exp: Math.floor(Date.now() / 1000) - 10 });
  r = await req('GET', '/auth/me', { cookie: `${admin.cookie.split('=')[0]}=${expired}` });
  record('AUTH-17', 'Auth', 'Expired session token', 'ADMIN', 'Security', 'GET /auth/me with exp in past', '401', String(r.status), r.status === 401);
  // ---------------- 5.2 registration
  r = await req('POST', '/auth/register', { body: { fullName: 'QA Khach 3', email: 'QA.Customer1@retailsense.test', phone: '0900000003', password: PW } });
  record('REG-01', 'Auth', 'Duplicate email (case-insensitive)', 'Anonymous', 'Negative', 'register existing email in other case', '409 EMAIL_TAKEN', `${r.status} ${r.body.code}`, r.status === 409);
  r = await req('POST', '/auth/register', { body: { fullName: 'QA Admin Wannabe', email: 'qa.escalate@retailsense.test', phone: '0900000004', password: PW, role: 'ADMIN' } });
  record('REG-02', 'Auth', 'Cannot self-register with role field (mass assignment)', 'Anonymous', 'Security', 'register with role=ADMIN', '400 unknown field, no account', `${r.status} ${r.body.message}`, r.status === 400 && sql("select count(*) from users where email='qa.escalate@retailsense.test'") === '0');
  for (const [id, body, label] of [
    ['REG-03', { fullName: 'QA', email: 'bad-email', phone: '0900000005', password: PW }, 'invalid email'],
    ['REG-04', { fullName: 'QA Weak', email: 'qa.weak@retailsense.test', phone: '0900000005', password: '123' }, 'short password'],
    ['REG-05', { fullName: '', email: 'qa.blank@retailsense.test', phone: '0900000005', password: PW }, 'blank full name'],
    ['REG-06', { fullName: 'QA Phone', email: 'qa.phone@retailsense.test', phone: '12345', password: PW }, 'invalid phone'],
    ['REG-07', { fullName: 'QA Mismatch', email: 'qa.mm@retailsense.test', phone: '0900000005', password: PW, confirmPassword: PW + 'x' }, 'password confirmation mismatch'],
    ['REG-08', { email: 'qa.missing@retailsense.test', password: PW }, 'missing required fields']]) {
    const x = await req('POST', '/auth/register', { body });
    record(id, 'Auth', `Registration rejects ${label}`, 'Anonymous', 'Validation', 'POST /auth/register', '400', `${x.status} ${x.body.code ?? ''} ${x.body.message ?? ''}`, x.status === 400);
  }
  const cust = await login('qa.customer1@retailsense.test', PW);
  record('REG-09', 'Auth', 'Registered account is CUSTOMER without store', 'CUSTOMER', 'Functional', 'login new customer', 'role CUSTOMER, locationId null', `${cust.user.role} ${cust.user.locationId}`, cust.user.role === 'CUSTOMER' && cust.user.locationId === null);
  r = await req('PATCH', '/auth/me', { cookie: cust.cookie, body: { fullName: 'QA Khach 1', phone: '0900000001', role: 'ADMIN' } });
  record('REG-10', 'Auth', 'Profile update rejects role escalation field', 'CUSTOMER', 'Security', 'PATCH /auth/me with role', '400', String(r.status), r.status === 400);
  // ---------------- 5.3 RBAC matrix (status code per role per endpoint)
  const sessions = { ANON: { cookie: undefined }, ADMIN: admin, STORE_MANAGER: await login('qa_mgr_a', PW), STAFF: await login('qa_staff_a', PW), CUSTOMER: cust };
  const anyId = '00000000-0000-4000-8000-000000000000';
  const matrix = [
    // [method, path, allowedRoles]
    ['GET', '/reports/dashboard', ['ADMIN', 'STORE_MANAGER']],
    ['GET', '/locations', ['ADMIN']],
    ['GET', '/users', ['ADMIN']],
    ['GET', '/units', ['ADMIN']],
    ['GET', '/products', ['ADMIN', 'STORE_MANAGER', 'STAFF']],
    ['GET', '/store-products', ['ADMIN', 'STORE_MANAGER', 'STAFF']],
    ['GET', '/inventory', ['ADMIN', 'STORE_MANAGER', 'STAFF']],
    ['GET', '/purchases', ['ADMIN', 'STORE_MANAGER']],
    ['GET', '/sales', ['ADMIN', 'STORE_MANAGER', 'STAFF']],
    ['GET', '/expenses', ['ADMIN', 'STORE_MANAGER']],
    ['GET', '/replenishment', ['ADMIN', 'STORE_MANAGER']],
    ['GET', '/alerts', ['ADMIN', 'STORE_MANAGER']],
    ['GET', '/forecasts/runs', ['ADMIN', 'STORE_MANAGER']],
    ['GET', '/forecasts/data', ['ADMIN', 'STORE_MANAGER']],
    ['GET', '/ai-center/config', ['ADMIN', 'STORE_MANAGER']],
    ['GET', '/payments/zalopay/history', ['ADMIN', 'STORE_MANAGER', 'STAFF']],
    ['GET', '/payments/zalopay/register', ['STAFF']],
    ['GET', '/promotions', ['STORE_MANAGER']],
    ['GET', '/orders', ['CUSTOMER', 'ADMIN', 'STORE_MANAGER', 'STAFF']],
    ['GET', '/shop/stores', ['ANON', 'CUSTOMER', 'ADMIN', 'STORE_MANAGER', 'STAFF']],
    ['GET', '/shop/products', ['ANON', 'CUSTOMER', 'ADMIN', 'STORE_MANAGER', 'STAFF']],
    ['GET', '/shop/assistant/status', ['CUSTOMER']],
    ['POST', '/sales', ['STAFF'], { items: [] }],
    ['POST', '/users', ['ADMIN'], {}],
    ['POST', '/locations', ['ADMIN'], {}],
    ['POST', '/units', ['ADMIN'], {}],
    ['POST', '/expenses', ['ADMIN', 'STORE_MANAGER'], {}],
    ['POST', '/purchases', ['ADMIN', 'STORE_MANAGER'], {}],
    ['POST', '/orders', ['CUSTOMER'], {}],
    ['POST', '/forecasts/runs', ['ADMIN'], {}],
    ['POST', '/store-products', ['ADMIN'], {}],
    ['POST', '/promotions', ['STORE_MANAGER'], {}],
    ['DELETE', `/products/${anyId}`, ['ADMIN']],
    ['DELETE', `/users/${anyId}`, ['ADMIN']],
    ['PATCH', `/orders/${anyId}/status`, ['ADMIN', 'STORE_MANAGER', 'STAFF'], {}],
  ];
  const rbac = [];
  let n = 0;
  for (const [method, path, allowed, body] of matrix) {
    const row = { method, path };
    let ok = true;
    for (const role of Object.keys(sessions)) {
      const x = await req(method, path, { cookie: sessions[role].cookie, body });
      row[role] = x.status;
      const denied = [401, 403].includes(x.status);
      const isAllowed = allowed.includes(role);
      if (isAllowed && denied) ok = false;
      if (!isAllowed && !denied) ok = false;
    }
    rbac.push(row);
    n++;
    record(`RBAC-${String(n).padStart(2, '0')}`, 'RBAC', `${method} ${path}`, 'All', 'Authorization', 'call with ANON/ADMIN/MANAGER/STAFF/CUSTOMER', `allowed=${allowed.join('|')}; others 401/403`, JSON.stringify(row).replace(/"method":"\w+","path":"[^"]+",/, ''), ok);
  }
  require('node:fs').writeFileSync('/root/qa/rbac-matrix.json', JSON.stringify(rbac, null, 1));
  // ---------------- store scope / IDOR
  const mgrA = sessions.STORE_MANAGER, staffA = sessions.STAFF;
  for (const [id, path, role, sess] of [
    ['SCOPE-01', `/reports/dashboard?locationId=${L['FC-ST02']}`, 'STORE_MANAGER', mgrA],
    ['SCOPE-02', `/sales?locationId=${L['FC-ST02']}`, 'STORE_MANAGER', mgrA],
    ['SCOPE-03', `/inventory?locationId=${L['FC-ST02']}`, 'STAFF', staffA],
    ['SCOPE-04', `/expenses?locationId=${L['FC-ST02']}`, 'STORE_MANAGER', mgrA],
    ['SCOPE-05', `/purchases?locationId=${L['FC-ST02']}`, 'STORE_MANAGER', mgrA],
    ['SCOPE-06', `/payments/zalopay/history?locationId=${L['FC-ST02']}`, 'STAFF', staffA],
    ['SCOPE-07', `/orders?locationId=${L['FC-ST02']}`, 'STAFF', staffA],
    ['SCOPE-08', `/replenishment?locationId=${L['FC-ST02']}`, 'STORE_MANAGER', mgrA],
    ['SCOPE-09', `/store-products?locationId=${L['FC-ST02']}`, 'STORE_MANAGER', mgrA],
    ['SCOPE-10', `/alerts?locationId=${L['FC-ST02']}`, 'STORE_MANAGER', mgrA]]) {
    const x = await req('GET', path, { cookie: sess.cookie });
    record(id, 'Store scope', `Foreign store via query ${path.split('?')[0]}`, role, 'Security/IDOR', `GET ${path}`, '403 (or results only from own store)', `${x.status} ${typeof x.body === 'object' ? JSON.stringify(x.body).slice(0, 100) : ''}`, x.status === 403);
  }
  // Foreign-store sale detail
  const foreignSale = sql(`select id from sales where location_id='${L['FC-ST02']}' limit 1`);
  let x = await req('GET', `/sales/${foreignSale}`, { cookie: mgrA.cookie });
  record('SCOPE-11', 'Store scope', 'Read foreign-store invoice by ID', 'STORE_MANAGER', 'Security/IDOR', 'GET /sales/:foreignId', '403/404', String(x.status), [403, 404].includes(x.status));
  x = await req('GET', `/sales/${foreignSale}`, { cookie: staffA.cookie });
  record('SCOPE-12', 'Store scope', 'Read foreign-store invoice by ID', 'STAFF', 'Security/IDOR', 'GET /sales/:foreignId', '403/404', String(x.status), [403, 404].includes(x.status));
  const foreignSp = sql(`select id from store_products where location_id='${L['FC-ST02']}' limit 1`);
  x = await req('PATCH', `/store-products/${foreignSp}`, { cookie: mgrA.cookie, body: { sellingPrice: '1' } });
  record('SCOPE-13', 'Store scope', 'Change price at foreign store', 'STORE_MANAGER', 'Security/IDOR', 'PATCH /store-products/:foreignId', '403/404 and price unchanged', `${x.status} price=${sql(`select selling_price from store_products where id='${foreignSp}'`)}`, [403, 404].includes(x.status));
  x = await req('PATCH', `/store-products/${foreignSp}`, { cookie: staffA.cookie, body: { sellingPrice: '1' } });
  record('SCOPE-14', 'Store scope', 'STAFF cannot change store price', 'STAFF', 'Authorization', 'PATCH /store-products/:id', '403', String(x.status), [403, 404].includes(x.status));
  const ownSp = sql(`select id from store_products where location_id='${L['FC-ST01']}' limit 1`);
  x = await req('PATCH', `/store-products/${ownSp}`, { cookie: staffA.cookie, body: { sellingPrice: '1' } });
  record('SCOPE-15', 'Store scope', 'STAFF cannot change own-store price', 'STAFF', 'Authorization', 'PATCH /store-products/:ownId', '403', String(x.status), x.status === 403);
  x = await req('POST', '/expenses', { cookie: mgrA.cookie, body: { locationId: L['FC-ST02'], expenseType: 'OTHER', amount: '1000', expenseDate: '2026-12-01' } });
  record('SCOPE-16', 'Store scope', 'Create expense for foreign store', 'STORE_MANAGER', 'Security/IDOR', 'POST /expenses locationId=foreign', '403', `${x.status} ${x.body.message ?? ''}`, x.status === 403);
  // ---------------- CSRF / origin
  x = await req('POST', '/expenses', { cookie: admin.cookie, origin: 'https://evil.example', body: { expenseType: 'OTHER', amount: '1', expenseDate: '2026-12-01' } });
  record('SEC-01', 'Security', 'Cross-origin state change blocked (CSRF)', 'ADMIN', 'Security', 'POST with Origin evil', '403', String(x.status), x.status === 403);
  x = await req('POST', '/expenses', { cookie: admin.cookie, origin: null, headers: { 'sec-fetch-site': 'cross-site' }, body: { expenseType: 'OTHER', amount: '1', expenseDate: '2026-12-01' } });
  record('SEC-02', 'Security', 'Cross-site request without Origin blocked', 'ADMIN', 'Security', 'POST no Origin + Sec-Fetch-Site cross-site', '403', String(x.status), x.status === 403);
  x = await req('OPTIONS', '/expenses', { origin: 'https://evil.example', headers: { 'access-control-request-method': 'POST' } });
  const acao = x.headers.get('access-control-allow-origin');
  record('SEC-03', 'Security', 'CORS does not allow foreign origin', 'Anonymous', 'Security', 'preflight from evil origin', 'no ACAO for evil origin', `status=${x.status} acao=${acao}`, acao !== 'https://evil.example' && acao !== '*');
  x = await req('GET', '/health');
  const hdrs = ['x-powered-by', 'x-content-type-options', 'x-frame-options', 'content-security-policy', 'referrer-policy'].map((k) => `${k}=${x.headers.get(k)}`).join(' ');
  record('SEC-04', 'Security', 'Security headers / X-Powered-By hidden', 'Anonymous', 'Security', 'GET /health headers', 'no x-powered-by; nosniff, X-Frame-Options DENY, CSP, Referrer-Policy (OBS-09)', hdrs, !x.headers.get('x-powered-by') && x.headers.get('x-content-type-options') === 'nosniff' && x.headers.get('x-frame-options') === 'DENY' && !!x.headers.get('content-security-policy') && x.headers.get('referrer-policy') === 'no-referrer');
  x = await req('GET', '/sales/not-a-uuid', { cookie: admin.cookie });
  record('SEC-05', 'Security', 'Invalid ID → clean 400 without stack trace', 'ADMIN', 'Error handling', 'GET /sales/not-a-uuid', '400 no internals', `${x.status} ${JSON.stringify(x.body).slice(0, 100)}`, x.status === 400 && !/prisma|stack|at /i.test(JSON.stringify(x.body)));
  x = await req('GET', `/sales/${anyId}`, { cookie: admin.cookie });
  record('SEC-06', 'Security', 'Unknown resource → 404', 'ADMIN', 'Error handling', 'GET /sales/:missing', '404', String(x.status), x.status === 404);
  x = await req('GET', '/shop/images/..%2F..%2F.env');
  record('SEC-07', 'Security', 'Path traversal on public image endpoint', 'Anonymous', 'Security', 'GET /shop/images/..%2F..%2F.env', '400/404, no file content', `${x.status} ${String(typeof x.body === 'string' ? x.body : JSON.stringify(x.body)).slice(0, 80)}`, [400, 404].includes(x.status) && !/DATABASE_URL|JWT_SECRET/.test(JSON.stringify(x.body)));
  x = await req('GET', '/products?search=' + encodeURIComponent("%' OR 1=1 --"), { cookie: admin.cookie });
  record('SEC-08', 'Security', 'SQL injection in search parameter', 'ADMIN', 'Security', 'GET /products?search=sqli', '200 empty/filtered, no error', `${x.status} items=${x.body.items?.length}`, x.status === 200);
  // Login brute-force: 12 quick wrong attempts
  const codes = [];
  // Unknown identifier: the lock rule is the same, and no real QA account is locked for later scripts.
  for (let i = 0; i < 12; i++) codes.push((await req('POST', '/auth/login', { body: { identifier: 'qa.lockout.probe@retailsense.test', password: 'wrong-' + i } })).status);
  record('SEC-09', 'Security', 'Login rate limiting / lockout', 'Anonymous', 'Security', '12 wrong passwords in a row', '429 LOGIN_LOCKED after 5 wrong passwords (BUG-SEC-01 fix)', codes.join(','), codes.includes(429) ? true : false, 'API', codes.includes(429) ? '' : 'BUG-SEC-01');
  save();
})().catch((e) => { console.error(e); save(); process.exit(1); });
