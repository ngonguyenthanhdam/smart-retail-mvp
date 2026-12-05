import { expect, test, type Route } from '@playwright/test';
import { mockApi, store } from './fixtures';

const json = (route: Route, body: unknown, status = 200) => route.fulfill({
  status, json: body,
  headers: { 'Access-Control-Allow-Origin': `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || '3000'}`, 'Access-Control-Allow-Credentials': 'true' },
});
const shopProduct = {
  productId: 'product-1', name: 'Cà phê nguyên chất', category: null, imageKey: 'drinks', imagePath: null,
  unit: { name: 'Hộp', code: 'BOX', allowFraction: false }, price: '25000', available: true, maxQuantity: '3',
};
const order = (over: Record<string, unknown> = {}) => ({
  id: 'order-1', orderNumber: 'DH261202-ABCD1234', version: 0, store: { ...store, code: 'TEST' }, status: 'OPEN',
  fulfillmentMethod: 'DELIVERY', fulfillmentStatus: 'PLACED', paymentMethod: 'CASH', paymentStatus: 'UNPAID',
  subtotal: '50000', totalAmount: '50000', contact: { name: 'Lê Văn B', phone: '0912345678', address: '12 Nguyễn Huệ, Quận 1' },
  note: null, items: [{ productId: 'product-1', productName: 'Cà phê nguyên chất', unitName: 'Hộp', quantity: '2', unitPrice: '25000', lineTotal: '50000' }],
  createdAt: new Date().toISOString(), holdExpiresAt: null, cancelRequestedAt: null, cancelRequestReason: null, cancelledAt: null,
  cancelReason: null, handedOverAt: null, payment: null, receipt: null,
  timeline: [{ action: 'PLACED', at: new Date().toISOString(), from: null, to: 'OPEN/PLACED/UNPAID' }], actions: ['CANCEL'], ...over,
});

async function shopRoutes(page: import('@playwright/test').Page) {
  await page.route('**/shop/stores', (r) => json(r, [{ id: store.id, name: store.name, address: store.address, district: store.district, city: store.city }]));
  await page.route('**/shop/products?**', (r) => json(r, { store: { id: store.id, name: store.name }, items: [shopProduct], total: 1, page: 1, pageSize: 48 }));
}

test('a visitor browses the store without signing in and is sent to sign in before checkout', async ({ page }) => {
  await mockApi(page, { authenticated: false });
  await shopRoutes(page);
  await page.goto('/shop');
  await expect(page.getByRole('heading', { name: 'Mua sắm' })).toBeVisible();
  await page.getByRole('button', { name: 'Thêm vào giỏ' }).click();
  await page.getByRole('button', { name: 'Thêm vào giỏ' }).click();
  await page.getByRole('button', { name: /Giỏ hàng/ }).click();
  await expect(page.locator('.shop-total strong')).toContainText('50.000');
  await page.getByRole('link', { name: 'Đặt hàng' }).click();
  await expect(page).toHaveURL(/\/login\?next=%2Fshop%2Fcheckout/);
});

test('a customer places a delivery order with validated contact data and sees its status', async ({ page }) => {
  await mockApi(page, { role: 'CUSTOMER' });
  await shopRoutes(page);
  let placed: Record<string, unknown> | null = null;
  await page.route('**/orders', (r) => {
    if (r.request().method() !== 'POST') return json(r, { items: [], total: 0, page: 1, pageSize: 50 });
    placed = r.request().postDataJSON();
    return json(r, order(), 201);
  });
  await page.route('**/orders/order-1', (r) => json(r, order()));
  await page.goto('/shop');
  await page.getByRole('button', { name: 'Thêm vào giỏ' }).click();
  await page.getByRole('button', { name: 'Thêm vào giỏ' }).click();
  await page.getByRole('button', { name: /Giỏ hàng/ }).click();
  await page.getByRole('link', { name: 'Đặt hàng' }).click();
  await expect(page.getByRole('heading', { name: 'Thanh toán đơn hàng' })).toBeVisible();
  // Delivery is preselected and the recipient comes from the signed-in account.
  await expect(page.getByRole('radio', { name: /Giao tận nơi/ })).toBeChecked();
  await expect(page.getByLabel('Người nhận')).toHaveValue('Người dùng thử nghiệm');
  await page.getByLabel('Số điện thoại').fill('12345');
  await page.getByRole('button', { name: 'Xác nhận đặt hàng' }).click();
  await expect(page.getByText('Số điện thoại Việt Nam gồm 10 chữ số')).toBeVisible();
  expect(placed).toBeNull();
  await page.getByLabel('Người nhận').fill('Lê Văn B');
  await page.getByLabel('Số điện thoại').fill('0912 345 678');
  await page.getByLabel('Địa chỉ giao hàng').fill('12 Nguyễn Huệ, Quận 1');
  await page.getByRole('button', { name: 'Xác nhận đặt hàng' }).click();
  await expect(page).toHaveURL(/\/account\/orders\/order-1$/);
  expect(placed).toMatchObject({ storeId: store.id, fulfillmentMethod: 'DELIVERY', paymentMethod: 'CASH', expectedTotal: '50000',
    items: [{ productId: 'product-1', quantity: '2' }], contactPhone: '0912 345 678' });
  await expect(page.getByText('Chờ xác nhận')).toBeVisible();
  await expect(page.getByText('Chờ thu tiền mặt')).toBeVisible();
  // A customer never reaches the back office.
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/shop$/);
});

test('store staff hand over a cash order only with the exact amount', async ({ page }) => {
  await mockApi(page, { role: 'STAFF' });
  const ready = order({ fulfillmentStatus: 'OUT_FOR_DELIVERY', version: 2, actions: ['HANDOVER', 'CANCEL', 'NOTE'], customer: { fullName: 'Khách A', email: 'a@example.test' } });
  let body: Record<string, unknown> | null = null;
  await page.route('**/orders?**', (r) => json(r, { items: [{ ...ready, store: { id: store.id, name: store.name }, lineCount: 1, cancelRequested: false, customerName: 'Khách A' }], total: 1, page: 1, pageSize: 50 }));
  await page.route('**/orders/order-1', (r) => json(r, ready));
  await page.route('**/orders/order-1/status', (r) => {
    body = r.request().postDataJSON();
    return json(r, order({ status: 'COMPLETED', fulfillmentStatus: 'HANDED_OVER', paymentStatus: 'PAID', actions: ['NOTE'],
      receipt: { invoiceNumber: 'INV-1', soldAt: new Date().toISOString(), totalAmount: '50000', saleId: 'sale-1' }, customer: { fullName: 'Khách A', email: 'a@example.test' } }));
  });
  await page.goto('/orders');
  await page.getByRole('button', { name: /DH261202-ABCD1234/ }).click();
  await page.getByRole('button', { name: 'Bàn giao' }).click();
  await page.getByLabel(/Số tiền mặt đã thu/).fill('50000');
  await page.getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page.getByText('INV-1')).toBeVisible();
  expect(body).toEqual({ action: 'HANDOVER', expectedVersion: 2, cashReceived: '50000' });
});
