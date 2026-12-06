// Applies pending Prisma migrations before a launcher starts the backend, so new code never runs
// against an older database schema (e.g. after pulling a commit that adds a migration).
// Only migrations not yet recorded in _prisma_migrations are applied (`prisma migrate deploy`):
// nothing is reset, re-seeded or deleted. Usage: node scripts/migrate-database.cjs [--sandbox]
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { backend, environment, connect } = require('./database-runtime.cjs');
const { sandboxEnvironment } = require('./sandbox-environment.cjs');

async function main() {
  const sandbox = process.argv.includes('--sandbox');
  const label = sandbox ? 'Sandbox database' : 'database';
  const config = sandbox ? sandboxEnvironment() : environment();
  const db = connect(config);
  await db.connect();
  let pending;
  try {
    const initialized = (await db.query("SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS ok")).rows[0].ok;
    if (!initialized) {
      console.log(`[SKIP] The ${label} has no migration history yet. Run Setup-SmartRetail.bat.`);
      return;
    }
    const applied = new Set((await db.query(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')).rows.map((r) => r.migration_name));
    pending = fs.readdirSync(path.join(backend, 'prisma/migrations'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !applied.has(entry.name)).map((entry) => entry.name).sort();
  } finally {
    await db.end();
  }
  if (!pending.length) {
    console.log(`[OK] The ${label} schema is up to date.`);
    return;
  }
  console.log(`[MIGRATE] Applying ${pending.length} pending migration(s) to the ${label}: ${pending.join(', ')}`);
  execFileSync(process.execPath, [path.join(backend, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    { cwd: backend, env: { ...process.env, ...config }, stdio: 'inherit', windowsHide: true });
  console.log(`[OK] The ${label} schema is up to date.`);
}

main().catch((error) => {
  console.error(`[ERROR] Database migration failed: ${error.message}`);
  process.exit(1);
});
