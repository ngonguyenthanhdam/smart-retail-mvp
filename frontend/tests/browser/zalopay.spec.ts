import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

test('a pending wallet order survives closing the popup and a verified payment opens its invoice', async ({ page }) => {
  const api = await mockApi(page, { role: 'STAFF' });
  const timestamp = new Date().toISOString();
  let paymentId = '';
  let verified = false;
  let invoiceReads = 0;
  const order = () => ({
    id: paymentId,
    reference: 'sandbox-order',
    status: verified ? 'PAID' : 'PENDING',
    amount: 20001,
    saleId: verified ? 'wallet-sale' : null,
    qr: verified ? null : 'https://sbgateway.zalopay.vn/openinapp?order=test',
    createdAt: timestamp,
    expiresAt: new Date(Date.parse(timestamp) + 300000).toISOString(),
    cancelRequested: false,
  });
  await page.route('**/payments/zalopay/**', route => route.fulfill({ json:
    route.request().url().endsWith('/register') ? { enabled: true, active: null } : order(),
  }));
  await page.route('**/payments/zalopay', route => {
    const request = route.request().postDataJSON();
    expect(Number(request.expectedTotal)).toBe(20001);
    expect(request.items).toEqual([{ productId: 'product-1', quantity: '2' }]);
    paymentId = request.clientRequestId;
    return route.fulfill({ status: 201, json: order() });
  });
  await page.route('**/sales/wallet-sale', route => {
    invoiceReads++;
    return route.fulfill({ json: {
      id: 'wallet-sale', invoiceNumber: 'INV-SANDBOX', paymentMethod: 'ZALOPAY',
      isSandbox: true, status: 'COMPLETED', soldAt: timestamp, items: [],
      subtotal: '20001', totalAmount: '20001', discountAmount: '0', payment: { transId: '10000000000000001' },
    }});
  });
  await page.goto('/sales');
  const add = page.locator('.pos-catalog button[aria-label]:enabled').first();
  await add.click();
  await add.click();
  await page.locator('select:has(option[value="ZALOPAY"])').selectOption('ZALOPAY');
  await page.locator('.checkout-button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('svg:has(title)')).toBeVisible();
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Đóng cửa sổ thanh toán?' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Đóng cửa sổ', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  verified = true;
  await expect(dialog.getByText('INV-SANDBOX')).toBeVisible({ timeout: 12000 });
  await expect(dialog.getByText('ZaloPay Sandbox')).toBeVisible();
  await expect(dialog.getByText('10000000000000001')).toBeVisible();
  expect(invoiceReads).toBe(1);
  expect(api.writes.filter(write => write.path === '/sales')).toHaveLength(0);
});
