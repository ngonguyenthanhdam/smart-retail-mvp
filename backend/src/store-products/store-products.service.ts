import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import { canSeeCost, type AuthenticatedUser } from '../auth/auth.types';
import { resolveLocationScope } from '../auth/location-scope';
import { bodyObject, booleanValue, listQuery, uuidValue } from '../common/validation';
import { decimalValue } from '../common/decimal';
import { databaseError, serializable } from '../common/database-errors';
import { assignmentOptions, confirmRemainingStock, productDefaults, syncAssignments } from './assignment';
import { productSelect } from '../products/products.service';
import { confirmLoss, storePriceRisk } from '../common/price-risk';
import { assertThresholdPair } from '../replenishment/replenishment-rules';
import { evaluateStock } from '../replenishment/evaluate-stock';
import { audit } from '../common/audit';
import { effectivePrices } from '../promotions/effective-price';

/**
 * A store/product configuration is only removed when it is pure configuration: no stock, lots,
 * sales, purchases, holds, forecasts or recommendations at that store. Otherwise it is
 * discontinued (isActive=false) and keeps its store price for history.
 */
async function configurationHistory(tx: Prisma.TransactionClient, pairs: { id: string; locationId: string | null; productId: string | null }[]) {
  const result = new Map<string, string[]>();
  for (const pair of pairs) {
    if (!pair.locationId || !pair.productId) continue;
    const [row] = await tx.$queryRaw<{ reasons: string[] }[]>(Prisma.sql`SELECT array_remove(ARRAY[
      CASE WHEN EXISTS (SELECT 1 FROM inventory_lots l WHERE l.location_id = ${pair.locationId}::uuid AND l.product_id = ${pair.productId}::uuid) THEN 'HAS_STOCK_HISTORY' END,
      CASE WHEN EXISTS (SELECT 1 FROM sale_items i JOIN sales s ON s.id = i.sale_id WHERE s.location_id = ${pair.locationId}::uuid AND i.product_id = ${pair.productId}::uuid) THEN 'HAS_SALES' END,
      CASE WHEN EXISTS (SELECT 1 FROM purchase_order_items i JOIN purchase_orders o ON o.id = i.purchase_order_id WHERE o.location_id = ${pair.locationId}::uuid AND i.product_id = ${pair.productId}::uuid) THEN 'HAS_PURCHASES' END,
      CASE WHEN EXISTS (SELECT 1 FROM payments m WHERE m.location_id = ${pair.locationId}::uuid AND m.snapshot @> jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('productId', ${pair.productId}::text)))) THEN 'HAS_PAYMENTS' END,
      CASE WHEN EXISTS (SELECT 1 FROM replenishment_recommendations r WHERE r.location_id = ${pair.locationId}::uuid AND r.product_id = ${pair.productId}::uuid)
        OR EXISTS (SELECT 1 FROM demand_forecasts d WHERE d.location_id = ${pair.locationId}::uuid AND d.product_id = ${pair.productId}::uuid)
        OR EXISTS (SELECT 1 FROM replenishment_monthly_bases b WHERE b.location_id = ${pair.locationId}::uuid AND b.product_id = ${pair.productId}::uuid)
        OR EXISTS (SELECT 1 FROM inventory_alerts a WHERE a.location_id = ${pair.locationId}::uuid AND a.product_id = ${pair.productId}::uuid)
        THEN 'HAS_PLANNING_HISTORY' END
    ]::text[], NULL) AS reasons`);
    result.set(pair.id, row?.reasons ?? []);
  }
  return result;
}

const selection = (costs: boolean) =>
  ({
    id: true,
    locationId: true,
    productId: true,
    sellingPrice: true,
    safetyStock: true,
    minStockLevel: true,
    isActive: true,
    updatedAt: true,
    location: { select: { id: true, code: true, name: true } },
    product: { select: { ...productSelect, ...(costs ? { defaultCost: true } : {}) } },
  }) as const;
