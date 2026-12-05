import { expect, test, type Route } from '@playwright/test';
import { mockApi, store } from './fixtures';

// Task 03: hybrid assistant. Store-data answers carry no warning; only a question that needed the AI while it was
// unavailable gets a short note, and the header follows the AI state, not the source of each answer.
const json = (route: Route, body: unknown, status = 200) => route.fulfill({
  status, json: body,
  headers: { 'Access-Control-Allow-Origin': `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || '3000'}`, 'Access-Control-Allow-Credentials': 'true' },
});
const product = {
  productId: 'product-1', name: 'Sữa tươi 250 ml', category: null, imageKey: 'drinks', imagePath: null,
  unit: { name: 'Hộp', code: 'BOX', allowFraction: false }, price: '9000', available: true, maxQuantity: '9',
};
const replies: Record<string, unknown> = {
  basket: {
    mode: 'BACKEND', intent: 'BASKET',
    reply: 'Gợi ý cho bữa sáng tại Cửa hàng Bến Sông: Sữa tươi 250 ml: 3 Hộp × 9.000đ = 27.000đ. Tổng 27.000đ, còn lại 23.000đ so với ngân sách 50.000đ.',
    basket: { store: { id: store.id, name: store.name }, budget: '50000', total: '27000', remaining: '23000', trimmed: false,
      lines: [{ productId: 'product-1', name: 'Sữa tươi 250 ml', unit: 'Hộp', quantity: 3, unitPrice: '9000', lineTotal: '27000' }] },
  },
  sale: {
    mode: 'BACKEND', intent: 'SALE', reply: 'Các sản phẩm đang giảm giá: Sữa tươi 250 ml – 9.000đ/Hộp, giá gốc 12.000đ.',
    products: [{ productId: 'product-1', name: 'Sữa tươi 250 ml', unit: 'Hộp', offers: [{ storeId: store.id, store: store.name, price: '9000', regularPrice: '12000', available: true }] }],
  },
  free: {
    mode: 'BACKEND', intent: 'OTHER', aiUnavailable: true, notice: 'Trợ lý AI đang bận nên chưa trả lời được câu hỏi tự do. Bạn vui lòng thử lại sau ít phút.',
    reply: 'Mình có thể giúp tra giá và cửa hàng còn hàng, sản phẩm đang giảm giá, sản phẩm bán chạy, gợi ý giỏ hàng theo ngân sách.',
  },
  ai: { mode: 'AI', intent: 'PRODUCT', reply: 'Để nấu canh chua, bạn có thể mua cà chua tại Cửa hàng Bến Sông nhé.' },
};

test('assistant: backend answers without warnings, AI-unavailable note only where needed, sale price struck through', async ({ page }) => {
  await mockApi(page, { role: 'CUSTOMER' });
  await page.route('**/shop/stores', (r) => json(r, [{ id: store.id, name: store.name, address: store.address, district: store.district, city: store.city }]));
  await page.route('**/shop/categories?**', (r) => json(r, { store: { id: store.id, name: store.name }, items: [] }));
  await page.route('**/shop/products?**', (r) => json(r, { store: { id: store.id, name: store.name }, items: [product], total: 1, page: 1, pageSize: 48 }));
  await page.route('**/shop/assistant/status', (r) => json(r, { ai: true, state: 'READY', suggestions: { vi: [], en: [] } }));
  const sent: Record<string, unknown>[] = [];
  await page.route('**/shop/assistant/messages', (r) => {
    const body = r.request().postDataJSON() as Record<string, unknown>;
    sent.push(body);
    const text = String(body.message);
    const key = /ngân sách|50\.000/.test(text) ? 'basket' : /giảm giá/.test(text) ? 'sale' : /canh chua/.test(text) ? 'ai' : 'free';
    return json(r, replies[key]);
  });

  await page.goto('/shop');
  await page.getByRole('button', { name: 'Trợ lý mua sắm' }).click();
  const dialog = page.getByRole('dialog', { name: 'Trợ lý mua sắm' });
  const header = dialog.locator('.shop-assistant-head');
  await expect(header).toContainText('Sẵn sàng');
  const field = dialog.getByRole('textbox');
  const answers = dialog.locator('.shop-assistant-msg.is-bot:has(.shop-assistant-source)');

  await field.fill('Với 50.000đ (ngân sách) tôi có thể mua gì cho bữa sáng?');
  await field.press('Enter');
  await expect(answers).toHaveCount(1);
  await expect(answers.nth(0).locator('table')).toContainText('Sữa tươi 250 ml');
  await expect(answers.nth(0)).toContainText('Còn lại');
  await expect(answers.nth(0).locator('.shop-assistant-source')).toHaveText('Từ dữ liệu cửa hàng');
  await expect(dialog.locator('.shop-assistant-note')).toHaveCount(0);
  await expect(header).toContainText('Sẵn sàng');
  expect(sent[0]).toMatchObject({ storeId: store.id, locale: 'vi' });

  await field.fill('Có sản phẩm nào đang giảm giá?');
  await field.press('Enter');
  await expect(answers).toHaveCount(2);
  await expect(answers.nth(1).locator('s')).toHaveText(/12\.000/);
  await expect(header).toContainText('Sẵn sàng');

  await field.fill('Kể chuyện cười đi');
  await field.press('Enter');
  await expect(answers).toHaveCount(3);
  await expect(dialog.locator('.shop-assistant-note')).toHaveCount(1);
  await expect(answers.nth(2).locator('.shop-assistant-note')).toContainText('Trợ lý AI đang bận');
  await expect(header).toContainText('Tra cứu từ dữ liệu cửa hàng');

  await field.fill('Mình muốn nấu canh chua thì nên mua gì?');
  await field.press('Enter');
  await expect(answers).toHaveCount(4);
  await expect(answers.nth(3).locator('.shop-assistant-source')).toHaveText('Trợ lý AI · Gemini');
  await expect(header).toContainText('Sẵn sàng');
});
