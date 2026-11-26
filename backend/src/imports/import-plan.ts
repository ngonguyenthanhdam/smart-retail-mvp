import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { ImportType, RowError, SourceFile } from './import-file';
import { prepareProducts } from './product-import';
import { assignGlobalProducts } from '../store-products/assignment';
import { prepareStores } from './store-import';
import { prepareSales } from './sale-import';
import { prepareInventory } from './inventory-import';
import { PurchasesService } from '../purchases/purchases.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { prepareCurrentDrafts, preparePurchases } from './purchase-import';
import { prepareExpenses } from './expense-import';

export type ImportWrite = { rows: number[]; existing?: { id: string; updatedAt: Date }; skip?: boolean } & (
  | { type: 'CURRENT_DRAFT'; reference: string; data: Awaited<ReturnType<PurchasesService['prepareDraft']>> }
  | { type: 'STORE'; data: Omit<Prisma.LocationUncheckedCreateInput, 'createdAt'> }
  | { type: 'STORE_PRODUCT'; data: Prisma.StoreProductUncheckedCreateInput }
  | { type: 'PRODUCT'; data: Omit<Prisma.ProductUncheckedCreateInput, 'createdAt'> }
  | {
      type: 'SALE';
      data: Omit<Prisma.SaleUncheckedCreateInput, 'createdAt' | 'createdBy' | 'importJobId'>;
    }
  | { type: 'INVENTORY'; data: Omit<Prisma.InventoryLotUncheckedCreateInput, 'createdAt'> }
  | {
      type: 'PURCHASE';
      data: Omit<
        Prisma.PurchaseOrderUncheckedCreateInput,
        'createdAt' | 'createdBy' | 'importJobId'
      >;
    }
  | { type: 'EXPENSE'; data: Omit<Prisma.ExpenseUncheckedCreateInput, 'createdAt' | 'createdBy'> }
);
export type ImportPlan = { writes: ImportWrite[]; errors: RowError[] };

@Injectable()
export class ImportPlanner {
  constructor(private readonly purchases: PurchasesService) {}
  async prepare(
    tx: Prisma.TransactionClient,
    type: ImportType,
    source: SourceFile,
    user: AuthenticatedUser,
  ): Promise<ImportPlan> {
    if (type === 'STORE' || type === 'STORE_PRODUCT') return prepareStores(tx, source, type);
    if (type === 'PRODUCT') return prepareProducts(tx, source);
    if (type === 'SALE') return prepareSales(tx, source);
    if (type === 'INVENTORY') return prepareInventory(tx, source);
    if (type === 'PURCHASE' && source.purchaseMode === 'CURRENT_DRAFT')
      return prepareCurrentDrafts(tx, source, user, this.purchases);
    if (type === 'PURCHASE') return preparePurchases(tx, source);
    return prepareExpenses(tx, source);
  }
  async apply(tx: Prisma.TransactionClient, write: ImportWrite, userId: string, jobId: string) {
    if (write.skip) return;
    const createdAt = new Date();
    switch (write.type) {
      case 'CURRENT_DRAFT':
        await this.purchases.saveDraft(tx, write.data, userId, write.reference);
        break;
      case 'STORE':
        if (write.existing) await tx.location.update({ where: { id: write.existing.id }, data: write.data });
        else {
          const location = await tx.location.create({ data: { ...write.data, createdAt } });
          await assignGlobalProducts(tx, location.id);
        }
        break;
      case 'STORE_PRODUCT':
        if (write.existing) await tx.storeProduct.update({ where: { id: write.existing.id }, data: write.data });
        else await tx.storeProduct.create({ data: write.data });
        break;
      case 'PRODUCT':
        if (write.existing) await tx.product.update({ where: { id: write.existing.id }, data: write.data });
        else await tx.product.create({ data: { ...write.data, createdAt } });
        break;
      case 'INVENTORY':
        await tx.inventoryLot.create({ data: { ...write.data, createdAt } });
        break;
      case 'SALE':
        await tx.sale.create({
          data: { ...write.data, createdBy: userId, importJobId: jobId, createdAt },
        });
        break;
      case 'PURCHASE':
        await tx.purchaseOrder.create({
          data: { ...write.data, createdBy: userId, importJobId: jobId, createdAt },
        });
        break;
      case 'EXPENSE':
        await tx.expense.create({ data: { ...write.data, createdBy: userId, createdAt } });
        break;
    }
  }
}
