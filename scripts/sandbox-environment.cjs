const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { randomBytes } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const backend = path.join(root, 'backend');
const read = file => parseEnv(fs.readFileSync(file, 'utf8'));
const runtimeFile = path.join(root, '.local/sandbox-runtime.env');
function sandboxDatabaseName() {
  if (!fs.existsSync(runtimeFile)) return 'retailsense_sandbox';
  // Existing installations predate the database-name setting and own their original demo history.
  const name = read(runtimeFile).SANDBOX_DATABASE_NAME ?? 'retailsense_momo_sandbox';
  if (!['retailsense_sandbox', 'retailsense_momo_sandbox'].includes(name))
    throw new Error('Unexpected local demo database name.');
  return name;
}
function sandboxEnvironment(setup = false) {
  const base = read(path.join(backend, '.env'));
  const expected = new URL(base.DATABASE_URL);
  const normalName = expected.pathname;
  const databaseName = sandboxDatabaseName();
  expected.pathname = '/' + databaseName;
  if (normalName === expected.pathname || !['127.0.0.1','localhost','[::1]'].includes(expected.hostname)
      || !['postgres:', 'postgresql:'].includes(expected.protocol)
      || [...expected.searchParams].some(([key,value]) => key !== 'schema' || value !== 'public'))
    throw new Error('Expected separate local PostgreSQL databases with public schema.');
  if (setup && !fs.existsSync(runtimeFile)) {
    fs.mkdirSync(path.dirname(runtimeFile), { recursive: true });
    fs.writeFileSync(runtimeFile, 'SANDBOX_DATABASE_NAME=' + databaseName + '\nJWT_SECRET=' + randomBytes(48).toString('hex') +
      '\nINITIAL_ADMIN_PASSWORD=' + randomBytes(24).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
  }
  const secrets = read(runtimeFile);
  if (!secrets.JWT_SECRET || secrets.JWT_SECRET === base.JWT_SECRET || !secrets.INITIAL_ADMIN_PASSWORD)
    throw new Error('Sandbox runtime secrets are missing or not isolated.');
  return { ...base, ...secrets, ...publicDemoEnvironment(databaseName), RETAILSENSE_SANDBOX: 'true', NODE_ENV: 'development',
    DATABASE_URL: expected.href, INITIAL_ADMIN_USERNAME: 'sandbox-admin', INITIAL_ADMIN_EMAIL: 'admin@sandbox.local',
    INITIAL_ADMIN_FULL_NAME: 'Sandbox Administrator', PORT: '3101', FRONTEND_ORIGIN: 'http://127.0.0.1:3100',
    ML_SERVICE_URL: 'http://127.0.0.1:8100', PRODUCT_UPLOAD_DIR: path.join(root,'.local/sandbox-product-images'),
    AI_STORAGE_ROOT: path.join(root,'.local/sandbox-ai') };
}
const publicDemoFile = path.join(root, '.local/public-demo.env');
// Opt-in public demo (Prompt 06): same isolated Sandbox database and secrets, served through the
// Next same-origin proxy. Never inherits PUBLIC_ORIGIN/cookie/bind settings from backend/.env.
function publicDemoEnvironment(databaseName) {
  const off = { PUBLIC_ORIGIN: '', AUTH_COOKIE_SECURE: '', BIND_HOST: '127.0.0.1' };
  if (process.env.RETAILSENSE_PUBLIC_DEMO !== 'true') return off;
  const origin = fs.existsSync(publicDemoFile) ? (read(publicDemoFile).PUBLIC_ORIGIN ?? '').trim() : '';
  if (origin && !/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(origin))
    throw new Error('.local/public-demo.env must contain PUBLIC_ORIGIN=https://<hostname> only.');
  // Secure cookie on, loopback only, and the ZaloPay Sandbox gateway can only match this demo database.
  return { PUBLIC_ORIGIN: origin, AUTH_COOKIE_SECURE: 'true', BIND_HOST: '127.0.0.1', ZALOPAY_SANDBOX_DATABASE: databaseName };
}
module.exports = { sandboxEnvironment, sandboxDatabaseName, publicDemoFile };
