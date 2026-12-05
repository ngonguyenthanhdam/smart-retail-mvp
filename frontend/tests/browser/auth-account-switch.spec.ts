import { expect, test, type Page, type Route } from '@playwright/test';
import { account, mockApi, store } from './fixtures';

// Task 01: switching accounts in one browser, customer registration, profile and checkout prefill.
const origin = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || '3000'}`;
const reply = (route: Route, body: unknown, status = 200) => route.fulfill({
  status, json: body,
  headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' },
});
const internal = (role: string) => ({ ...account, id: `user-${role}`, username: role.toLowerCase(), fullName: `Nhân sự ${role}`, role,
  locationId: role === 'ADMIN' ? null : store.id, location: role === 'ADMIN' ? null : store });
const customer = { ...account, id: 'customer-7c1f0e1a', username: 'khach', email: 'khach@example.test', fullName: 'Trần Thị Khách',
  phone: '0912345678', role: 'CUSTOMER', locationId: null, location: null };
const shopProduct = {
  productId: 'product-1', name: 'Cà phê nguyên chất', category: null, imageKey: 'drinks', imagePath: null,
  unit: { name: 'Hộp', code: 'BOX', allowFraction: false }, price: '25000', available: true, maxQuantity: '3',
};

/** One fake backend session: the cookie belongs to whichever account signed in last. */
async function session(page: Page, start: Record<string, unknown> | null) {
  await mockApi(page, { role: 'ADMIN' });
  const state = { current: start, profileWrites: [] as unknown[], registrations: [] as unknown[] };
  const accounts: Record<string, Record<string, unknown>> = {
    admin: internal('ADMIN'), manager: internal('STORE_MANAGER'), staff: internal('STAFF'), khach: customer,
  };
  await page.route('**/auth/me', (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() as Record<string, string>;
      state.profileWrites.push(body);
      state.current = { ...state.current, fullName: body.fullName, phone: body.phone || null };
    }
    return state.current ? reply(route, state.current) : reply(route, {}, 401);
  });
  await page.route('**/auth/login', (route) => {
    const { identifier } = route.request().postDataJSON() as { identifier: string };
    state.current = accounts[identifier] ?? null;
    return state.current ? reply(route, state.current) : reply(route, { message: 'Invalid' }, 401);
  });
  await page.route('**/auth/logout', (route) => { state.current = null; return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' } }); });
  await page.route('**/auth/register', (route) => {
    state.registrations.push(route.request().postDataJSON());
    state.current = { ...customer, id: 'customer-new', fullName: 'Lê Văn Mới', phone: '0987654321', email: 'moi@example.test' };
    return reply(route, state.current, 201);
  });
  await page.route('**/shop/stores', (r) => reply(r, [{ id: store.id, name: store.name, address: null, district: null, city: null }]));
  await page.route('**/shop/products?**', (r) => reply(r, { store: { id: store.id, name: store.name }, items: [shopProduct], total: 1, page: 1, pageSize: 48 }));
  return state;
}

async function signIn(page: Page, identifier: string) {
  await page.locator('#identifier').fill(identifier);
  await page.locator('#password').fill('secret-password');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
}

test('Customer → Admin from the shop: the admin lands in the back office, also after reload', async ({ page }) => {
  await session(page, customer);
  await page.goto('/shop');
  await expect(page.getByRole('button', { name: /Trần Thị Khách/ })).toBeVisible();
  await expect(page.getByText(customer.id)).toHaveCount(0);
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await page.getByRole('link', { name: 'Đăng nhập' }).click();
  await expect(page).toHaveURL(/\/login\?next=%2Fshop$/);
  await signIn(page, 'admin');
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator('.shop-shell')).toHaveCount(0);
  await page.reload();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator('.shop-shell')).toHaveCount(0);
});

test('Admin → Customer: a stale back-office redirect is ignored and no admin data remains', async ({ page }) => {
  await session(page, null);
  await page.goto('/login?next=%2Fusers');
  await signIn(page, 'admin');
  await expect(page).toHaveURL(/\/users$/);
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/login?next=%2Fusers');
  await signIn(page, 'khach');
  await expect(page).toHaveURL(/\/shop$/);
  await expect(page.getByRole('button', { name: /Trần Thị Khách/ })).toBeVisible();
  await expect(page.getByText('Nhân sự ADMIN')).toHaveCount(0);
  await page.reload();
  await expect(page).toHaveURL(/\/shop$/);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/shop$/);
});

test('Each internal role signs in from the shop link to its own workspace', async ({ page }) => {
  const state = await session(page, null);
  for (const [identifier, home] of [['manager', /\/dashboard$/], ['staff', /\/sales$/], ['admin', /\/dashboard$/]] as const) {
    await page.goto('/login?next=%2Fshop');
    await signIn(page, identifier);
    await expect(page).toHaveURL(home);
    state.current = null;
  }
  // STAFF opening a manager-only page by URL is sent back to the POS.
  await page.goto('/login');
  await signIn(page, 'staff');
  await expect(page).toHaveURL(/\/sales$/);
  await page.goto('/users');
  await expect(page).toHaveURL(/\/sales$/);
});

test('Internal roles never see the storefront, by URL or with the Back button', async ({ page }) => {
  const state = await session(page, null);
  for (const [identifier, home] of [['staff', /\/sales$/], ['manager', /\/dashboard$/], ['admin', /\/dashboard$/]] as const) {
    // Guest opens the shop, follows its sign-in link and signs in as an internal account.
    await page.goto('/shop');
    await expect(page.locator('.shop-shell')).toBeVisible();
    await page.getByRole('link', { name: 'Đăng nhập' }).click();
    await signIn(page, identifier);
    await expect(page).toHaveURL(home);
    // Back lands on the shop entry, which is replaced by the workspace: no storefront, no "back to workspace" link.
    await page.goBack();
    await expect(page).toHaveURL(home);
    await expect(page.locator('.shop-shell')).toHaveCount(0);
    await expect(page.getByText('Về trang quản lý')).toHaveCount(0);
    // Opening or reloading a storefront URL directly does the same.
    await page.goto('/shop');
    await expect(page).toHaveURL(home);
    await expect(page.locator('.shop-shell')).toHaveCount(0);
    await page.goto('/shop/checkout');
    await expect(page).toHaveURL(home);
    state.current = null;
  }
});

test('Registration validates fields inline and sends no role or stored confirmation', async ({ page }) => {
  const state = await session(page, null);
  await page.goto('/register');
  await page.getByLabel('Họ và tên').fill('Lê Văn Mới');
  await page.getByLabel('Số điện thoại').fill('12345');
  await page.getByLabel('Email').fill('moi@example.test');
  await page.locator('#reg-password').fill('mat-khau-1');
  await page.locator('#reg-confirmPassword').fill('mat-khau-2');
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click();
  await expect(page.locator('#reg-phone-error')).toBeVisible();
  await expect(page.locator('#reg-confirmPassword-error')).toHaveText('Mật khẩu nhập lại không khớp.');
  expect(state.registrations).toHaveLength(0);
  await page.getByLabel('Số điện thoại').fill('0987 654 321');
  await page.locator('#reg-confirmPassword').fill('mat-khau-1');
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click();
  await expect(page).toHaveURL(/\/shop$/);
  expect(state.registrations[0]).toEqual({ fullName: 'Lê Văn Mới', phone: '0987 654 321', email: 'moi@example.test',
    password: 'mat-khau-1', confirmPassword: 'mat-khau-1' });
  await expect(page.getByRole('button', { name: /Lê Văn Mới/ })).toBeVisible();
});

test('Profile edits the account; checkout defaults to delivery, prefills, and edits only the order', async ({ page }) => {
  const state = await session(page, { ...customer, phone: null });
  let placed: Record<string, unknown> | null = null;
  await page.route('**/orders', (r) => {
    if (r.request().method() !== 'POST') return reply(r, { items: [], total: 0, page: 1, pageSize: 50 });
    placed = r.request().postDataJSON();
    return reply(r, { message: 'stop here' }, 503);
  });
  await page.goto('/shop');
  await page.getByRole('button', { name: /Trần Thị Khách/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('khach@example.test')).toBeVisible();
  await expect(dialog.getByText(/chưa có số điện thoại/)).toBeVisible();
  await dialog.getByLabel('Số điện thoại').fill('0912 345 678');
  await dialog.getByRole('button', { name: 'Lưu thay đổi' }).click();
  await expect(dialog.getByText('Đã cập nhật thông tin tài khoản.')).toBeVisible();
  expect(state.profileWrites).toEqual([{ fullName: 'Trần Thị Khách', phone: '0912 345 678' }]);
  await dialog.getByRole('button', { name: 'Đóng' }).click();

  await page.getByRole('button', { name: 'Thêm vào giỏ' }).click();
  await page.getByRole('button', { name: /Giỏ hàng/ }).click();
  await page.getByRole('link', { name: 'Đặt hàng' }).click();
  await expect(page.getByRole('radio', { name: /Giao tận nơi/ })).toBeChecked();
  await expect(page.getByLabel('Người nhận')).toHaveValue('Trần Thị Khách');
  await expect(page.getByLabel('Số điện thoại')).toHaveValue('0912 345 678');
  await page.getByRole('button', { name: 'Xác nhận đặt hàng' }).click();
  await expect(page.getByText('Nhập địa chỉ đầy đủ')).toBeVisible();
  expect(placed).toBeNull();
  await page.getByLabel('Số điện thoại').fill('0356789012');
  await page.getByLabel('Địa chỉ giao hàng').fill('12 Nguyễn Huệ, Quận 1, TP.HCM');
  await page.getByRole('button', { name: 'Xác nhận đặt hàng' }).click();
  await expect.poll(() => placed).not.toBeNull();
  expect(placed).toMatchObject({ fulfillmentMethod: 'DELIVERY', contactName: 'Trần Thị Khách', contactPhone: '0356789012' });
  expect(state.profileWrites).toHaveLength(1);
  // Pickup hides the delivery fields and sends no contact data.
  await page.getByRole('radio', { name: /Nhận tại cửa hàng/ }).check();
  await expect(page.getByLabel('Địa chỉ giao hàng')).toHaveCount(0);
  placed = null;
  await page.getByRole('button', { name: 'Xác nhận đặt hàng' }).click();
  await expect.poll(() => placed).not.toBeNull();
  expect(placed).toMatchObject({ fulfillmentMethod: 'PICKUP' });
  expect(placed).not.toHaveProperty('contactPhone');
});
