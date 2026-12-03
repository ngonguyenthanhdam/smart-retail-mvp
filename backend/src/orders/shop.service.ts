import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { listQuery, uuidValue } from '../common/validation';
import { PrismaService } from '../database/prisma.service';
import { businessDate } from '../inventory/expiry';
import { sellableLotSql } from '../inventory/lot-eligibility';
import { ProductImages } from '../products/product-images';

/** Never more than this is advertised as purchasable; the exact stock level stays internal. */
const MAX_ADVERTISED = 99;
const UPLOAD = '/products/images/';

type Row = {
  productId: string; name: string; imageKey: string | null; imagePath: string | null; category: string | null;
  unitName: string | null; unitCode: string | null; allowFraction: boolean | null; price: string; free: string;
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

  async products(input: unknown) {
    const { query, search, page, pageSize } = listQuery(input, ['storeId']);
    if (query.storeId === undefined) throw new BadRequestException({ code: 'STORE_REQUIRED', message: 'Select a store.' });
    const storeId = uuidValue(query.storeId);
    const store = await this.db.location.findFirst({
      where: { id: storeId, locationType: 'STORE', isActive: true, deletedAt: null }, select: { id: true, name: true },
    });
    if (!store) throw new NotFoundException({ code: 'STORE_UNAVAILABLE', message: 'This store is not available.' });
    const today = businessDate();
    const like = '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
    const where = Prisma.sql`sp.location_id = ${storeId}::uuid AND sp.is_active = true AND sp.selling_price > 0
      AND p.is_active = true AND p.deleted_at IS NULL ${search ? Prisma.sql`AND p.name ILIKE ${like}` : Prisma.empty}`;
    const rows = await this.db.$queryRaw<Row[]>(Prisma.sql`
      SELECT p.id AS "productId", p.name, p.image_key AS "imageKey", p.image_path AS "imagePath", c.name AS category,
        u.name AS "unitName", u.code AS "unitCode", u.allow_fraction AS "allowFraction", sp.selling_price::text AS price,
        (SELECT COALESCE(SUM(il.quantity_on_hand
            - COALESCE((SELECT SUM(r.quantity) FROM payment_reservations r WHERE r.lot_id = il.id), 0)
            - COALESCE((SELECT SUM(h.quantity) FROM customer_order_holds h WHERE h.lot_id = il.id), 0)), 0)::text
          FROM inventory_lots il WHERE il.location_id = sp.location_id AND il.product_id = p.id
            AND ${sellableLotSql('il', today)}) AS free
      FROM store_products sp JOIN products p ON p.id = sp.product_id
      LEFT JOIN units u ON u.id = p.base_unit_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${where} ORDER BY p.name, p.id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
    const totals = await this.db.$queryRaw<{ total: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS total FROM store_products sp JOIN products p ON p.id = sp.product_id WHERE ${where}`);
    return {
      store,
      items: rows.map((r) => {
        const free = new Prisma.Decimal(r.free);
        const whole = r.allowFraction === false;
        const max = Prisma.Decimal.min(whole ? free.floor() : free, MAX_ADVERTISED);
        return {
          productId: r.productId, name: r.name, category: r.category,
          imageKey: r.imageKey,
          imagePath: r.imagePath?.startsWith(UPLOAD) ? r.imagePath.replace(UPLOAD, '/shop/images/') : r.imagePath,
          unit: { name: r.unitName, code: r.unitCode, allowFraction: r.allowFraction !== false },
          price: new Prisma.Decimal(r.price).toString(),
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
