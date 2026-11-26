import { expect, test, type Page } from '@playwright/test';
import { account, mockApi, store } from './fixtures';

const warehouse = {
  ...store,
  id: 'warehouse-1',
  code: 'WH',
  name: 'Kho trung tâm cũ',
  locationType: 'CENTRAL_WAREHOUSE',
};
const inactive = { ...store, id: 'inactive-store', code: 'OFF', isActive: false };
const employee = {
  ...account,
  id: 'employee-1',
  fullName: 'Nhân viên cửa hàng',
  role: 'STAFF',
  locationId: store.id,
  location: store,
};
const list = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 100 });

async function mockManagement(page: Page) {
  const api = await mockApi(page);
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.port !== '3001' || request.method() !== 'GET') return route.fallback();
    if (url.pathname === '/locations') return route.fulfill({ json: list([store, warehouse, inactive]) });
    if (url.pathname === `/locations/${warehouse.id}`) return route.fulfill({ json: warehouse });
    if (url.pathname === '/users') return route.fulfill({ json: list([employee]) });
    if (url.pathname === `/users/${employee.id}`) return route.fulfill({ json: employee });
    return route.fallback();
  });
  return api;
}

test('store creation omits the type, and a legacy warehouse remains editable', async ({ page }) => {
  const api = await mockManagement(page);
  await page.setViewportSize({ width: 375, height: 860 });
  await page.goto('/stores');
  await page.getByRole('button', { name: 'Thêm cửa hàng', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Tạo cửa hàng' })).toBeVisible();
  await expect(dialog.locator('[name=locationType]')).toHaveCount(0);
  await expect(dialog.getByRole('option', { name: 'Kho trung tâm' })).toHaveCount(0);
  await dialog.locator('[name=code]').fill('NEW-STORE');
  await dialog.locator('[name=name]').fill('Cửa hàng mới');
  await dialog.locator('[name=address]').fill('Địa chỉ kiểm thử');
  await dialog.getByRole('button', { name: 'English', exact: true }).click();
  await expect(dialog.locator('[name=address]')).toHaveValue('Địa chỉ kiểm thử');
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await dialog.getByRole('button', { name: 'Create store', exact: true }).click();
  await expect.poll(() => api.writes.length).toBe(1);
  expect(api.writes[0]).toEqual({
    path: '/locations',
    body: {
      code: 'NEW-STORE',
      name: 'Cửa hàng mới',
      address: 'Địa chỉ kiểm thử',
      district: null,
      city: null,
      isActive: true,
    },
  });
  await page.getByRole('button', { name: `Edit ${warehouse.name}`, exact: true }).click();
  await expect(dialog.locator('[name=locationType]')).toHaveValue('CENTRAL_WAREHOUSE');
  expect(api.writes).toHaveLength(1);
});

test('account creation limits store choices by role and leaves the password blank', async ({ page }) => {
  const api = await mockManagement(page);
  await page.setViewportSize({ width: 375, height: 860 });
  await page.goto('/users');
  await page.getByRole('button', { name: 'Thêm tài khoản', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const role = dialog.locator('#user-role');
  const scope = dialog.getByLabel('Cửa hàng phụ trách', { exact: true });
  const password = dialog.locator('#user-password');
  await expect(password).toHaveValue('');
  await expect(password).toHaveAccessibleDescription(/12345678/);
  for (const value of ['STAFF', 'STORE_MANAGER']) {
    await role.selectOption(value);
    await expect(scope).toHaveValue('');
    await expect(scope.getByRole('option')).toHaveCount(2);
    await expect(scope.getByRole('option', { name: 'Chưa gán cửa hàng' })).toHaveCount(1);
    await expect(scope.getByRole('option', { name: 'Toàn hệ thống' })).toHaveCount(0);
    expect(await scope.evaluate((el: HTMLSelectElement) => el.multiple)).toBe(false);
    await scope.selectOption(store.id);
  }
  await role.selectOption('ADMIN');
  await expect(scope).toHaveValue('Toàn hệ thống');
  await expect(scope).toHaveAttribute('readonly', '');
  await role.selectOption('STAFF');
  await expect(scope).toHaveValue('');
  await role.selectOption('ADMIN');
  await dialog.getByRole('button', { name: 'English', exact: true }).click();
  await expect(dialog.getByLabel('Assigned store')).toHaveValue('System-wide');
  await expect(password).toHaveValue('');
  await expect(password).toHaveAccessibleDescription(/12345678/);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await dialog.locator('[name=fullName]').fill('QA Administrator');
  await dialog.locator('[name=username]').fill('qa-scope-admin');
  await dialog.locator('[name=email]').fill('qa-scope-admin@example.test');
  await password.fill('short');
  await dialog.getByRole('button', { name: 'Create user', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('at least 8 characters');
  expect(api.writes).toHaveLength(0);
  await password.fill('Fixture!Password97');
  await dialog.getByRole('button', { name: 'Create user', exact: true }).click();
  await expect.poll(() => api.writes.length).toBe(1);
  expect(api.writes[0]).toMatchObject({
    path: '/users',
    body: { role: 'ADMIN', locationId: null, password: 'Fixture!Password97' },
  });
});

test('editing an account clears the temporary store on role changes', async ({ page }) => {
  const api = await mockManagement(page);
  await page.goto('/users');
  await page.getByRole('button', { name: `Sửa ${employee.fullName}`, exact: true }).click();
  const dialog = page.getByRole('dialog');
  const role = dialog.locator('#user-role');
  const scope = dialog.locator('#user-store');
  await expect(scope).toHaveValue(store.id);
  await expect(dialog.locator('#user-password')).toHaveCount(0);
  await role.selectOption('ADMIN');
  await expect(scope).toHaveValue('Toàn hệ thống');
  await expect(scope).toHaveAttribute('readonly', '');
  await role.selectOption('STORE_MANAGER');
  await expect(scope).toHaveValue('');
  await scope.selectOption(store.id);
  await dialog.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click();
  await expect.poll(() => api.writes.length).toBe(1);
  expect(api.writes[0]).toMatchObject({
    path: `/users/${employee.id}`,
    body: { role: 'STORE_MANAGER', locationId: store.id },
  });
});
