import { Prisma } from '../../generated/prisma/client';

// Migration gives legacy rows the same createdAt. Forecast date breaks that tie
// without rewriting decisions. Include processed/hidden rows so older pending
// recommendations never become actionable again after a newer cycle is handled.
export const recommendationOrder: Prisma.ReplenishmentRecommendationOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { forecast: { createdAt: 'desc' } },
  { id: 'desc' },
];

export function currentRecommendation(tx: Prisma.TransactionClient, locationId: string, productId: string) {
  return tx.replenishmentRecommendation.findFirst({
    where: { locationId, productId }, orderBy: recommendationOrder,
  });
}
