const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./load-ts.cjs');
const { lineTotal, sumMoney, compareDecimal, validQuantity, normalizePhone } = require('../src/lib/shop-math.ts');
const { isCustomerPath, isPublicShopPath, safeNext, storefrontFitsRole } = require('../src/lib/shop-routes.ts');

test('Cart totals round each line half-up to 2 decimals like the server', () => {
  assert.equal(lineTotal('25000', '2'), '50000');
  assert.equal(lineTotal('30000.50', '1.25'), '37500.63');
  assert.equal(lineTotal('12.5', '3'), '37.5');
  assert.equal(sumMoney(['50000', '37500.63', '0.37']), '87501');
  assert.equal(compareDecimal('2', '2.0000'), 0);
  assert.equal(compareDecimal('2.0001', '2'), 1);
});
test('Quantities follow the unit fraction rule', () => {
  assert.equal(validQuantity('3', false), true);
  for (const q of ['1.5', '0', '', '-1', '01']) assert.equal(validQuantity(q, false), false, q);
  assert.equal(validQuantity('1.2500', true), true);
  for (const q of ['0', '0.00001', 'abc']) assert.equal(validQuantity(q, true), false, q);
});
test('Vietnamese phone numbers normalise to 10 digits', () => {
  assert.equal(normalizePhone('+84 912 345 678'), '0912345678');
  assert.equal(normalizePhone('0912.345.678'), '0912345678');
  for (const p of ['12345', '0212345678', '091234567', '+1 202 555 0100']) assert.equal(normalizePhone(p), null, p);
});
test('Storefront routing: public, customer-only and safe redirects', () => {
  assert.equal(isPublicShopPath('/shop'), true);
  assert.equal(isPublicShopPath('/shop/checkout'), false);
  assert.equal(isCustomerPath('/shop/checkout'), true);
  assert.equal(isCustomerPath('/account/orders/x'), true);
  assert.equal(isCustomerPath('/orders'), false);
  assert.equal(safeNext('/shop/checkout'), '/shop/checkout');
  for (const bad of ['//evil.test', 'https://evil.test', '/\\evil', null]) assert.equal(safeNext(bad), null, String(bad));
});
test('A kept sign-in redirect is followed only when it fits the new role', () => {
  // Regression: a customer signs out on /shop, then an ADMIN signs in from the shop link (?next=/shop).
  for (const role of ['ADMIN', 'STORE_MANAGER', 'STAFF']) {
    for (const path of ['/shop', '/shop?store=1', '/shop/checkout', '/account/orders', '/account/orders/x', '/register', '/login'])
      assert.equal(storefrontFitsRole(role, path), false, role + path);
    for (const path of ['/dashboard', '/sales/history', '/orders'])
      assert.equal(storefrontFitsRole(role, path), true, role + path);
  }
  for (const path of ['/shop', '/shop/checkout', '/account/orders/x']) assert.equal(storefrontFitsRole('CUSTOMER', path), true, path);
  for (const path of ['/dashboard', '/users', '/orders', '/login', '/register']) assert.equal(storefrontFitsRole('CUSTOMER', path), false, path);
});
test('Cart lines remember the confirmed price and report later price changes (promotion start/end)', () => {
  const { changedPrices, confirmPrices, parseCart } = require('../src/lib/shop.ts');
  const current = new Map([['a', { price: '15000' }], ['b', { price: '9000' }]]);
  const lines = [{ productId: 'a', quantity: '2', price: '20000' }, { productId: 'b', quantity: '1', price: '9000.00' }, { productId: 'c', quantity: '1' }];
  assert.deepEqual(changedPrices(lines, current), [{ productId: 'a', before: '20000', after: '15000' }]);
  const confirmed = confirmPrices(lines, current);
  assert.deepEqual(changedPrices(confirmed, current), []);
  assert.equal(confirmed[0].price, '15000');
  assert.equal(confirmed[2].price, undefined, 'unknown products keep their line unchanged');
  assert.deepEqual(parseCart(JSON.stringify([{ productId: 'a', quantity: '1', price: 5 }, { productId: 'b', quantity: '1' }])), [{ productId: 'b', quantity: '1' }]);
});
test('Promotions are a STORE_MANAGER page only', () => {
  const { canAccessSection } = require('../src/lib/navigation.ts');
  assert.equal(canAccessSection('STORE_MANAGER', 'promotions'), true);
  for (const role of ['ADMIN', 'STAFF', 'CUSTOMER']) assert.equal(canAccessSection(role, 'promotions'), false, role);
  assert.equal(canAccessSection('ADMIN', 'orders'), true, 'other admin sections are unchanged');
});
