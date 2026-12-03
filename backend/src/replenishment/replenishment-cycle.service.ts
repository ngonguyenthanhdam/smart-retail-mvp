import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import { serializable } from '../common/database-errors';
import { validSaleSql } from '../reports/valid-sale';
import { evaluateStock } from './evaluate-stock';
import { monthlyBase, vnPeriods } from './replenishment-rules';

const INTERVAL_MS = 10 * 60 * 1000;
const CHUNK = 25;
type Totals = { productId: string; quantity: string };
export type CycleSummary = { period: string; stores: number; pairs: number; created: number; revised: number; evaluated: number };

/**
 * Closed-month aggregation and catch-up sweep. Runs at startup (after downtime), on a light
 * in-process timer (detects a month change while running) and on demand. Every write is keyed
 * by (store, product, period) or by a deterministic evaluation key, so several processes,
 * restarts or repeated runs produce one basis and at most one actionable recommendation.
 */
@Injectable()
export class ReplenishmentCycleService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ReplenishmentCycleService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;
  private closedKey?: string;
  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    // Integration tests drive the cycle explicitly to keep fixtures deterministic.
    if (process.env.NODE_ENV === 'test' && process.env.REPLENISHMENT_CYCLE !== 'on') return;
    setTimeout(() => void this.tick(), 1500).unref();
    this.timer = setInterval(() => void this.tick(), INTERVAL_MS);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    const job = (async () => {
      const now = new Date();
      const key = vnPeriods(now).closed.key;
      if (this.closedKey !== key) {
        const summary = await this.closeMonth(now);
        this.closedKey = key;
        this.logger.log(`Monthly replenishment basis ${summary.period}: ${summary.pairs} pairs, ${summary.created} new, ${summary.revised} revised.`);
      }
      await this.sweep(undefined, now);
    })();
    this.running = job;
    try {
      await job;
    } catch (error) {
      // Retried on the next tick; transaction rollback leaves no partial basis or recommendation.
      this.logger.warn(`Replenishment cycle deferred: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = undefined;
    }
  }

  private async stores(locationId?: string) {
    return this.prisma.location.findMany({
      where: { locationType: 'STORE', isActive: true, deletedAt: null, ...(locationId ? { id: locationId } : {}) },
      select: { id: true }, orderBy: { id: 'asc' },
    });
  }
  private async activeProducts(tx: Prisma.TransactionClient | PrismaService, locationId: string) {
    const rows = await tx.storeProduct.findMany({
      where: { locationId, isActive: true, product: { isActive: true, deletedAt: null } },
      select: { productId: true }, orderBy: { productId: 'asc' },
    });
    return rows.flatMap((r) => (r.productId ? [r.productId] : []));
  }

  /** Aggregate the latest closed month per active pair, then evaluate those pairs. */
  async closeMonth(now = new Date(), locationId?: string): Promise<CycleSummary> {
    const { closed } = vnPeriods(now);
    const summary: CycleSummary = { period: closed.key, stores: 0, pairs: 0, created: 0, revised: 0, evaluated: 0 };
    for (const store of await this.stores(locationId)) {
      summary.stores++;
      const products = await this.activeProducts(this.prisma, store.id);
      for (let i = 0; i < products.length; i += CHUNK) {
        const chunk = products.slice(i, i + CHUNK);
        const result = await serializable(this.prisma, async (tx) => {
          const counts = { created: 0, revised: 0 };
          const received = await tx.$queryRaw<Totals[]>(Prisma.sql`
            SELECT poi.product_id AS "productId", SUM(poi.base_quantity)::text AS quantity
            FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.purchase_order_id
            WHERE po.location_id = ${store.id}::uuid AND po.status = 'RECEIVED' AND poi.reversed_at IS NULL
              AND po.received_at >= ${closed.start} AND po.received_at < ${closed.end}
              AND poi.product_id IN (${Prisma.join(chunk.map((id) => Prisma.sql`${id}::uuid`))})
            GROUP BY poi.product_id`);
          const undated = await tx.$queryRaw<Totals[]>(Prisma.sql`
            SELECT poi.product_id AS "productId", COUNT(*)::text AS quantity
            FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.purchase_order_id
            WHERE po.location_id = ${store.id}::uuid AND po.status = 'RECEIVED' AND po.received_at IS NULL
              AND poi.reversed_at IS NULL
              AND poi.product_id IN (${Prisma.join(chunk.map((id) => Prisma.sql`${id}::uuid`))})
            GROUP BY poi.product_id`);
          const sold = await tx.$queryRaw<Totals[]>(Prisma.sql`
            SELECT i.product_id AS "productId", SUM(i.quantity)::text AS quantity
            FROM sales s JOIN sale_items i ON i.sale_id = s.id
            WHERE s.location_id = ${store.id}::uuid AND ${validSaleSql('s')}
              AND s.sold_at >= ${closed.start} AND s.sold_at < ${closed.end}
              AND i.product_id IN (${Prisma.join(chunk.map((id) => Prisma.sql`${id}::uuid`))})
            GROUP BY i.product_id`);
          const value = (rows: Totals[], id: string) => new Prisma.Decimal(rows.find((r) => r.productId === id)?.quantity ?? 0);
          for (const productId of chunk) {
            const r = value(received, productId);
            const s = value(sold, productId);
            const { rule, base } = monthlyBase(r, s);
            const receiptsWithoutDate = Number(value(undated, productId));
            const key = { locationId: store.id, productId, periodStart: new Date(closed.key) };
            const inserted = await tx.replenishmentMonthlyBasis.createMany({
              data: [{ ...key, receivedQuantity: r, soldQuantity: s, baseQuantity: base, rule, receiptsWithoutDate }],
              skipDuplicates: true,
            });
            if (inserted.count) {
              counts.created++;
              continue;
            }
            const existing = await tx.replenishmentMonthlyBasis.findUniqueOrThrow({ where: { locationId_productId_periodStart: key } });
            const same = existing.receivedQuantity.eq(r) && existing.soldQuantity.eq(s) && existing.receiptsWithoutDate === receiptsWithoutDate;
            if (same) continue;
            // Late or corrected documents: refresh an open basis; keep a decided basis and record the difference.
            const decided = await tx.replenishmentRecommendation.count({
              where: { monthlyBasisId: existing.id, decisionStatus: { not: 'PENDING' } },
            });
            if (decided) {
              if (!(existing.revisedReceivedQuantity?.eq(r) && existing.revisedSoldQuantity?.eq(s))) {
                await tx.replenishmentMonthlyBasis.update({ where: { id: existing.id }, data: {
                  revisedReceivedQuantity: r, revisedSoldQuantity: s, revisedBaseQuantity: base, revisedAt: new Date(),
                  receiptsWithoutDate,
                } });
                counts.revised++;
              }
            } else {
              await tx.replenishmentMonthlyBasis.update({ where: { id: existing.id }, data: {
                receivedQuantity: r, soldQuantity: s, baseQuantity: base, rule, receiptsWithoutDate, evaluatedAt: new Date(),
                revisedReceivedQuantity: null, revisedSoldQuantity: null, revisedBaseQuantity: null, revisedAt: null,
              } });
              counts.revised++;
            }
          }
          await evaluateStock(tx, store.id, chunk, `month:${closed.key}`, 'month', now);
          return counts;
        });
        summary.pairs += chunk.length;
        summary.created += result.created;
        summary.revised += result.revised;
        summary.evaluated += chunk.length;
      }
    }
    return summary;
  }

  /** Catch-up evaluation for every active pair, including pairs that never had an event. */
  async sweep(locationId?: string, now = new Date()) {
    let evaluated = 0;
    for (const store of await this.stores(locationId)) {
      const products = await this.activeProducts(this.prisma, store.id);
      for (let i = 0; i < products.length; i += CHUNK) {
        const chunk = products.slice(i, i + CHUNK);
        await serializable(this.prisma, (tx) => evaluateStock(tx, store.id, chunk, 'sweep', 'sweep', now));
        evaluated += chunk.length;
      }
    }
    return { evaluated };
  }

  /** Startup/on-demand entry point: close the month if needed and sweep. */
  async run(now = new Date(), locationId?: string) {
    const month = await this.closeMonth(now, locationId);
    const sweep = await this.sweep(locationId, now);
    return { month, sweep };
  }
}
