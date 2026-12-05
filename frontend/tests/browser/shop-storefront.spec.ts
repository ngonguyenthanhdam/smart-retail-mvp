import { expect, test, type Page, type Route } from '@playwright/test';
import { mockApi, store } from './fixtures';

// Storefront redesign: header, banner carousel, Flash Sale / Best sellers / All products, aligned product cards, cart drawer.
const origin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || '3000'}`;
const json = (route: Route, body: unknown, status = 200) => route.fulfill({
  status, json: body, headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' },
});
const unit = { name: 'Hộp', code: 'BOX', allowFraction: false };
const item = (id: string, name: string, price: string, extra: Record<string, unknown> = {}) => ({
  productId: id, name, category: null, categoryId: 'c-1', imageKey: 'drinks', imagePath: null, unit, price,
  available: true, maxQuantity: '9', promotion: null, bestSellerRank: null, ...extra,
});
const items = [
  item('p-out', 'Bánh mì hết hàng', '20000', { available: false, maxQuantity: '0' }),
  item('p-long', 'Nước giặt hương hoa oải hương siêu sạch, túi tiết kiệm 3,5 kg dành cho máy giặt cửa trước', '1250000',
    { promotion: { regularPrice: '1890000', percentOff: 34, endsAt: null }, bestSellerRank: 1 }),
  item('p-short', 'Ổi', '18000', { bestSellerRank: 2 }),
  item('p-mid', 'Sữa tươi 250 ml', '7000', { promotion: { regularPrice: '9000', percentOff: 22, endsAt: null } }),
  item('p-5', 'Cà phê rang xay 500 g', '145000'),
  item('p-6', 'Táo', '65000'),
];

async function storefront(page: Page, list = items) {
  const requests: URLSearchParams[] = [];
  await page.route('**/shop/stores', (r) => json(r, [{ id: store.id, name: store.name, address: null, district: null, city: null }]));
  await page.route('**/shop/categories?**', (r) => json(r, { items: [{ id: 'c-1', name: 'Đồ uống', count: list.length, children: [] }] }));
  await page.route('**/shop/products?**', (r) => {
    const q = new URL(r.request().url()).searchParams;
    requests.push(q);
    let result = list;
    if (q.get('view') === 'sale') result = list.filter((p) => p.promotion);
    if (q.get('view') === 'best') result = list.filter((p) => p.bestSellerRank);
    if (q.get('search')) result = result.filter((p) => p.name.includes(q.get('search')!));
    return json(r, { store: { id: store.id, name: store.name }, items: result, total: result.length, page: 1, pageSize: 48 });
  });
  return requests;
}

/** For each row of a product list: how many distinct positions each card block has (1 = aligned). */
async function rows(page: Page, selector: string) {
  return page.locator(selector).evaluate((list) => {
    const byRow = new Map<number, Element[]>();
    for (const card of list.querySelectorAll(':scope > .shop-card')) {
      const top = Math.round(card.getBoundingClientRect().top);
      byRow.set(top, [...(byRow.get(top) ?? []), card]);
    }
    const spread = (cards: Element[], sel: string) => new Set(cards.map((c) => Math.round(c.querySelector(sel)!.getBoundingClientRect().top))).size;
    return [...byRow.values()].map((cards) => ({
      cards: cards.length,
      heights: new Set(cards.map((c) => Math.round(c.getBoundingClientRect().height))).size,
      blocks: ['.shop-card-media', '.shop-card-name', '.shop-card-unit', '.shop-card-was', '.shop-card-now', '.shop-card-status', '.shop-card-action > *']
        .map((sel) => spread(cards, sel)),
    }));
  });
}

test('desktop: four equal cards per row, every block on the same line, sold-out last and not purchasable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, { authenticated: false });
  await storefront(page);
  await page.goto('/shop');
  const grid = page.locator('.shop-grid');
  await expect(grid.locator('.shop-card')).toHaveCount(6);
  for (const row of await rows(page, '.shop-grid')) {
    expect(row.heights).toBe(1);
    expect(row.blocks).toEqual([1, 1, 1, 1, 1, 1, 1]);
  }
  expect((await rows(page, '.shop-grid'))[0]!.cards).toBe(4);
  // In-stock products first; the sold-out one is last, labelled and cannot be added.
  const last = grid.locator('.shop-card').last();
  await expect(last.locator('h3')).toHaveText('Bánh mì hết hàng');
  await expect(last.locator('.shop-card-status')).toHaveText('Tạm hết hàng');
  await expect(last.getByRole('button', { name: 'Hết hàng' })).toBeDisabled();
  // Sale: struck-through regular price, sale price and red discount label.
  const sale = grid.locator('.shop-card', { hasText: 'Sữa tươi' });
  await expect(sale.locator('s.shop-regular-price')).toContainText('9.000');
  await expect(sale.locator('.shop-sale-price')).toContainText('7.000');
  await expect(sale.locator('.shop-badge-sale')).toHaveText('-22%');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test('tablet shows three and phone two cards per row without page overflow', async ({ page }) => {
  await mockApi(page, { authenticated: false });
  await storefront(page);
  for (const [width, perRow] of [[768, 3], [375, 2]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/shop');
    await expect(page.locator('.shop-grid .shop-card')).toHaveCount(6);
    const measured = await rows(page, '.shop-grid');
    expect(measured[0]!.cards).toBe(perRow);
    for (const row of measured) expect(row.blocks.every((n) => n === 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});

test('Flash Sale and Best sellers come only from promotions and best-seller ranks, and disappear without them', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page, { authenticated: false });
  await storefront(page);
  await page.goto('/shop');
  await expect(page.locator('#flash-sale .shop-card h3')).toHaveText([/Nước giặt/, 'Sữa tươi 250 ml']);
  await expect(page.locator('#best-sellers .shop-card h3')).toHaveText([/Nước giặt/, 'Ổi']);
  // A category or a search shows only the matching list.
  await page.getByRole('navigation', { name: 'Danh mục' }).getByRole('button', { name: /^Đồ uống/ }).click();
  await expect(page.locator('#flash-sale')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockApi(page, { authenticated: false });
  await storefront(page, items.map((p) => ({ ...p, promotion: null, bestSellerRank: null })));
  await page.goto('/shop');
  await expect(page.locator('.shop-grid .shop-card')).toHaveCount(6);
  await expect(page.locator('#flash-sale, #best-sellers')).toHaveCount(0);
});

test('banner carousel: three slides, arrows, dots, pause, and a new slide every 5 seconds', async ({ page }) => {
  await page.clock.install();
  await mockApi(page, { authenticated: false });
  await storefront(page);
  await page.goto('/shop');
  const carousel = page.getByRole('region', { name: 'Chương trình nổi bật' });
  const dots = carousel.locator('.shop-carousel-dots button');
  await expect(dots).toHaveCount(3);
  await expect(dots.nth(0)).toHaveAttribute('aria-current', 'true');
  await page.mouse.move(0, 0);
  await page.clock.runFor(5100);
  await expect(dots.nth(1)).toHaveAttribute('aria-current', 'true');
  await carousel.getByRole('button', { name: 'Banner tiếp theo' }).click();
  await expect(dots.nth(2)).toHaveAttribute('aria-current', 'true');
  await carousel.getByRole('button', { name: 'Banner trước' }).click();
  await dots.nth(0).click();
  await expect(dots.nth(0)).toHaveAttribute('aria-current', 'true');
  await carousel.getByRole('button', { name: 'Tạm dừng banner' }).click();
  await page.mouse.move(0, 0);
  await page.clock.runFor(11000);
  await expect(dots.nth(0)).toHaveAttribute('aria-current', 'true');
  await expect(page.getByText('Ảnh quảng cáo minh họa.', { exact: false })).toBeVisible();
});

test('cart drawer: header badge, opens and closes, prices lines, and sends visitors to sign in before checkout', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page, { authenticated: false });
  const requests = await storefront(page);
  await page.goto('/shop');
  const header = page.locator('.shop-header');
  // Header search sends the query and shows matching products.
  await header.getByRole('searchbox', { name: 'Tìm sản phẩm' }).fill('Táo');
  await header.getByRole('button', { name: 'Tìm', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Kết quả cho “Táo”' })).toBeVisible();
  expect(requests.some((q) => q.get('search') === 'Táo')).toBe(true);
  await page.getByRole('button', { name: 'Xóa tìm kiếm' }).click();
  const grid = page.locator('.shop-grid');
  await grid.locator('.shop-card', { hasText: 'Ổi' }).getByRole('button', { name: 'Thêm vào giỏ' }).click();
  await grid.locator('.shop-card', { hasText: 'Ổi' }).getByRole('button', { name: 'Thêm vào giỏ' }).click();
  await expect(grid.locator('.shop-card', { hasText: 'Ổi' }).locator('.shop-card-status')).toHaveText('Đã có 2 trong giỏ');
  await expect(header.locator('.shop-cart-count')).toHaveText('1');
  await header.getByRole('button', { name: 'Giỏ hàng, 1 sản phẩm' }).click();
  const drawer = page.getByRole('dialog', { name: /Giỏ hàng/ });
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('.shop-total strong')).toContainText('36.000');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await header.getByRole('button', { name: /Giỏ hàng/ }).click();
  await page.getByRole('link', { name: 'Đặt hàng' }).click();
  await expect(page).toHaveURL(/\/login\?next=%2Fshop%2Fcheckout/);
});
