import { expect, test, type Page } from '@playwright/test';
import { mockApi, store, product } from './fixtures';

/** P05: STT theo trang server, mã HĐ/PN ngắn, tab sổ ZaloPay Sandbox, tham chiếu dài trong chi tiết. */
const cors = {
  'Access-Control-Allow-Origin': `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || '3000'}`,
  'Access-Control-Allow-Credentials': 'true',
};
const sale = (n: number) => ({
  id: `sale-${n}`,
  displayCode: `HD${String(n).padStart(4, '0')}`,
  invoiceNumber: `INV-20261203-${'9'.repeat(18)}-${n}`,
  locationId: store.id,
  location: store,
  status: 'COMPLETED',
  soldAt: '2026-11-09T00:00:00Z',
  subtotal: '10000',
  discountAmount: '0',
  totalAmount: '10000',
  paymentMethod: n === 23 ? 'ZALOPAY' : 'CASH',
  payment: n === 23 ? { transId: '261203000123456789' } : null,
  creator: { fullName: 'Nhân viên' },
});
const purchase = (n: number) => ({
  id: `po-${n}`,
  displayCode: `PN${String(n).padStart(4, '0')}`,
  orderNumber: `PO-20261203-${'7'.repeat(20)}-${n}`,
  locationId: store.id,
  location: store,
  status: 'DRAFT',
  orderedAt: '2026-11-09',
  receivedAt: null,
  totalCost: '5000',
  note: null,
  creator: { fullName: 'Quản lý' },
});

/** 23 bản ghi, server trả pageSize 10: trang 1 = 10, trang 2 = 10, trang 3 = 3. */
async function pagedList(page: Page, path: '/sales' | '/purchases', make: (n: number) => object) {
  const requested: string[] = [];
  await page.route((url) => url.port === '3001' && url.pathname === path, (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ headers: cors, json: {} });
    const url = new URL(route.request().url());
    requested.push(url.search);
    const current = Number(url.searchParams.get('page') ?? 1);
    const rows = Array.from({ length: 23 }, (_, i) => make(23 - i));
    return route.fulfill({
      headers: cors,
      json: { items: rows.slice((current - 1) * 10, current * 10), total: 23, page: current, pageSize: 10 },
    });
  });
  return requested;
}

async function expectRows(page: Page, numbers: string[]) {
  await expect(page.locator('tbody tr td.row-number-cell')).toHaveText(numbers);
}
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => String(from + i));

for (const locale of ['vi', 'en'] as const) {
  test(`sales history numbers rows across server pages and keeps codes separate in ${locale}`, async ({ page }) => {
    await page.context().addCookies([{ name: 'retailsense-locale', value: locale, url: 'http://127.0.0.1:3000' }]);
    await mockApi(page);
    await pagedList(page, '/sales', sale);
    await page.goto('/sales/history');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    // Prompt 01: page headers carry only the title (no generic description line).
    await expect(page.locator('.page-description')).toHaveCount(0);
    await expect(page.getByRole('tab', { name: locale === 'vi' ? 'Hóa đơn' : 'Invoices' })).toHaveAttribute('aria-selected', 'true');
    const header = page.locator('thead th');
    await expect(header.first()).toHaveText(locale === 'vi' ? 'STT' : 'No.');
    await expect(header).toHaveCount(7);
    await expectRows(page, range(1, 10));
    await expect(page.locator('tbody tr').first().locator('th')).toContainText('HD0023');
    // Long source numbers and transaction ids are not rendered in the list.
    await expect(page.locator('tbody')).not.toContainText('INV-20261203');
    await expect(page.locator('tbody')).not.toContainText('261203000123456789');
    await expect(page.locator('.admin-pagination p')).toContainText(locale === 'vi' ? '1/3' : 'Page 1 of 3');
    const next = page.getByRole('button', { name: locale === 'vi' ? 'Tiếp' : 'Next', exact: true });
    await next.click();
    await expect(page.locator('tbody tr').first().locator('th')).toContainText('HD0013');
    await expectRows(page, range(11, 10));
    await next.click();
    await expect(page.locator('tbody tr').first().locator('th')).toContainText('HD0003');
    await expectRows(page, range(21, 3));
    await expect(next).toBeDisabled();
  });
}

