import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { deletionOptions, removeUnused } from '../common/unused-master';
import { PrismaService } from '../database/prisma.service';
import { databaseError, serializable } from '../common/database-errors';
import { assignmentOptions, confirmRemainingStock, productDefaults, syncAssignments } from '../store-products/assignment';
import { ProductImages } from './product-images';
import { bodyObject, listQuery, uuidValue } from '../common/validation';
import { checkPriceRisk, confirmLoss, purchaseReference } from '../common/price-risk';
import { parseProduct } from './product.dto';
import { evaluateStock } from '../replenishment/evaluate-stock';
import { assertThresholdPair, DEFAULT_MIN_STOCK, DEFAULT_SAFETY_STOCK } from '../replenishment/replenishment-rules';
import type { AuthenticatedUser } from '../auth/auth.types';
import { resolveLocationScope } from '../auth/location-scope';

export const productSelect = {
  id: true,
  sku: true,
  barcode: true,
  name: true,
  imageKey: true,
  imagePath: true,
  defaultSellingPrice: true,
  defaultMinStockLevel: true,
  defaultSafetyStock: true,
  isGlobalAllStores: true,
  categoryId: true,
  baseUnitId: true,
  purchaseUnitId: true,
  purchaseToBaseRatio: true,
  trackExpiry: true,
  shelfLifeDays: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  baseUnit: { select: { id: true, code: true, name: true, symbol: true, allowFraction: true } },
  purchaseUnit: { select: { id: true, code: true, name: true, symbol: true } },
} as const;

