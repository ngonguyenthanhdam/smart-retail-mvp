import { apiRequest } from '@/lib/api';
import { compareDecimal } from '@/lib/shop-math';

export type ShopStore = { id: string; name: string; address: string | null; district: string | null; city: string | null };
export type ShopProduct = {
  productId: string; name: string; category: string | null; imageKey: string | null; imagePath: string | null;
  unit: { name: string | null; code: string | null; allowFraction: boolean };
  /** Effective price at the selected store (promotion applied); this is what checkout charges. */
  price: string; available: boolean; maxQuantity: string;
  categoryId?: string | null;
  promotion?: { regularPrice: string; percentOff: number; endsAt: string | null } | null;
  bestSellerRank?: number | null;
};
export type ShopView = 'all' | 'best' | 'sale';
export type ShopPage = { store: { id: string; name: string }; items: ShopProduct[]; total: number; page: number; pageSize: number };
export type ShopCategory = { id: string; name: string; count: number; children: { id: string; name: string; count: number }[] };
/** `price` is the unit price the customer saw when the line was added or last confirmed. */
export type CartLine = { productId: string; quantity: string; price?: string };

export type OrderSummary = {
  id: string; orderNumber: string; store: { id: string; name: string }; status: string; fulfillmentMethod: 'PICKUP' | 'DELIVERY';
  fulfillmentStatus: string; paymentMethod: 'CASH' | 'ZALOPAY'; paymentStatus: string; totalAmount: string; lineCount: number;
  createdAt: string; cancelRequested: boolean; customerName?: string;
};
export type OrderDetail = {
  id: string; orderNumber: string; version: number;
  store: { id: string; name: string; code: string; address: string | null; district: string | null; city: string | null };
  status: string; fulfillmentMethod: 'PICKUP' | 'DELIVERY'; fulfillmentStatus: string; paymentMethod: 'CASH' | 'ZALOPAY'; paymentStatus: string;
  subtotal: string; totalAmount: string; contact: { name: string | null; phone: string | null; address: string | null } | null; note: string | null;
  items: { productId: string; productName: string; unitName: string | null; quantity: string; unitPrice: string; lineTotal: string; promotionFlag?: boolean }[];
  createdAt: string; holdExpiresAt: string | null; cancelRequestedAt: string | null; cancelRequestReason: string | null;
  cancelledAt: string | null; cancelReason: string | null; handedOverAt: string | null;
  payment: null | { id: string; status: string; amount: number; qr: string | null; expiresAt: string; cancelRequested: boolean;
    paidAt: string | null; reference: string | null; transaction: string | null; createdAt: string };
  /** ZaloPay Sandbox refund of a cancelled online order (lastError is shown to store staff only). */
  refund?: null | { status: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED'; amount: number; attempts: number;
    lastError: string | null; createdAt: string; completedAt: string | null };
  receipt: null | { invoiceNumber: string; displayCode?: string; soldAt: string; totalAmount: string; saleId?: string };
  timeline: { action: string; at: string; from: string | null; to: string | null; actor?: { name: string; role: string } | null; detail?: Record<string, unknown> | null }[];
  actions: string[];
  customer?: { fullName: string; email: string }; cancelledBy?: string | null; cashCollectedBy?: string | null;
  cashCollectedAt?: string | null; handedOverBy?: string | null;
};
export type Paged<T> = { items: T[]; total: number; page: number; pageSize: number };

const json = (body: unknown, method = 'POST'): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
export const shopApi = {
  stores: () => apiRequest<ShopStore[]>('/shop/stores'),
  products: (storeId: string, search = '', page = 1, filters: { categoryId?: string; view?: ShopView } = {}) =>
    apiRequest<ShopPage>(`/shop/products?${new URLSearchParams({ storeId, page: String(page), pageSize: '48', ...(search ? { search } : {}),
      ...(filters.categoryId ? { categoryId: filters.categoryId } : {}), ...(filters.view && filters.view !== 'all' ? { view: filters.view } : {}) })}`),
  categories: (storeId: string) => apiRequest<{ items: ShopCategory[] }>(`/shop/categories?${new URLSearchParams({ storeId })}`),
  place: (body: unknown) => apiRequest<OrderDetail>('/orders', json(body), 20_000),
  orders: (query: Record<string, string> = {}) => apiRequest<Paged<OrderSummary>>(`/orders?${new URLSearchParams(query)}`),
  order: (id: string) => apiRequest<OrderDetail>(`/orders/${id}`, undefined, 15_000),
  cancel: (id: string, body: { reason?: string; expectedVersion?: number }) => apiRequest<OrderDetail>(`/orders/${id}/cancel`, json(body)),
  pay: (id: string, requestId: string) => apiRequest<OrderDetail>(`/orders/${id}/payments`, json({ requestId }), 20_000),
  cancelPayment: (id: string, paymentId: string) => apiRequest<OrderDetail>(`/orders/${id}/payments/${paymentId}/cancel`, json({})),
  act: (id: string, body: { action: string; expectedVersion: number; reason?: string; cashReceived?: string }) =>
    apiRequest<OrderDetail>(`/orders/${id}/status`, json(body, 'PATCH'), 20_000),
};