test('sale detail shows the short code with copyable source number and transaction id, Escape closes it', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockApi(page);
  await pagedList(page, '/sales', sale);
  await page.route((url) => url.port === '3001' && url.pathname === '/sales/sale-23', (route) =>
    route.fulfill({ headers: cors, json: { ...sale(23), importJobId: null, items: [] } }),
  );
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/sales/history');
  const view = page.locator('tbody tr').filter({ hasText: 'HD0023' }).getByRole('button', { name: 'Xem chi tiết', exact: true });
  await view.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.operation-code')).toHaveText('HD0023');
  await expect(dialog).toContainText(`INV-20261203-${'9'.repeat(18)}-23`);
  await expect(dialog).toContainText('261203000123456789');
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1)).toBe(true);
  await dialog.getByRole('button', { name: 'Sao chép Mã giao dịch' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('261203000123456789');
  await expect(dialog.getByRole('status').filter({ hasText: 'Đã sao chép' })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(view).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('ZaloPay Sandbox ledger tab shows every state, cursor pages and no row numbers', async ({ page }) => {
  await mockApi(page, { role: 'STORE_MANAGER' });
  await pagedList(page, '/sales', sale);
  const states = ['CREATING', 'VERIFYING', 'PENDING', 'REVIEW_REQUIRED', 'PAID', 'FAILED', 'EXPIRED', 'CANCELLED'];
  const cursors: string[] = [];
  await page.route((url) => url.port === '3001' && url.pathname === '/payments/zalopay/history', (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor') ?? '';
    cursors.push(cursor);
    const items = (cursor ? ['EXPIRED'] : states).map((status, i) => ({
      id: `${cursor || 'p'}-${i}`,
      reference: `261203_${'5'.repeat(24)}_${i}`,
      amount: 1000 * (i + 1),
      status,
      expiresAt: '2026-12-03T01:00:00Z',
      qr: null,
      saleId: status === 'PAID' ? 'sale-23' : null,
      saleCode: status === 'PAID' ? 'HD0023' : null,
      cancelRequested: false,
      createdAt: '2026-12-03T00:00:00Z',
      transId: status === 'PAID' ? '261203000123456789' : null,
      locationName: store.name,
    }));
    return route.fulfill({ headers: cors, json: { items, next: cursor ? null : 'p-7' } });
  });
  await page.goto('/sales/history');
  const invoices = page.getByRole('tab', { name: 'Hóa đơn' });
  await invoices.focus();
  await page.keyboard.press('ArrowRight');
  const wallet = page.getByRole('tab', { name: 'Giao dịch ZaloPay Sandbox' });
  await expect(wallet).toHaveAttribute('aria-selected', 'true');
  await expect(wallet).toBeFocused();
  const panel = page.getByRole('tabpanel');
  for (const label of ['Đang tạo mã', 'Đang xác minh', 'Chờ thanh toán', 'Cần đối soát', 'Thành công', 'Thất bại', 'Hết hạn', 'Đã hủy'])
    await expect(panel.locator('tbody')).toContainText(label);
  await expect(panel.locator('.row-number-cell')).toHaveCount(0);
  await expect(panel.locator('tbody')).not.toContainText('261203_');
  await expect(panel.locator('tbody tr').filter({ hasText: 'Thành công' })).toContainText('HD0023');
  const paidRow = panel.locator('tbody tr').filter({ hasText: 'Thành công' });
  await paidRow.getByRole('button', { name: 'Chi tiết' }).click();
  await expect(paidRow.getByRole('button', { name: 'Ẩn' })).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toContainText('261203000123456789');
  await expect(panel).toContainText(`261203_${'5'.repeat(24)}_4`);
  await panel.getByRole('button', { name: 'Giao dịch cũ hơn' }).click();
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  expect(cursors).toEqual(['', 'p-7']);
  await page.keyboard.press('Shift+Tab');
  await page.getByRole('tab', { name: 'Hóa đơn' }).click();
  await expect(page.locator('tbody td.row-number-cell').first()).toHaveText('1');
});

test('ZaloPay Sandbox ledger filters run on the server, reset the cursor and reject a reversed range', async ({ page }) => {
  await mockApi(page);
  await pagedList(page, '/sales', sale);
  const queries: URLSearchParams[] = [];
  await page.route((url) => url.port === '3001' && url.pathname === '/payments/zalopay/history', (route) => {
    const query = new URL(route.request().url()).searchParams;
    queries.push(query);
    const cursor = query.get('cursor');
    const items = [{ id: cursor ? 'older-1' : 'p-1', reference: `261203_${'7'.repeat(32)}`, amount: 5000, status: 'PAID',
      expiresAt: '2026-12-03T01:00:00Z', qr: null, saleId: 'sale-23', saleCode: 'HD0023', cancelRequested: false,
      createdAt: '2026-12-03T00:00:00Z', transId: '261203000123456789', locationName: store.name }];
    return route.fulfill({ headers: cors, json: { items, next: cursor ? null : 'p-1' } });
  });
  await page.goto('/sales/history');
  await page.getByRole('tab', { name: 'Giao dịch ZaloPay Sandbox' }).click();
  const panel = page.getByRole('tabpanel');
  // Compact transaction code in the list; the full id stays in the details.
  await expect(panel.locator('tbody th').first()).toHaveText('…23456789');
  await panel.getByRole('button', { name: 'Giao dịch cũ hơn' }).click();
  await expect.poll(() => queries.at(-1)?.get('cursor')).toBe('p-1');
  await panel.locator('#wallet-search').fill('HD0023');
  await panel.locator('#wallet-location').selectOption(store.id);
  await panel.locator('#wallet-status').selectOption('PAID');
  await panel.locator('#wallet-from').fill('2026-12-01');
  await panel.locator('#wallet-to').fill('2026-12-03');
  await panel.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  await expect.poll(() => queries.at(-1)?.toString()).toBe(
    new URLSearchParams({ search: 'HD0023', locationId: store.id, status: 'PAID', from: '2026-12-01', to: '2026-12-03' }).toString());
  const count = queries.length;
  await panel.locator('#wallet-from').fill('2026-12-05');
  await panel.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  await expect(panel.getByRole('alert')).toHaveText('Từ ngày không được sau Đến ngày.');
  expect(queries.length).toBe(count);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('STAFF keeps the POS cart while switching to sales history and back', async ({ page }) => {
  await mockApi(page, { role: 'STAFF' });
  await pagedList(page, '/sales', sale);
  await page.goto('/sales');
  const add = page.locator('.pos-catalog button[aria-label]:enabled').first();
  await add.click();
  await add.click();
  const cart = page.locator('.pos-cart, .cart-panel, [aria-label*="Giỏ"]').first();
  const before = await cart.innerText();
  expect(before).toContain(product.name);
  await page.locator('.segmented-control').getByRole('button', { name: 'Lịch sử bán hàng' }).click();
  await expect(page.locator('tbody td.row-number-cell').first()).toHaveText('1');
  await page.locator('.segmented-control').getByRole('button', { name: 'Quầy bán hàng' }).click();
  await expect(cart).toBeVisible();
  expect(await cart.innerText()).toBe(before);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
});

test('purchase list numbers rows from the server page size and shows PN codes', async ({ page }) => {
  await mockApi(page);
  await pagedList(page, '/purchases', purchase);
  await page.route((url) => url.port === '3001' && url.pathname === '/purchases/po-23', (route) =>
    route.fulfill({ headers: cors, json: { ...purchase(23), importJobId: null, replenishmentRecommendationId: null, items: [], revision: 0 } }),
  );
  await page.goto('/purchases');
  await expectRows(page, range(1, 10));
  await expect(page.locator('tbody tr').first().locator('th')).toHaveText('PN0023');
  await expect(page.locator('tbody')).not.toContainText('PO-20261203');
  await page.getByRole('button', { name: 'Tiếp', exact: true }).click();
  await expectRows(page, range(11, 10));
  await page.getByRole('button', { name: 'Trước', exact: true }).click();
  await page.locator('tbody tr').filter({ hasText: 'PN0023' }).getByRole('button', { name: 'Xem chi tiết', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.operation-code')).toHaveText('PN0023');
  await expect(dialog).toContainText(`PO-20261203-${'7'.repeat(20)}-23`);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
