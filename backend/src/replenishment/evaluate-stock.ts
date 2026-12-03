import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { stockSnapshot } from './stock-snapshot';
import { currentRecommendation } from './current-recommendation';
import { combinedNeed, roundForUnit, thresholdNeed, vnPeriods } from './replenishment-rules';

/** Incoming quantities count only purchase drafts created from an approved recommendation. */
export const INCOMING_POLICY = 'COMMITTED_LINKED_DRAFTS';

/** @deprecated Kept for callers/tests of the previous helper; delegates to the 0 <= min < safety rule. */
export function thresholdQuantity(minimum: Prisma.Decimal, safety: Prisma.Decimal, current: Prisma.Decimal,
  incoming: Prisma.Decimal) {
  return thresholdNeed(minimum, safety, current, incoming);
}

export type EvaluationMode = 'event' | 'sweep' | 'month';

/** Per store/product transaction lock. Take it before touching that pair's recommendations. */
export async function lockPair(tx: Prisma.TransactionClient, locationId: string, productId: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`${locationId}/${productId}`}, 0))) l`;
}

type Latest = Awaited<ReturnType<typeof currentRecommendation>>;

/**
 * A processed recommendation is final for its snapshot. A new cycle opens only when demand
 * really changed: a new sale or threshold change, a new monthly basis, lower stock or lower
 * committed incoming. Reloading, restarting or sweeping the same state never reopens it.
 */
function mayOpenCycle(latest: Latest, eventId: string, current: Prisma.Decimal,
  incoming: Prisma.Decimal, basisId: string | null) {
  if (!latest || latest.decisionStatus === 'PENDING') return true;
  if (!latest.incomingPolicy) return true; // legacy decision recorded under the previous rule
  // Real stock/demand events: a sale, configuration change, receipt or a cancelled purchase.
  if (['sale:', 'threshold:', 'cancel:', 'receive:', 'import:', 'adjust:'].some((prefix) => eventId.startsWith(prefix))) return true;
  if ((latest.monthlyBasisId ?? null) !== basisId) return true;
  return current.lt(latest.currentStockSnapshot) || incoming.lt(latest.incomingStockSnapshot);
}

/** Received base quantity since `since` for one pair (any received, non-cancelled purchase). */
export async function receivedSince(tx: Prisma.TransactionClient, locationId: string, productId: string, since: Date) {
  const result = await tx.purchaseOrderItem.aggregate({
    // Net of adjustments: reversed lines and cancelled purchases do not count as receipts.
    where: { productId, reversedAt: null, purchaseOrder: { locationId, status: 'RECEIVED', receivedAt: { gte: since } } },
    _sum: { baseQuantity: true },
  });
  return result._sum.baseQuantity ?? new Prisma.Decimal(0);
}

/**
 * Re-evaluates store/product pairs inside the caller's transaction, after its stock write.
 * A rolled-back write therefore cannot publish a recommendation. Serializable callers retry
 * conflicts; a per-pair advisory lock plus the unique pending/evaluation keys keep one result.
 */
export async function evaluateStock(tx: Prisma.TransactionClient, locationId: string,
  productIds: string[], eventId: string, mode: EvaluationMode = 'event', now = new Date()) {
  const periods = vnPeriods(now);
  for (const productId of [...new Set(productIds)].sort()) {
    await lockPair(tx, locationId, productId);
    const config = await tx.storeProduct.findFirst({ where: { locationId, productId, isActive: true,
      location: { isActive: true, deletedAt: null, locationType: 'STORE' },
      product: { isActive: true, deletedAt: null } }, include: { product: { include: { baseUnit: true } } } });
    if (!config?.product) continue;
    const snapshot = await stockSnapshot(tx, locationId, productId, !!config.product.trackExpiry);
    const current = snapshot.current;
    const incoming = snapshot.committedIncoming;
    const minimum = config.minStockLevel ?? new Prisma.Decimal(0);
    const safety = config.safetyStock ?? new Prisma.Decimal(0);
    const threshold = thresholdNeed(minimum, safety, current, incoming);
    const basis = await tx.replenishmentMonthlyBasis.findUnique({ where: { locationId_productId_periodStart: {
      locationId, productId, periodStart: new Date(periods.closed.key) } } });
    const received = basis?.baseQuantity ? await receivedSince(tx, locationId, productId, periods.current.start) : new Prisma.Decimal(0);
    const latest = await currentRecommendation(tx, locationId, productId);
    const forecast = latest?.decisionStatus === 'PENDING' && latest.source === 'FORECAST' && latest.demandQuantitySnapshot
      ? Prisma.Decimal.max(0, latest.demandQuantitySnapshot.add(safety).sub(current).sub(incoming))
      : null;
    const need = combinedNeed({ monthlyBase: basis?.baseQuantity ?? null, receivedSincePeriodStart: received,
      incoming, threshold, forecast });
    const allowFraction = config.product.baseUnit?.allowFraction;
    const explanation = {
      currentStockSnapshot: current, incomingStockSnapshot: incoming, safetyStockSnapshot: safety,
      minStockSnapshot: minimum, thresholdQuantity: roundForUnit(threshold, allowFraction),
      monthlyBasisId: basis?.baseQuantity ? basis.id : null,
      monthlyRemainingQuantity: basis?.baseQuantity ? roundForUnit(need.monthlyRemaining, allowFraction) : null,
      incomingPolicy: INCOMING_POLICY,
      recommendedQuantity: roundForUnit(need.final, allowFraction),
    };
    if (latest?.decisionStatus === 'PENDING') {
      // Refresh the single actionable row; a zero quantity closes it from the actionable list.
      await tx.replenishmentRecommendation.update({ where: { id: latest.id }, data: {
        ...explanation, ...(latest.pendingKey ? {} : { pendingKey: `${locationId}/${productId}` }),
      } });
      continue;
    }
    if (!need.final.gt(0)) continue;
    if (!mayOpenCycle(latest, eventId, current, incoming, explanation.monthlyBasisId)) continue;
    const event = mode === 'event' ? eventId : `${eventId}:${createHash('sha256')
      .update([current.toFixed(), incoming.toFixed(), explanation.monthlyBasisId ?? '-', latest?.id ?? '-'].join('|'))
      .digest('hex').slice(0, 32)}`;
    const evaluationKey = `${event}/${productId}`.slice(0, 150);
    if (await tx.replenishmentRecommendation.findUnique({ where: { evaluationKey } })) continue;
    await tx.replenishmentRecommendation.create({ data: {
      locationId, productId, source: 'STOCK_THRESHOLD', evaluationKey, pendingKey: `${locationId}/${productId}`,
      decisionStatus: 'PENDING', ...explanation,
    } });
  }
}