/** Server-generated product code: DB sequence, checked against legacy codes, bounded retry. */
async function generatedSku(tx: Prisma.TransactionClient) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const [row] = await tx.$queryRaw<{ sku: string }[]>`SELECT 'SP' || lpad(nextval('product_sku_seq')::text, 6, '0') AS sku`;
    if (!(await tx.product.findUnique({ where: { sku: row!.sku }, select: { id: true } }))) return row!.sku;
  }
  throw new ConflictException({ code: 'SKU_GENERATION_FAILED', message: 'Could not generate a product code. Try again.' });
}

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: PrismaService, private readonly images: ProductImages) {}
  async priceReference(rawId: string, input: unknown, user: AuthenticatedUser) {
    if (user.role === 'STAFF') throw new ForbiddenException('Cost access requires store management.');
    const query = bodyObject(input, ['locationId']);
    const locationId = resolveLocationScope(user, query.locationId === undefined ? undefined : uuidValue(query.locationId));
    const productId = uuidValue(rawId);
    return this.prisma.$transaction(async (tx) => {
      const product = await tx.product.findFirst({ where: { id: productId, deletedAt: null } });
      if (!product) throw new NotFoundException('Product not found.');
      const setting = locationId ? await tx.storeProduct.findUnique({ where: { locationId_productId: { locationId, productId } } }) : null;
      if (user.role !== 'ADMIN' && !setting) throw new NotFoundException('Product not assigned to your store.');
      const reference = await purchaseReference(tx, productId, locationId);
      return { sellingPrice: setting?.sellingPrice ?? (locationId ? null : product.defaultSellingPrice),
        baseCost: reference?.baseCost ?? null,
        suggestedUnitCost: reference && product.purchaseToBaseRatio?.gt(0) ? reference.baseCost.mul(product.purchaseToBaseRatio).toDecimalPlaces(2) : null,
        priceSource: reference ? { scope: reference.scope, location: reference.location, date: reference.date } : null,
      };
    });
  }
  async image(filename: string, user: AuthenticatedUser) {
    const locationId = resolveLocationScope(user);
    const path = `/products/images/${filename}`;
    const product = await this.prisma.product.findFirst({
      where: { imagePath: path, deletedAt: null,
        ...(user.role === 'STAFF' ? { isActive: true } : {}),
        ...(user.role !== 'ADMIN' ? { storeProducts: { some: { locationId, ...(user.role === 'STAFF' ? { isActive: true } : {}) } } } : {}),
      }, select: { id: true },
    });
    if (!product) throw new NotFoundException('Image not found.');
    return this.images.read(path);
  }
  remove(id: string, actorId: string, body?: unknown) { return removeUnused(this.prisma, 'products', id, actorId, body); }

  async list(input: unknown, user: AuthenticatedUser) {
    const { query, search, status, page, pageSize } = listQuery(input, ['available']);
    if (query.available !== undefined && query.available !== 'true')
      throw new BadRequestException('Available must be true when provided.');
    const available = query.available === 'true';
    if (available && user.role === 'STAFF')
      throw new ForbiddenException('Global product selection requires store management access.');
    const locationId = resolveLocationScope(user);
    const where: Prisma.ProductWhereInput = {
      deletedAt: null,
      ...(status === 'active'
        ? { isActive: true }
        : status === 'inactive'
          ? { OR: [{ isActive: false }, { isActive: null }] }
          : {}),
      ...(search
        ? {
            AND: [
              {
                OR: ['sku', 'name', 'barcode'].map((key) => ({
                  [key]: { contains: search, mode: 'insensitive' },
                })),
              },
            ],
          }
        : {}),
      ...(available || user.role === 'STAFF' ? { isActive: true } : {}),
      ...(user.role !== 'ADMIN' && !available
        ? {
            storeProducts: {
              some: { locationId, ...(user.role === 'STAFF' ? { isActive: true } : {}) },
            },
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction(
      [
        this.prisma.product.findMany({
          where,
          select: {
            ...productSelect,
            ...(user.role !== 'STAFF'
              ? { defaultCost: true }
              : {}),
          },
          orderBy: [{ sku: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.prisma.product.count({ where }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const options = available ? items.map(({ defaultCost, ...product }) => {
      const cost = defaultCost != null && product.purchaseToBaseRatio != null
        ? defaultCost.mul(product.purchaseToBaseRatio).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
        : null;
      return {
        ...product,
        ...(user.role === 'ADMIN' ? { defaultCost } : {}),
        suggestedUnitCost: cost?.lte('999999999999.99') ? cost.toString() : null,
      };
    }) : items;
    return { items: user.role === 'ADMIN' && !available ? await deletionOptions(this.prisma, 'products', items) : options, total, page, pageSize };
  }
  async detail(rawId: string, user: AuthenticatedUser) {
    const locationId = resolveLocationScope(user);
    const row = await this.prisma.product.findFirst({
      where: {
        id: uuidValue(rawId),
        deletedAt: null,
        ...(user.role !== 'ADMIN'
          ? {
              storeProducts: {
                some: { locationId, ...(user.role === 'STAFF' ? { isActive: true } : {}) },
              },
            }
          : {}),
        ...(user.role === 'STAFF' ? { isActive: true } : {}),
      },
      select: { ...productSelect, ...(user.role !== 'STAFF' ? { defaultCost: true } : {}),
        ...(user.role === 'ADMIN' ? { storeProducts: { select: { locationId: true, isActive: true } } } : {}),
      },
    });
    if (!row) throw new NotFoundException('Product not found.');
    return row;
  }
  private async validateRelations(
    tx: Prisma.TransactionClient,
    data: {
      categoryId?: string | null;
      baseUnitId?: string | null;
      purchaseUnitId?: string | null;
      isActive?: boolean | null;
    },
  ) {
    if (data.categoryId) {
      const category = await tx.category.findUnique({ where: { id: data.categoryId } });
      if (!category) throw new BadRequestException('Unknown categoryId.');
      if (data.isActive !== false && !category.isActive)
        throw new ConflictException('An active product requires an active category.');
    }
    for (const id of [data.baseUnitId, data.purchaseUnitId]) {
      if (!id || !(await tx.unit.findUnique({ where: { id } })))
        throw new BadRequestException('Select valid base and purchase units.');
    }
  }
  async create(input: unknown, file?: Express.Multer.File) {
    const data = parseProduct(input, false);
    checkPriceRisk(data.defaultSellingPrice, data.defaultCost, confirmLoss(input));
    const options = assignmentOptions(input as Record<string, unknown>);
    if (!data.defaultSellingPrice) throw new BadRequestException({ code: 'DEFAULT_PRICE_REQUIRED', message: 'A positive default selling price is required.' });
    // Simplified product: one unit, ratio 1, no expiry tracking, active from creation.
    if (data.purchaseUnitId !== undefined && data.purchaseUnitId !== data.baseUnitId)
      throw new BadRequestException({ code: 'SINGLE_UNIT_REQUIRED', message: 'New products use one unit for buying and selling.' });
    if (data.purchaseToBaseRatio !== undefined && !data.purchaseToBaseRatio.eq(1))
      throw new BadRequestException({ code: 'SINGLE_UNIT_REQUIRED', message: 'New products use a conversion ratio of 1.' });
    if (data.isActive === false)
      throw new BadRequestException({ code: 'NEW_PRODUCT_ACTIVE', message: 'New products start active. Discontinue them later if needed.' });
    assertThresholdPair(data.defaultMinStockLevel ?? DEFAULT_MIN_STOCK, data.defaultSafetyStock ?? DEFAULT_SAFETY_STOCK, 'Default stock threshold');
    const image = file ? await this.images.save(file) : undefined;
    try {
      return await serializable(this.prisma,
        async (tx) => {
          const simplified = { ...data, purchaseUnitId: data.baseUnitId, purchaseToBaseRatio: new Prisma.Decimal(1), trackExpiry: false, isActive: true };
          await this.validateRelations(tx, simplified);
          const product = await tx.product.create({
            data: { ...simplified, ...(image ? { imagePath: image.path } : {}), sku: data.sku ?? (await generatedSku(tx)), name: data.name!, createdAt: new Date() },
          });
          if (product.isGlobalAllStores || options.storeIds?.length)
            await syncAssignments(tx, product, options);
          return tx.product.findUniqueOrThrow({ where: { id: product.id }, select: { ...productSelect, defaultCost: true } });
        },
      );
    } catch (error) {
      if (image) await this.images.removeUncommitted(image.path);
      databaseError(error, 'This SKU or barcode is already in use.');
    }
  }
  async update(rawId: string, input: unknown, file?: Express.Multer.File) {
    const id = uuidValue(rawId);
    const data = parseProduct(input, true);
    const options = assignmentOptions(input as Record<string, unknown>);
    const image = file ? await this.images.save(file) : undefined;
    try {
      return await serializable(this.prisma,
        async (tx) => {
          const current = await tx.product.findFirst({ where: { id, deletedAt: null } });
          if (!current) throw new NotFoundException('Product not found.');
          const baseChanged =
            data.baseUnitId !== undefined && data.baseUnitId !== current.baseUnitId;
          const purchaseChanged =
            data.purchaseUnitId !== undefined && data.purchaseUnitId !== current.purchaseUnitId;
          if (
            ((baseChanged || purchaseChanged) &&
              (await tx.purchaseOrderItem.count({ where: { productId: id } }))) ||
            (baseChanged && (await tx.saleItem.count({ where: { productId: id } })))
          ) {
            throw new ConflictException(
              'Units cannot change after related transaction history exists.',
            );
          }
          if (
            data.baseUnitId !== undefined &&
            data.baseUnitId !== current.baseUnitId &&
            (await tx.inventoryLot.count({ where: { productId: id } }))
          ) {
            throw new ConflictException('The base unit cannot change after inventory lots exist.');
          }
          // A conversion ratio is part of every received line and hold: lock it once history exists.
          if (
            data.purchaseToBaseRatio !== undefined &&
            !current.purchaseToBaseRatio?.eq(data.purchaseToBaseRatio) &&
            ((await tx.purchaseOrderItem.count({ where: { productId: id } })) ||
              (await tx.inventoryLot.count({ where: { productId: id } })) ||
              (await tx.saleItem.count({ where: { productId: id } })))
          ) {
            throw new ConflictException({ code: 'CONVERSION_LOCKED', message: 'The conversion ratio cannot change after purchases, stock or sales exist.' });
          }
          await this.validateRelations(tx, { ...current, ...data, categoryId: data.categoryId });
          // Only a changed default is validated: editing name/image keeps legacy defaults as they are.
          if ((data.defaultMinStockLevel !== undefined && !current.defaultMinStockLevel.eq(data.defaultMinStockLevel)) ||
              (data.defaultSafetyStock !== undefined && !current.defaultSafetyStock.eq(data.defaultSafetyStock)))
            assertThresholdPair(data.defaultMinStockLevel ?? current.defaultMinStockLevel,
              data.defaultSafetyStock ?? current.defaultSafetyStock, 'Default stock threshold');
          if (data.defaultSellingPrice !== undefined || data.defaultCost !== undefined)
            checkPriceRisk(data.defaultSellingPrice ?? current.defaultSellingPrice, data.defaultCost ?? current.defaultCost, confirmLoss(input));
          if (data.isGlobalAllStores ?? current.isGlobalAllStores)
            productDefaults({ ...current, ...data });
          if (current.isActive && data.isActive === false)
            await confirmRemainingStock(tx, id, undefined, options.confirmDiscontinue);
          const product = await tx.product.update({
            where: { id },
            data: { ...data, ...(image ? { imagePath: image.path } : {}) },
          });
          if (product.isActive && (options.storeIds !== undefined || data.isGlobalAllStores !== undefined ||
              (product.isGlobalAllStores && !current.isActive))) {
            await syncAssignments(tx, product, options);
          } else if (!product.isActive && (options.storeIds?.length || data.isGlobalAllStores === true)) {
            throw new BadRequestException('Only active products can be assigned.');
          }
          if (product.isActive && !current.isActive) {
            // Reactivated product: evaluate its active store pairs against existing stock.
            for (const pair of await tx.storeProduct.findMany({ where: { productId: id, isActive: true }, orderBy: { locationId: 'asc' } }))
              await evaluateStock(tx, pair.locationId!, [id], `threshold:${pair.id}:${product.updatedAt.getTime()}`);
          }
          return tx.product.findUniqueOrThrow({ where: { id }, select: { ...productSelect, defaultCost: true } });
        },
      );
    } catch (error) {
      if (image) await this.images.removeUncommitted(image.path);
      databaseError(error, 'This SKU or barcode is already in use.');
    }
  }
}
