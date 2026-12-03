import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import { databaseError, serializable } from './database-errors';
import { audit } from './audit';
import { uuidValue } from './validation';

type Master = 'products' | 'locations' | 'users' | 'units';
export type DeleteMode = 'HARD' | 'SOFT' | 'BLOCKED';
/**
 * Server-side delete capability shown to the UI and re-checked under a row lock on submit.
 * HARD: nothing references the record. SOFT: history or an external key must stay, so the record
 * is hidden (deletedAt) and deactivated while every FK and invoice stays intact. BLOCKED: an open
 * responsibility (payment hold, draft purchase, active accounts, stock in a location, last admin,
 * self) must be settled first; `reasons` says which.
 */
export type DeleteCapability = { mode: DeleteMode; reasons: string[]; confirm?: 'STOCK_ON_HAND' };

const OPEN_PAYMENT = Prisma.sql`('CREATING','VERIFYING','PENDING','REVIEW_REQUIRED')`;

// Only these schema-owned identifiers enter SQL. Candidate IDs remain bound parameters.
const references: Record<Master, Record<string, string[]>> = {
  products: { product_id: ['store_products', 'inventory_lots', 'purchase_order_items', 'sale_items',
    'demand_forecasts', 'replenishment_recommendations', 'inventory_alerts', 'sales_history_coverage',
    'replenishment_monthly_bases', 'customer_order_items'] },
  locations: { location_id: ['users', 'store_products', 'inventory_lots', 'purchase_orders', 'sales',
    'expenses', 'demand_forecasts', 'replenishment_recommendations', 'inventory_alerts',
    'sales_history_coverage', 'ai_datasets', 'ai_chat_sessions', 'payments', 'replenishment_monthly_bases', 'customer_orders'],
    scope_location_id: ['import_jobs'] },
  users: { created_by: ['purchase_orders', 'sales', 'expenses', 'import_jobs'], requested_by: ['forecast_runs'],
    decided_by: ['replenishment_recommendations'], confirmed_by: ['sales_history_coverage'],
    owner_id: ['ai_datasets', 'ai_training_jobs', 'ai_chat_sessions'],
    actor_id: ['ai_deployments', 'ai_audit_events', 'purchase_adjustments', 'customer_order_events'], user_id: ['payments'],
    customer_id: ['customer_orders'], cancelled_by: ['customer_orders'], cash_collected_by: ['customer_orders'],
    handed_over_by: ['customer_orders'] },
  units: { base_unit_id: ['products'], purchase_unit_id: ['products'] },
};

type Row = { id: string; history: boolean; external: boolean; blockers: string[] | null; stock: boolean };

