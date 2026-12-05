import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { databaseError, serializable } from '../common/database-errors';
import { decimalValue } from '../common/decimal';
import { timestampValue, writeActor, activeLocation } from '../common/operations';
import { confirmLoss, storePriceRisk } from '../common/price-risk';
import { bodyObject, choiceValue, listQuery, uuidValue } from '../common/validation';
import { PrismaService } from '../database/prisma.service';
import { percentOff } from './effective-price';

export type PromotionStatus = 'UPCOMING' | 'ACTIVE' | 'ENDED';
const MAX_DAYS = 366;
/** A start a few minutes in the past (form opened earlier) still means "from now". */
const START_GRACE_MS = 10 * 60_000;

type Row = Prisma.StorePromotionGetPayload<{ include: { product: { select: { id: true; sku: true; name: true; baseUnit: { select: { name: true } } } }; createdBy: { select: { fullName: true } } } }>;

export function promotionStatus(p: { startsAt: Date; endsAt: Date; endedEarlyAt: Date | null }, now = new Date()): PromotionStatus {
  const end = p.endedEarlyAt && p.endedEarlyAt < p.endsAt ? p.endedEarlyAt : p.endsAt;
  if (end <= now) return 'ENDED';
  return p.startsAt > now ? 'UPCOMING' : 'ACTIVE';
}

function failure(status: number, code: string, message: string) {
  return status === 409 ? new ConflictException({ code, message }) : new BadRequestException({ code, message });
}

/** Whole positive VND, at most 12 digits. */
function priceValue(value: unknown) {
  let price: Prisma.Decimal;
  try {
    price = decimalValue(value, 'Promotion price', 2, true);
  } catch {
    throw failure(400, 'INVALID_PROMO_PRICE', 'Enter the promotion price as a positive whole VND amount.');
  }
  if (!price.isInteger()) throw failure(400, 'INVALID_PROMO_PRICE', 'Enter the promotion price as a positive whole VND amount.');
  return price;
}

function timeValue(value: unknown, field: 'startsAt' | 'endsAt') {
  try {
    return timestampValue(value, field === 'startsAt' ? 'Start time' : 'End time');
  } catch {
    throw failure(400, 'INVALID_PROMO_TIME', 'Enter a valid start and end time.');
  }
}

export function parsePromotion(input: unknown, partial: boolean) {
  const body = bodyObject(input, partial ? ['promoPrice', 'startsAt', 'endsAt', 'confirmLoss'] : ['productId', 'promoPrice', 'startsAt', 'endsAt', 'confirmLoss']);
  return {
    productId: partial ? undefined : uuidValue(body.productId),
    promoPrice: body.promoPrice === undefined && partial ? undefined : priceValue(body.promoPrice),
    startsAt: body.startsAt === undefined && partial ? undefined : timeValue(body.startsAt, 'startsAt'),
    endsAt: body.endsAt === undefined && partial ? undefined : timeValue(body.endsAt, 'endsAt'),
    confirmed: confirmLoss(body),
  };
}

/**
 * Store promotions (Task 02). Only a STORE_MANAGER manages them, and only for the store assigned to
 * that account; ADMIN, STAFF and CUSTOMER are refused by the controller and again here.
 */
@Injectable()
export class PromotionsService {
  constructor(private readonly db: PrismaService) {}

  private async scope(tx: Prisma.TransactionClient, user: AuthenticatedUser) {
    const actor = await writeActor(tx, user);
    if (actor.role !== 'STORE_MANAGER') throw new ForbiddenException('Only the store manager manages promotions.');
    return { locationId: await activeLocation(tx, actor, undefined, true) };
  }

