import { BadRequestException, HttpException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { dateValue, timestampValue } from '../common/operations';
import type { RowError, SourceFile } from './import-file';

export class DuplicateImportRow extends BadRequestException {}
export class ImportRelationConflict extends BadRequestException {}
type Issue = Omit<RowError, 'row'>;

export function catalogMatch(source: SourceFile, current: { id: string; updatedAt: Date } | null) {
  if (!current) return {};
  if (!source.duplicateMode || source.duplicateMode === 'CREATE')
    throw new DuplicateImportRow('Record already exists.');
  return { existing: { id: current.id, updatedAt: current.updatedAt }, skip: source.duplicateMode === 'SKIP' };
}

export function booleanCell(value: string | undefined, fallback: boolean) {
  if (!value) return fallback;
  if (value !== 'true' && value !== 'false')
    throw new BadRequestException('Boolean fields must be true or false.');
  return value === 'true';
}
export function importTimestamp(value: string | undefined, field: string) {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value))
    return new Date(dateValue(value, field).getTime() - 7 * 3600000);
  return timestampValue(value, field);
}
export function validationError(error: unknown): Issue {
  if (error instanceof HttpException && [400, 409].includes(error.getStatus()))
    return { error: error.message, ...(error instanceof DuplicateImportRow ? { kind: 'DUPLICATE' } : error instanceof ImportRelationConflict || error.getStatus() === 409 ? { kind: 'CONFLICT' } : {}) };
  throw error;
}
export function sourceErrors(source: SourceFile, uniqueFields: string[] = []): Map<number, Issue> {
  const errors = new Map<number, Issue>();
  for (const row of source.rows) if (row.error) errors.set(row.row, { error: row.error });
  for (const field of uniqueFields) {
    const counts = new Map<string, number>();
    for (const { values } of source.rows)
      if (values[field]) counts.set(values[field], (counts.get(values[field]) ?? 0) + 1);
    for (const row of source.rows)
      if ((counts.get(row.values[field] ?? '') ?? 0) > 1)
        errors.set(row.row, { kind: 'DUPLICATE', error: `Duplicate ${field} in this file.` });
  }
  return errors;
}
export function errorRows(errors: Map<number, Issue>): RowError[] {
  return [...errors].sort((a, b) => a[0] - b[0]).map(([row, issue]) => ({ row, ...issue }));
}
export async function checkHistoricalCutoff(tx: Prisma.TransactionClient, locationId: string, productId: string, at: Date) {
  const opening = await tx.inventoryLot.findFirst({
    where: { locationId, productId, openingBalanceAt: { lt: at } }, select: { id: true },
  });
  if (opening) throw new ImportRelationConflict('Transactions after this opening balance require reconciliation.');
}

export function checkUnitQuantity(quantity: Prisma.Decimal, unit: { allowFraction: boolean | null } | null) {
  if (unit?.allowFraction === false && !quantity.isInteger()) throw new BadRequestException('The unit requires a whole quantity.');
}

export async function sourceProduct(
  tx: Prisma.TransactionClient,
  sku: string | undefined,
  active = false,
) {
  if (!sku) throw new BadRequestException('Product SKU is required.');
  const product = await tx.product.findUnique({ where: { sku }, include: { baseUnit: true, purchaseUnit: true } });
  if (!product || product.deletedAt || (active && !product.isActive))
    throw new ImportRelationConflict(
      active ? 'Unknown or inactive product SKU.' : 'Unknown product SKU.',
    );
  return product;
}
export async function sourceLocation(
  tx: Prisma.TransactionClient,
  code: string | undefined,
  storeOnly = false,
  active = false,
) {
  if (!code) throw new BadRequestException('Location code is required.');
  const location = await tx.location.findUnique({ where: { code } });
  if (
    !location ||
    location.deletedAt ||
    (storeOnly && location.locationType !== 'STORE') ||
    (active && !location.isActive)
  )
    throw new ImportRelationConflict('Unknown or unavailable location code.');
  return location;
}
