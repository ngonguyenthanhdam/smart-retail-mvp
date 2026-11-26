// Read-only preflight. Does not print credentials or account contact details.
const { environment, root } = require('./database-runtime.cjs');
const { Client } = require(require('node:path').join(root, 'backend/node_modules/pg'));
async function main() {
  const client = new Client({ connectionString: environment().DATABASE_URL, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const queries = {
      users: `SELECT r.code AS role, count(*)::int AS accounts, count(*) FILTER (WHERE u.location_id IS NULL)::int AS unassigned FROM users u JOIN roles r ON r.id=u.role_id GROUP BY r.code`,
      assignmentColumns: `SELECT column_name, data_type FROM information_schema.columns WHERE table_name='users' AND column_name LIKE '%location%'`,
      duplicatePending: `SELECT location_id, product_id, count(*)::int AS pending FROM replenishment_recommendations WHERE decision_status='PENDING' GROUP BY location_id, product_id HAVING count(*) > 1`,
      counts: `SELECT (SELECT count(*) FROM sales)::int AS sales, (SELECT count(*) FROM sale_items)::int AS sale_items, (SELECT count(*) FROM purchase_orders)::int AS purchases, (SELECT count(*) FROM inventory_lots)::int AS lots, (SELECT count(*) FROM replenishment_recommendations)::int AS recommendations`,
      invalidPending: `SELECT count(*)::int AS count FROM replenishment_recommendations r WHERE decision_status='PENDING' AND NOT EXISTS (SELECT 1 FROM store_products sp JOIN products p ON p.id=sp.product_id JOIN locations l ON l.id=sp.location_id WHERE sp.location_id=r.location_id AND sp.product_id=r.product_id AND sp.is_active AND p.is_active AND p.deleted_at IS NULL AND l.is_active AND l.deleted_at IS NULL AND l.location_type='STORE')`,
    };
    for (const [name, sql] of Object.entries(queries)) console.log(JSON.stringify({ name, rows: (await client.query(sql)).rows }));
    await client.query('ROLLBACK');
  } finally { await client.end(); }
}
main().catch((error) => { console.error(`Read-only database audit failed (${error.code ?? error.name}): ${error.message.replace(/postgres(?:ql)?:\/\/\S+/g, '[redacted]')}`); process.exitCode = 1; });
