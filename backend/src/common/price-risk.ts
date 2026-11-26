import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { booleanValue } from './validation';

export function confirmLoss(input: unknown): boolean {
  const value = (input as Record<string, unknown>)?.confirmLoss;
  return value === undefined ? false : booleanValue(value);
}

export function checkPriceRisk(sellingPrice: Prisma.Decimal | null | undefined,
  baseCost: Prisma.Decimal | null | undefined, confirmed: boolean) {
  if (sellingPrice == null || baseCost == null || !baseCost.gt(sellingPrice)) return;
  if (!confirmed) throw new ConflictException({
    code: 'LOSS_CONFIRMATION_REQUIRED',
    message: 'Giá vốn dự kiến cao hơn giá bán. Xác nhận tiếp tục lưu giao dịch có nguy cơ lỗ gộp.',
    sellingPrice: sellingPrice.toFixed(), baseCost: baseCost.toFixed(),
    grossDifference: sellingPrice.sub(baseCost).toFixed(),
  });
}

// Costs are normalized using the historical quantities, never a changed product ratio.
export async function purchaseReference(tx: Prisma.TransactionClient, productId: string, locationId?: string) {
  async function latest(store?: string) {
    const candidates = await Promise.all([false, true].map((withoutReceivedDate) => tx.purchaseOrderItem.findFirst({
      where: { productId, costPending: false, baseQuantity: { gt: 0 },
        purchaseOrder: { status: 'RECEIVED', receivedAt: withoutReceivedDate ? null : { not: null }, ...(store ? { locationId: store } : {}) } },
      orderBy: [{ purchaseOrder: { receivedAt: { sort: 'desc', nulls: 'last' } } },
        { purchaseOrder: { orderedAt: 'desc' } }, { id: 'desc' }],
      include: { purchaseOrder: { include: { location: { select: { id: true, name: true } } } } },
    })));
    const item = candidates.filter((row) => row !== null).sort((a, b) =>
      (b.purchaseOrder!.receivedAt ?? b.purchaseOrder!.orderedAt).getTime() -
      (a.purchaseOrder!.receivedAt ?? a.purchaseOrder!.orderedAt).getTime())[0];
    const lot = await tx.inventoryLot.findFirst({
      where: { productId, purchaseOrderItemId: null, ...(store ? { locationId: store } : {}) },
      orderBy: [{ receivedDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      include: { location: { select: { id: true, name: true } } },
    });
    const itemDate = item?.purchaseOrder?.receivedAt ?? item?.purchaseOrder?.orderedAt;
    if (lot && (!itemDate || lot.receivedDate > itemDate))
      return { baseCost: lot.unitCost, date: lot.receivedDate, location: lot.location };
    if (!item) return null;
    return { baseCost: item.unitCost.mul(item.purchaseQuantity).div(item.baseQuantity),
      date: itemDate!, location: item.purchaseOrder?.location ?? null };
  }
  const local = locationId ? await latest(locationId) : null;
  const reference = local ?? await latest();
  if (!reference) return null;
  return { ...reference, scope: local ? 'STORE' : 'SYSTEM' };
}

export async function storePriceRisk(tx: Prisma.TransactionClient, productId: string, locationId: string,
  sellingPrice: Prisma.Decimal, confirmed: boolean) {
  const reference = await purchaseReference(tx, productId, locationId);
  const product = reference ? null : await tx.product.findUnique({ where: { id: productId } });
  checkPriceRisk(sellingPrice, reference?.baseCost ?? (product?.defaultCost?.gt(0) ? product.defaultCost : null), confirmed);
}
