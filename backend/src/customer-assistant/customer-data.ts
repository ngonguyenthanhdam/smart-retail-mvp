import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import { businessDate } from '../inventory/expiry';
import { sellableLotSql } from '../inventory/lot-eligibility';
import { fold } from './customer-intent';
import { effectivePriceSql, promotionJoinSql } from '../promotions/effective-price';
import { bestSellers } from '../orders/best-sellers';

/** Never more than this is offered in one suggested line (same cap as the public shop catalog). */
const MAX_ADVERTISED = 99;

/** price = effective selling price (store promotion applied); regular is set only while a promotion lowers it. */
export type Offer = { storeId: string; storeName: string; price: Prisma.Decimal; regular: Prisma.Decimal | null; available: boolean; max: Prisma.Decimal };
export type CatalogProduct = {
  productId: string; name: string; folded: string; unit: string | null; allowFraction: boolean; offers: Offer[];
  /** Codes of the product's category and of its parent category (e.g. DM02-02 and DM02). */
  categories: string[];
};
export type Store = { id: string; name: string };
export type CustomerOrderView = {
  id: string; orderNumber: string; store: string; createdAt: Date; open: boolean;
  status: string; fulfillmentMethod: string; fulfillmentStatus: string; paymentMethod: string; paymentStatus: string;
  total: string; items: number;
};

/**
 * Read-only data of the customer assistant. Exactly what the public shop shows (name, selling price,
 * store, can-buy-now) plus the signed-in customer's own orders. No cost, stock level, threshold,
 * supplier, revenue or another customer's data is ever loaded here.
 */
@Injectable()
export class CustomerData {
  constructor(private readonly db: PrismaService) {}

  stores(): Promise<Store[]> {
    return this.db.location.findMany({
      where: { locationType: 'STORE', isActive: true, deletedAt: null },
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 50,
    });
  }

  /** Every product on sale at an open store, with its effective price (promotion applied) and availability per store. */
  async catalog(): Promise<CatalogProduct[]> {
    const today = businessDate();
    const rows = await this.db.$queryRaw<{
      productId: string; name: string; unitName: string | null; allowFraction: boolean | null;
      storeId: string; storeName: string; price: string; regular: string; free: string; category: string | null; parent: string | null;
    }[]>(Prisma.sql`
      SELECT p.id AS "productId", p.name, u.name AS "unitName", u.allow_fraction AS "allowFraction",
        l.id AS "storeId", l.name AS "storeName", ${effectivePriceSql()}::text AS price, sp.selling_price::text AS regular,
        c.code AS category, pc.code AS parent,
        (SELECT COALESCE(SUM(il.quantity_on_hand
            - COALESCE((SELECT SUM(r.quantity) FROM payment_reservations r WHERE r.lot_id = il.id), 0)
            - COALESCE((SELECT SUM(h.quantity) FROM customer_order_holds h WHERE h.lot_id = il.id), 0)), 0)::text
          FROM inventory_lots il WHERE il.location_id = sp.location_id AND il.product_id = p.id
            AND ${sellableLotSql('il', today)}) AS free
      FROM store_products sp
      ${promotionJoinSql(new Date())}
      JOIN products p ON p.id = sp.product_id
      JOIN locations l ON l.id = sp.location_id
      LEFT JOIN units u ON u.id = p.base_unit_id
      LEFT JOIN categories c ON c.id = p.category_id AND c.is_active = true
      LEFT JOIN categories pc ON pc.id = c.parent_id
      WHERE sp.is_active = true AND sp.selling_price > 0 AND p.is_active = true AND p.deleted_at IS NULL
        AND l.location_type = 'STORE' AND l.is_active = true AND l.deleted_at IS NULL
      ORDER BY p.name, p.id, l.name
      LIMIT 3000`);
    const byId = new Map<string, CatalogProduct>();
    for (const r of rows) {
      const whole = r.allowFraction === false;
      const free = new Prisma.Decimal(r.free);
      const max = Prisma.Decimal.min(whole ? free.floor() : free, MAX_ADVERTISED);
      const product = byId.get(r.productId) ?? {
        productId: r.productId, name: r.name, folded: fold(r.name), unit: r.unitName, allowFraction: !whole, offers: [],
        categories: [r.category, r.parent].filter((c): c is string => !!c),
      };
      const price = new Prisma.Decimal(r.price), regular = new Prisma.Decimal(r.regular);
      product.offers.push({ storeId: r.storeId, storeName: r.storeName, price, regular: price.lessThan(regular) ? regular : null, available: max.greaterThan(0), max });
      byId.set(r.productId, product);
    }
    return [...byId.values()];
  }

  /** Best sellers of each store (same rule as the shop: distinct valid invoices, last 30 days, max 6). */
  async bestSellers(storeIds: string[]) {
    const out = new Map<string, { productId: string; rank: number }[]>();
    for (const id of storeIds) out.set(id, await bestSellers(this.db, id));
    return out;
  }

