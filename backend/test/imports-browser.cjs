// Run after building both applications. The fixture rejects a database shared with the app.
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { chromium } = require('../../frontend/node_modules/playwright');
const { prepareTestEnvironment } = require('./test-database.cjs');
const { catalogFixture } = require('./catalog-fixture.cjs');

test('Browser confirms a mapped store with the real import API and isolated database', { timeout: 90000 }, async t => {
  prepareTestEnvironment();
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  process.env.FRONTEND_ORIGIN = origin;
  const fixture = await catalogFixture(t);
  const api = await fixture.app.getUrl();
  const code = fixture.code();
  const frontend = path.resolve(__dirname, '../../frontend');
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: frontend, windowsHide: true, stdio: 'ignore',
  });
  let browser;
  let page;
  try {
    let ready = false;
    for (let n = 0; n < 50 && server.exitCode === null; n++) {
      try { ready = (await fetch(origin + '/login', { signal: AbortSignal.timeout(1500) })).ok; } catch { /* Server is starting. */ }
      if (ready) break;
      await delay(200);
    }
    assert.ok(ready, 'Production frontend did not start');
    browser = await chromium.launch({ channel: 'chrome' });
    page = await browser.newPage();
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
      // The application API address is always redirected to this test's Nest server.
      const contentType = request.headers()['content-type'];
      const response = await fetch(api + url.pathname + url.search, {
        method: request.method(), redirect: 'error',
        body: request.postDataBuffer() ?? undefined,
        headers: { origin, cookie: fixture.cookies.ADMIN, ...(contentType ? { 'content-type': contentType } : {}) },
      });
      await route.fulfill({
        status: response.status, body: Buffer.from(await response.arrayBuffer()),
        headers: { 'content-type': response.headers.get('content-type') ?? 'application/json',
          'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true',
          'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'Content-Type' },
      });
    });
    await page.goto(origin + '/imports');
    await page.locator('#import-type').selectOption('STORE');
    await page.locator('#import-file').setInputFiles({
      name: 'mapped-store.csv', mimeType: 'text/csv', buffer: Buffer.from('\ufeffStore Code;Title\n' + code + ';Cửa hàng kiểm thử'),
    });
    await page.getByRole('button', { name: 'Xem dữ liệu và ghép cột' }).click();
    await page.getByRole('combobox', { name: 'Title', exact: true }).selectOption('name');
    await page.getByRole('button', { name: 'Kiểm tra và xem trước' }).click();
    const dialog = page.getByRole('dialog');
    const confirm = dialog.getByRole('button', { name: 'Nhập các dòng hợp lệ', exact: true });
    await confirm.waitFor();
    assert.equal(await fixture.prisma.location.count({ where: { code } }), 0);
    const result = page.waitForResponse(r => r.url().endsWith('/confirm') && r.request().method() === 'POST');
    await confirm.click();
    const saved = await (await result).json();
    assert.equal(saved.status, 'COMPLETED');
    assert.equal(saved.resultCounts.created, 1);
    const store = await fixture.prisma.location.findUniqueOrThrow({ where: { code } });
    assert.equal(store.name, 'Cửa hàng kiểm thử');
    assert.equal(store.locationType, 'STORE');
  } finally {
    await page?.unrouteAll({ behavior: 'wait' });
    await browser?.close();
    server.kill();
    const stores = await fixture.prisma.location.findMany({ where: { code }, select: { id: true } });
    fixture.ids.location.push(...stores.map(row => row.id));
    const jobs = await fixture.prisma.importJob.findMany({ where: { createdBy: { in: fixture.ids.user } }, select: { id: true } });
    fixture.ids.importJob.push(...jobs.map(row => row.id));
  }
});
