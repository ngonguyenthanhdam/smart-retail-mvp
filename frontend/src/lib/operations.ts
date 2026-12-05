export type OperationProduct = {
  id: string;
  sku: string;
  name: string;
  trackExpiry: boolean | null;
  baseUnit: { code: string; name: string } | null;
  purchaseUnit: { code: string; name: string } | null;
};
export type Purchase = {
  id: string;
  displayCode: string;
  orderNumber: string;
  locationId: string;
  status: 'DRAFT' | 'RECEIVED' | 'CANCELLED';
  orderedAt: string;
  receivedAt: string | null;
  totalCost: string | null;
  note: string | null;
  location: { id: string; code: string; name: string } | null;
  creator: { fullName: string } | null;
};
export type PurchaseLineState = {
  itemId: string;
  productId: string | null;
  lotId: string | null;
  receivedBaseQuantity: string;
  onHand: string;
  held: string;
  sold: string;
  maxDecrease: string;
  canReverse: boolean;
  canChangeCost: boolean;
  blockers: string[];
};
export type PurchaseAdjustment = {
  id: string;
  kind: 'ADJUST' | 'CANCEL';
  reason: string;
  createdAt: string;
  revisionBefore: number;
  revisionAfter: number;
  delta: { action: string; itemId: string; productId: string | null; baseDelta: string; unitCostBefore?: string; unitCostAfter?: string }[];
  actor: { fullName: string } | null;
};
export type PurchaseDetail = Purchase & {
  replenishmentRecommendationId: string | null;
  importJobId: string | null;
  revision?: number;
  cancelledAt?: string | null;
  /** Received purchases only: what each line's own lot still allows. */
  adjustability?: PurchaseLineState[] | null;
  adjustments?: PurchaseAdjustment[];
  items: {
    id: string;
    productId: string;
    purchaseQuantity: string;
    baseQuantity: string;
    unitCost: string;
    costPending?: boolean;
    lotNumber: string | null;
    expiryDate: string | null;
    lineTotal: string;
    reversedAt?: string | null;
    product: OperationProduct | null;
  }[];
};
export type Sale = {
  isSandbox?: boolean;
  paymentMethod?: 'CASH' | 'MOMO' | 'ZALOPAY' | null;
  payment?: { transId: string | null } | null;
  id: string;
  displayCode: string;
  invoiceNumber: string;
  locationId: string;
  status: 'COMPLETED' | 'VOIDED';
  soldAt: string;
  subtotal: string;
  discountAmount: string;
  totalAmount: string;
  location: { id: string; code: string; name: string } | null;
  creator: { fullName: string } | null;
};
export type SaleDetail = Sale & {
  importJobId: string | null;
  items: {
    id: string;
    productId: string;
    quantity: string;
    unitPrice: string;
    /** The unit price came from a store promotion. */
    promotionFlag?: boolean | null;
    discountAmount: string;
    lineTotal: string;
    costOfGoodsSold?: string;
    product: OperationProduct | null;
  }[];
};
export type Expense = {
  archivedAt: string | null;
  voidedAt: string | null;
  id: string;
  locationId: string | null;
  expenseType: 'RENT' | 'SALARY' | 'ELECTRICITY' | 'WATER' | 'TRANSPORT' | 'MARKETING' | 'OTHER';
  amount: string;
  expenseDate: string;
  description: string | null;
  location: { id: string; code: string; name: string } | null;
  creator: { fullName: string } | null;
};
export function displayDate(value: string | null, locale: 'vi' | 'en' = 'vi') {
  return value
    ? new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'vi-VN', {
        dateStyle: 'medium',
        timeZone: 'Asia/Ho_Chi_Minh',
      }).format(new Date(value))
    : '—';
}
export function localDate(value = new Date().toISOString()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value));
}
