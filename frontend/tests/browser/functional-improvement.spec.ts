import { test, expect, type Page, type Route } from '@playwright/test';
import { mockApi, store, product, account } from './fixtures';
import { recommendation, mockRollout } from './rollout-fixtures';

const reply = (route: Route, json: unknown, status = 200) => route.fulfill({ status, json,
  headers: { 'Access-Control-Allow-Origin': `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || '3000'}`,
    'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' } });
const english = (page: Page) => page.getByRole('button', { name: 'English', exact: true }).first().click();

test('dashboard filters survive navigation and reload, while a new tab starts with defaults', async ({ page, context }) => {
  await mockApi(page);
  await page.goto('/dashboard'); await english(page);
  await page.locator('#report-store').selectOption(store.id);
  await page.locator('#report-from').fill('2026-10-01');
  await page.locator('#report-to').fill('2026-10-31');
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await page.goto('/products'); await page.goto('/dashboard');
  await expect(page.locator('#report-store')).toHaveValue(store.id);
  await expect(page.locator('#report-from')).toHaveValue('2026-10-01');
  await page.reload();
  await expect(page.locator('#report-store')).toHaveValue(store.id);
  await expect(page.locator('#report-to')).toHaveValue('2026-10-31');
  const fresh = await context.newPage(); await mockApi(fresh); await fresh.goto('/dashboard');
  await expect(fresh.locator('#report-store')).toHaveValue('');
  await fresh.close();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/login/);
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith('retailsense:ui:')))).toEqual([]);
});

