import { Prisma } from '../../generated/prisma/client';
import { stockSnapshot } from './stock-snapshot';
import { currentRecommendation } from './current-recommendation';

export function thresholdQuantity(minimum: Prisma.Decimal, safety: Prisma.Decimal, current: Prisma.Decimal,
  incoming: Prisma.Decimal, purchaseRatio: Prisma.Decimal | null) {
  if (!minimum.gt(0) || current.gt(minimum)) return new Prisma.Decimal(0);
  const needed = Prisma.Decimal.max(0, minimum.add(safety).sub(current).sub(incoming));
  // At the exact floor, one purchase unit moves stock above the alert threshold.
  // Never change the configured threshold or fabricate forecast demand.
  return needed.isZero() && current.add(incoming).lte(minimum) && purchaseRatio?.gt(0) ? purchaseRatio : needed;
}

// Called after stock writes in the same transaction: rolled-back sales cannot publish a recommendation.
// Serializable callers retry conflicts; the unique pending/evaluation keys enforce idempotency.
export async function evaluateStock(tx: Prisma.TransactionClient, locationId: string,
  productIds: string[], eventId: string) {
  for (const productId of [...new Set(productIds)].sort()) {
    const config = await tx.storeProduct.findFirst({ where: { locationId, productId, isActive: true,
      location: { isActive: true, deletedAt: null, locationType: 'STORE' },
      product: { isActive: true, deletedAt: null } }, include: { product: { include: { baseUnit: true } } } });
    if (!config?.product) continue;
    const snapshot = await stockSnapshot(tx, locationId, productId, !!config.product.trackExpiry);
    const minimum = config.minStockLevel ?? new Prisma.Decimal(0);
    const safety = config.safetyStock ?? new Prisma.Decimal(0);
    const quantity = thresholdQuantity(minimum, safety, snapshot.current, snapshot.provisionalIncoming, config.product.purchaseToBaseRatio);
    const pending = await currentRecommendation(tx, locationId, productId);
    if (pending?.decisionStatus === 'PENDING') {
      // Preserve the saved forecast demand; only refresh stock/incoming quantities.
      const needed = pending.source === 'FORECAST' && pending.demandQuantitySnapshot
        ? Prisma.Decimal.max(0, pending.demandQuantitySnapshot.add(safety).sub(snapshot.current).sub(snapshot.provisionalIncoming))
        : quantity;
      await tx.replenishmentRecommendation.update({ where: { id: pending.id }, data: {
        currentStockSnapshot: snapshot.current, incomingStockSnapshot: snapshot.provisionalIncoming,
        recommendedQuantity: config.product.baseUnit?.allowFraction === false ? needed.ceil() : needed.toDecimalPlaces(4),
      } });
      continue;
    }
    if (!quantity.gt(0)) continue;
    const evaluationKey = `${eventId}/${productId}`;
    if (await tx.replenishmentRecommendation.findUnique({ where: { evaluationKey } })) continue;
    await tx.replenishmentRecommendation.create({ data: {
      locationId, productId, source: 'STOCK_THRESHOLD', evaluationKey, pendingKey: `${locationId}/${productId}`,
      currentStockSnapshot: snapshot.current, incomingStockSnapshot: snapshot.provisionalIncoming,
      safetyStockSnapshot: safety, recommendedQuantity: config.product.baseUnit?.allowFraction === false ? quantity.ceil() : quantity.toDecimalPlaces(4),
      decisionStatus: 'PENDING',
    } });
  }
}
