import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { activeLocation, itemArray, money, writeActor } from '../common/operations';
import { bodyObject, uuidValue } from '../common/validation';
import { decimalValue } from '../common/decimal';
import { effectivePrices } from '../promotions/effective-price';

export type SaleQuote = {
  lines: {
    productId: string;
    quantity: string;
    unitPrice: string;
    lineTotal: string;
    /** Regular store price when a promotion lowered unitPrice (display only, never charged). */
    regularPrice?: string;
    /** unitPrice came from a store promotion in effect when the price was locked. */
    promotionFlag?: boolean;
    product: { id: string; name: string; trackExpiry: boolean | null };
  }[];
  subtotal: string;
  discountAmount: string;
  total: string;
};

export function parseCheckout(input: unknown) {
  const body = bodyObject(input, [
    'locationId',
    'discountAmount',
    'items',
    'clientRequestId',
    'expectedTotal',
  ]);
  const requested = body.locationId === undefined ? undefined : uuidValue(body.locationId);
  const clientRequestId =
    body.clientRequestId === undefined ? undefined : uuidValue(body.clientRequestId);
  const expectedTotal =
    body.expectedTotal === undefined
      ? undefined
      : decimalValue(body.expectedTotal, 'Expected total', 2);
  const discountAmount = decimalValue(body.discountAmount ?? 0, 'Invoice discount', 2);
  const requestedItems = itemArray(body.items)
    .map((value) => {
      const item = bodyObject(value, ['productId', 'quantity']);
      return {
        productId: uuidValue(item.productId),
        quantity: decimalValue(item.quantity, 'Quantity', 4, true),
      };
    })
    .sort((a, b) => a.productId.localeCompare(b.productId));
  if (new Set(requestedItems.map((i) => i.productId)).size !== requestedItems.length)
    throw new BadRequestException('Combine quantities into one line per product.');
  return { requested, clientRequestId, expectedTotal, discountAmount, requestedItems };
}

type Checkout = ReturnType<typeof parseCheckout>;
export async function checkoutContext(
  tx: Prisma.TransactionClient,
  user: AuthenticatedUser,
  checkout: Checkout,
) {
  const { requested, expectedTotal, discountAmount, requestedItems } = checkout;
  const actor = await writeActor(tx, user, true);
  if (actor.role !== 'STAFF') throw new ForbiddenException('Only staff can create POS sales.');
  const locationId = await activeLocation(tx, actor, requested, true);
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify({
        actor: user.id,
        locationId,
        discount: discountAmount.toString(),
        expectedTotal: expectedTotal?.toString(),
        items: requestedItems.map((item) => [item.productId, item.quantity.toString()]),
      }),
    )
    .digest('hex');
  return { actor, locationId, requestHash };
}

// Retired-provider holds still reduce sellable stock, but must not lock the entire register.
export async function assertRegisterAvailable(tx: Prisma.TransactionClient, userId: string) {
  const open = await tx.payment.findFirst({
    where: {
      userId,
      provider: { not: 'MOMO' },
      status: { in: ['CREATING', 'VERIFYING', 'PENDING', 'REVIEW_REQUIRED'] },
    },
    select: { id: true },
  });
  if (open) throw new ConflictException({
    code: 'OPEN_PAYMENT', message: 'This register already has an open payment.',
  });
}

export async function priceCheckout(
  tx: Prisma.TransactionClient,
  locationId: string,
  role: AuthenticatedUser['role'],
  { requestedItems, expectedTotal, discountAmount }: Pick<Checkout, 'requestedItems' | 'expectedTotal' | 'discountAmount'>,
): Promise<SaleQuote> {
  const lines = [];
  // One effective-price rule (regular price or a lower promotion in effect at this store).
  const prices = await effectivePrices(tx, locationId, requestedItems.map((i) => i.productId));
  for (const item of requestedItems) {
    const setting = await tx.storeProduct.findFirst({
      where: {
        locationId,
        productId: item.productId,
        isActive: true,
        product: { isActive: true, deletedAt: null },
      },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            trackExpiry: true,
            baseUnit: { select: { allowFraction: true } },
          },
        },
      },
    });
    if (!setting?.product || !setting.sellingPrice.greaterThan(0))
      throw new BadRequestException({
        code: 'PRODUCT_NOT_AVAILABLE_AT_STORE',
        message: 'Each product must be active and enabled at this store.',
      });
    if (setting.product.baseUnit?.allowFraction === false && !item.quantity.isInteger()) {
      throw new BadRequestException({
        code: 'WHOLE_QUANTITY_REQUIRED',
        message: 'This product must be sold in whole units.',
      });
    }
    const price = prices.get(item.productId);
    const unitPrice = price && price.effective.lessThan(setting.sellingPrice) ? price.effective : setting.sellingPrice;
    const promoted = unitPrice.lessThan(setting.sellingPrice);
    lines.push({
      productId: item.productId,
      quantity: item.quantity.toString(),
      product: {
        id: item.productId,
        name: setting.product.name,
        trackExpiry: setting.product.trackExpiry,
      },
      unitPrice: unitPrice.toString(),
      lineTotal: money(unitPrice.mul(item.quantity), 'Line total').toString(),
      ...(promoted ? { regularPrice: setting.sellingPrice.toString(), promotionFlag: true } : {}),
    });
  }
  const subtotal = money(
    lines.reduce((sum, i) => sum.add(i.lineTotal), new Prisma.Decimal(0)),
    'Subtotal',
  );
  if (discountAmount.greaterThan(subtotal))
    throw new BadRequestException({
      code: 'INVALID_DISCOUNT',
      message: 'Invoice discount must not exceed subtotal.',
    });
  if (role === 'STAFF' && !discountAmount.isZero()) {
    throw new ForbiddenException({
      code: 'DISCOUNT_REQUIRES_MANAGER',
      message: 'Only a manager can authorize a manual invoice discount.',
    });
  }
  if (expectedTotal !== undefined && !expectedTotal.equals(subtotal.sub(discountAmount))) {
    throw new ConflictException({
      code: 'PRICE_CHANGED',
      message: 'Selling prices changed. Refresh the cart and confirm the new total.',
    });
  }
  return {
    lines,
    subtotal: subtotal.toString(),
    discountAmount: discountAmount.toString(),
    total: subtotal.sub(discountAmount).toString(),
  };
}
