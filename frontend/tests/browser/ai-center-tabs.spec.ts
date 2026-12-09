import { test, expect } from '@playwright/test';
import { mockApi, showTrainingTab } from './fixtures';

// Prompt 03: two real tabs, deep links by hash, no state loss and no extra API calls on switching.
test('AI Center tabs keep the draft question, use hash deep links and do not re-request data', async ({ page }) => {
  const api = await mockApi(page);
  await showTrainingTab(page);
  const calls: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/ai-center/')) calls.push(`${request.method()} ${url.pathname}`);
  });
  await page.goto('/ai-center');
  const chatTab = page.getByRole('tab', { name: 'Trợ lý kinh doanh' });
  const dataTab = page.getByRole('tab', { name: 'Dữ liệu huấn luyện' });
  await expect(chatTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('switch')).toHaveCount(0);
  const question = page.locator('#ai-question');
  await question.fill('Doanh thu tuần này?');
  await expect(page.getByTestId('training-workflow')).toBeHidden();
  const before = calls.length;
  await dataTab.click();
  await expect(page).toHaveURL(/#ai-data$/);
  await expect(dataTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('training-workflow')).toBeVisible();
  await expect(question).toBeHidden();
  await chatTab.click();
  await expect(page).toHaveURL(/#ai-chat$/);
  await expect(question).toHaveValue('Doanh thu tuần này?');
  expect(calls.length).toBe(before);
  await page.goto('/ai-center#ai-data');
  await expect(page.getByRole('tab', { name: 'Dữ liệu huấn luyện' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('training-workflow')).toBeVisible();
  expect(api.writes).toEqual([]);
});

// The Training data tab is hidden until the Business assistant tab is clicked 10 times in a row;
// 10 more clicks hide it again. Hidden deep links fall back to the assistant.
test('AI Center Training data tab is hidden and toggled by 10 clicks on the assistant tab', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/ai-center#ai-data');
  const chatTab = page.getByRole('tab', { name: 'Trợ lý kinh doanh' });
  const dataTab = page.getByRole('tab', { name: 'Dữ liệu huấn luyện' });
  await expect(chatTab).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/#ai-chat$/);
  await expect(dataTab).toHaveCount(0);
  await expect(page.getByTestId('training-workflow')).toHaveCount(0);
  for (let i = 0; i < 9; i++) await chatTab.click();
  await expect(dataTab).toHaveCount(0);
  await chatTab.click();
  await expect(dataTab).toBeVisible();
  await expect(chatTab).toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await expect(dataTab).toBeVisible();
  await dataTab.click();
  await expect(page.getByTestId('training-workflow')).toBeVisible();
  for (let i = 0; i < 10; i++) await chatTab.click();
  await expect(dataTab).toHaveCount(0);
  await expect(page.getByTestId('training-workflow')).toHaveCount(0);
  await expect(page.locator('#ai-question')).toBeVisible();
  await page.reload();
  await expect(dataTab).toHaveCount(0);
  expect(api.writes).toEqual([]);
});
