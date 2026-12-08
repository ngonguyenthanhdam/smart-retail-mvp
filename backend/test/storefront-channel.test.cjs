require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Reflector } = require('@nestjs/core');
const { AuthGuard } = require('../dist/src/auth/auth.guard.js');
const { AuthController } = require('../dist/src/auth/auth.controller.js');
const { STOREFRONT_CHANNEL_HEADER } = require('../dist/src/auth/storefront-channel.js');

// Public (ngrok) storefront: only CUSTOMER sessions are accepted on requests forwarded by the storefront build.
const storefront = { [STOREFRONT_CHANNEL_HEADER]: 'storefront', cookie: 'retailsense_access=token' };
const local = { cookie: 'retailsense_access=token' };
const config = { getOrThrow: (key) => ({ ALLOWED_ORIGINS: ['http://localhost:3000'], AUTH_COOKIE_SECURE: true, JWT_EXPIRES_SECONDS: 3600 })[key] };
const jwt = { verifyAsync: async () => ({ sub: '00000000-0000-4000-8000-000000000001', exp: 9999999999, pwd: 'x' }) };
const user = (role) => ({ id: '00000000-0000-4000-8000-000000000001', username: role.toLowerCase(), role });

function guardFor(role) {
  const guard = new AuthGuard(new Reflector(), jwt, { sessionUser: async () => user(role) }, config);
  class Controller { handler() {} }
  return (headers) => guard.canActivate({
    getHandler: () => Controller.prototype.handler,
    getClass: () => Controller,
    switchToHttp: () => ({ getRequest: () => ({ method: 'GET', headers }) }),
  });
}

test('storefront requests accept CUSTOMER sessions and reject internal roles', async () => {
  assert.equal(await guardFor('CUSTOMER')(storefront), true);
  for (const role of ['ADMIN', 'STORE_MANAGER', 'STAFF'])
    await assert.rejects(guardFor(role)(storefront), (error) => error.getStatus() === 403 && error.getResponse().code === 'STOREFRONT_CUSTOMER_ONLY');
});

test('local back-office requests (no storefront header) keep every role working', async () => {
  for (const role of ['ADMIN', 'STORE_MANAGER', 'STAFF', 'CUSTOMER']) assert.equal(await guardFor(role)(local), true);
  // Any other header value is treated as local, never as a wider permission.
  assert.equal(await guardFor('ADMIN')({ ...local, [STOREFRONT_CHANNEL_HEADER]: 'admin' }), true);
});

test('internal sign-in through the storefront is refused and its new session revoked', async () => {
  const revoked = [];
  const cookies = [];
  const auth = (role) => ({ login: async () => ({ user: user(role), token: 'new-token' }), revoke: async (token) => revoked.push(token) });
  const response = { cookie: (...args) => cookies.push(args) };
  await assert.rejects(new AuthController(auth('STAFF'), config, {}).login({}, { headers: storefront }, response),
    (error) => error.getStatus() === 403);
  assert.deepEqual(revoked, ['new-token']);
  assert.equal(cookies.length, 0);
  const customer = await new AuthController(auth('CUSTOMER'), config, {}).login({}, { headers: storefront }, response);
  assert.equal(customer.role, 'CUSTOMER');
  assert.equal(cookies.length, 1);
  const admin = await new AuthController(auth('ADMIN'), config, {}).login({}, { headers: local }, response);
  assert.equal(admin.role, 'ADMIN');
});
