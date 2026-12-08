require('./load-ts.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { storefrontApiAllowed, storefrontPageAllowed } = require('../src/lib/storefront-routes.ts');

test('the public build serves storefront pages and static files only', () => {
  for (const path of ['/shop', '/shop/checkout', '/account/orders', '/account/orders/abc', '/login', '/register',
    '/forgot-password', '/reset-password', '/_next/static/chunks/app.js', '/assets/products/milk.webp', '/icon.svg', '/favicon.ico'])
    assert.equal(storefrontPageAllowed(path), true, path);
  for (const path of ['/', '/dashboard', '/orders', '/sales', '/sales/history', '/users', '/ai-center', '/products',
    '/inventory', '/stores', '/promotions', '/purchases', '/reports', '/shopping', '/accounts', '/login-admin'])
    assert.equal(storefrontPageAllowed(path), false, path);
});

test('only customer API calls are forwarded to the backend', () => {
  const allowed = [['GET', '/health'], ['POST', '/auth/login'], ['POST', '/auth/logout'], ['POST', '/auth/register'],
    ['GET', '/auth/me'], ['PATCH', '/auth/me'], ['HEAD', '/shop/products'], ['GET', '/shop/stores'], ['GET', '/shop/categories'],
    ['GET', '/shop/images/p-1.webp'], ['GET', '/shop/assistant/status'], ['POST', '/shop/assistant/messages'],
    ['POST', '/shop/assistant/reset'], ['GET', '/orders'], ['POST', '/orders'], ['GET', '/orders/o-1'],
    ['POST', '/orders/o-1/cancel'], ['POST', '/orders/o-1/payments'], ['POST', '/orders/o-1/payments/p-1/cancel']];
  for (const [method, path] of allowed) assert.equal(storefrontApiAllowed(method, path), true, `${method} ${path}`);
  const blocked = [['PATCH', '/orders/o-1/status'], ['GET', '/users'], ['GET', '/products'], ['GET', '/reports/summary'],
    ['GET', '/payments/zalopay/history'], ['POST', '/payments/zalopay'], ['GET', '/ai-center/chat'], ['GET', '/inventory'],
    ['DELETE', '/orders/o-1'], ['PATCH', '/orders'], ['GET', '/orders/o-1/../status'], ['GET', '/shop/images/a%2F..%2Fx'],
    ['POST', '/auth/me'], ['GET', '/locations'], ['GET', '/']];
  for (const [method, path] of blocked) assert.equal(storefrontApiAllowed(method, path), false, `${method} ${path}`);
});
