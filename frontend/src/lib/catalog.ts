import { apiRequest, ApiRequestError } from '@/lib/api';
import { vi } from '@/i18n/vi';

export const catalogError = (error: unknown) =>
  error instanceof ApiRequestError && error.message ? error.message : vi.admin.requestFailed;

export type Page<T> = { items: T[]; total: number; page: number; pageSize: number };
export type Unit = {
  canDelete?: boolean;
  deletion?: { mode: 'HARD' | 'SOFT' | 'BLOCKED'; reasons: string[]; confirm?: 'STOCK_ON_HAND' };
  id: string;
  code: string;
  name: string;
  symbol: string | null;
  allowFraction?: boolean;
};
export type Product = {
  canDelete?: boolean;
  deletion?: { mode: 'HARD' | 'SOFT' | 'BLOCKED'; reasons: string[]; confirm?: 'STOCK_ON_HAND' };
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  imageKey?: string | null;
  imagePath?: string | null;
  defaultSellingPrice?: string | null;
  defaultMinStockLevel?: string;
  defaultSafetyStock?: string;
  isGlobalAllStores?: boolean;
  storeProducts?: { locationId: string; isActive: boolean | null }[];
  categoryId?: string | null;
  baseUnitId: string | null;
  purchaseUnitId: string | null;
  purchaseToBaseRatio: string | null;
  defaultCost?: string | null;
  suggestedUnitCost?: string | null;
  trackExpiry: boolean | null;
  shelfLifeDays: number | null;
  isActive: boolean | null;
  baseUnit: Unit | null;
  purchaseUnit: Unit | null;
};
export type Category = { id: string; code: string; name: string; parentId: string | null };
export type StoreProduct = {
  id: string;
  locationId: string;
  productId: string;
  sellingPrice: string;
  /** Price charged now at this store: the regular price or a lower store promotion in effect. */
  effectivePrice?: string;
  promotion?: { promoPrice: string; endsAt: string | null } | null;
  safetyStock: string | null;
  minStockLevel: string | null;
  isActive: boolean | null;
  location: { id: string; code: string; name: string };
  product: Product;
  /** ADMIN only: a pure configuration can be removed; otherwise discontinue it. */
  deletion?: { mode: 'HARD' | 'SOFT' | 'BLOCKED'; reasons: string[] };
};
export type ExpiryStatus = 'NORMAL' | 'EXPIRING_SOON' | 'EXPIRED' | 'NOT_TRACKED' | 'NO_EXPIRY';
export type InventoryRow = {
  imagePath?: string | null;
  isActive?: boolean;
  locationId: string;
  locationCode: string;
  locationName: string;
  locationType: string;
  productId: string;
  sku: string;
  productName: string;
  imageKey?: string | null;
  baseUnitCode: string | null;
  currentQuantity: string;
  sellableQuantity: string;
  sellingPrice: string | null;
  safetyStock: string | null;
  minStockLevel: string | null;
  lowStock: boolean;
  /** Physical stock that cannot be sold (legacy quarantine or past an old expiry date). */
  blockedQuantity: string;
};
export type InventoryPage = Page<InventoryRow> & {
  businessDate: string;
};
export type LotStatus = 'SELLABLE' | 'QUARANTINED' | 'LEGACY_EXPIRED' | 'EMPTY';
export type LotPage = {
  location: { name: string };
  product: { name: string; sku: string; trackExpiry: boolean | null };
  ordering: 'LEGACY_FEFO' | 'FIFO';
  items: {
    id: string;
    lotNumber: string | null;
    quantityOnHand: string;
    unitCost?: string;
    receivedDate: string;
    /** Historical reference only. */
    expiryDate: string | null;
    quarantinedAt?: string | null;
    quarantineReason?: string | null;
    status: LotStatus;
  }[];
};
export function saveRecord<T>(path: string, values: object, id?: string) {
  return apiRequest<T>(`${path}${id ? `/${id}` : ''}`, {
    method: id ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(values),
  });
}
export type RemainingStock = { locationId: string; locationName: string; quantity: string };
export function remainingStock(error: unknown): RemainingStock[] | null {
  if (error instanceof ApiRequestError && error.code === 'STOCK_REMAINS_CONFIRMATION_REQUIRED') {
    const data = error.details as { stock?: RemainingStock[] } | undefined;
    return data?.stock ?? [];
  }
  return null;
}
export async function allOptions<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  let page = 1;
  for (;;) {
    const data = await apiRequest<Page<T>>(
      `${path}${path.includes('?') ? '&' : '?'}page=${page}&pageSize=100`,
      { signal },
    );
    items.push(...data.items);
    if (page * data.pageSize >= data.total) return items;
    page++;
  }
}
