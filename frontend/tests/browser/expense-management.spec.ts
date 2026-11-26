import { test, expect } from '@playwright/test';
import { mockApi, store } from './fixtures';

for (const locale of ['vi', 'en']) {
  test(`expense edit, delete confirmation and voided history in ${locale}`, async ({ page }) => {
    await mockApi(page);
    let row = { id: 'expense-check', expenseType: 'WATER', amount: '20', expenseDate: '2026-11-01',
      description: 'November expense', location: store, locationId: store.id, archivedAt: null, voidedAt: '' };
    const writes: string[] = [];
    await page.route(url => url.port === '3001' && ['/expenses', '/expenses/expense-check'].includes(url.pathname), async route => {
      const url = new URL(route.request().url());
      const method = route.request().method();
      if (method === 'GET') {
        const items = (!!row.voidedAt === (url.searchParams.get('status') === 'VOIDED')) ? [row] : [];
        return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 20 } });
      }
      if (method === 'OPTIONS') return route.fallback();
      expect(url.pathname).toBe('/expenses/expense-check');
      writes.push(method);
      if (method === 'PATCH') row = { ...row, ...route.request().postDataJSON() };
      if (method === 'DELETE') row.voidedAt = '2026-11-02T00:00:00Z';
      return route.fulfill({ json: row });
    });
    await page.goto('/expenses');
    if (locale === 'en') await page.getByRole('button', { name: 'English', exact: true }).first().click();
    const record = page.locator('tbody tr').filter({ hasText: row.description });
    await record.getByRole('button', { name: locale === 'vi' ? 'Chỉnh sửa' : 'Edit', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#expense-type').selectOption('SALARY');
    await dialog.locator('#expense-amount').fill('125');
    await dialog.locator('button.primary-button').click();
    await expect(dialog).toHaveCount(0);
    await expect(record).toContainText('125');
    expect(row.expenseType).toBe('SALARY');
    const remove = record.getByRole('button', { name: locale === 'vi' ? 'Xóa' : 'Delete', exact: true });
    await remove.click();
    await expect(dialog.getByRole('heading')).toContainText('125');
    await expect(dialog).toContainText(locale === 'vi' ? 'lợi nhuận' : 'profit');
    await dialog.locator('button.secondary-button').click();
    expect(writes).toEqual(['PATCH']);
    await remove.click();
    await dialog.locator('button.danger-button').click();
    await expect(record).toHaveCount(0);
    expect(writes).toEqual(['PATCH', 'DELETE']);
    await page.locator('#operation-status').selectOption('VOIDED');
    await page.locator('.admin-filters button').last().click();
    await expect(record).toBeVisible();
    await expect(record.getByRole('button')).toHaveCount(0);
  });
}