export { compareDecimal, lineTotal, sumMoney, validQuantity } from '@/lib/shop-math';

// ---- cart: client state per account (or guest) and store; the server re-prices at checkout.
// Browser storage may be missing or throw; an in-memory copy keeps the cart for this tab then.
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
export const cartKey = (owner: string, storeId: string) => `rs-cart:${owner}:${storeId}`;
const storeKey = 'rs-shop-store';
function getItem(key: string) {
  try { return window.localStorage.getItem(key) ?? memory.get(key) ?? null; } catch { return memory.get(key) ?? null; }
}
function setItem(key: string, value: string | null) {
  if (value === null) memory.delete(key); else memory.set(key, value);
  try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* memory only */ }
  listeners.forEach((listener) => listener());
}
export function subscribeShop(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => { listeners.delete(listener); window.removeEventListener('storage', listener); };
}
export function readCartRaw(owner: string, storeId: string) { return getItem(cartKey(owner, storeId)) ?? '[]'; }
export function parseCart(raw: string): CartLine[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? value.filter((l): l is CartLine => typeof l?.productId === 'string' && typeof l?.quantity === 'string'
        && (l.price === undefined || typeof l.price === 'string'))
      : [];
  } catch { return []; }
}
export function readCart(owner: string, storeId: string) { return parseCart(readCartRaw(owner, storeId)); }
export function writeCart(owner: string, storeId: string, lines: CartLine[]) {
  setItem(cartKey(owner, storeId), lines.length ? JSON.stringify(lines) : null);
}
export function readStore() { return getItem(storeKey); }
export function writeStore(id: string) { setItem(storeKey, id); }
export function newRequestId() { return crypto.randomUUID(); }

// ---- storefront UI state shared by the header and the shop page (this tab only, never persisted).
let searchQuery = '';
export function readQuery() { return searchQuery; }
export function writeQuery(value: string) {
  if (value === searchQuery) return;
  searchQuery = value;
  listeners.forEach((listener) => listener());
}

/** The store list is requested once per page load and shared by the header and the shop page. */
let storesRequest: Promise<ShopStore[]> | null = null;
export function loadStores() {
  storesRequest ??= shopApi.stores().catch((error: unknown) => { storesRequest = null; throw error; });
  return storesRequest;
}

/** In-stock products first; the order within each group (for example best-seller rank) is kept. */
export function availableFirst<T extends { available: boolean }>(items: T[]) {
  return [...items.filter((p) => p.available), ...items.filter((p) => !p.available)];
}

/** Cart lines whose price changed since the customer added or confirmed them (needs re-confirmation). */
export function changedPrices(lines: CartLine[], current: Map<string, { price: string }>) {
  return lines.flatMap((line) => {
    const product = current.get(line.productId);
    return product && line.price !== undefined && compareDecimal(line.price, product.price) !== 0
      ? [{ productId: line.productId, before: line.price, after: product.price }] : [];
  });
}
/** Records the current prices as seen/confirmed by the customer. */
export function confirmPrices(lines: CartLine[], current: Map<string, { price: string }>): CartLine[] {
  return lines.map((line) => {
    const product = current.get(line.productId);
    return product ? { ...line, price: product.price } : line;
  });
}

export function orderLabels(order: Pick<OrderDetail, 'status' | 'fulfillmentMethod' | 'fulfillmentStatus' | 'paymentMethod' | 'paymentStatus'>) {
  const fulfillment = order.fulfillmentStatus === 'HANDED_OVER' ? `HANDED_OVER_${order.fulfillmentMethod}` : order.fulfillmentStatus;
  const payment = order.paymentMethod === 'CASH'
    ? `${order.paymentStatus}_CASH`
    : order.paymentStatus === 'PAID' && order.status === 'COMPLETED' ? 'PAID_DONE' : order.paymentStatus;
  return { fulfillment, payment };
}
