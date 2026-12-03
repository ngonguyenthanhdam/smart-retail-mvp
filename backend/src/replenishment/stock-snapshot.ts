import { Prisma } from '../../generated/prisma/client';
import { decimalValue } from '../common/decimal';
import { businessDate } from '../inventory/expiry';
import { lotStatus } from '../inventory/lot-eligibility';

export function recommendedQuantity(
  predicted: Prisma.Decimal,
  safety: Prisma.Decimal,
  current: Prisma.Decimal,
  incoming: Prisma.Decimal,
) {
  return decimalValue(
    Prisma.Decimal.max(0, predicted.add(safety).sub(current).sub(incoming)).toFixed(),
    'Recommended quantity',
    4,
  );
}

export async function stockSnapshot(
  tx: Prisma.TransactionClient,
  locationId: string,
  productId: string,
  _trackExpiry?: boolean, // retired; kept for call-site compatibility
  today = businessDate(),
) {
  const lots = await tx.inventoryLot.findMany({
    where: { locationId, productId, quantityOnHand: { gt: 0 } },
  });
  const usable = lots.filter((l) => lotStatus(l, today) === 'SELLABLE');
  const provisional = await tx.purchaseOrderItem.aggregate({
    where: { productId, purchaseOrder: { locationId, status: 'DRAFT', importJobId: null } },
    _sum: { baseQuantity: true },
  });
  // Committed incoming: an open purchase draft created from an approved recommendation.
  // A manually typed draft is not proof that goods were ordered, so it is not counted.
  const committed = await tx.purchaseOrderItem.aggregate({
    where: {
      productId,
      purchaseOrder: { locationId, status: 'DRAFT', importJobId: null, replenishmentRecommendationId: { not: null } },
    },
    _sum: { baseQuantity: true },
  });
  return {
    current: decimalValue(
      usable.reduce((sum, l) => sum.add(l.quantityOnHand), new Prisma.Decimal(0)).toFixed(),
      'Usable stock',
      4,
    ),
    incoming: new Prisma.Decimal(0),
    provisionalIncoming: provisional._sum.baseQuantity ?? new Prisma.Decimal(0),
    committedIncoming: committed._sum.baseQuantity ?? new Prisma.Decimal(0),
    lots,
  };
}
