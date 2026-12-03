import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { money } from '../common/operations';
import { lotConsumptionOrder, sellableLotWhere } from './lot-eligibility';

/**
 * Stock hold owners. A POS wallet payment owns its reservation until settlement; a customer order
 * (cash or prepaid) owns its hold until handover. Each lot's free quantity is its on-hand
 * quantity minus every hold of either kind, so POS, orders and payments compete for the same units.
 */
export type StockHold =
  | { reserveFor: string }
  | { captureFor: string }
  | { reserveForOrder: string }
  | { captureForOrder: string };

export async function consumeStock(
  tx: Prisma.TransactionClient,
  locationId: string,
  // trackExpiry no longer decides which lots are sellable; it only keeps the legacy FEFO order.
  product: { id: string; name: string; trackExpiry?: boolean | null },
  quantity: Prisma.Decimal,
  today: Date,
  hold?: StockHold,
) {
  const capturePayment = hold && 'captureFor' in hold ? hold.captureFor : undefined;
  const captureOrder = hold && 'captureForOrder' in hold ? hold.captureForOrder : undefined;
  const lots = await tx.inventoryLot.findMany({
    where: {
      locationId,
      productId: product.id,
      ...(capturePayment ? { reservations: { some: { paymentId: capturePayment } } } : {}),
      ...(captureOrder ? { orderHolds: { some: { orderId: captureOrder } } } : {}),
      ...sellableLotWhere(today),
    },
    include: {
      reservations: { select: { quantity: true, paymentId: true } },
      orderHolds: { select: { quantity: true, orderId: true } },
    },
    orderBy: lotConsumptionOrder(product.trackExpiry),
  });
  const freeLots = lots.map((lot) => ({
    ...lot,
    free: capturePayment
      ? lot.reservations.find((r) => r.paymentId === capturePayment)!.quantity
      : captureOrder
        ? lot.orderHolds.find((h) => h.orderId === captureOrder)!.quantity
        : [...lot.reservations, ...lot.orderHolds].reduce((n, h) => n.sub(h.quantity), lot.quantityOnHand),
  }));
  const available = freeLots.reduce((sum, lot) => sum.add(lot.free), new Prisma.Decimal(0));
  if ((capturePayment || captureOrder) && !available.equals(quantity))
    throw new ConflictException({ code: 'HOLD_REVIEW_REQUIRED', message: 'Stock hold requires review.' });
  if (available.lessThan(quantity))
    throw new ConflictException({
      code: 'INSUFFICIENT_STOCK',
      message: `Insufficient sellable stock for ${product.name}. Available: ${available.toFixed()}.`,
      productId: product.id,
      available: available.toFixed(),
    });
  let remaining = quantity;
  let cost = new Prisma.Decimal(0);
  for (const lot of freeLots) {
    if (remaining.isZero()) break;
    if (lot.free.lte(0)) continue;
    const consumed = Prisma.Decimal.min(remaining, lot.free);
    if (hold && 'reserveFor' in hold) {
      await tx.paymentReservation.create({
        data: { paymentId: hold.reserveFor, lotId: lot.id, quantity: consumed },
      });
      remaining = remaining.sub(consumed);
      continue;
    }
    if (hold && 'reserveForOrder' in hold) {
      await tx.customerOrderHold.create({
        data: { orderId: hold.reserveForOrder, lotId: lot.id, quantity: consumed },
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
