import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';

type Num = Prisma.Decimal | number | string;
const D = (value: Num) => new Prisma.Decimal(value);
const ZERO = D(0);

/** Contract for new store/product thresholds: whole units, 0 <= min < safety. */
export const DEFAULT_MIN_STOCK = 5;
export const DEFAULT_SAFETY_STOCK = 10;
/** Monthly rule step, in base units (not a percentage). */
export const MONTHLY_STEP = 10;

export type MonthlyRule = 'INCREASE' | 'DECREASE' | 'NO_RECEIPTS';

/**
 * Closed-month basis. R = received base quantity, S = sold base quantity.
 * R > 0 and S >= R -> S + 10; R > 0 and S < R -> max(0, S - 10). R = 0 -> no monthly basis.
 */
export function monthlyBase(received: Num, sold: Num): {
  rule: MonthlyRule;
  base: Prisma.Decimal | null;
} {
  const r = D(received);
  const s = D(sold);
  if (!r.gt(0)) return { rule: 'NO_RECEIPTS', base: null };
  if (s.gte(r)) return { rule: 'INCREASE', base: s.add(MONTHLY_STEP) };
  return { rule: 'DECREASE', base: Prisma.Decimal.max(0, s.sub(MONTHLY_STEP)) };
}

/** Threshold rule: triggered when C <= min (0 = 0 included); T = max(0, safety - C - I). */
export function thresholdNeed(
  minimum: Num,
  safety: Num,
  current: Num,
  incoming: Num,
) {
  const c = D(current);
  if (c.gt(minimum)) return ZERO;
  return Prisma.Decimal.max(0, D(safety).sub(c).sub(incoming));
}

/**
 * Combine both bases without adding them and without subtracting incoming twice:
 * monthly remaining = max(0, B - receivedInPeriod - I); final = max(monthly remaining, T).
 */
export function combinedNeed(input: {
  monthlyBase: Prisma.Decimal | null;
  receivedSincePeriodStart: Num;
  incoming: Num;
  threshold: Num;
  forecast?: Num | null;
}) {
  const monthly = input.monthlyBase
    ? Prisma.Decimal.max(0, input.monthlyBase.sub(input.receivedSincePeriodStart).sub(input.incoming))
    : ZERO;
  const candidates = [monthly, D(input.threshold), ...(input.forecast != null ? [D(input.forecast)] : [])];
  return { monthlyRemaining: monthly, final: Prisma.Decimal.max(...candidates) };
}

export function roundForUnit(value: Prisma.Decimal, allowFraction: boolean | null | undefined) {
  return allowFraction === false ? value.ceil() : value.toDecimalPlaces(4, Prisma.Decimal.ROUND_UP);
}

/** Whole, non-negative threshold value. Accepts JSON numbers or numeric strings. */
export function thresholdValue(value: unknown, field: string) {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value)
    : typeof value === 'string' ? value.trim() : '';
  if (!/^\d+(\.0+)?$/.test(text)) {
    throw new BadRequestException({
      code: 'INVALID_STOCK_THRESHOLD',
      field,
      message: `${field} must be a whole number of base units (0 or more).`,
    });
  }
  const parsed = D(text);
  if (parsed.gte(1_000_000_000)) throw new BadRequestException({ code: 'INVALID_STOCK_THRESHOLD', field, message: `${field} is outside the allowed range.` });
  return parsed;
}

export function isValidThresholdPair(minimum: Num | null | undefined, safety: Num | null | undefined) {
  if (minimum == null || safety == null) return false;
  const min = D(minimum);
  const safe = D(safety);
  return min.isInteger() && safe.isInteger() && min.gte(0) && min.lt(safe);
}

/** Validate the effective pair after merging a PATCH with the stored row. */
export function assertThresholdPair(minimum: Num | null | undefined, safety: Num | null | undefined, label = 'Stock threshold') {
  if (!isValidThresholdPair(minimum, safety)) {
    throw new BadRequestException({
      code: 'INVALID_STOCK_THRESHOLD',
      message: `${label}: minimum and safety stock must be whole numbers with 0 <= minimum < safety stock.`,
    });
  }
}

/** New configurations: product defaults if they satisfy the contract, else 5/10. Legacy rows are never rewritten here. */
export function effectiveDefaults(minimum: Num | null | undefined, safety: Num | null | undefined) {
  return isValidThresholdPair(minimum, safety)
    ? { minStockLevel: D(minimum!), safetyStock: D(safety!) }
    : { minStockLevel: D(DEFAULT_MIN_STOCK), safetyStock: D(DEFAULT_SAFETY_STOCK) };
}

const VN_OFFSET_MS = 7 * 3600000;

/** Calendar month in Asia/Ho_Chi_Minh (no DST): [start, end) instants and the YYYY-MM-01 key. */
export function vnMonth(year: number, monthIndex: number) {
  const start = new Date(Date.UTC(year, monthIndex, 1) - VN_OFFSET_MS);
  const end = new Date(Date.UTC(year, monthIndex + 1, 1) - VN_OFFSET_MS);
  const key = new Date(Date.UTC(year, monthIndex, 1)).toISOString().slice(0, 10);
  return { key, start, end };
}

/** The current VN month and the latest closed VN month relative to `now`. */
export function vnPeriods(now = new Date()) {
  const local = new Date(now.getTime() + VN_OFFSET_MS);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  return { current: vnMonth(y, m), closed: vnMonth(y, m - 1) };
}
