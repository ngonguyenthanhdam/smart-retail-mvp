import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import { canSeeCost, type AuthenticatedUser } from '../auth/auth.types';
import { resolveLocationScope } from '../auth/location-scope';
import { choiceValue, uuidValue } from '../common/validation';
import {
  creatorSelect,
  locationSelect,
  operationProductSelect,
  operationQuery,
  referenceSearch,
} from '../common/operations';
import { assertRegisterAvailable, checkoutContext, parseCheckout, priceCheckout, type SaleQuote } from './checkout';
import { databaseError, serializable } from '../common/database-errors';
import { consumeStock, type StockHold } from '../inventory/consume-stock';
import { evaluateStock } from '../replenishment/evaluate-stock';
import { businessDate } from '../inventory/expiry';

const summarySelect = {
  id: true,
  invoiceNumber: true,
  displayCode: true,
  paymentMethod: true,
  isSandbox: true,
  payment: { select: { transId: true } },
  importJobId: true,
  locationId: true,
  soldAt: true,
  subtotal: true,
  discountAmount: true,
  totalAmount: true,
  status: true,
  createdAt: true,
  location: { select: locationSelect },
  creator: { select: creatorSelect },
} as const;
export const saleDetailSelect = (costs: boolean) =>
  ({
    ...summarySelect,
    items: {
      orderBy: { id: 'asc' },
      select: {
        id: true,
        productId: true,
        quantity: true,
        unitPrice: true,
        discountAmount: true,
        lineTotal: true,
        promotionFlag: true,
        ...(costs ? { costOfGoodsSold: true } : {}),
        product: { select: operationProductSelect },
      },
    },
  }) as const;

@Injectable()
export class SalesService {
  constructor(private readonly prisma: PrismaService) {}
  async create(input: unknown, user: AuthenticatedUser) {
    if (user.role !== 'STAFF') throw new ForbiddenException('Only staff can create POS sales.');
    const checkout = parseCheckout(input);
    const { clientRequestId } = checkout;
    try {
      return await serializable(this.prisma, async (tx) => {
        const { locationId, requestHash, actor } = await checkoutContext(tx, user, checkout);
        if (clientRequestId) {
          const previous = await tx.sale.findUnique({
            where: { clientRequestId },
            select: { id: true, createdBy: true, locationId: true, requestHash: true, paymentMethod: true },
          });
          if (previous) {
            if (
              (previous.paymentMethod !== 'CASH' && previous.paymentMethod !== null) ||
              previous.createdBy !== user.id ||
              previous.locationId !== locationId ||
              previous.requestHash !== requestHash
            ) {
              throw new ConflictException({
                code: 'SALE_REQUEST_CONFLICT',
                message: 'This checkout reference was already used for a different sale.',
              });
            }
            return tx.sale.findUniqueOrThrow({
              where: { id: previous.id },
              select: saleDetailSelect(canSeeCost(actor.role)),
            });
          }
        }
        if (clientRequestId && await tx.payment.findUnique({ where: { id: clientRequestId }, select: { id: true } })) {
          throw new ConflictException({ code: 'SALE_REQUEST_CONFLICT', message: 'Checkout reference belongs to an existing payment.' });
        }
        await assertRegisterAvailable(tx, user.id);
        const quote = await priceCheckout(tx, locationId, actor.role, checkout);
        return this.record(tx, locationId, user.id, quote, 'CASH', clientRequestId, requestHash);
      });
    } catch (error) {
      databaseError(error);
    }
  }
  async record(
    tx: Prisma.TransactionClient,
    locationId: string,
    userId: string,
    quote: SaleQuote,
    method: string,
    clientRequestId?: string,
    requestHash?: string,
    now = new Date(),
    hold?: StockHold,
  ) {
    const items = [];
    const today = new Date(businessDate());
    for (const quoted of quote.lines) {
      // Only stored invoice fields; regularPrice is display data of the quote.
      const { product, promotionFlag } = quoted;
      const line = { productId: quoted.productId, quantity: quoted.quantity, unitPrice: quoted.unitPrice, lineTotal: quoted.lineTotal };
      const costOfGoodsSold = await consumeStock(
        tx,
        locationId,
        product,
        new Prisma.Decimal(line.quantity),
        today,
        hold,
      );
      // The quote price is final (promotion already applied): no second line discount.
      items.push({ ...line, discountAmount: 0, promotionFlag: promotionFlag === true, costOfGoodsSold });
    }
    const sale = await tx.sale.create({
      data: {
        invoiceNumber: `INV-${randomUUID()}`,
        clientRequestId,
        requestHash: clientRequestId ? requestHash : null,
        paymentMethod: method,
        isSandbox: method === 'ZALOPAY',
        locationId,
        soldAt: now,
        subtotal: quote.subtotal,
        discountAmount: quote.discountAmount,
        totalAmount: quote.total,
        status: 'COMPLETED',
        createdBy: userId,
        createdAt: new Date(),
        items: { create: items },
      },
      select: saleDetailSelect(false),
    });
    await evaluateStock(
      tx,
      locationId,
      items.map((i) => i.productId),
      `sale:${sale.id}`,
    );
    return sale;
  }
  async list(input: unknown, user: AuthenticatedUser) {
    const q = operationQuery(input, ['COMPLETED', 'VOIDED'], ['paymentMethod']);
    const locationId = resolveLocationScope(user, q.requestedLocation);
    const where: Prisma.SaleWhereInput = {
      ...(q.query.paymentMethod
        ? { paymentMethod: choiceValue(q.query.paymentMethod, ['CASH', 'MOMO', 'ZALOPAY'], 'Payment method') }
        : {}),
      ...(locationId ? { locationId } : {}),
      ...(q.status ? { status: q.status } : {}),
      soldAt: q.timestampRange,
      ...(q.search ? (referenceSearch(q.search, 'HD', 'invoiceNumber') as Prisma.SaleWhereInput) : {}),
    };
    return this.prisma.$transaction(
      async (tx) => {
        const items = await tx.sale.findMany({
          where,
          select: summarySelect,
          orderBy: [{ soldAt: 'desc' }, { id: 'desc' }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        });
        const total = await tx.sale.count({ where });
        return { items, total, page: q.page, pageSize: q.pageSize };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async detail(rawId: string, user: AuthenticatedUser) {
    const locationId = resolveLocationScope(user);
    const row = await this.prisma.sale.findFirst({
      where: { id: uuidValue(rawId), ...(locationId ? { locationId } : {}) },
      select: saleDetailSelect(canSeeCost(user.role)),
    });
    if (!row) throw new NotFoundException('Sale not found.');
    return row;
  }
}