function parse(input: unknown, partial: boolean) {
  const body = bodyObject(input, [
    'sellingPrice',
    'safetyStock',
    'minStockLevel',
    'isActive',
    'confirmDiscontinue',
    'confirmLoss',
    ...(!partial ? ['locationId', 'productId'] : []),
  ]);
  if (!Object.keys(body).length) throw new BadRequestException('Provide at least one field.');
  return {
    ...(!partial
      ? {
          productId: uuidValue(body.productId),
          ...(body.locationId !== undefined ? { locationId: uuidValue(body.locationId) } : {}),
        }
      : {}),
    ...(body.sellingPrice !== undefined
      ? { sellingPrice: decimalValue(body.sellingPrice, 'Selling price', 2, true) }
      : {}),
    ...(body.safetyStock !== undefined
      ? { safetyStock: decimalValue(body.safetyStock, 'Safety stock', 4) }
      : {}),
    ...(body.minStockLevel !== undefined
      ? { minStockLevel: decimalValue(body.minStockLevel, 'Minimum stock', 4) }
      : {}),
    ...(body.isActive !== undefined ? { isActive: booleanValue(body.isActive) } : {}),
  };
}
/** Adds the effective price (regular or a lower promotion in effect) used by POS and checkout. */
async function withEffectivePrices<T extends { locationId: string | null; productId: string | null; sellingPrice: Prisma.Decimal }>(
  tx: Prisma.TransactionClient, rows: T[],
) {
  const now = new Date();
  const byStore = new Map<string, string[]>();
  for (const row of rows) if (row.locationId && row.productId)
    byStore.set(row.locationId, [...(byStore.get(row.locationId) ?? []), row.productId]);
  const prices = new Map<string, Awaited<ReturnType<typeof effectivePrices>>>();
  for (const [locationId, ids] of byStore) prices.set(locationId, await effectivePrices(tx, locationId, ids, now));
  return rows.map((row) => {
    const price = row.locationId && row.productId ? prices.get(row.locationId)?.get(row.productId) : undefined;
    const promoted = price?.promotionId && price.effective.lessThan(row.sellingPrice);
    return {
      ...row,
      effectivePrice: (promoted ? price.effective : row.sellingPrice).toString(),
      promotion: promoted ? { promoPrice: price.effective.toString(), endsAt: price.promotionEndsAt } : null,
    };
  });
}

