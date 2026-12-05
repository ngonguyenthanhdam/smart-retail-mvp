import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { choiceValue, listQuery, uuidValue } from '../common/validation';
import { PrismaService } from '../database/prisma.service';
import { businessDate } from '../inventory/expiry';
import { sellableLotSql } from '../inventory/lot-eligibility';
import { ProductImages } from '../products/product-images';
import { effectivePriceSql, onPromotionSql, percentOff, promotionJoinSql } from '../promotions/effective-price';
import { bestSellers } from './best-sellers';

export const SHOP_VIEWS = ['all', 'best', 'sale'] as const;

/** Never more than this is advertised as purchasable; the exact stock level stays internal. */
const MAX_ADVERTISED = 99;
const UPLOAD = '/products/images/';

type Row = {
  productId: string; name: string; imageKey: string | null; imagePath: string | null; category: string | null;
  categoryId: string | null; unitName: string | null; unitCode: string | null; allowFraction: boolean | null;
  price: string; regularPrice: string; onPromotion: boolean; promotionEndsAt: Date | null; free: string;
};

/**
 * Public, store-scoped catalog projection: name, picture, selling unit, current price and whether
 * it can be bought now. No SKU, cost, supplier, threshold or exact stock is exposed.
 */
@Injectable()
export class ShopService {
  constructor(private readonly db: PrismaService, private readonly images: ProductImages) {}