async function evaluate(db: Prisma.TransactionClient, table: Master, ids: string[], actorId?: string) {
  const result = new Map<string, DeleteCapability>();
  if (!ids.length) return result;
  if (table === 'locations') {
    // Older databases can list stores. Keep deletion disabled until all reference checks can run.
    const [schema] = await db.$queryRaw<{ ready: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('import_jobs') AND attname = 'scope_location_id'
          AND NOT attisdropped) AND to_regclass('payments') IS NOT NULL
        AND to_regclass('replenishment_monthly_bases') IS NOT NULL AND to_regclass('purchase_adjustments') IS NOT NULL AS ready`;
    if (!schema?.ready) {
      for (const id of ids) result.set(id, { mode: 'BLOCKED', reasons: ['SCHEMA_NOT_READY'] });
      return result;
    }
  }
  const history = Object.entries(references[table]).flatMap(([column, tables]) =>
    tables.map((name) => Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(name)} ref WHERE ref.${Prisma.raw(column)} = r.id)`));
  if (table === 'locations')
    // A correction can move the last expense away while its audit still identifies the old store.
    history.push(Prisma.sql`EXISTS (SELECT 1 FROM ai_audit_events a WHERE
      a.detail->'before'->>'locationId' = r.id::text OR a.detail->'after'->>'locationId' = r.id::text
      OR a.detail->>'locationId' = r.id::text)`);
  if (table === 'products')
    history.push(Prisma.sql`EXISTS (SELECT 1 FROM payments m WHERE m.snapshot @>
      jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('productId', r.id::text))))`);
  const external = table === 'locations' || table === 'products'
    ? Prisma.sql`(r.external_source IS NOT NULL OR r.external_id IS NOT NULL)` : Prisma.sql`false`;
  const blockers: Prisma.Sql[] = [];
  if (table === 'products') {
    blockers.push(Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM payments m WHERE m.status IN ${OPEN_PAYMENT} AND m.snapshot @>
      jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('productId', r.id::text)))) THEN 'OPEN_PAYMENT' END`);
    blockers.push(Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM purchase_order_items i JOIN purchase_orders o ON o.id = i.purchase_order_id
      WHERE i.product_id = r.id AND o.status = 'DRAFT') THEN 'OPEN_PURCHASE' END`);
    blockers.push(Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM customer_order_items ci JOIN customer_orders co ON co.id = ci.order_id
      WHERE ci.product_id = r.id AND co.status = 'OPEN') THEN 'OPEN_ORDER' END`);
  }
  if (table === 'locations') {
    blockers.push(Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM customer_orders co WHERE co.location_id = r.id AND co.status = 'OPEN') THEN 'OPEN_ORDER' END`);
    blockers.push(Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM users u WHERE u.location_id = r.id AND u.deleted_at IS NULL AND u.is_active) THEN 'ACTIVE_USERS' END`);
    blockers.push(Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM payments m WHERE m.location_id = r.id AND m.status IN ${OPEN_PAYMENT}) THEN 'OPEN_PAYMENT' END`);
    blockers.push(Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM purchase_orders o WHERE o.location_id = r.id AND o.status = 'DRAFT') THEN 'OPEN_PURCHASE' END`);
    blockers.push(Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM inventory_lots l WHERE l.location_id = r.id AND l.quantity_on_hand > 0) THEN 'STOCK_ON_HAND' END`);
  }
  if (table === 'users') {
    blockers.push(Prisma.sql`CASE WHEN EXISTS (SELECT 1 FROM payments m WHERE m.user_id = r.id AND m.status IN ${OPEN_PAYMENT}) THEN 'OPEN_PAYMENT' END`);
    blockers.push(Prisma.sql`CASE WHEN r.is_active AND EXISTS (SELECT 1 FROM roles ro WHERE ro.id = r.role_id AND ro.code = 'ADMIN')
      AND (SELECT COUNT(*) FROM users a JOIN roles ar ON ar.id = a.role_id WHERE ar.code = 'ADMIN' AND a.is_active AND a.deleted_at IS NULL) <= 1
      THEN 'LAST_ADMIN' END`);
    if (actorId) blockers.push(Prisma.sql`CASE WHEN r.id = ${actorId}::uuid THEN 'SELF' END`);
  }
  if (table === 'units') blockers.push(Prisma.sql`CASE WHEN ${Prisma.join(history, ' OR ')} THEN 'UNIT_IN_USE' END`);
  const stock = table === 'products'
    ? Prisma.sql`EXISTS (SELECT 1 FROM inventory_lots l WHERE l.product_id = r.id AND l.quantity_on_hand > 0)` : Prisma.sql`false`;
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    SELECT r.id, (${Prisma.join(history, ' OR ')}) AS history, ${external} AS external, ${stock} AS stock,
      array_remove(ARRAY[${blockers.length ? Prisma.join(blockers) : Prisma.sql`NULL::text`}]::text[], NULL) AS blockers
    FROM ${Prisma.raw(table)} r WHERE r.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      ${table !== 'units' ? Prisma.sql`AND r.deleted_at IS NULL` : Prisma.empty}`);
  for (const row of rows) {
    const blocked = row.blockers ?? [];
    const reasons = [...blocked, ...(row.history && table !== 'units' ? ['HAS_HISTORY'] : []), ...(row.external ? ['EXTERNAL_KEY'] : [])];
    result.set(row.id, blocked.length
      ? { mode: 'BLOCKED', reasons }
      : row.history || row.external
        ? { mode: 'SOFT', reasons, ...(row.stock ? { confirm: 'STOCK_ON_HAND' as const } : {}) }
        : { mode: 'HARD', reasons: [] });
  }
  return result;
}

export async function deletionOptions<T extends { id: string }>(
  db: Prisma.TransactionClient, table: Master, rows: T[], actorId?: string,
) {
  const capabilities = await evaluate(db, table, rows.map((row) => row.id), actorId);
  return rows.map((row) => {
    const deletion = capabilities.get(row.id) ?? { mode: 'BLOCKED' as const, reasons: ['NOT_FOUND'] };
    // canDelete kept for older clients: true when the server will delete (hard or soft).
    return { ...row, canDelete: deletion.mode !== 'BLOCKED', deletion };
  });
}

const inUse = (reasons: string[]) => new ConflictException({
  code: 'RECORD_IN_USE', reasons,
  message: 'This record has an open responsibility. Resolve it first; nothing was changed.',
});

export async function removeUnused(db: PrismaService, table: Master, rawId: string, actorId: string, input?: unknown) {
  const id = uuidValue(rawId);
  const confirmed = !!input && typeof input === 'object' && (input as Record<string, unknown>).confirmDiscontinue === true;
  try {
    return await serializable(db, async (tx) => {
      const admin = await tx.user.findFirst({ where: { id: actorId, role: { code: 'ADMIN' }, isActive: true, deletedAt: null } });
      if (!admin) throw new ForbiddenException();
      const target = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid
        ${table !== 'units' ? Prisma.sql`AND deleted_at IS NULL` : Prisma.empty} FOR UPDATE`);
      if (!target.length) throw new NotFoundException();
      const capability = (await evaluate(tx, table, [id], actorId)).get(id)!;
      if (capability.mode === 'BLOCKED') throw inUse(capability.reasons);
      if (capability.confirm === 'STOCK_ON_HAND' && !confirmed)
        throw new ConflictException({ code: 'STOCK_REMAINS_CONFIRMATION_REQUIRED', reasons: capability.reasons,
          message: 'Stock remains. Confirm to stop selling it; lots, sales and history are preserved.' });
      const now = new Date();
      if (capability.mode === 'HARD') {
        await tx.$executeRaw(Prisma.sql`DELETE FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid`);
      } else if (table === 'products') {
        await tx.product.update({ where: { id }, data: { deletedAt: now, isActive: false } });
        await tx.storeProduct.updateMany({ where: { productId: id }, data: { isActive: false } });
      } else if (table === 'locations') {
        await tx.location.update({ where: { id }, data: { deletedAt: now, isActive: false } });
        await tx.storeProduct.updateMany({ where: { locationId: id }, data: { isActive: false } });
      } else if (table === 'users') {
        await tx.user.update({ where: { id }, data: { deletedAt: now, isActive: false,
          passwordResetTokenHash: null, passwordResetExpiresAt: null } });
      }
      await audit(tx, actorId, capability.mode === 'HARD' ? 'MASTER_DELETED' : 'MASTER_SOFT_DELETED', id,
        { table, reasons: capability.reasons });
      return { deleted: true, mode: capability.mode, reasons: capability.reasons };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2003' || (error.code === 'P2010' && error.meta?.code === '23503'))) throw inUse(['HAS_HISTORY']);
    databaseError(error);
  }
}