  /** The signed-in customer's own orders only (newest first). No address, phone or payment reference. */
  async orders(customerId: string): Promise<CustomerOrderView[]> {
    const rows = await this.db.customerOrder.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true, orderNumber: true, createdAt: true, status: true, fulfillmentMethod: true, fulfillmentStatus: true,
        paymentMethod: true, paymentStatus: true, totalAmount: true, location: { select: { name: true } }, _count: { select: { items: true } },
      },
    });
    return rows.map((o) => ({
      id: o.id, orderNumber: o.orderNumber, store: o.location.name, createdAt: o.createdAt, open: o.status === 'OPEN',
      status: o.status, fulfillmentMethod: o.fulfillmentMethod, fulfillmentStatus: o.fulfillmentStatus,
      paymentMethod: o.paymentMethod, paymentStatus: o.paymentStatus, total: o.totalAmount.toString(), items: o._count.items,
    }));
  }
}

const LABELS = {
  vi: {
    status: { OPEN: 'Đang xử lý', COMPLETED: 'Hoàn tất', CANCELLED: 'Đã hủy' } as Record<string, string>,
    fulfillment: {
      PLACED: 'Chờ cửa hàng xác nhận', CONFIRMED: 'Đã xác nhận · cửa hàng đang chuẩn bị hàng', READY: 'Sẵn sàng để bạn nhận tại cửa hàng',
      OUT_FOR_DELIVERY: 'Đang giao đến bạn', DELIVERY_FAILED: 'Giao chưa thành công · cửa hàng sẽ liên hệ giao lại',
      HANDED_OVER_PICKUP: 'Bạn đã nhận hàng', HANDED_OVER_DELIVERY: 'Đã giao thành công',
    } as Record<string, string>,
    payment: {
      UNPAID_CASH: 'Chưa thanh toán · trả tiền mặt khi nhận hàng', PAID_CASH: 'Đã thanh toán tiền mặt', UNPAID: 'Chưa thanh toán',
      PENDING: 'Đang chờ thanh toán ZaloPay', PAID: 'Đã thanh toán qua ZaloPay', PAID_DONE: 'Đã thanh toán qua ZaloPay',
      REVIEW_REQUIRED: 'Cửa hàng đang đối soát thanh toán', REFUND_REQUIRED: 'Đơn đã hủy · cửa hàng đang xử lý hoàn tiền',
      REFUNDING: 'Đơn đã hủy · đang hoàn tiền về ví ZaloPay', REFUNDED: 'Đơn đã hủy · đã hoàn tiền về ví ZaloPay',
      REFUND_FAILED: 'Đơn đã hủy · hoàn tiền chưa thành công, cửa hàng đang xử lý',
    } as Record<string, string>,
    method: { PICKUP: 'Nhận tại cửa hàng', DELIVERY: 'Giao tận nơi', CASH: 'Tiền mặt', ZALOPAY: 'ZaloPay Sandbox' } as Record<string, string>,
  },
  en: {
    status: { OPEN: 'In progress', COMPLETED: 'Completed', CANCELLED: 'Cancelled' } as Record<string, string>,
    fulfillment: {
      PLACED: 'Waiting for the store to confirm', CONFIRMED: 'Confirmed · the store is preparing it', READY: 'Ready for pickup at the store',
      OUT_FOR_DELIVERY: 'Out for delivery', DELIVERY_FAILED: 'Delivery attempt failed · the store will contact you',
      HANDED_OVER_PICKUP: 'Picked up', HANDED_OVER_DELIVERY: 'Delivered',
    } as Record<string, string>,
    payment: {
      UNPAID_CASH: 'Not paid yet · pay cash on receipt', PAID_CASH: 'Paid in cash', UNPAID: 'Not paid', PENDING: 'ZaloPay payment pending',
      PAID: 'Paid via ZaloPay', PAID_DONE: 'Paid via ZaloPay', REVIEW_REQUIRED: 'The store is reviewing the payment',
      REFUND_REQUIRED: 'Cancelled · refund in progress',
      REFUNDING: 'Cancelled · refunding to your ZaloPay wallet', REFUNDED: 'Cancelled · refunded to your ZaloPay wallet',
      REFUND_FAILED: 'Cancelled · refund not completed yet, the store is handling it',
    } as Record<string, string>,
    method: { PICKUP: 'Store pickup', DELIVERY: 'Home delivery', CASH: 'Cash', ZALOPAY: 'ZaloPay Sandbox' } as Record<string, string>,
  },
};

/** Labels as the "Đơn của tôi" page shows them. */
export function orderLabels(o: CustomerOrderView, lang: 'vi' | 'en') {
  const L = LABELS[lang];
  const fulfillmentKey = o.fulfillmentStatus === 'HANDED_OVER' ? `HANDED_OVER_${o.fulfillmentMethod}` : o.fulfillmentStatus;
  const paymentKey = o.paymentMethod === 'CASH' ? `${o.paymentStatus}_CASH`
    : o.paymentStatus === 'PAID' && o.status === 'COMPLETED' ? 'PAID_DONE' : o.paymentStatus;
  return {
    status: L.status[o.status] ?? o.status,
    fulfillment: o.status === 'CANCELLED' ? L.status.CANCELLED! : L.fulfillment[fulfillmentKey] ?? o.fulfillmentStatus,
    payment: L.payment[paymentKey] ?? o.paymentStatus,
    receive: L.method[o.fulfillmentMethod] ?? o.fulfillmentMethod,
    pay: L.method[o.paymentMethod] ?? o.paymentMethod,
  };
}
