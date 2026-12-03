import { Prisma } from '../../generated/prisma/client';

/**
 * One sellable-lot rule for POS, wallet holds, inventory, replenishment and alerts after expiry
 * tracking was retired:
 *  - a quarantined legacy lot is never sellable;
 *  - a legacy lot that still carries an expiry date stays blocked after that date (transition rule);
 *  - every other lot with quantity is sellable, in stable FIFO order (receivedDate, id).
 * New lots never receive an expiry date, so they are plain FIFO.
 */
export function sellableLotWhere(today: Date): Prisma.InventoryLotWhereInput {
  return {
    quarantinedAt: null,
    quantityOnHand: { gt: 0 },
    OR: [{ expiryDate: null }, { expiryDate: { gte: today } }],
  };
}

/**
 * Stable FIFO (receivedDate, id). During the transition, a legacy product that tracked expiry
 * keeps its old FEFO order so dated lots are used before their date passes.
 */
export function lotConsumptionOrder(legacyTracked: boolean | null | undefined): Prisma.InventoryLotOrderByWithRelationInput[] {
  return [
    ...(legacyTracked ? [{ expiryDate: { sort: 'asc' as const, nulls: 'last' as const } }] : []),
    { receivedDate: 'asc' },
    { id: 'asc' },
  ];
}

/** SQL form of sellableLotWhere for raw queries. `today` is a YYYY-MM-DD business date. */
export function sellableLotSql(alias: string, today: string) {
  const l = Prisma.raw(alias);
  return Prisma.sql`${l}.quarantined_at IS NULL AND ${l}.quantity_on_hand > 0
    AND (${l}.expiry_date IS NULL OR ${l}.expiry_date >= ${today}::date)`;
}

export type LotStatus = 'SELLABLE' | 'QUARANTINED' | 'LEGACY_EXPIRED' | 'EMPTY';
export function lotStatus(
  lot: { quantityOnHand: Prisma.Decimal; quarantinedAt: Date | null; expiryDate: Date | null },
  today: string,
): LotStatus {
  if (!lot.quantityOnHand.gt(0)) return 'EMPTY';
  if (lot.quarantinedAt) return 'QUARANTINED';
  if (lot.expiryDate && lot.expiryDate.toISOString().slice(0, 10) < today) return 'LEGACY_EXPIRED';
  return 'SELLABLE';
}
