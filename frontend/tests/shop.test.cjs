const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./load-ts.cjs');
const { lineTotal, sumMoney, compareDecimal, validQuantity, normalizePhone } = require('../src/lib/shop-math.ts');
const { isCustomerPath, isPublicShopPath, safeNext } = require('../src/lib/shop-routes.ts');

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
