import { BadRequestException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { decimalValue } from '../common/decimal';
import { itemArray } from '../common/operations';
import { bodyObject, choiceValue, optionalText, requiredText, uuidValue } from '../common/validation';

export const FULFILLMENT_METHODS = ['PICKUP', 'DELIVERY'] as const;
export const ORDER_PAYMENT_METHODS = ['CASH', 'ZALOPAY'] as const;
export const STAFF_ACTIONS = ['CONFIRM', 'READY', 'DISPATCH', 'DELIVERY_FAILED', 'HANDOVER', 'CANCEL', 'CONFIRM_CANCEL', 'RETRY_REFUND', 'NOTE'] as const;
export type StaffAction = (typeof STAFF_ACTIONS)[number];

/** Unpaid cash orders wait a day for the store to confirm; an unpaid wallet order waits 20 minutes. */
export const CASH_CONFIRM_WINDOW_MS = 24 * 3600_000;
export const WALLET_PAY_WINDOW_MS = 20 * 60_000;
export const MAX_ORDER_LINES = 50;
export const MAX_LINE_QUANTITY = new Prisma.Decimal(1000);

/** Vietnamese phone numbers: 0xxxxxxxxx (10 digits) or +84/84 prefix; stored as 0xxxxxxxxx. */
export function phoneValue(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException({ code: 'INVALID_PHONE', message: 'Enter a valid phone number.' });
  const compact = value.trim().replace(/[\s.()-]/g, '');
  const local = compact.replace(/^(?:\+?84)(?=\d{9}$)/, '0');
  if (!/^0[35789]\d{8}$/.test(local)) throw new BadRequestException({ code: 'INVALID_PHONE', message: 'Enter a valid phone number.' });
  return local;
}

export function parseOrder(input: unknown) {
  const body = bodyObject(input, ['requestId', 'storeId', 'fulfillmentMethod', 'paymentMethod', 'items',
    'contactName', 'contactPhone', 'deliveryAddress', 'note', 'expectedTotal']);
  const requestId = uuidValue(body.requestId);
  const storeId = uuidValue(body.storeId);
  const fulfillmentMethod = choiceValue(body.fulfillmentMethod, FULFILLMENT_METHODS, 'Fulfillment method');
  const paymentMethod = choiceValue(body.paymentMethod, ORDER_PAYMENT_METHODS, 'Payment method');
  const raw = itemArray(body.items);
  if (raw.length > MAX_ORDER_LINES)
    throw new BadRequestException({ code: 'TOO_MANY_LINES', message: `An order holds at most ${MAX_ORDER_LINES} products.` });
  const requestedItems = raw.map((value) => {
    const item = bodyObject(value, ['productId', 'quantity']);
    const quantity = decimalValue(item.quantity, 'Quantity', 4, true);
    if (quantity.greaterThan(MAX_LINE_QUANTITY))
      throw new BadRequestException({ code: 'QUANTITY_TOO_LARGE', message: 'Quantity is too large for one order.' });
    return { productId: uuidValue(item.productId), quantity };
  }).sort((a, b) => a.productId.localeCompare(b.productId));
  if (new Set(requestedItems.map((i) => i.productId)).size !== requestedItems.length)
    throw new BadRequestException('Combine quantities into one line per product.');
  const delivery = fulfillmentMethod === 'DELIVERY';
  const contactName = delivery ? requiredText(body.contactName, 'Recipient name', 150).replace(/\s+/g, ' ') : null;
  if (contactName !== null && contactName.length < 2)
    throw new BadRequestException({ code: 'INVALID_NAME', message: 'Enter the recipient name.' });
  const contactPhone = delivery ? phoneValue(body.contactPhone) : null;
  const deliveryAddress = delivery ? requiredText(body.deliveryAddress, 'Delivery address', 300).replace(/\s+/g, ' ') : null;
  if (deliveryAddress !== null && deliveryAddress.length < 10)
    throw new BadRequestException({ code: 'INVALID_ADDRESS', message: 'Enter a complete delivery address.' });
  const note = optionalText(body.note ?? null, 'Note', 300);
  const expectedTotal = body.expectedTotal === undefined ? undefined : decimalValue(body.expectedTotal, 'Expected total', 2);
  const requestHash = createHash('sha256').update(JSON.stringify({
    storeId, fulfillmentMethod, paymentMethod, contactName, contactPhone, deliveryAddress, note,
    expectedTotal: expectedTotal?.toString(),
    items: requestedItems.map((i) => [i.productId, i.quantity.toString()]),
  })).digest('hex');
  return {
    requestId, storeId, fulfillmentMethod, paymentMethod, contactName, contactPhone, deliveryAddress, note,
    requestHash, checkout: { requestedItems, expectedTotal, discountAmount: new Prisma.Decimal(0) },
  };
}

export function parseStaffAction(input: unknown) {
  const body = bodyObject(input, ['action', 'expectedVersion', 'reason', 'cashReceived']);
  const action = choiceValue(body.action, STAFF_ACTIONS, 'Action');
  if (!Number.isSafeInteger(body.expectedVersion) || (body.expectedVersion as number) < 0)
    throw new BadRequestException({ code: 'VERSION_REQUIRED', message: 'Provide the order version you reviewed.' });
  const reason = action === 'CANCEL' || action === 'NOTE' || action === 'DELIVERY_FAILED'
    ? requiredText(body.reason, 'Reason', 300) : optionalText(body.reason ?? null, 'Reason', 300);
  if (reason !== null && reason.length < 3)
    throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Describe the reason.' });
  const cashReceived = body.cashReceived === undefined ? undefined : decimalValue(body.cashReceived, 'Cash received', 2);
  return { action, expectedVersion: body.expectedVersion as number, reason, cashReceived };
}

export function parseCustomerCancel(input: unknown) {
  const body = bodyObject(input ?? {}, ['reason', 'expectedVersion']);
  const reason = optionalText(body.reason ?? null, 'Reason', 300);
  if (body.expectedVersion !== undefined && (!Number.isSafeInteger(body.expectedVersion) || (body.expectedVersion as number) < 0))
    throw new BadRequestException({ code: 'VERSION_REQUIRED', message: 'Invalid order version.' });
  return { reason, expectedVersion: body.expectedVersion as number | undefined };
}

export function orderNumber(now = new Date()) {
  const day = new Date(now.getTime() + 7 * 3600_000).toISOString().slice(2, 10).replaceAll('-', '');
  return `DH${day}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

/** Only the last four characters of a provider reference are ever shown. */
export function maskReference(value: string | null | undefined) {
  return value ? `••••${value.slice(-4)}` : null;
}
