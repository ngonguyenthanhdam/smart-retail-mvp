import { test, expect, type Route } from '@playwright/test';
import { mockApi, store, product } from './fixtures';
import type { CheckoutPayload, Payment } from '../../src/components/momo-checkout';

const reply = (r: Route, json: unknown, status = 200) =>
  r.fulfill({
    json,
    status,
    headers: {
      'Access-Control-Allow-Origin': 'http://127.0.0.1:' + (process.env.PLAYWRIGHT_PORT || '3000'),
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': '*',
    },
  });

test('cash remains available without credentials', async ({ page }) => {
  await mockApi(page, { role: 'STAFF' });
  await page.goto('/sales');
  await expect(page.locator('#pos-payment-method ~ .field-hint')).toHaveCount(0);
  await expect(page.locator('#pos-payment-method')).toHaveValue('CASH');
  await expect(page.locator('option[value=MOMO]')).toBeDisabled();
});

test('a failed register check keeps cash available and retries MoMo availability', async ({ page }) => {
  await mockApi(page, { role: 'STAFF' });
  let available = false;
  await page.route('**/payments/momo/register', route => {
    if (route.request().method() === 'OPTIONS') return reply(route, {});
    return available ? reply(route, { enabled: true, active: null }) : reply(route, {}, 503);
  });
  const failed = page.waitForResponse(response => response.url().endsWith('/payments/momo/register') && response.status() === 503);
  await page.goto('/sales');
  await failed;
  await expect(page.locator('#pos-payment-method ~ .field-hint')).toHaveCount(0);
  await expect(page.locator('#pos-payment-method')).toHaveValue('CASH');
  await expect(page.locator('option[value=MOMO]')).toBeDisabled();
  available = true;
  await expect(page.locator('option[value=MOMO]')).toBeEnabled({ timeout: 12000 });
});

test('MoMo cart and modal recover, retry only on expiry, then show a paid receipt', async ({
  page,
}) => {
  await mockApi(page, { role: 'STAFF' });
  let current: Payment | null = null;
  const submissions: CheckoutPayload[] = [];
  await page.route('**/payments/momo**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'OPTIONS') return reply(route, {});
    if (path.endsWith('/register'))
      return reply(route, {
        enabled: true,
        active: current?.status === 'PENDING' ? current : null,
      });
    if (path.endsWith('/review')) return reply(route, []);
    if (route.request().method() === 'POST') {
      const data: CheckoutPayload = route.request().postDataJSON();
      submissions.push(data);
      current = {
        id: data.clientRequestId,
        items: data.items,
        discountAmount: '0',
        location: store,
        amount: 20001,
        qr: 'isolated-browser-qr-' + submissions.length,
        status: 'PENDING',
        prices: [
          { productId: product.id, name: product.name, unitPrice: '10000.5', lineTotal: '20001' },
        ],
        transId: null,
        saleId: null,
        paidAt: null,
        missingQr: false,
      };
      return reply(route, current, 201);
    }
    return path.endsWith('/' + current?.id) ? reply(route, current) : reply(route, {}, 404);
  });
  await page.route('**/payments/momo/receipts/receipt-id', (route) =>
    reply(route, {
      id: 'receipt-id',
      invoiceNumber: 'INV-browser',
      location: store,
      creator: { fullName: 'Cashier' },
      paymentMethod: 'MOMO',
      momoPayment: { transId: '123456' },
      status: 'COMPLETED',
      soldAt: new Date().toISOString(),
      subtotal: '20001',
      totalAmount: '20001',
      discountAmount: '0',
      items: [
        {
          id: 'line',
          product,
          productId: product.id,
          quantity: '2',
          unitPrice: '10000.5',
          lineTotal: '20001',
          discountAmount: '0',
        },
      ],
    }),
  );
  await page.goto('/sales');
  await page.locator('button.pos-product').first().click();
  await page.locator('button.pos-product').first().click();
  await page.locator('#pos-payment-method').selectOption('MOMO');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('button.checkout-button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Đang chờ thanh toán')).toBeVisible();
  await expect(dialog.locator('svg title').filter({ hasText: 'MoMo QR' })).toHaveCount(1);
  await expect(dialog.locator('input, a')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await dialog.locator('figure svg').boundingBox();
  expect(bounds?.width).toBeGreaterThan(220);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await dialog.screenshot({ path: '../.test-artifacts/momo-mobile-dialog.png' });
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.locator('#pos-payment-method')).toBeDisabled();
  await expect(page.locator('.quantity-control input:enabled')).toHaveCount(0);
  await page.reload();
  await expect(dialog.getByText('Đang chờ thanh toán')).toBeVisible();
  await dialog.getByRole('button', { name: 'English', exact: true }).click();
  await expect(dialog.getByText('Awaiting payment')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Create a new QR code' })).toHaveCount(0);
  const active = () => current as unknown as Payment;
  active().status = 'EXPIRED';
  active().qr = null;
  await dialog.getByRole('button', { name: 'Create a new QR code' }).click();
  await expect(dialog.getByText('Awaiting payment')).toBeVisible();
  expect(submissions).toHaveLength(2);
  expect(submissions[0]!.clientRequestId).not.toBe(submissions[1]!.clientRequestId);
  expect(Number(submissions[1]!.expectedTotal)).toBe(20001);
  active().status = 'PAID';
  active().saleId = 'receipt-id';
  active().transId = '123456';
  await expect(dialog.getByText('INV-browser')).toBeVisible();
  await expect(dialog.getByText('Paid', { exact: true })).toBeVisible();
  await expect(dialog.getByText('123456')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /print/i })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'New transaction' }).click();
  await expect(page.locator('.cart-lines article')).toHaveCount(0);
  await expect(page.locator('#pos-payment-method')).toBeEnabled();
});

test('history filters cash and MoMo while keeping legacy invoices unclassified', async ({ page }) => {
  await mockApi(page, { role: 'STORE_MANAGER' });
  const base = { location: store, locationId: store.id, status: 'COMPLETED', soldAt: '2026-11-20T02:30:00Z', totalAmount: '20001' };
  const rows = [
    { ...base, id: 'h1', invoiceNumber: 'INV-M', paymentMethod: 'MOMO', momoPayment: { transId: '777777' } },
    { ...base, id: 'h2', invoiceNumber: 'INV-C', paymentMethod: 'CASH', momoPayment: null },
    { ...base, id: 'h3', invoiceNumber: 'INV-L', paymentMethod: null, momoPayment: null },
  ];
  await page.route('**:3001/sales?**', route => {
    const method = new URL(route.request().url()).searchParams.get('paymentMethod');
    const items = rows.filter(row => !method || row.paymentMethod === method);
    return reply(route, { items, total: items.length, page: 1, pageSize: 20 });
  });
  await page.goto('/sales/history');
  await page.getByRole('button', { name: 'English', exact: true }).first().click();
  await expect(page.getByRole('row').filter({ hasText: 'INV-L' })).toContainText('Unrecorded');
  for (const [method, invoice] of [['MOMO', 'INV-M'], ['CASH', 'INV-C'], ['', 'INV-L']]) {
    if (!(await page.locator('#operation-method').isVisible())) await page.locator('.filter-disclosure-toggle').click();
    await page.locator('#operation-method').selectOption(method);
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page.getByRole('row').filter({ hasText: invoice })).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(method ? 1 : 3);
    if (method === 'MOMO') await expect(page.locator('tbody tr')).toContainText('777777');
  }
});
