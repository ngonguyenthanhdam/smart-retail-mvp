import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { decimalValue } from '../common/decimal';
import { dateValue, timestampValue } from '../common/operations';
import { businessDate } from '../inventory/expiry';
import { requiredText } from '../common/validation';
import type { SourceFile } from './import-file';
import type { ImportPlan, ImportWrite } from './import-plan';
import {
  errorRows,
  sourceErrors,
  sourceLocation,
  sourceProduct,
  validationError, DuplicateImportRow, ImportRelationConflict, checkUnitQuantity,
} from './import-validation';

export async function prepareInventory(
  tx: Prisma.TransactionClient,
  source: SourceFile,
): Promise<ImportPlan> {
  const errors = sourceErrors(source);
  const writes: ImportWrite[] = [];
  const lotKey = (v: Record<string, string>) =>
    JSON.stringify([v.store_code, v.product_sku, v.lot_number]);
  const cutoffs = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const row of source.rows)
    counts.set(lotKey(row.values), (counts.get(lotKey(row.values)) ?? 0) + 1);
  for (const row of source.rows) {
    if (errors.has(row.row)) continue;
    try {
      const v = row.values;
      if (counts.get(lotKey(v))! > 1)
        throw new DuplicateImportRow('Duplicate lot number for this store/product in the file.');
      const location = await sourceLocation(tx, v.store_code, true, true);
      const product = await sourceProduct(tx, v.product_sku, true);
      if (
        await tx.inventoryLot.count({ where: { locationId: location.id, productId: product.id } })
      )
        throw new ImportRelationConflict(
          'Opening inventory rejected: this store/product already has inventory lots.',
        );
      // Legacy files declared a current opening balance. Freeze its review time for revalidation.
      const openingBalanceAt = source.columns.includes('balance_at')
        ? timestampValue(v.balance_at, 'Opening balance time')
        : source.uploadedAt!;
      if (openingBalanceAt > new Date() || v.received_date! > businessDate(openingBalanceAt))
        throw new BadRequestException('Opening balance time must cover receipt and cannot be in the future.');
      const pair = JSON.stringify([location.id, product.id]);
      if (cutoffs.has(pair) && cutoffs.get(pair) !== openingBalanceAt.getTime())
        throw new BadRequestException('All lots for a store and SKU need the same opening balance time.');
      if (!cutoffs.has(pair)) {
        const [sale, receipt] = await Promise.all([
          tx.saleItem.findFirst({ where: { productId: product.id, sale: { locationId: location.id, soldAt: { gt: openingBalanceAt }, status: 'COMPLETED' } }, select: { id: true } }),
          tx.purchaseOrderItem.findFirst({ where: { productId: product.id, purchaseOrder: { locationId: location.id, receivedAt: { gt: openingBalanceAt }, status: 'RECEIVED' } }, select: { id: true } }),
        ]);
        if (sale || receipt) throw new ImportRelationConflict('Transactions after this opening balance require reconciliation.');
        cutoffs.set(pair, openingBalanceAt.getTime());
      }
      const receivedDate = dateValue(v.received_date, 'Received date');
      if (v.received_date! > businessDate()) throw new BadRequestException('Opening receipt date cannot be in the future.');
      if (v.unit_code) {
        const unit = await tx.unit.findUnique({ where: { code: v.unit_code } });
        if (!unit || unit.id !== product.baseUnitId) throw new ImportRelationConflict('Opening inventory requires the product base unit.');
      }
      const expiryDate = v.expiry_date ? dateValue(v.expiry_date, 'Expiry date') : null;
      if ((product.trackExpiry && !expiryDate) || (expiryDate && expiryDate < receivedDate))
        throw new BadRequestException(
          'Tracked stock requires expiry; expiry cannot precede receipt.',
        );
      const quantityOnHand = decimalValue(v.quantity_on_hand, 'Opening quantity', 4);
      checkUnitQuantity(quantityOnHand, product.baseUnit);
      writes.push({
        type: 'INVENTORY',
        rows: [row.row],
        data: {
          locationId: location.id,
          productId: product.id,
          lotNumber: requiredText(v.lot_number, 'Lot number', 100),
          quantityOnHand,
          unitCost: decimalValue(v.unit_cost, 'Cost per base unit', 2),
          receivedDate,
          openingBalanceAt,
          expiryDate,
          purchaseOrderItemId: null,
        },
      });
    } catch (error) {
      errors.set(row.row, validationError(error));
    }
  }
  // Once any lot is committed, the pair is no longer eligible for opening stock.
  const invalidPairs = new Set(source.rows.filter(r => errors.has(r.row)).map(r => JSON.stringify([r.values.store_code, r.values.product_sku])));
  for (const row of source.rows) {
    if (!errors.has(row.row) && invalidPairs.has(JSON.stringify([row.values.store_code, row.values.product_sku])))
      errors.set(row.row, { kind: 'CONFLICT', error: 'Opening balance rejected because another lot for this store and SKU is invalid.' });
  }
  return { writes: writes.filter(w => !errors.has(w.rows[0]!)), errors: errorRows(errors) };
}
