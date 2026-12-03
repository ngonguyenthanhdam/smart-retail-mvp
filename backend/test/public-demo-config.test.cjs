require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomBytes } = require('node:crypto');
const { Reflector } = require('@nestjs/core');
const { validateEnvironment } = require('../dist/src/config/environment.js');
const { AuthGuard } = require('../dist/src/auth/auth.guard.js');
const { authCookieOptions } = require('../dist/src/auth/auth-cookie.js');
const { PUBLIC_ROUTE } = require('../dist/src/auth/auth.decorators.js');

// Prompt 06: opt-in public demo settings must not change localhost defaults.
const base = () => ({
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/retailsense?schema=public',
  JWT_SECRET: randomBytes(48).toString('hex'),
  FRONTEND_ORIGIN: 'http://localhost:3000',
});
const tunnel = 'https://brave-owl-demo.trycloudflare.com';

test('localhost defaults are unchanged: one origin, Secure only in production, bind by profile', () => {
  const dev = validateEnvironment(base());
  assert.deepEqual(dev.ALLOWED_ORIGINS, ['http://localhost:3000']);
  assert.equal(dev.AUTH_COOKIE_SECURE, false);
  assert.equal(dev.BIND_HOST, '0.0.0.0');
  assert.equal(dev.LINK_ORIGIN, 'http://localhost:3000');
  assert.equal(dev.PUBLIC_ORIGIN, '');
  assert.equal(validateEnvironment({ ...base(), NODE_ENV: 'production' }).AUTH_COOKIE_SECURE, true);
  assert.equal(validateEnvironment({ ...base(), RETAILSENSE_SANDBOX: 'true' }).BIND_HOST, '127.0.0.1');
});

test('public demo adds exactly one https origin, forces Secure cookies and loopback binding', () => {
  const env = validateEnvironment({ ...base(), FRONTEND_ORIGIN: 'http://127.0.0.1:3100', PUBLIC_ORIGIN: tunnel + '/',
    AUTH_COOKIE_SECURE: 'true', BIND_HOST: '127.0.0.1' });
  assert.deepEqual(env.ALLOWED_ORIGINS, ['http://127.0.0.1:3100', tunnel]);
  assert.equal(env.LINK_ORIGIN, tunnel);
  assert.equal(env.AUTH_COOKIE_SECURE, true);
  // Development NODE_ENV stays possible, so the ZaloPay Sandbox guard is not bypassed or renamed.
  assert.equal(env.NODE_ENV, 'development');
});

test('unsafe public demo settings are rejected before the server starts', () => {
  const ok = { ...base(), AUTH_COOKIE_SECURE: 'true', BIND_HOST: '127.0.0.1' };
  for (const [patch, message] of [
    [{ PUBLIC_ORIGIN: 'http://demo.example' }, /PUBLIC_ORIGIN/],
    [{ PUBLIC_ORIGIN: tunnel + '/path' }, /PUBLIC_ORIGIN/],
    [{ PUBLIC_ORIGIN: 'https://*.trycloudflare.com' }, /PUBLIC_ORIGIN/],
    [{ PUBLIC_ORIGIN: 'not a url' }, /PUBLIC_ORIGIN/],
    [{ PUBLIC_ORIGIN: tunnel, AUTH_COOKIE_SECURE: 'false' }, /AUTH_COOKIE_SECURE=true/],
    [{ PUBLIC_ORIGIN: tunnel, AUTH_COOKIE_SECURE: undefined }, /AUTH_COOKIE_SECURE=true/],
    [{ PUBLIC_ORIGIN: tunnel, BIND_HOST: '0.0.0.0' }, /loopback/],
    [{ AUTH_COOKIE_SECURE: 'yes' }, /AUTH_COOKIE_SECURE/],
    [{ BIND_HOST: '192.168.1.5' }, /BIND_HOST/],
  ])
    assert.throws(() => validateEnvironment({ ...ok, ...patch }), message);
});

test('auth cookie options follow AUTH_COOKIE_SECURE', () => {
  assert.deepEqual(authCookieOptions(true), { httpOnly: true, sameSite: 'lax', secure: true, path: '/' });
  assert.equal(authCookieOptions(false).secure, false);
});

test('AuthGuard accepts mutations only from allowlisted origins, never from forwarded headers', async () => {
  const env = validateEnvironment({ ...base(), FRONTEND_ORIGIN: 'http://127.0.0.1:3100', PUBLIC_ORIGIN: tunnel,
    AUTH_COOKIE_SECURE: 'true', BIND_HOST: '127.0.0.1' });
  const config = { getOrThrow: (key) => env[key], get: (key) => env[key] };
  const reflector = new Reflector();
  const guard = new AuthGuard(reflector, {}, {}, config);
  class Controller { login() {} }
  Reflect.defineMetadata(PUBLIC_ROUTE, true, Controller.prototype.login);
  const context = (headers, method = 'POST') => ({
    getHandler: () => Controller.prototype.login,
    getClass: () => Controller,
    switchToHttp: () => ({ getRequest: () => ({ method, headers }) }),
  });
  assert.equal(await guard.canActivate(context({ origin: tunnel })), true);
  assert.equal(await guard.canActivate(context({ origin: 'http://127.0.0.1:3100' })), true);
  for (const headers of [
    { origin: 'https://evil.example' },
    { origin: 'https://evil.example', 'x-forwarded-host': 'brave-owl-demo.trycloudflare.com', host: 'brave-owl-demo.trycloudflare.com' },
    { 'sec-fetch-site': 'cross-site' },
  ])
    await assert.rejects(guard.canActivate(context(headers)), (error) => error.getStatus?.() === 403);
});
