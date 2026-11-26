import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { checkPriceRisk } from '../common/price-risk';
import { parseProduct } from '../products/product.dto';
import type { SourceFile } from './import-file';
import type { ImportPlan, ImportWrite } from './import-plan';
import { catalogMatch, booleanCell, errorRows, sourceErrors, validationError, DuplicateImportRow, ImportRelationConflict } from './import-validation';

export async function prepareProducts(
  tx: Prisma.TransactionClient,
  source: SourceFile,
): Promise<ImportPlan> {
  const errors = sourceErrors(source, ['sku', 'barcode']);
  const writes: ImportWrite[] = [];
  for (const row of source.rows) {
    if (errors.has(row.row)) continue;
    try {
      const v = row.values;
      const category =
        v.category_code ? await tx.category.findUnique({ where: { code: v.category_code } }) : null;
      const base =
        v.base_unit_code && (await tx.unit.findUnique({ where: { code: v.base_unit_code } }));
      const purchase =
        v.purchase_unit_code &&
        (await tx.unit.findUnique({ where: { code: v.purchase_unit_code } }));
      if (!base || !purchase) throw new ImportRelationConflict('Unknown unit code.');
      if (v.category_code && !category) throw new ImportRelationConflict('Unknown category_code.');
      const current = await tx.product.findUnique({ where: { sku: v.sku ?? '' } });
      if (current?.deletedAt) throw new ImportRelationConflict('SKU belongs to an archived product.');
      const match = catalogMatch(source, current);
      if (v.barcode && await tx.product.findFirst({ where: { barcode: v.barcode, ...(current ? { id: { not: current.id } } : {}) } }))
        throw new DuplicateImportRow('Barcode already exists.');
      if (!current && base.id !== purchase.id && !v.purchase_to_base_ratio)
        throw new BadRequestException('Different units require purchase_to_base_ratio.');
      const isActive = booleanCell(v.is_active, current ? !!current.isActive : true);
      if (isActive && category && !category.isActive)
        throw new ImportRelationConflict('The supplied category_code is inactive.');
      if (v.shelf_life_days && !/^\d+$/.test(v.shelf_life_days))
        throw new BadRequestException('Shelf life must be a nonnegative whole number.');
      const data = parseProduct(
        {
          sku: v.sku,
          name: v.name,
          ...(v.barcode ? { barcode: v.barcode } : {}),
          ...(category ? { categoryId: category.id } : {}),
          baseUnitId: base.id,
          purchaseUnitId: purchase.id,
          ...(v.purchase_to_base_ratio || !current ? { purchaseToBaseRatio: v.purchase_to_base_ratio || '1' } : {}),
          ...(v.default_cost ? { defaultCost: v.default_cost } : {}),
          ...(v.default_selling_price ? { defaultSellingPrice: v.default_selling_price } : {}),
          ...(v.default_min_stock_level ? { defaultMinStockLevel: v.default_min_stock_level } : {}),
          ...(v.default_safety_stock ? { defaultSafetyStock: v.default_safety_stock } : {}),
          ...(v.track_expiry ? { trackExpiry: booleanCell(v.track_expiry, false) } : {}),
          ...(v.shelf_life_days ? { shelfLifeDays: Number(v.shelf_life_days) } : {}),
          ...(v.is_active ? { isActive } : {}),
        },
        false,
      );
      if (current && (current.baseUnitId !== base.id || current.purchaseUnitId !== purchase.id ||
          (data.purchaseToBaseRatio && !current.purchaseToBaseRatio?.eq(data.purchaseToBaseRatio)) ||
          (data.isActive !== undefined && data.isActive !== current.isActive) ||
          (data.trackExpiry !== undefined && data.trackExpiry !== current.trackExpiry) ||
          (category && current.categoryId !== category.id)))
        throw new ImportRelationConflict('Change units, tracking or product status in product management.');
      if (data.defaultCost || data.defaultSellingPrice)
        checkPriceRisk(data.defaultSellingPrice ?? current?.defaultSellingPrice, data.defaultCost ?? current?.defaultCost, false);
      writes.push({
        ...match,
        rows: [row.row],
        type: 'PRODUCT',
        data: { ...(!current && !data.defaultCost ? { defaultCost: null } : {}), ...data, sku: data.sku!, name: data.name! },
      });
    } catch (error) {
      errors.set(row.row, validationError(error));
    }
  }
  return { writes, errors: errorRows(errors) };
}
