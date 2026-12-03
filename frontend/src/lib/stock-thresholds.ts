/** Threshold contract shared with the backend: whole base units, 0 <= minimum < safety stock. */
export const DEFAULT_MIN_STOCK = '5';
export const DEFAULT_SAFETY_STOCK = '10';

export function isValidThresholdPair(minimum: string | null | undefined, safety: string | null | undefined) {
  if (minimum == null || safety == null || minimum === '' || safety === '') return false;
  const min = Number(minimum);
  const safe = Number(safety);
  return Number.isInteger(min) && Number.isInteger(safe) && min >= 0 && min < safe;
}

/** Defaults for a new configuration: product defaults when valid, otherwise 5/10. */
export function newThresholdDefaults(minimum?: string | null, safety?: string | null) {
  return isValidThresholdPair(minimum, safety)
    ? { minStockLevel: String(Number(minimum)), safetyStock: String(Number(safety)) }
    : { minStockLevel: DEFAULT_MIN_STOCK, safetyStock: DEFAULT_SAFETY_STOCK };
}