  private view(row: Row, regular: Prisma.Decimal | null, now: Date) {
    return {
      id: row.id,
      product: { id: row.product.id, sku: row.product.sku, name: row.product.name, unitName: row.product.baseUnit?.name ?? null },
      regularPrice: regular?.toString() ?? null,
      promoPrice: row.promoPrice.toString(),
      percentOff: regular ? percentOff(regular, row.promoPrice) : 0,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      endedEarlyAt: row.endedEarlyAt,
      status: promotionStatus(row, now),
      createdBy: row.createdBy.fullName,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private include = {
    product: { select: { id: true, sku: true, name: true, baseUnit: { select: { name: true } } } },
    createdBy: { select: { fullName: true } },
  } as const;

  async list(input: unknown, user: AuthenticatedUser) {
    const { query, page, pageSize, search } = listQuery(input, ['view']);
    const status = query.view === undefined ? 'all' : choiceValue(query.view, ['all', 'upcoming', 'active', 'ended'] as const, 'View');
    const now = new Date();
    return this.db.$transaction(async (tx) => {
      const { locationId } = await this.scope(tx, user);
      const t = now;
      const notEnded: Prisma.StorePromotionWhereInput = { endsAt: { gt: t }, OR: [{ endedEarlyAt: null }, { endedEarlyAt: { gt: t } }] };
      const where: Prisma.StorePromotionWhereInput = {
        locationId,
        ...(search ? { product: { name: { contains: search, mode: 'insensitive' } } } : {}),
        ...(status === 'upcoming' ? { ...notEnded, startsAt: { gt: t } }
          : status === 'active' ? { ...notEnded, startsAt: { lte: t } }
            : status === 'ended' ? { OR: [{ endsAt: { lte: t } }, { endedEarlyAt: { lte: t } }] }
              : {}),
      };
      const [rows, total] = await Promise.all([
        tx.storePromotion.findMany({ where, include: this.include, orderBy: [{ startsAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
        tx.storePromotion.count({ where }),
      ]);
      const settings = await tx.storeProduct.findMany({
        where: { locationId, productId: { in: rows.map((r) => r.productId) } }, select: { productId: true, sellingPrice: true },
      });
      const regular = new Map(settings.map((s) => [s.productId!, s.sellingPrice]));
      return { items: rows.map((r) => this.view(r, regular.get(r.productId) ?? null, now)), total, page, pageSize };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  /** Products the manager may discount: active and on sale at the manager's own store. */
  async options(user: AuthenticatedUser) {
    return this.db.$transaction(async (tx) => {
      const { locationId } = await this.scope(tx, user);
      const rows = await tx.storeProduct.findMany({
        where: { locationId, isActive: true, sellingPrice: { gt: 0 }, product: { isActive: true, deletedAt: null } },
        select: { sellingPrice: true, product: { select: { id: true, sku: true, name: true, baseUnit: { select: { name: true } } } } },
        orderBy: [{ product: { name: 'asc' } }, { id: 'asc' }],
      });
      return {
        locationId,
        items: rows.map((r) => ({ productId: r.product!.id, sku: r.product!.sku, name: r.product!.name,
          unitName: r.product!.baseUnit?.name ?? null, sellingPrice: r.sellingPrice.toString() })),
      };
    });
  }

  /** Shared checks for create and update; returns the regular price. */
  private async validate(tx: Prisma.TransactionClient, locationId: string, productId: string,
    data: { promoPrice: Prisma.Decimal; startsAt: Date; endsAt: Date; confirmed: boolean }, now: Date, ignoreId?: string) {
    // Serialize writers of the same store/product so two overlapping windows cannot both pass.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('promotion:' || ${locationId} || ':' || ${productId}))`;
    const setting = await tx.storeProduct.findFirst({
      where: { locationId, productId, isActive: true, sellingPrice: { gt: 0 }, product: { isActive: true, deletedAt: null } },
      select: { sellingPrice: true },
    });
    if (!setting) throw failure(400, 'PRODUCT_NOT_AVAILABLE_AT_STORE', 'Choose a product that is on sale at your store.');
    if (!data.promoPrice.lessThan(setting.sellingPrice))
      throw failure(400, 'PROMO_PRICE_NOT_LOWER', 'The promotion price must be lower than the current selling price.');
    if (!(data.endsAt > data.startsAt)) throw failure(400, 'INVALID_PROMO_TIME', 'The end time must be after the start time.');
    if (!(data.endsAt > now)) throw failure(400, 'INVALID_PROMO_TIME', 'The end time must be in the future.');
    if (data.endsAt.getTime() - data.startsAt.getTime() > MAX_DAYS * 86_400_000)
      throw failure(400, 'INVALID_PROMO_TIME', `A promotion lasts at most ${MAX_DAYS} days.`);
    const overlap = await tx.storePromotion.findFirst({
      where: {
        locationId, productId, ...(ignoreId ? { id: { not: ignoreId } } : {}),
        startsAt: { lt: data.endsAt }, endsAt: { gt: data.startsAt },
        OR: [{ endedEarlyAt: null }, { endedEarlyAt: { gt: data.startsAt } }],
      },
      select: { id: true },
    });
    if (overlap) throw failure(409, 'PROMOTION_OVERLAP', 'This product already has a promotion in that period at your store.');
    // Existing gross-loss rule: a price under the cost reference needs explicit confirmation.
    await storePriceRisk(tx, productId, locationId, data.promoPrice, data.confirmed);
    return setting.sellingPrice;
  }

  async create(input: unknown, user: AuthenticatedUser) {
    const parsed = parsePromotion(input, false);
    const now = new Date();
    if (parsed.startsAt!.getTime() < now.getTime() - START_GRACE_MS)
      throw failure(400, 'INVALID_PROMO_TIME', 'The start time cannot be in the past.');
    try {
      return await serializable(this.db, async (tx) => {
        const { locationId } = await this.scope(tx, user);
        const data = { promoPrice: parsed.promoPrice!, startsAt: parsed.startsAt!, endsAt: parsed.endsAt!, confirmed: parsed.confirmed };
        const regular = await this.validate(tx, locationId, parsed.productId!, data, now);
        const row = await tx.storePromotion.create({
          data: { id: randomUUID(), locationId, productId: parsed.productId!, promoPrice: data.promoPrice,
            startsAt: data.startsAt, endsAt: data.endsAt, createdById: user.id },
          include: this.include,
        });
        return this.view(row, regular, now);
      });
    } catch (error) {
      databaseError(error);
    }
  }

  private async owned(tx: Prisma.TransactionClient, id: string, locationId: string) {
    const row = await tx.storePromotion.findFirst({ where: { id, locationId }, include: this.include });
    // Another store's promotion is reported exactly like a missing one.
    if (!row) throw new NotFoundException('Promotion not found.');
    return row;
  }

  async update(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const parsed = parsePromotion(input, true);
    const now = new Date();
    try {
      return await serializable(this.db, async (tx) => {
        const { locationId } = await this.scope(tx, user);
        const current = await this.owned(tx, id, locationId);
        const status = promotionStatus(current, now);
        if (status === 'ENDED') throw failure(409, 'PROMOTION_ENDED', 'An ended promotion cannot be changed.');
        const startsAt = parsed.startsAt ?? current.startsAt;
        // A running promotion keeps its start: invoices already used it.
        if (status === 'ACTIVE' && startsAt.getTime() !== current.startsAt.getTime())
          throw failure(409, 'PROMOTION_STARTED', 'A running promotion keeps its start time.');
        if (status === 'UPCOMING' && parsed.startsAt && startsAt.getTime() < now.getTime() - START_GRACE_MS)
          throw failure(400, 'INVALID_PROMO_TIME', 'The start time cannot be in the past.');
        const data = { promoPrice: parsed.promoPrice ?? current.promoPrice, startsAt, endsAt: parsed.endsAt ?? current.endsAt, confirmed: parsed.confirmed };
        const regular = await this.validate(tx, locationId, current.productId, data, now, id);
        const row = await tx.storePromotion.update({
          where: { id }, data: { promoPrice: data.promoPrice, startsAt: data.startsAt, endsAt: data.endsAt }, include: this.include,
        });
        return this.view(row, regular, now);
      });
    } catch (error) {
      databaseError(error);
    }
  }

  /** Stop a running promotion now; the product returns to its regular price immediately. */
  async end(rawId: string, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const now = new Date();
    try {
      return await serializable(this.db, async (tx) => {
        const { locationId } = await this.scope(tx, user);
        const current = await this.owned(tx, id, locationId);
        const status = promotionStatus(current, now);
        if (status === 'UPCOMING') throw failure(409, 'PROMOTION_NOT_STARTED', 'Delete a promotion that has not started yet.');
        if (status === 'ENDED') throw failure(409, 'PROMOTION_ENDED', 'This promotion has already ended.');
        const row = await tx.storePromotion.update({ where: { id }, data: { endedEarlyAt: now }, include: this.include });
        const setting = await tx.storeProduct.findFirst({ where: { locationId, productId: row.productId }, select: { sellingPrice: true } });
        return this.view(row, setting?.sellingPrice ?? null, now);
      });
    } catch (error) {
      databaseError(error);
    }
  }

  /** Upcoming or ended promotions can be deleted; a running one must be ended first. Invoices keep their prices. */
  async remove(rawId: string, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const now = new Date();
    try {
      await serializable(this.db, async (tx) => {
        const { locationId } = await this.scope(tx, user);
        const current = await this.owned(tx, id, locationId);
        if (promotionStatus(current, now) === 'ACTIVE')
          throw failure(409, 'PROMOTION_ACTIVE', 'End the running promotion before deleting it.');
        await tx.storePromotion.delete({ where: { id } });
      });
    } catch (error) {
      databaseError(error);
    }
    return { deleted: true };
  }
}
