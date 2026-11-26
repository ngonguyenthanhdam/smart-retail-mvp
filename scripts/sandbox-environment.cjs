const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { randomBytes } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const backend = path.join(root, 'backend');
const read = file => parseEnv(fs.readFileSync(file, 'utf8'));
const privateFile = path.join(backend, '.env.momo-sandbox');
const runtimeFile = path.join(root, '.local/sandbox-runtime.env');
function sandboxEnvironment(setup = false) {
  const base = read(path.join(backend, '.env'));
  const expected = new URL(base.DATABASE_URL);
  const normalName = expected.pathname;
  expected.pathname = '/retailsense_momo_sandbox';
  if (normalName === expected.pathname || !['127.0.0.1','localhost','[::1]'].includes(expected.hostname)
      || !['postgres:', 'postgresql:'].includes(expected.protocol)
      || [...expected.searchParams].some(([key,value]) => key !== 'schema' || value !== 'public'))
    throw new Error('Expected separate local PostgreSQL databases with public schema.');
  if (setup && !fs.existsSync(privateFile)) {
    const template = fs.readFileSync(privateFile + '.example', 'utf8');
    fs.writeFileSync(privateFile, template.replace(/^DATABASE_URL=$/m, () => 'DATABASE_URL=' + expected.href), { flag: 'wx', mode: 0o600 });
  }
  const sandbox = read(privateFile);
  const target = new URL(sandbox.DATABASE_URL);
  if (target.hostname !== expected.hostname || target.port !== expected.port || target.pathname !== expected.pathname ||
      !['postgres:', 'postgresql:'].includes(target.protocol) || [...target.searchParams].some(([key,value]) => key !== 'schema' || value !== 'public'))
    throw new Error('Sandbox URL must identify the dedicated local retailsense_momo_sandbox database.');
  if (setup && !fs.existsSync(runtimeFile)) {
    fs.mkdirSync(path.dirname(runtimeFile), { recursive: true });
    fs.writeFileSync(runtimeFile, 'JWT_SECRET=' + randomBytes(48).toString('hex') +
      '\nINITIAL_ADMIN_PASSWORD=' + randomBytes(24).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
  }
  const secrets = read(runtimeFile);
  if (!secrets.JWT_SECRET || secrets.JWT_SECRET === base.JWT_SECRET || !secrets.INITIAL_ADMIN_PASSWORD)
    throw new Error('Sandbox runtime secrets are missing or not isolated.');
  // Set all payment settings explicitly so Nest cannot fill gaps from normal .env.
  const payment = read(privateFile + '.example');
  for (const key of Object.keys(payment)) if (Object.hasOwn(sandbox, key)) payment[key] = sandbox[key];
  if (!sandbox.MOMO_MODE && sandbox.MOMO_PARTNER_CODE && sandbox.MOMO_PARTNER_CODE !== 'MOMO') payment.MOMO_MODE = 'merchant_sandbox';
  return { ...base, ...payment, ...secrets, RETAILSENSE_SANDBOX: 'true', NODE_ENV: 'development',
    DATABASE_URL: target.href, INITIAL_ADMIN_USERNAME: 'sandbox-admin', INITIAL_ADMIN_EMAIL: 'admin@sandbox.local',
    INITIAL_ADMIN_FULL_NAME: 'Sandbox Administrator', PORT: '3101', FRONTEND_ORIGIN: 'http://127.0.0.1:3100',
    ML_SERVICE_URL: 'http://127.0.0.1:8100', PRODUCT_UPLOAD_DIR: path.join(root,'.local/sandbox-product-images'),
    AI_STORAGE_ROOT: path.join(root,'.local/sandbox-ai') };
}
module.exports = { sandboxEnvironment };
