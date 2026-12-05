import { expect, test, type Page, type Route } from '@playwright/test';
import { inventory, mockApi, store, storeProduct } from './fixtures';

// Task 02: categories, All / Best sellers / On sale, sale prices, cart price changes, manager promotions page, POS price.
const origin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || '3000'}`;
const json = (route: Route, body: unknown, status = 200) => route.fulfill({
  status, json: body, headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' },
});
const base = { imageKey: 'drinks', imagePath: null, unit: { name: 'Hộp', code: 'BOX', allowFraction: false }, available: true, maxQuantity: '9', category: null };
type Item = Omit<typeof base, 'category'> & { category: string | null; productId: string; name: string; categoryId: string; price: string;
  promotion: { regularPrice: string; percentOff: number; endsAt: string | null } | null; bestSellerRank: number | null };
const items: Item[] = [
  { ...base, productId: 'p-milk', name: 'Sữa tươi', categoryId: 'c-milk', price: '15000', promotion: { regularPrice: '20000', percentOff: 25, endsAt: null }, bestSellerRank: 1 },
  { ...base, productId: 'p-water', name: 'Nước khoáng', categoryId: 'c-water', price: '8000', promotion: null, bestSellerRank: 2 },
  { ...base, productId: 'p-chicken', name: 'Thịt gà', categoryId: 'c-chicken', price: '60000', promotion: null, bestSellerRank: null },
];
const categories = [
  { id: 'c-drinks', name: 'Đồ uống', count: 2, children: [{ id: 'c-water', name: 'Nước', count: 1 }, { id: 'c-milk', name: 'Sữa', count: 1 }] },
  { id: 'c-meat', name: 'Thịt', count: 1, children: [{ id: 'c-chicken', name: 'Gà', count: 1 }, { id: 'c-beef', name: 'Bò', count: 0 }] },
  { id: 'c-empty', name: 'Đồ gia dụng', count: 0, children: [] },
];
const parents: Record<string, string[]> = { 'c-drinks': ['c-water', 'c-milk'], 'c-meat': ['c-chicken', 'c-beef'] };

async function shop(page: Page, state: { items: Item[]; requests: URLSearchParams[] }) {
  await page.route('**/shop/stores', (r) => json(r, [{ id: store.id, name: store.name, address: null, district: null, city: null }]));
  await page.route('**/shop/categories?**', (r) => json(r, { store: { id: store.id, name: store.name }, items: categories }));
  await page.route('**/shop/products?**', (r) => {
    const q = new URL(r.request().url()).searchParams;
    state.requests.push(q);
    const cat = q.get('categoryId');
    let list = state.items.filter((i) => !cat || i.categoryId === cat || parents[cat]?.includes(i.categoryId));
    if (q.get('view') === 'best') list = list.filter((i) => i.bestSellerRank).sort((a, b) => a.bestSellerRank! - b.bestSellerRank!);
    if (q.get('view') === 'sale') list = list.filter((i) => i.promotion);
    return json(r, { store: { id: store.id, name: store.name }, items: list, total: list.length, page: 1, pageSize: 48 });
  });
}

test('shop: category menu with subcategories, All / Best sellers / On sale, badges and struck-through regular price', async ({ page }) => {
  await mockApi(page, { authenticated: false });
  const state = { items, requests: [] as URLSearchParams[] };
  await shop(page, state);
  await page.goto('/shop');
  const grid = page.locator('.shop-grid');
  await expect(grid.locator('.shop-card')).toHaveCount(3);
  const milk = grid.locator('.shop-card', { hasText: 'Sữa tươi' });
  await expect(milk.locator('.shop-badge-best')).toHaveText('Bán chạy');
  await expect(milk.locator('.shop-badge-sale')).toHaveText('-25%');
  await expect(milk.locator('.shop-sale-price')).toContainText('15.000');
  await expect(milk.locator('s.shop-regular-price')).toContainText('20.000');
  await expect(grid.locator('.shop-card', { hasText: 'Thịt gà' }).locator('.shop-badge')).toHaveCount(0);
  // Empty categories are not offered; a parent shows its subcategories.
  const menu = page.getByRole('navigation', { name: 'Danh mục' });
  await expect(menu.getByRole('button', { name: /Đồ gia dụng/ })).toHaveCount(0);
  await menu.getByRole('button', { name: /^Thịt/ }).click();
  await expect(grid.locator('.shop-card')).toHaveCount(1);
  await expect(menu.getByRole('button', { name: /^Bò/ })).toHaveCount(0);
  await menu.getByRole('button', { name: /^Đồ uống/ }).click();
  await menu.getByRole('button', { name: /^Sữa/ }).click();
  await expect(grid.locator('.shop-card')).toHaveCount(1);
  expect(state.requests.at(-1)!.get('categoryId')).toBe('c-milk');
  await menu.getByRole('button', { name: 'Tất cả', exact: true }).click();
  // Filters: one grid only.
  const filters = page.getByRole('group', { name: 'Lọc sản phẩm' });
  await filters.getByRole('button', { name: 'Bán chạy' }).click();
  await expect(grid.locator('.shop-card h3')).toHaveText(['Sữa tươi', 'Nước khoáng']);
  await expect(page.getByText('Tối đa 6 sản phẩm')).toBeVisible();
  await filters.getByRole('button', { name: 'Giảm giá' }).click();
  await expect(grid.locator('.shop-card h3')).toHaveText(['Sữa tươi']);
  await expect(page.locator('.shop-grid')).toHaveCount(1);
  // Empty best-seller state.
  state.items = items.map((i) => ({ ...i, bestSellerRank: null }));
  await filters.getByRole('button', { name: 'Tất cả' }).click();
  await filters.getByRole('button', { name: 'Bán chạy' }).click();
  await expect(page.getByText('Chưa có dữ liệu bán chạy trong 30 ngày gần nhất')).toBeVisible();
  // English.
  await page.getByRole('button', { name: 'English' }).first().click();
  await expect(page.getByRole('group', { name: 'Filter products' }).getByRole('button', { name: 'On sale' })).toBeVisible();
  await expect(page.getByText('No best-seller data for this store in the last 30 days yet.')).toBeVisible();
});

test('shop on a phone: category menu scrolls inside its row without page overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockApi(page, { authenticated: false });
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `c-${i}`, name: `Danh mục dài số ${i}`, count: 1, children: [] }));
  await page.route('**/shop/stores', (r) => json(r, [{ id: store.id, name: store.name, address: null, district: null, city: null }]));
  await page.route('**/shop/categories?**', (r) => json(r, { items: many }));
  await page.route('**/shop/products?**', (r) => json(r, { store, items, total: 3, page: 1, pageSize: 48 }));
  await page.goto('/shop');
  await expect(page.locator('.shop-chip').first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const row = page.locator('.shop-chip-row').first();
  expect(await row.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
});

test('cart and checkout ask the customer to confirm a changed price before ordering', async ({ page }) => {
  await mockApi(page, { role: 'CUSTOMER' });
  const state = { items: items.map((i) => ({ ...i })), requests: [] as URLSearchParams[] };
  await shop(page, state);
  let placed: Record<string, unknown> | null = null;
  await page.route('**/orders', (r) => {
    if (r.request().method() !== 'POST') return json(r, { items: [], total: 0, page: 1, pageSize: 50 });
    placed = r.request().postDataJSON();
    return json(r, { message: 'stop' }, 503);
  });
  await page.goto('/shop');
  // The same product also appears in Flash Sale and Best sellers; use the full list.
  await page.locator('.shop-grid .shop-card', { hasText: 'Sữa tươi' }).getByRole('button', { name: 'Thêm vào giỏ' }).click();
  await page.getByRole('button', { name: /Giỏ hàng/ }).click();
  await expect(page.locator('.shop-total strong')).toContainText('15.000');
  // The promotion ends while the item is in the cart.
  state.items = items.map((i) => (i.productId === 'p-milk' ? { ...i, price: '20000', promotion: null } : i));
  await page.goto('/shop/checkout');
  const notice = page.locator('.shop-price-change');
  await expect(notice).toContainText('Giá đã thay đổi');
  await expect(notice).toContainText('15.000');
  await expect(notice).toContainText('20.000');
  await expect(page.getByRole('button', { name: 'Xác nhận đặt hàng' })).toBeDisabled();
  await notice.getByRole('button', { name: 'Đồng ý giá mới' }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.locator('.shop-total strong')).toContainText('20.000');
  await page.getByLabel('Địa chỉ giao hàng').fill('12 Nguyễn Huệ, Quận 1, TP.HCM');
  await page.getByLabel('Số điện thoại').fill('0912345678');
  await page.getByRole('button', { name: 'Xác nhận đặt hàng' }).click();
  await expect.poll(() => placed).not.toBeNull();
  expect(placed).toMatchObject({ expectedTotal: '20000', items: [{ productId: 'p-milk', quantity: '1' }] });
  expect((placed as unknown as { items: Record<string, unknown>[] }).items[0]).not.toHaveProperty('price');
});

test('store manager manages promotions; admin and staff have no promotions page', async ({ page }) => {
  await mockApi(page, { role: 'STORE_MANAGER' });
  const saved: Record<string, unknown>[] = [];
  const promo = { id: 'promo-1', product: { id: 'product-1', sku: 'COFFEE', name: 'Cà phê nguyên chất', unitName: 'Kilogram' }, regularPrice: '10000.5',
    promoPrice: '9000', percentOff: 14, startsAt: '2026-12-01T01:00:00Z', endsAt: '2027-01-01T01:00:00Z', endedEarlyAt: null, status: 'ACTIVE',
    createdBy: 'QL', createdAt: '2026-12-01T01:00:00Z', updatedAt: '2026-12-01T01:00:00Z' };
  await page.route((url) => url.port === '3001' && url.pathname === '/promotions', (r) => {
    if (r.request().method() === 'POST') { saved.push(r.request().postDataJSON()); return json(r, promo, 201); }
    return json(r, { items: [promo], total: 1, page: 1, pageSize: 100 });
  });
  await page.route('**/promotions/options', (r) => json(r, { locationId: store.id, items: [{ productId: 'product-1', sku: 'COFFEE', name: 'Cà phê nguyên chất', unitName: 'Kilogram', sellingPrice: '10000.5' }] }));
  await page.route('**/products/product-1/price-reference**', (r) => json(r, { sellingPrice: '10000.5', baseCost: '5000.25', suggestedUnitCost: null, priceSource: null }));
  await page.goto('/promotions');
  await expect(page.getByRole('heading', { name: 'Giảm giá', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Giảm giá' })).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.locator('tbody')).toContainText('Đang áp dụng');
  await page.getByRole('button', { name: 'Tạo chương trình' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Sản phẩm').selectOption('product-1');
  await expect(dialog.getByLabel('Giá bán hiện tại')).toHaveValue(/10\.000/);
  await dialog.getByLabel(/Giá bán sau giảm/).fill('-5');
  await expect(dialog.getByText('Giá sau giảm phải là số VND nguyên dương.')).toBeVisible();
  await dialog.getByLabel(/Giá bán sau giảm/).fill('12000');
  await expect(dialog.getByText('Giá sau giảm phải thấp hơn giá bán hiện tại.')).toBeVisible();
  await dialog.getByLabel(/Giá bán sau giảm/).fill('4000');
  await expect(dialog.getByText(/nguy cơ lỗ|Rủi ro lỗ|lỗ/i).first()).toBeVisible();
  await dialog.getByLabel(/Giá bán sau giảm/).fill('8000');
  await dialog.getByLabel('Thời gian kết thúc').fill('2020-01-01T10:00');
  await dialog.getByRole('button', { name: 'Lưu' }).click();
  await expect(dialog.getByText('Thời gian kết thúc phải sau thời gian bắt đầu')).toBeVisible();
  expect(saved).toHaveLength(0);
  await dialog.getByLabel('Thời gian kết thúc').fill('2099-01-01T10:00');
  await dialog.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.getByText('Đã lưu chương trình giảm giá.')).toBeVisible();
  expect(saved[0]).toMatchObject({ productId: 'product-1', promoPrice: '8000' });
  expect(String(saved[0].endsAt)).toMatch(/^2099-01-01T\d\d:00:00\.000Z$/);
});

test('admin and staff see no promotions menu and are sent away from the page', async ({ page }) => {
  for (const [role, home] of [['ADMIN', /\/dashboard$/], ['STAFF', /\/sales$/]] as const) {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mockApi(page, { role });
    await page.goto('/promotions');
    await expect(page).toHaveURL(home);
    await expect(page.getByRole('link', { name: 'Giảm giá' })).toHaveCount(0);
  }
});

test('POS charges the effective (promotion) price and shows the regular price struck through', async ({ page }) => {
  await mockApi(page, { role: 'STAFF' });
  await page.route((url) => url.port === '3001' && url.pathname === '/store-products', (r) => json(r, {
    items: [{ ...storeProduct, effectivePrice: '8000', promotion: { promoPrice: '8000', endsAt: null } }], total: 1, page: 1, pageSize: 100,
  }));
  await page.route((url) => url.port === '3001' && url.pathname === '/inventory', (r) => json(r, { items: [inventory], total: 1, page: 1, pageSize: 100 }));
  await page.goto('/sales');
  const card = page.locator('.pos-product').first();
  await expect(card).toContainText('8.000');
  await expect(card.locator('s.pos-regular-price')).toContainText('10.000');
  await card.click();
  await expect(page.locator('.cart-line')).toContainText('8.000');
});
