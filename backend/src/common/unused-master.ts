import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import { databaseError, serializable } from './database-errors';
import { audit } from './audit';
import { uuidValue } from './validation';

type Master = 'products' | 'locations' | 'users' | 'units';

// Only these schema-owned identifiers enter SQL. Candidate IDs remain bound parameters.
const references: Record<Master, Record<string, string[]>> = {
  products: { product_id: ['store_products', 'inventory_lots', 'purchase_order_items', 'sale_items',
    'demand_forecasts', 'replenishment_recommendations', 'inventory_alerts', 'sales_history_coverage'] },
  locations: { location_id: ['users', 'store_products', 'inventory_lots', 'purchase_orders', 'sales',
    'expenses', 'demand_forecasts', 'replenishment_recommendations', 'inventory_alerts',
    'sales_history_coverage', 'ai_datasets', 'ai_chat_sessions', 'momo_payments'],
    scope_location_id: ['import_jobs'] },
  users: { created_by: ['purchase_orders', 'sales', 'expenses', 'import_jobs'], requested_by: ['forecast_runs'],
    decided_by: ['replenishment_recommendations'], confirmed_by: ['sales_history_coverage'],
    owner_id: ['ai_datasets', 'ai_training_jobs', 'ai_chat_sessions'], actor_id: ['ai_deployments', 'ai_audit_events'],
    user_id: ['momo_payments'] },
  units: { base_unit_id: ['products'], purchase_unit_id: ['products'] },
};

async function unused(db: Prisma.TransactionClient, table: Master, ids: string[], actorId?: string) {
  if (!ids.length) return new Set<string>();
  if (table === 'locations') {
    // Older databases can list stores. Keep deletion disabled until all reference checks can run.
    const [schema] = await db.$queryRaw<{ ready: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('import_jobs') AND attname = 'scope_location_id'
          AND NOT attisdropped) AND to_regclass('momo_payments') IS NOT NULL AS ready`;
    if (!schema?.ready) return new Set<string>();
  }
  const conditions = Object.entries(references[table]).flatMap(([column, tables]) =>
    tables.map((name) => Prisma.sql`NOT EXISTS (SELECT 1 FROM ${Prisma.raw(name)} ref WHERE ref.${Prisma.raw(column)} = r.id)`));
  if (table !== 'units') conditions.push(Prisma.sql`r.deleted_at IS NULL`);
  if (table === 'locations' || table === 'products')
    conditions.push(Prisma.sql`r.external_source IS NULL AND r.external_id IS NULL`);
  if (table === 'locations') {
    conditions.push(Prisma.sql`r.location_type = 'STORE'`);
    // A correction can move the last expense away while its audit still identifies the old store.
    conditions.push(Prisma.sql`NOT EXISTS (SELECT 1 FROM ai_audit_events a WHERE
      a.detail->'before'->>'locationId' = r.id::text OR a.detail->'after'->>'locationId' = r.id::text
      OR a.detail->>'locationId' = r.id::text)`);
  }
  if (table === 'products')
    conditions.push(Prisma.sql`NOT EXISTS (SELECT 1 FROM momo_payments m WHERE m.snapshot @>
      jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('productId', r.id::text))))`);
  if (table === 'users' && actorId) conditions.push(Prisma.sql`r.id <> ${actorId}::uuid`);
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT r.id FROM ${Prisma.raw(table)} r WHERE r.id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})
    AND ${Prisma.join(conditions, ' AND ')}`);
  return new Set(rows.map(row => row.id));
}

export async function deletionOptions<T extends { id: string }>(
  db: Prisma.TransactionClient, table: Master, rows: T[], actorId?: string,
) {
  const eligible = await unused(db, table, rows.map(row => row.id), actorId);
  return rows.map(row => ({ ...row, canDelete: eligible.has(row.id) }));
}

const inUse = () => new ConflictException({ code: 'RECORD_IN_USE', message: 'This record must be retained for reference.' });

export async function removeUnused(db: PrismaService, table: Master, rawId: string, actorId: string) {
  const id = uuidValue(rawId);
  try {
    return await serializable(db, async tx => {
      const admin = await tx.user.findFirst({ where: { id: actorId, role: { code: 'ADMIN' }, isActive: true, deletedAt: null } });
      if (!admin) throw new ForbiddenException();
      const target = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid FOR UPDATE`);
      if (!target.length) throw new NotFoundException();
      if (!(await unused(tx, table, [id], actorId)).has(id)) throw inUse();
      await tx.$executeRaw(Prisma.sql`DELETE FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid`);
      await audit(tx, actorId, 'MASTER_DELETED', id, { table });
      return { deleted: true };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2003' || (error.code === 'P2010' && error.meta?.code === '23503'))) throw inUse();
    databaseError(error);
  }
}
