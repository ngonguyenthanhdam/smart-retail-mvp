const assert = require('node:assert/strict');
const { test } = require('node:test');
require('./test-database.cjs').prepareTestEnvironment();
const { catalogFixture } = require('./catalog-fixture.cjs');
test('Expense management and location isolation', async (t) => {
  const f = await catalogFixture(t);
  const { ADMIN: admin, STORE_MANAGER: manager, STAFF: staff } = f.cookies;
  const values = {
    expenseType: 'RENT',
    amount: '123.45',
    expenseDate: '2026-09-25',
    description: 'Monthly rent',
  };
  let own;
  let company;
  let other;
  await t.test(
    'Manager records own expense; admin records company and any location expense',
    async () => {
      own = await f.create('/expenses', 'expense', manager, values);
      assert.equal(own.status, 201);
      assert.equal(own.body.locationId, f.storeA.id);
      assert.equal(own.body.amount, '123.45');
      company = await f.create('/expenses', 'expense', admin, { ...values, locationId: null });
      assert.equal(company.status, 201);
      assert.equal(company.body.locationId, null);
      other = await f.create('/expenses', 'expense', admin, { ...values, locationId: f.storeB.id });
      assert.equal(other.status, 201);
      const warehouse = await f.fixture('location', {
        code: f.code(),
        name: 'Warehouse',
        locationType: 'CENTRAL_WAREHOUSE',
        createdAt: new Date(),
      });
      assert.equal(
        (await f.create('/expenses', 'expense', admin, { ...values, locationId: warehouse.id }))
          .status,
        201,
      );
    },
  );
  await t.test(
    'Manager lists only own data and cannot read/edit/create foreign or company expenses',
    async () => {
      const list = await (await f.request('/expenses', manager)).json();
      assert.equal(list.total, 1);
      assert.equal(list.items[0].id, own.body.id);
      for (const target of [company, other]) {
        assert.equal((await f.request(`/expenses/${target.body.id}`, manager)).status, 404);
        assert.equal(
          (await f.request(`/expenses/${target.body.id}`, manager, 'PATCH', { amount: '1' }))
            .status,
          404,
        );
      }
      for (const locationId of [null, f.storeB.id]) {
        assert.equal(
          (await f.request('/expenses', manager, 'POST', { ...values, locationId })).status,
          403,
        );
        assert.equal(
          (await f.request(`/expenses/${own.body.id}`, manager, 'PATCH', { locationId })).status,
          403,
        );
      }
      assert.equal((await f.request(`/expenses?locationId=${f.storeB.id}`, manager)).status, 403);
    },
  );
  await t.test(
    'Staff denied; invalid amounts, dates, types and spoofed creator rejected',
    async () => {
      for (const [path, method, body] of [
        ['/expenses', 'GET'],
        ['/expenses', 'POST', values],
        [`/expenses/${own.body.id}`, 'GET'],
        [`/expenses/${own.body.id}`, 'DELETE'],
        [`/expenses/${own.body.id}`, 'PATCH', { amount: '1' }],
      ])
        assert.equal((await f.request(path, staff, method, body)).status, 403);
      assert.equal((await f.request(`/expenses/${other.body.id}`, manager, 'DELETE')).status, 404);
      for (const change of [
        { amount: '-1' },
        { amount: '1.001' },
        { expenseDate: '2026-02-30' },
        { expenseType: 'INVALID' },
        { createdBy: f.ids.user[0] },
      ])
        assert.equal(
          (await f.request('/expenses', manager, 'POST', { ...values, ...change })).status,
          400,
        );
      assert.equal((await f.request('/expenses', manager, 'POST', { amount: '1' })).status, 400);
    },
  );
  await t.test('Own edits preserve creator; filters and zero-valued expenses work', async () => {
    const response = await f.request(`/expenses/${own.body.id}`, manager, 'PATCH', {
      amount: '0',
      expenseType: 'OTHER',
      description: 'Corrected expense',
    });
    assert.equal(response.status, 200);
    const row = await response.json();
    assert.equal(row.amount, '0');
    assert.equal(row.creator.id, own.body.creator.id);
    const list = await (
      await f.request(
        '/expenses?expenseType=OTHER&from=2026-09-25&to=2026-09-25&search=Corrected&pageSize=1',
        manager,
      )
    ).json();
    assert.equal(list.total, 1);
    assert.equal((await f.request('/expenses?expenseType=INVALID', admin)).status, 400);
    assert.equal((await f.request(`/expenses/${own.body.id}`, manager, 'PATCH', {})).status, 400);
  });
  await t.test('Corrections, legacy archived amounts and void reconcile with dashboard and audit', async () => {
    const path = `/expenses/${own.body.id}`;
    const report = async () => {
      const r = await f.request('/reports/dashboard?from=2026-09-25&to=2026-09-25', manager);
      assert.equal(r.status, 200);
      return (await r.json()).metrics;
    };
    const before = await report();
    assert.equal(Number(before.expenses), 0);
    const edited = await f.request(path, manager, 'PATCH', { amount: '98.75', expenseType: 'WATER' });
    assert.equal(edited.status, 200);
    assert.equal((await edited.json()).expenseType, 'WATER');
    assert.equal(Number((await report()).expenses), 98.75);
    // Archiving was retired: the endpoint is gone. A legacy archived, non-voided amount keeps
    // its contribution to totals and stays out of the active list (history lookup via status).
    assert.equal((await f.request(path + '/archive', manager, 'POST', {})).status, 404);
    await f.prisma.expense.update({ where: { id: own.body.id }, data: { archivedAt: new Date() } });
    assert.equal(Number((await report()).estimatedOperatingProfit), -98.75);
    assert.equal(Number((await report()).expenses), 98.75);
    assert.equal((await (await f.request('/expenses?status=ARCHIVED', manager)).json()).total, 1);
    assert.equal((await (await f.request('/expenses', manager)).json()).total, 0);
    const results = await Promise.all([f.request(path, manager, 'DELETE'), f.request(path, manager, 'DELETE')]);
    assert.deepEqual(results.map(r => r.status), [200, 200]);
    const after = await report();
    assert.equal(Number(after.expenses), Number(before.expenses));
    assert.deepEqual({ ...after, expenses: Number(after.expenses) }, { ...before, expenses: Number(before.expenses) });
    assert.equal((await (await f.request('/expenses?status=ARCHIVED', manager)).json()).total, 0);
    const voided = (await (await f.request('/expenses?status=VOIDED', manager)).json()).items;
    assert.equal(voided.length, 1);
    assert.ok(voided[0].voidedAt);
    assert.equal(voided[0].id, own.body.id);
    assert.equal(voided[0].creator.id, own.body.creator.id);
    assert.equal((await f.request(path, manager, 'PATCH', { amount: '1' })).status, 409);
    assert.equal((await f.request(path + '/archive', manager, 'POST', {})).status, 404);
    const events = await f.prisma.aiAuditEvent.findMany({ where: { recordId: own.body.id, actorId: own.body.creator.id } });
    assert.equal(events.filter(e => e.action === 'EXPENSE_VOIDED').length, 1);
    assert.ok(events.some(e => e.action === 'EXPENSE_UPDATED' && e.detail.after.expenseType === 'WATER'));
  });
});
