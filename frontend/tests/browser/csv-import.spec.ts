import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { mockApi } from './fixtures';

for (const [locale, width] of [['vi', 390], ['en', 1440]] as const) {
  test(`CSV mapping, report download and explicit confirmation (${locale}, ${width}px)`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 900 });
    await context.addCookies([{ name: 'retailsense-locale', value: locale, url: baseURL! }]);
    await mockApi(page);
    const vi = locale === 'vi';
    const headers = { 'Access-Control-Allow-Origin': baseURL!, 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
    let writes = 0;
    const job = { id: 'csv-job', fileName: 'stores.csv', importType: 'STORE', status: 'PENDING', totalRows: 2, successRows: 0, failedRows: 0,
      validRows: 1, invalidRows: 1, plannedCounts: { created: 1, updated: 0, skipped: 0 }, duplicateRows: 0, conflictRows: 0,
      previewAvailable: true, previewToken: 'token', createdAt: new Date().toISOString(), errorReport: [{ row: 3, error: '=invalid' }] };
    await page.route('**/imports/**', async route => {
      const path = new URL(route.request().url()).pathname;
      const reply = (json: unknown) => route.fulfill({ json, headers });
      if (route.request().method() === 'OPTIONS') return reply({});
      if (path.endsWith('/templates')) return reply({ types: { STORE: { columns: ['store_code', 'name'], required: ['store_code', 'name'] } } });
      if (path.endsWith('/inspect')) return reply({ headers: ['Code', 'Title'], totalRows: 2, samples: [['S1', 'Cửa hàng']], mapping: ['store_code', ''] });
      if (path.endsWith('/preview')) {
        expect(route.request().postData()).toContain('["store_code","name"]');
        return reply(job);
      }
      if (path.endsWith('/confirm')) {
        writes++;
        return reply({ ...job, status: 'PARTIAL', resultCounts: job.plannedCounts, plannedCounts: undefined, successRows: 1, failedRows: 1 });
      }
      return route.fallback();
    });
    await page.goto('/imports');
    await page.locator('#import-type').selectOption('STORE');
    await page.locator('#import-file').setInputFiles({ name: 'stores.csv', mimeType: 'text/csv', buffer: Buffer.from('Code,Title\nS1,Cửa hàng\nS2,') });
    await page.getByRole('button', { name: vi ? 'Xem dữ liệu và ghép cột' : 'Review data and map columns' }).click();
    await expect(page.getByText('Cửa hàng', { exact: true }).filter({ visible: true }).last()).toBeVisible();
    await page.getByRole('combobox', { name: 'Title', exact: true }).selectOption('name');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.getByRole('button', { name: vi ? 'Kiểm tra và xem trước' : /Validate and preview/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    expect(writes).toBe(0);
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: vi ? 'Tải báo cáo lỗi CSV' : 'Download CSV error report' }).click();
    expect(await readFile((await (await download).path())!, 'utf8')).toContain("'=invalid");
    await dialog.getByRole('button', { name: vi ? 'Nhập các dòng hợp lệ' : 'Import valid rows', exact: true }).click();
    await expect.poll(() => writes).toBe(1);
    await expect(dialog).toContainText(vi ? 'Nhập một phần' : 'Partially imported');
  });
}
