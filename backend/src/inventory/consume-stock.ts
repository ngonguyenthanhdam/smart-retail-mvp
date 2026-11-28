import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { money } from '../common/operations';

export async function consumeStock(
  tx: Prisma.TransactionClient,
  locationId: string,
  product: { id: string; name: string; trackExpiry: boolean | null },
  quantity: Prisma.Decimal,
  today: Date,
  hold?: { reserveFor: string; captureFor?: never } | { captureFor: string; reserveFor?: never },
) {
  const lots = await tx.inventoryLot.findMany({
    where: {
      locationId,
      productId: product.id,
      ...(hold?.captureFor ? { reservations: { some: { paymentId: hold.captureFor } } } : {}),
      quantityOnHand: { gt: 0 },
      ...(product.trackExpiry
        ? { expiryDate: { gte: today } }
        : { OR: [{ expiryDate: null }, { expiryDate: { gte: today } }] }),
    },
    include: { reservations: { select: { quantity: true, paymentId: true } } },
    orderBy: [
      ...(product.trackExpiry ? [{ expiryDate: 'asc' as const }] : []),
      { receivedDate: 'asc' },
      { id: 'asc' },
    ],
  });
  const freeLots = lots.map((lot) => ({
    ...lot,
    free: hold?.captureFor
      ? lot.reservations.find(r => r.paymentId === hold.captureFor)!.quantity
      : lot.reservations.reduce((n, hold) => n.sub(hold.quantity), lot.quantityOnHand),
  }));
  const available = freeLots.reduce((sum, lot) => sum.add(lot.free), new Prisma.Decimal(0));
  if (hold?.captureFor && !available.equals(quantity))
    throw new ConflictException('Stock hold requires review.');
  if (available.lessThan(quantity))
    throw new ConflictException({
      code: 'INSUFFICIENT_STOCK',
      message: `Insufficient sellable stock for ${product.name}. Available: ${available.toFixed()}.`,
    });
  let remaining = quantity;
  let cost = new Prisma.Decimal(0);
  for (const lot of freeLots) {
    if (remaining.isZero()) break;
    if (lot.free.lte(0)) continue;
    const consumed = Prisma.Decimal.min(remaining, lot.free);
    if (hold?.reserveFor) {
      await tx.paymentReservation.create({
        data: { paymentId: hold.reserveFor, lotId: lot.id, quantity: consumed },
      });
      remaining = remaining.sub(consumed);
      continue;
    }
    const updated = await tx.inventoryLot.updateMany({
      where: { id: lot.id, quantityOnHand: { gte: consumed } },
      data: { quantityOnHand: { decrement: consumed } },
    });
    if (updated.count !== 1)
      throw new ConflictException({
        code: 'STOCK_CHANGED',
        message: 'Stock changed while completing the sale. Refresh and try again.',
      });
    remaining = remaining.sub(consumed);
    cost = cost.add(consumed.mul(lot.unitCost));
  }
  return money(cost, 'Cost of goods sold');
}
