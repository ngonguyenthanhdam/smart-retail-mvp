const { req, login, record, save, sql } = require('./lib.cjs');
(async () => {
  const admin = await login('qa.admin', process.env.QA_ADMIN_PASSWORD);
  const mgr = await login('qa_mgr_a', process.env.QA_PASSWORD);
  const A = sql("select id from locations where code='FC-ST01'");
  const run = sql('select id from forecast_runs order by started_at desc limit 1');
  const eps = [
    ['Dashboard 30 days (all stores)', '/reports/dashboard', admin],
    ['Dashboard 366 days', '/reports/dashboard?from=2025-12-05&to=2026-12-05', admin],
    ['Dashboard demo history range', '/reports/dashboard?from=2026-06-29&to=2026-10-16', admin],
    ['Sales history page 1', '/sales?pageSize=20', admin],
    ['Sales search', '/sales?search=HD04', admin],
    ['Inventory list', '/inventory?pageSize=50', admin],
    ['Products list', '/products?pageSize=50', admin],
    ['Store products', '/store-products?pageSize=50', admin],
    ['Purchases list', '/purchases', admin],
    ['Replenishment list', `/replenishment?locationId=${A}`, mgr],
    ['Alerts list', `/alerts?locationId=${A}`, mgr],
    ['Forecast run detail', `/forecasts/runs/${run}`, admin],
    ['Shop products (public)', `/shop/products?storeId=${A}`, { cookie: undefined }],
    ['Orders list', '/orders', admin],
    ['ZaloPay ledger', '/payments/zalopay/history', admin],
  ];
  const rows = [];
  for (const [name, path, s] of eps) {
    const t = [];
    for (let i = 0; i < 6; i++) t.push((await req('GET', path, { cookie: s.cookie })).ms);
    t.shift(); t.sort((a, b) => a - b);
    const med = t[Math.floor(t.length / 2)], max = t[t.length - 1];
    rows.push({ name, path, median: med, max });
    record(`PERF-${String(rows.length).padStart(2, '0')}`, 'Performance', name, 'ADMIN/MANAGER', 'Performance', `GET ${path.split('?')[0]} x5 (warm)`, 'median < 1000 ms', `median ${med} ms, max ${max} ms`, med < 1000, 'Measured in isolated QA env (2 vCPU cloud VM, PostgreSQL 16, production builds)');
  }
  require('node:fs').writeFileSync('/root/qa/perf.json', JSON.stringify(rows, null, 1));
  save();
})();