test('safe product draft and live loss warning survive navigation; cancel clears the draft and account changes isolate it', async ({ page }) => {
  await mockApi(page); await page.goto('/products'); await english(page);
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.locator('[name=sku]').fill('DRAFT-SKU');
  await dialog.locator('[name=name]').fill('Draft tomato');
  await dialog.locator('[name=defaultSellingPrice]').fill('19500');
  await dialog.locator('[name=defaultCost]').fill('10000');
  await expect(dialog.getByText(/Gross loss risk/)).toHaveCount(0);
  await dialog.locator('[name=defaultCost]').fill('22000');
  await expect(dialog.getByText(/Gross loss risk/)).toBeVisible();
  await page.goto('/dashboard'); await page.goto('/products');
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.locator('[name=sku]')).toHaveValue('DRAFT-SKU');
  await expect(dialog.locator('[name=defaultCost]')).toHaveValue('22000');
  await expect(dialog.getByText(/Gross loss risk/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  await expect(page.getByRole('dialog').locator('[name=sku]')).toHaveValue('');
  await page.getByRole('dialog').locator('[name=sku]').fill('ACCOUNT-ONE');
  await page.route('**/auth/me', (route) => reply(route, { ...account, id: 'account-two' }));
  await page.reload();
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  await expect(page.getByRole('dialog').locator('[name=sku]')).toHaveValue('');
});

test('purchase warning converts carton price and requires explicit confirmation before saving', async ({ page }) => {
  await mockApi(page);
  const attempts: Record<string, unknown>[] = [];
  await page.route('**/products?**', (route) => reply(route, { items: [{ ...product, purchaseToBaseRatio: '10', suggestedUnitCost: '100000' }], total: 1, page: 1, pageSize: 100 }));
  await page.route('**/products/*/price-reference?**', (route) => reply(route, { sellingPrice: '19500', suggestedUnitCost: '100000', baseCost: '10000', source: { scope: 'STORE', location: store } }));
  await page.route('**/purchases', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON(); attempts.push(body);
    return body.confirmLoss ? reply(route, { id: 'draft-new', status: 'DRAFT' }) : reply(route,
      { code: 'LOSS_CONFIRMATION_REQUIRED', message: 'Review prices', sellingPrice: '19500', baseCost: '22000' }, 409);
  });
  await page.goto('/purchases'); await english(page);
  await page.getByRole('button', { name: 'New purchase', exact: true }).click();
  const form = page.getByRole('dialog').first();
  await form.locator('#purchase-location').selectOption(store.id);
  await form.locator('#purchase-product-0').selectOption(product.id);
  await form.locator('#purchase-quantity-0').fill('2');
  await expect(form.getByText(/Gross loss risk/)).toHaveCount(0);
  await form.locator('#purchase-cost-0').fill('220000');
  await expect(form.getByText(/Gross loss risk/)).toBeVisible();
  expect(attempts).toHaveLength(0);
  await form.getByRole('button', { name: 'Save changes', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Confirm gross loss risk', exact: true });
  await expect(confirmation).toBeVisible(); expect(attempts).toHaveLength(1);
  await confirmation.getByRole('button', { name: 'Review prices', exact: true }).click();
  await expect(form.locator('#purchase-cost-0')).toHaveValue('220000');
  await form.getByRole('button', { name: 'Save changes', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm and save', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(attempts).toHaveLength(3); expect(attempts[2].confirmLoss).toBe(true);
  const stored = await page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.includes('purchase:')));
  expect(stored).toHaveLength(0);
});

test('processed recommendation history uses scoped hide counts and preserves linked purchase navigation', async ({ page }) => {
  await mockRollout(page);
  let hidden = false;
  const processed = { ...recommendation, decisionStatus: 'ACCEPTED', decidedAt: '2026-11-15T02:00:00Z',
    purchaseOrder: { id: 'purchase-1', orderNumber: 'PO-001', status: 'DRAFT' } };
  const writes: unknown[] = [];
  await page.route('**:3001/replenishment**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/history/hide')) { writes.push(route.request().postDataJSON()); hidden = true; return reply(route, { hidden: 1 }); }
    if (url.pathname.endsWith('/review-1')) return reply(route, processed);
    return reply(route, { items: url.searchParams.get('view') === 'history' && !hidden ? [processed] : [], total: url.searchParams.get('view') === 'history' && !hidden ? 1 : 0, page: 1, pageSize: 20 });
  });
  await page.goto('/replenishment'); await english(page);
  await page.getByRole('tab', { name: 'Recommendation history', exact: true }).click();
  await expect(page.getByText('PO-001', { exact: false }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Recommendation history', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('dialog').locator('a[href="/purchases?open=purchase-1"]')).toBeVisible();
  await page.getByRole('dialog').locator('a[href="/purchases?open=purchase-1"]').click();
  await expect(page.getByRole('dialog')).toContainText('PO-001');
  await page.goto('/replenishment');
  await page.getByRole('button', { name: 'Hide all history in your scope', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Hide 1 records?'); expect(writes).toHaveLength(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toEqual([{ all: true, expectedCount: 1 }]);
});

test('chat sources are visible without expanding and source-free replies have no empty source list', async ({ page }) => {
  await mockApi(page);
  const session = { id: 'session-1', title: 'Source check', locationId: null, messages: [
    { id: 'm1', role: 'ASSISTANT', content: 'Reply with evidence', createdAt: '2026-11-15T01:00:00Z', sources: [
      { tool: 'getInventory', label: 'Inventory evidence', scope: store.name, asOf: '2026-11-15T01:00:00Z', kind: 'DATABASE', rows: [{ SKU: 'COFFEE', Quantity: 12 }], note: 'Verified source note' }] },
    { id: 'm2', role: 'ASSISTANT', content: 'Reply without sources', createdAt: '2026-11-15T01:01:00Z', sources: [] },
  ] };
  await page.route('**/ai-center/chat/sessions', (route) => reply(route, { items: [session] }));
  await page.route('**/ai-center/chat/sessions/session-1', (route) => reply(route, session));
  await page.goto('/ai-center'); await english(page);
  await page.getByRole('button', { name: 'Conversation history', exact: true }).click();
  await page.getByLabel('My conversations', { exact: true }).selectOption(session.id);
  await expect(page.locator('details.ai-source')).toHaveCount(1);
  await expect(page.locator('details.ai-source')).toHaveAttribute('open', '');
  await expect(page.getByText('Verified source note', { exact: true })).toBeVisible();
  await expect(page.locator('article').filter({ hasText: 'Reply without sources' }).locator('details')).toHaveCount(0);
});