@Injectable()
export class StoreProductsService {
  constructor(private readonly prisma: PrismaService) {}
  async list(input: unknown, user: AuthenticatedUser) {
    const { query, search, status, page, pageSize } = listQuery(input, ['locationId']);
    const locationId = resolveLocationScope(
      user,
      query.locationId ? uuidValue(query.locationId) : undefined,
    );
    const where: Prisma.StoreProductWhereInput = {
      ...(locationId ? { locationId } : {}),
      location: { locationType: 'STORE', deletedAt: null },
      product: {
        deletedAt: null,
        ...(user.role === 'STAFF' ? { isActive: true } : {}),
        ...(search
          ? {
              OR: ['sku', 'name', 'barcode'].map((key) => ({
                [key]: { contains: search, mode: 'insensitive' },
              })),
            }
          : {}),
      },
      ...(user.role === 'STAFF' || status === 'active'
        ? { isActive: true }
        : status === 'inactive'
          ? { OR: [{ isActive: false }, { isActive: null }] }
          : {}),
    };
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.storeProduct.findMany({
          where,
          select: selection(canSeeCost(user.role)),
          orderBy: [{ product: { sku: 'asc' } }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        });
        const total = await tx.storeProduct.count({ where });
        const items = await withEffectivePrices(tx, rows);
        if (user.role !== 'ADMIN') return { items, total, page, pageSize };
        const history = await configurationHistory(tx, items);
        return {
          items: items.map((item) => {
            const reasons = history.get(item.id) ?? [];
            return { ...item, deletion: reasons.length ? { mode: 'BLOCKED', reasons: ['DISCONTINUE_INSTEAD', ...reasons] } : { mode: 'HARD', reasons: [] } };
          }),
          total, page, pageSize,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  private async scope(tx: Prisma.TransactionClient, user: AuthenticatedUser, requested?: string, adminOnly = false) {
    const current = await tx.user.findFirst({
      where: { id: user.id, isActive: true, deletedAt: null },
      include: { role: true },
    });
    if (!current || (current.role.code !== 'ADMIN' && current.role.code !== 'STORE_MANAGER'))
      throw new ForbiddenException('Store configuration access is no longer available.');
    if (adminOnly && current.role.code !== 'ADMIN') throw new ForbiddenException('Only administrators can assign or discontinue products.');
    return resolveLocationScope(
      { role: current.role.code, locationId: current.locationId },
      requested,
    );
  }
  private async validate(
    tx: Prisma.TransactionClient,
    locationId: string | null | undefined,
    productId: string | null | undefined,
    active: boolean,
  ) {
    if (
      !locationId ||
      !(await tx.location.findFirst({
        where: { id: locationId, locationType: 'STORE', isActive: true, deletedAt: null },
      }))
    )
      throw new BadRequestException('Select an active store. Warehouse pricing is not supported.');
    if (
      !productId ||
      !(await tx.product.findFirst({
        where: { id: productId, deletedAt: null, ...(active ? { isActive: true } : {}) },
      }))
    )
      throw new BadRequestException(
        'Select an active product before creating or activating a store configuration.',
      );
  }
  async create(input: unknown, user: AuthenticatedUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException('Only administrators can assign products.');
    const data = parse(input, false);
    try {
      return await serializable(this.prisma,
        async (tx) => {
          const locationId = await this.scope(tx, user, data.locationId, true);
          await this.validate(tx, locationId, data.productId, true);
          const existing = await tx.storeProduct.findUnique({ where: { locationId_productId: { locationId: locationId!, productId: data.productId! } } });
          const defaults = existing
            ? { sellingPrice: existing.sellingPrice, minStockLevel: existing.minStockLevel, safetyStock: existing.safetyStock }
            : productDefaults(await tx.product.findUniqueOrThrow({ where: { id: data.productId! } }));
          if (!existing) await storePriceRisk(tx, data.productId!, locationId!, data.sellingPrice ?? defaults.sellingPrice, confirmLoss(input));
          if (existing && data.isActive === false)
            await confirmRemainingStock(tx, data.productId!, [locationId!], assignmentOptions(input as Record<string, unknown>).confirmDiscontinue);
          if (existing && data.isActive !== false && !existing.sellingPrice.greaterThan(0))
            throw new BadRequestException('Set a positive store price before activation.');
          if (!existing)
            assertThresholdPair(data.minStockLevel ?? defaults.minStockLevel, data.safetyStock ?? defaults.safetyStock);
          const saved = await tx.storeProduct.upsert({
            where: { locationId_productId: { locationId: locationId!, productId: data.productId! } },
            update: { isActive: data.isActive ?? true },
            create: { ...defaults, ...data, locationId, sellingPrice: data.sellingPrice ?? defaults.sellingPrice },
          });
          await evaluateStock(tx, saved.locationId!, [saved.productId!], `threshold:${saved.id}:${saved.updatedAt.getTime()}`);
          return tx.storeProduct.findUniqueOrThrow({ where: { id: saved.id }, select: selection(true) });
        },
      );
    } catch (error) {
      databaseError(error, 'This product is already configured for this store.');
    }
  }
  async update(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const data = parse(input, true);
    const options = assignmentOptions(input as Record<string, unknown>);
    const adminOnly = data.isActive !== undefined || (input as Record<string, unknown>).confirmDiscontinue !== undefined;
    if (user.role !== 'ADMIN' && adminOnly)
      throw new ForbiddenException('Managers can change only selling price, minimum stock and safety stock.');
    try {
      return await serializable(this.prisma,
        async (tx) => {
          const locationId = await this.scope(tx, user, undefined, adminOnly);
          const current = await tx.storeProduct.findFirst({
            where: { id, ...(locationId ? { locationId } : {}) },
          });
          if (!current) throw new NotFoundException('Store product not found.');
          if (current.isActive && data.isActive === false)
            await confirmRemainingStock(tx, current.productId!, [current.locationId!], options.confirmDiscontinue);
          if ((data.isActive ?? current.isActive) && !(data.sellingPrice ?? current.sellingPrice).greaterThan(0))
            throw new BadRequestException('A positive selling price is required.');
          await this.validate(
            tx,
            current.locationId,
            current.productId,
            data.isActive ?? current.isActive === true,
          );
          if (data.sellingPrice !== undefined)
            await storePriceRisk(tx, current.productId!, current.locationId!, data.sellingPrice, confirmLoss(input));
          // Validate the effective pair only when a threshold changes, so price/name edits on a
          // legacy configuration are not forced to rewrite history.
          const thresholdChanged =
            (data.minStockLevel !== undefined && !current.minStockLevel?.eq(data.minStockLevel)) ||
            (data.safetyStock !== undefined && !current.safetyStock?.eq(data.safetyStock));
          if (thresholdChanged)
            assertThresholdPair(data.minStockLevel ?? current.minStockLevel, data.safetyStock ?? current.safetyStock);
          const saved = await tx.storeProduct.update({ where: { id }, data, select: selection(true) });
          if (thresholdChanged || (data.isActive === true && !current.isActive))
            await evaluateStock(tx, current.locationId!, [current.productId!], `threshold:${id}:${saved.updatedAt.getTime()}`);
          return saved;
        },
      );
    } catch (error) {
      databaseError(error, 'This product is already configured for this store.');
    }
  }
  async remove(rawId: string, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    try {
      return await serializable(this.prisma, async (tx) => {
        await this.scope(tx, user, undefined, true);
        await tx.$queryRaw(Prisma.sql`SELECT id FROM store_products WHERE id = ${id}::uuid FOR UPDATE`);
        const current = await tx.storeProduct.findUnique({ where: { id } });
        if (!current) throw new NotFoundException('Store product not found.');
        const reasons = (await configurationHistory(tx, [current])).get(id) ?? [];
        if (reasons.length)
          throw new ConflictException({ code: 'STORE_PRODUCT_HAS_HISTORY', reasons,
            message: 'This product has history at the store. Discontinue it instead; the store price is kept.' });
        await tx.storeProduct.delete({ where: { id } });
        await audit(tx, user.id, 'STORE_PRODUCT_DELETED', id, { locationId: current.locationId, productId: current.productId });
        return { deleted: true };
      });
    } catch (error) {
      databaseError(error);
    }
  }
  async batch(input: unknown, user: AuthenticatedUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException('Only administrators can assign products.');
    const body = bodyObject(input, ['productId', 'storeIds', 'isGlobalAllStores', 'confirmDiscontinue', 'applyDefaultsToExisting', 'confirmLoss']);
    const id = uuidValue(body.productId);
    const options = assignmentOptions(body);
    const global = booleanValue(body.isGlobalAllStores ?? false);
    try {
      return await serializable(this.prisma, async (tx) => {
        await this.scope(tx, user, undefined, true);
        const current = await tx.product.findFirst({ where: { id, isActive: true, deletedAt: null } });
        if (!current) throw new NotFoundException('Active product not found.');
        // Validate before updating the database constraint on global products.
        if (global && !current.defaultSellingPrice?.greaterThan(0))
          throw new BadRequestException({ code: 'DEFAULT_PRICE_REQUIRED', message: 'Set a positive default selling price before assigning this product.' });
        const product = await tx.product.update({ where: { id }, data: { isGlobalAllStores: global } });
        await syncAssignments(tx, product, options);
        return tx.storeProduct.findMany({ where: { productId: id }, select: selection(true), orderBy: { locationId: 'asc' } });
      });
    } catch (error) { databaseError(error); }
  }
}
