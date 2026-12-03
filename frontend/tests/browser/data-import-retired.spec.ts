import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

// Business Data Import was retired: no navigation entry, no page, no upload control.
for (const [locale, width] of [['vi', 390], ['en', 1440]] as const) {
  test(`Data Import is no longer reachable (${locale}, ${width}px)`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 900 });
    await context.addCookies([{ name: 'retailsense-locale', value: locale, url: baseURL! }]);
    const api = await mockApi(page);
    let importCalls = 0;
    // Count only API calls; the page navigation to /imports must reach the real Next.js route.
    await page.route((url) => url.port === '3001' && url.pathname.startsWith('/imports'), (route) => { importCalls++; return route.fulfill({ status: 404, json: {} }); });
    await page.goto('/dashboard');
    await expect(page.locator('a[href="/imports"]')).toHaveCount(0);
    await page.goto('/imports');
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    await expect(page.locator('#import-type')).toHaveCount(0);
    expect(importCalls).toBe(0);
    expect(api.writes).toEqual([]);
  });
}
