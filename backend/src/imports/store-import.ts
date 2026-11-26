import type { Prisma } from '../../generated/prisma/client';
import { decimalValue } from '../common/decimal';
import { storePriceRisk } from '../common/price-risk';
import { parseLocation } from '../locations/location.dto';
import { confirmRemainingStock } from '../store-products/assignment';
import type { SourceFile } from './import-file';
import type { ImportPlan, ImportWrite } from './import-plan';
import { booleanCell, catalogMatch, errorRows, sourceErrors, sourceLocation, sourceProduct, validationError, DuplicateImportRow, ImportRelationConflict } from './import-validation';

export async function prepareStores(tx: Prisma.TransactionClient, source: SourceFile, type: 'STORE' | 'STORE_PRODUCT'): Promise<ImportPlan> {
  const errors = sourceErrors(source);
  const writes: ImportWrite[] = [];
  const keys = source.rows.map(({ values: v }) => JSON.stringify([v.store_code, type === 'STORE_PRODUCT' ? v.product_sku : null]));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  for (const [index, row] of source.rows.entries()) {
    if (errors.has(row.row)) continue;
    try {
      if (duplicates.has(keys[index]!)) throw new DuplicateImportRow('Duplicate store identifier in this file.');
      const v = row.values;
      if (type === 'STORE') {
        const data = parseLocation({ code: v.store_code, name: v.name,
          ...Object.fromEntries(['address', 'district', 'city'].filter(k => v[k]).map(k => [k, v[k]])) });
        const current = await tx.location.findUnique({ where: { code: data.code } });
        if (current && (current.locationType !== 'STORE' || current.deletedAt || !current.isActive))
          throw new ImportRelationConflict('Store code is reserved by a warehouse or unavailable store.');
        writes.push({ type, rows: [row.row], data, ...catalogMatch(source, current) });
      } else {
        const store = await sourceLocation(tx, v.store_code, true, true);
        const product = await sourceProduct(tx, v.product_sku, true);
        const pair = { locationId: store.id, productId: product.id };
        const current = await tx.storeProduct.findUnique({ where: { locationId_productId: pair } });
        const match = catalogMatch(source, current);
        const sellingPrice = decimalValue(v.selling_price, 'Selling price', 2, true);
        const isActive = booleanCell(v.is_active, current ? !!current.isActive : true);
        if (!match.skip) {
          if (!isActive && product.isGlobalAllStores) throw new ImportRelationConflict('Global products must remain active at each store.');
          if (!isActive && current?.isActive) await confirmRemainingStock(tx, product.id, [store.id], false);
          await storePriceRisk(tx, product.id, store.id, sellingPrice, false);
        }
        writes.push({ type, rows: [row.row], ...match, data: { ...pair, sellingPrice, isActive,
          ...(v.min_stock_level ? { minStockLevel: decimalValue(v.min_stock_level, 'Minimum stock', 4) } : !current ? { minStockLevel: product.defaultMinStockLevel } : {}),
          ...(v.safety_stock ? { safetyStock: decimalValue(v.safety_stock, 'Safety stock', 4) } : !current ? { safetyStock: product.defaultSafetyStock } : {}),
        } });
      }
    } catch (error) { errors.set(row.row, validationError(error)); }
  }
  return { writes, errors: errorRows(errors) };
}
