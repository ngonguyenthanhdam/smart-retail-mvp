const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { root, backend, connect } = require('./database-runtime.cjs');
const postgresHome = require('./postgres-home.cjs');
const { sandboxEnvironment } = require('./sandbox-environment.cjs');
const { emptyTarget, load, restoreSnapshot } = require('./demo-snapshot.cjs');

async function setupSandbox() {
  load(); // Verify the published fixture, compatibility manifest and assets before import.
  const config = sandboxEnvironment(true);
  Object.assign(process.env, config);
  const db = connect(config);
  await db.connect();
  try {
    await db.query("SELECT pg_advisory_lock(hashtext('retailsense-sandbox-setup'))");
    const state = (await db.query("SELECT current_database() AS name, to_regclass('public._prisma_migrations') IS NOT NULL AS initialized")).rows[0];
    if (state.name !== new URL(config.DATABASE_URL).pathname.slice(1)) throw new Error('Unexpected database target.');
    let seed = true;
    try { await emptyTarget(db); } catch (error) {
      if (error.code !== 'NONEMPTY_DEMO_TARGET') throw error;
      seed = false;
    }
    const migrations = fs.readdirSync(path.join(backend,'prisma/migrations'), { withFileTypes:true }).filter(f => f.isDirectory());
    const applied = state.initialized
      ? (await db.query('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')).rows.map(r => r.migration_name)
      : [];
    const pending = migrations.some(f => !applied.includes(f.name));
    if (state.initialized && (pending || seed)) {
      const folder = path.join(root,'.local/backups');
      fs.mkdirSync(folder, { recursive:true });
      const file = path.join(folder,'sandbox-' + Date.now() + '.dump');
      const uri = new URL(config.DATABASE_URL);
      const bin = path.join(postgresHome(root),'pgsql/bin');
      const options = { windowsHide:true, env:{ ...process.env, PGHOST:uri.hostname, PGPORT:uri.port || '5432',
        PGUSER:decodeURIComponent(uri.username), PGPASSWORD:decodeURIComponent(uri.password), PGDATABASE:state.name } };
      execFileSync(path.join(bin,'pg_dump.exe'), ['-Fc','-w','-f',file], options);
      execFileSync(path.join(bin,'pg_restore.exe'), ['--list',file], options);
      console.log('Checked private Sandbox backup: ' + file);
    }
    if (seed) await restoreSnapshot();
    else if (pending) execFileSync(process.execPath,[path.join(backend,'node_modules/prisma/build/index.js'),'migrate','deploy'],
      { cwd:backend, env:process.env, stdio:'inherit', windowsHide:true });
    console.log(seed ? 'Sandbox demo imported.' : 'Existing sandbox data preserved.');
    console.log((await db.query('SELECT (SELECT count(*) FROM locations) AS locations, (SELECT count(*) FROM products) AS products, (SELECT count(*) FROM inventory_lots) AS lots, (SELECT count(*) FROM sales) AS sales')).rows[0]);
  } finally { await db.end(); }
}
setupSandbox().catch(error => { console.error('Sandbox setup: ' + (error.code || error.message)); process.exitCode = 1; });