  stores() {
    return this.db.location.findMany({
      where: { locationType: 'STORE', isActive: true, deletedAt: null },
      select: { id: true, name: true, address: true, district: true, city: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  private async openStore(raw: unknown) {
    if (raw === undefined) throw new BadRequestException({ code: 'STORE_REQUIRED', message: 'Select a store.' });
    const storeId = uuidValue(raw);
    const store = await this.db.location.findFirst({
      where: { id: storeId, locationType: 'STORE', isActive: true, deletedAt: null }, select: { id: true, name: true },
    });
    if (!store) throw new NotFoundException({ code: 'STORE_UNAVAILABLE', message: 'This store is not available.' });
    return store;
  }

  /** Product listed at a store: active setting with a price, active product. */
  private listedSql(storeId: string) {
    return Prisma.sql`sp.location_id = ${storeId}::uuid AND sp.is_active = true AND sp.selling_price > 0
      AND p.is_active = true AND p.deleted_at IS NULL`;
  }

  /** Active two-level category menu with the number of products listed at the store (children included). */
  async categories(input: unknown) {
    const { query } = listQuery(input, ['storeId']);
    const store = await this.openStore(query.storeId);
    const rows = await this.db.$queryRaw<{ id: string; parentId: string | null; name: string; code: string; own: number }[]>(Prisma.sql`
      SELECT c.id, c.parent_id AS "parentId", c.name, c.code,
        (SELECT COUNT(*)::int FROM store_products sp JOIN products p ON p.id = sp.product_id
          WHERE ${this.listedSql(store.id)} AND p.category_id = c.id) AS own
      FROM categories c LEFT JOIN categories parent ON parent.id = c.parent_id
      WHERE c.is_active = true AND (c.parent_id IS NULL OR parent.is_active = true)
      ORDER BY c.code, c.id`);
    const children = (id: string) => rows.filter((r) => r.parentId === id);
    return {
      store,
      items: rows.filter((r) => r.parentId === null).map((r) => ({
        id: r.id, name: r.name,
        count: r.own + children(r.id).reduce((sum, c) => sum + c.own, 0),
        children: children(r.id).map((c) => ({ id: c.id, name: c.name, count: c.own })),
      })),
    };
  }

  async products(input: unknown) {
    const { query, search, page, pageSize } = listQuery(input, ['storeId', 'categoryId', 'view']);
    const store = await this.openStore(query.storeId);
    const storeId = store.id;
    const categoryId = query.categoryId === undefined || query.categoryId === '' ? null : uuidValue(query.categoryId);
    const view = query.view === undefined ? 'all' : choiceValue(query.view, SHOP_VIEWS, 'View');
    const now = new Date();
    const today = businessDate();
    const best = await bestSellers(this.db, storeId, now);
    const rank = new Map(best.map((b) => [b.productId, b.rank]));
    const like = '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
    const bestIds = best.length ? Prisma.join(best.map((b) => Prisma.sql`${b.productId}::uuid`)) : null;
    const where = Prisma.sql`${this.listedSql(storeId)}
      ${search ? Prisma.sql`AND p.name ILIKE ${like}` : Prisma.empty}
      ${categoryId ? Prisma.sql`AND (p.category_id = ${categoryId}::uuid OR p.category_id IN
        (SELECT id FROM categories WHERE parent_id = ${categoryId}::uuid))` : Prisma.empty}
      ${view === 'sale' ? Prisma.sql`AND ${onPromotionSql()}` : Prisma.empty}
      ${view === 'best' ? (bestIds ? Prisma.sql`AND p.id IN (${bestIds})` : Prisma.sql`AND false`) : Prisma.empty}`;
    // Best sellers keep their rank order; other views list by name.
    const order = view === 'best' && best.length
      ? Prisma.sql`ORDER BY array_position(ARRAY[${Prisma.join(best.map((b) => Prisma.sql`${b.productId}::uuid`))}], p.id), p.id`
      : Prisma.sql`ORDER BY p.name, p.id`;
    const rows = await this.db.$queryRaw<Row[]>(Prisma.sql`
      SELECT p.id AS "productId", p.name, p.image_key AS "imageKey", p.image_path AS "imagePath", c.name AS category,
        p.category_id AS "categoryId", u.name AS "unitName", u.code AS "unitCode", u.allow_fraction AS "allowFraction",
        ${effectivePriceSql()}::text AS price, sp.selling_price::text AS "regularPrice",
        ${onPromotionSql()} AS "onPromotion", promo.ends_at AS "promotionEndsAt",
        (SELECT COALESCE(SUM(il.quantity_on_hand
            - COALESCE((SELECT SUM(r.quantity) FROM payment_reservations r WHERE r.lot_id = il.id), 0)
            - COALESCE((SELECT SUM(h.quantity) FROM customer_order_holds h WHERE h.lot_id = il.id), 0)), 0)::text
          FROM inventory_lots il WHERE il.location_id = sp.location_id AND il.product_id = p.id
            AND ${sellableLotSql('il', today)}) AS free
      FROM store_products sp JOIN products p ON p.id = sp.product_id
      ${promotionJoinSql(now)}
      LEFT JOIN units u ON u.id = p.base_unit_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${where} ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
    const totals = await this.db.$queryRaw<{ total: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS total FROM store_products sp JOIN products p ON p.id = sp.product_id
      ${promotionJoinSql(now)} WHERE ${where}`);
    return {
      store,
      view,
      categoryId,
      bestSellerWindowDays: 30,
      items: rows.map((r) => {
        const free = new Prisma.Decimal(r.free);
        const whole = r.allowFraction === false;
        const max = Prisma.Decimal.min(whole ? free.floor() : free, MAX_ADVERTISED);
        const price = new Prisma.Decimal(r.price);
        const regular = new Prisma.Decimal(r.regularPrice);
        return {
          productId: r.productId, name: r.name, category: r.category, categoryId: r.categoryId,
          imageKey: r.imageKey,
          imagePath: r.imagePath?.startsWith(UPLOAD) ? r.imagePath.replace(UPLOAD, '/shop/images/') : r.imagePath,
          unit: { name: r.unitName, code: r.unitCode, allowFraction: r.allowFraction !== false },
          price: price.toString(),
          // Promotion fields come from the same effective-price rule the checkout charges.
          promotion: r.onPromotion
            ? { regularPrice: regular.toString(), percentOff: percentOff(regular, price), endsAt: r.promotionEndsAt }
            : null,
          bestSellerRank: rank.get(r.productId) ?? null,
          available: max.greaterThan(0),
          maxQuantity: max.greaterThan(0) ? max.toString() : '0',
        };
      }),
      total: totals[0]?.total ?? 0, page, pageSize,
    };
  }

  /** Only pictures of products that are on sale at an open store are public. */
  async image(filename: string) {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(png|jpg|webp)$/.test(filename)) throw new NotFoundException('Image not found.');
    const path = UPLOAD + filename;
    const listed = await this.db.product.count({ where: {
      imagePath: path, isActive: true, deletedAt: null,
      storeProducts: { some: { isActive: true, location: { locationType: 'STORE', isActive: true, deletedAt: null } } },
    } });
    if (!listed) throw new NotFoundException('Image not found.');
    return this.images.read(path);
  }
}
