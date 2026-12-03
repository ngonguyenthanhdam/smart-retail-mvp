import { expect, test, type Route } from '@playwright/test';
import { mockApi } from './fixtures';

const cors = { 'Access-Control-Allow-Origin': `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || '3000'}`, 'Access-Control-Allow-Credentials': 'true' };
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body, headers: cors });
const now = new Date().toISOString();
const session = { id: 'chat-1', title: 'Hội thoại mới', locationId: null, messages: [] as unknown[] };

test('a failed turn keeps the question for retry; denied and failed sources are labelled, never shown as zero', async ({ page }) => {
  await mockApi(page, { role: 'ADMIN' });
  let attempts = 0;
  await page.route('**/ai-center/chat/sessions', (r) => (r.request().method() === 'POST' ? json(r, session, 201) : json(r, { items: [] })));
  await page.route('**/ai-center/chat/sessions/chat-1/messages', (r) => {
    attempts++;
    if (attempts === 1) return json(r, { code: 'LLM_TIMEOUT', message: 'Ollama phản hồi quá lâu (hết thời gian chờ).' }, 504);
    return json(r, { ...session, messages: [
      { id: 'm1', role: 'USER', content: r.request().postDataJSON().message, createdAt: now },
      { id: 'm2', role: 'ASSISTANT', content: 'Xếp hạng cửa hàng chỉ dành cho ADMIN.', createdAt: now, sources: [
        { tool: 'getStoreRanking', scope: 'Store A', from: '2026-12-02', to: '2026-12-02', asOf: now, kind: 'ACTUAL', label: 'Xếp hạng cửa hàng', rows: [],
          availability: { state: 'NOT_ALLOWED', records: 0, firstDate: null, lastDate: null, message: 'Xếp hạng cửa hàng chỉ dành cho ADMIN.' } },
        { tool: 'getStockStatus', scope: 'Store A', from: null, to: null, asOf: now, kind: 'ACTUAL', label: 'getStockStatus', rows: [],
          availability: { state: 'SOURCE_ERROR', records: 0, firstDate: null, lastDate: null, message: 'Nguồn "getStockStatus" tạm thời lỗi (500).' } },
        { tool: 'getReplenishmentSuggestions', scope: 'Store A', from: null, to: null, asOf: now, kind: 'RULE', label: 'Đề xuất', shown: { rows: 1, total: 12 },
          rows: [{ 'Sản phẩm': 'Gạo', Mã: 'G1', 'Cửa hàng': 'Store A', 'Đề xuất': '20', 'Đơn vị': 'KG', 'Căn cứ': 'Ngưỡng tồn', 'Chi tiết căn cứ': 'Tồn 2 + đang về 0 so với tối thiểu 5' }],
          availability: { state: 'AVAILABLE', records: 12, firstDate: null, lastDate: null, message: 'Có 12 đề xuất nhập đang chờ duyệt.' } },
      ] },
    ] });
  });
  await page.goto('/ai-center');
  await page.locator('.ai-workspace-nav a', { hasText: 'Trợ lý kinh doanh' }).click();
  const question = page.locator('#ai-question');
  await question.fill('Cửa hàng nào cao nhất và cần nhập gì?');
  await question.press('Enter');
  // Next.js also renders an empty route announcer with role=alert; target the chat error itself.
  await expect(page.locator('.form-error[role=alert]')).toContainText('quá lâu');
  await expect(question).toHaveValue('Cửa hàng nào cao nhất và cần nhập gì?');
  await page.getByRole('button', { name: 'Gửi lại' }).click();
  await expect(page.getByText('Ngoài quyền của tài khoản')).toBeVisible();
  await expect(page.getByText('Nguồn tạm thời lỗi')).toBeVisible();
  await expect(page.getByText('Quy tắc nghiệp vụ (không phải AI)')).toBeVisible();
  await expect(page.getByText('Hiển thị 1/12')).toBeVisible();
  expect(attempts).toBe(2);
});
