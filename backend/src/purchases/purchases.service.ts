import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { resolveLocationScope } from '../auth/location-scope';
import { bodyObject, optionalText, uuidValue } from '../common/validation';
import { decimalValue } from '../common/decimal';
import { databaseError } from '../common/database-errors';
import {
  activeLocation,
  creatorSelect,
  itemArray,
  locationSelect,
  money,
  operationProductSelect,
  operationQuery,
  referenceSearch,
  timestampValue,
  writeActor,
} from '../common/operations';
import { businessDate } from '../inventory/expiry';
import { checkPriceRisk, confirmLoss } from '../common/price-risk';
import { evaluateStock } from '../replenishment/evaluate-stock';
import { audit } from '../common/audit';
import { serializable } from '../common/database-errors';
import {
  adjustmentInput, apply, lineStates, lockPurchase, plan, presentState, record, replay, requireRevision,
  type DesiredLine,
} from './purchase-adjustments';

const summarySelect = {
  id: true,
  orderNumber: true,
  displayCode: true,
  importJobId: true,
  replenishmentRecommendationId: true,
  locationId: true,
  status: true,
  revision: true,
  cancelledAt: true,
  orderedAt: true,
  receivedAt: true,
  totalCost: true,
  note: true,
  createdAt: true,
  updatedAt: true,
  location: { select: locationSelect },
  creator: { select: creatorSelect },
} as const;
const detailSelect = {
  ...summarySelect,
  items: {
    orderBy: { id: 'asc' },
    select: {
      id: true,
      productId: true,
      purchaseQuantity: true,
      baseQuantity: true,
      unitCost: true,
      costPending: true,
      lotNumber: true,
      expiryDate: true,
      lineTotal: true,
      reversedAt: true,
      product: { select: operationProductSelect },
    },
  },
  adjustments: {
    orderBy: { createdAt: 'asc' },
    select: { id: true, kind: true, reason: true, createdAt: true, revisionBefore: true, revisionAfter: true,
      before: true, after: true, delta: true, actor: { select: creatorSelect } },
  },
} as const;

/** Soft-deleted purchase ids (raw SQL: the column is read the same way with or without a regenerated client). */
async function hiddenPurchaseIds(db: Prisma.TransactionClient | PrismaService, locationId?: string) {
  const rows = await db.$queryRaw<{ id: string }[]>(locationId
    ? Prisma.sql`SELECT id FROM purchase_orders WHERE deleted_at IS NOT NULL AND location_id = ${locationId}::uuid`
    : Prisma.sql`SELECT id FROM purchase_orders WHERE deleted_at IS NOT NULL`);
  return rows.map((r) => r.id);
}
async function isHidden(db: Prisma.TransactionClient | PrismaService, id: string) {
  const rows = await db.$queryRaw<{ hidden: boolean }[]>(
    Prisma.sql`SELECT deleted_at IS NOT NULL AS hidden FROM purchase_orders WHERE id = ${id}::uuid`);
  return rows[0]?.hidden === true;
}

@Injectable()
export class PurchasesService {
  constructor(private readonly prisma: PrismaService) {}
  async list(input: unknown, user: AuthenticatedUser) {
    const q = operationQuery(input, ['DRAFT', 'RECEIVED', 'CANCELLED']);
    const locationId = resolveLocationScope(user, q.requestedLocation);
    const where: Prisma.PurchaseOrderWhereInput = {
      ...(locationId ? { locationId } : {}),
      ...(q.status ? { status: q.status } : {}),
      orderedAt: q.timestampRange,
      ...(q.search ? (referenceSearch(q.search, 'PN', 'orderNumber') as Prisma.PurchaseOrderWhereInput) : {}),
    };
    return this.prisma.$transaction(
      async (tx) => {
        const hidden = await hiddenPurchaseIds(tx, locationId);
        if (hidden.length) where.id = { notIn: hidden };
        const items = await tx.purchaseOrder.findMany({
          where,
          select: summarySelect,
          orderBy: [{ orderedAt: 'desc' }, { id: 'desc' }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        });
        const total = await tx.purchaseOrder.count({ where });
        return { items, total, page: q.page, pageSize: q.pageSize };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async detail(rawId: string, user: AuthenticatedUser) {
    const locationId = resolveLocationScope(user);
    const row = await this.prisma.purchaseOrder.findFirst({
      where: { id: uuidValue(rawId), ...(locationId ? { locationId } : {}) },
      select: detailSelect,
    });
    if (!row || (await isHidden(this.prisma, row.id))) throw new NotFoundException('Purchase order not found.');
    // What can still be changed on a received purchase, per line and its own lot.
    const adjustability = row.status === 'RECEIVED'
      ? (await this.prisma.$transaction((tx) => lineStates(tx, row.id, false))).map(presentState)
      : null;
    return { ...row, adjustability };
  }
  /** Validate one purchase line; whole units for countable units, no expiry (retired). */
  private async parseLine(
    tx: Prisma.TransactionClient,
    value: unknown,
    locationId: string,
    confirmed: boolean,
    allowUnknownCost = false,
    keys: string[] = [],
  ) {
    const item = bodyObject(value, ['productId', 'purchaseQuantity', 'unitCost', 'lotNumber', 'expiryDate', ...keys]);
    if (item.expiryDate != null && item.expiryDate !== '')
      throw new BadRequestException({ code: 'EXPIRY_TRACKING_RETIRED', message: 'Expiry dates are no longer recorded on purchases.' });
    const productId = uuidValue(item.productId);
    const product = await tx.product.findFirst({
      where: { id: productId, isActive: true, deletedAt: null },
      include: { purchaseUnit: true, baseUnit: true },
    });
    if (!product?.purchaseToBaseRatio || !product.baseUnitId || !product.purchaseUnitId)
      throw new BadRequestException(
        'Select an active product with valid units and conversion ratio.',
      );
    const purchaseQuantity = decimalValue(item.purchaseQuantity, 'Purchase quantity', 4, true);
    if (product.purchaseUnit?.allowFraction === false && !purchaseQuantity.isInteger())
      throw new BadRequestException({ code: 'WHOLE_QUANTITY_REQUIRED', field: 'purchaseQuantity', message: 'This unit is counted in whole numbers.' });
    const baseQuantity = decimalValue(
      purchaseQuantity.mul(product.purchaseToBaseRatio).toFixed(),
      'Converted base quantity',
      4,
      true,
    );
    if (product.baseUnit?.allowFraction === false && !baseQuantity.isInteger())
      throw new BadRequestException({ code: 'WHOLE_QUANTITY_REQUIRED', field: 'purchaseQuantity', message: 'The converted quantity must be a whole number of base units.' });
    const costPending = allowUnknownCost && item.unitCost == null;
    const unitCost = costPending ? new Prisma.Decimal(0) : decimalValue(item.unitCost, 'Cost per purchase unit', 2);
    const setting = await tx.storeProduct.findUnique({ where: { locationId_productId: { locationId, productId } } });
    if (!costPending) checkPriceRisk(setting?.sellingPrice, unitCost.div(product.purchaseToBaseRatio), confirmed);
    return {
      raw: item,
      ratio: product.purchaseToBaseRatio,
      line: {
        productId,
        purchaseQuantity,
        baseQuantity,
        unitCost,
        costPending,
        lotNumber: optionalText(item.lotNumber ?? null, 'Lot number', 100),
        expiryDate: null,
        lineTotal: money(purchaseQuantity.mul(unitCost), 'Line total'),
      },
    };
  }
  async prepareDraft(
    tx: Prisma.TransactionClient,
    input: unknown,
    actor: Pick<AuthenticatedUser, 'role' | 'locationId'>,
    allowUnknownCost = false,
  ) {
    const body = bodyObject(input, ['locationId', 'orderedAt', 'note', 'items', 'confirmLoss', 'expectedRevision']);
    const confirmed = confirmLoss(body);
    const locationId = await activeLocation(
      tx,
      actor,
      body.locationId === undefined ? undefined : uuidValue(body.locationId),
    );
    const orderedAt = timestampValue(body.orderedAt, 'Order date');
    const note = optionalText(body.note ?? null, 'Note', 4000);
    const items = [];
    for (const value of itemArray(body.items))
      items.push((await this.parseLine(tx, value, locationId, confirmed, allowUnknownCost)).line);
    const totalCost = items.some((i) => i.costPending) ? null : money(
      items.reduce((sum, item) => sum.add(item.lineTotal), new Prisma.Decimal(0)),
      'Total cost',
    );
    const expectedRevision = body.expectedRevision === undefined ? undefined : Number(body.expectedRevision);
    if (expectedRevision !== undefined && (!Number.isInteger(expectedRevision) || expectedRevision < 0))
      throw new BadRequestException('Expected revision must be a whole number.');
    return { locationId, orderedAt, note, totalCost, items, expectedRevision };
  }
  async create(input: unknown, user: AuthenticatedUser) {
    try {
      return await this.prisma.$transaction((tx) => this.createDraft(tx, input, user), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 15000,
      });
    } catch (error) {
      databaseError(error);
    }
  }
  async createDraft(
    tx: Prisma.TransactionClient,
    input: unknown,
    user: AuthenticatedUser,
    replenishmentRecommendationId?: string,
  ) {
    const actor = await writeActor(tx, user);
    const draft = await this.prepareDraft(tx, input, actor, !!replenishmentRecommendationId);
    return this.saveDraft(tx, draft, user.id, `PO-${randomUUID()}`, replenishmentRecommendationId);
  }
  async saveDraft(
    tx: Prisma.TransactionClient,
    draft: Awaited<ReturnType<PurchasesService['prepareDraft']>>,
    userId: string,
    orderNumber: string,
    replenishmentRecommendationId?: string,
  ) {
    // The revision check happens in update(); saving only needs the document fields.
    const { items, locationId, orderedAt, note, totalCost } = draft;
    const data = { locationId, orderedAt, note, totalCost };
    const order = await tx.purchaseOrder.create({
      data: {
        ...data,
        replenishmentRecommendationId,
        orderNumber,
        status: 'DRAFT',
        createdBy: userId,
        createdAt: new Date(),
        items: { create: items },
      },
      select: detailSelect,
    });
    await evaluateStock(tx, data.locationId, items.map((i) => i.productId), `draft:${order.id}`);
    return order;
  }
  async update(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const actor = await writeActor(tx, user);
          const locationId = resolveLocationScope(actor);
          const current = await tx.purchaseOrder.findFirst({
            where: { id, ...(locationId ? { locationId } : {}) },
            include: { items: true },
          });
          if (!current) throw new NotFoundException('Purchase order not found.');
          this.requireDraft(current.status);
          const { items, expectedRevision, ...data } = await this.prepareDraft(tx, input, actor);
          if (expectedRevision !== undefined) requireRevision(current.revision, expectedRevision);
          if (current.replenishmentRecommendationId) {
            const recommendation = await tx.replenishmentRecommendation.findUniqueOrThrow({
              where: { id: current.replenishmentRecommendationId },
            });
            if (
              data.locationId !== recommendation.locationId ||
              items.length !== 1 ||
              items[0]!.productId !== recommendation.productId
            ) {
              throw new BadRequestException(
                'A linked recommendation purchase must retain its store and single product.',
              );
            }
          }
          await tx.purchaseOrderItem.deleteMany({ where: { purchaseOrderId: id } });
          const saved = await tx.purchaseOrder.update({
            where: { id },
            data: { ...data, revision: { increment: 1 }, items: { create: items } },
            select: detailSelect,
          });
          await evaluateStock(tx, data.locationId, items.map((i) => i.productId), `draft:${id}:${saved.updatedAt.getTime()}`);
          if (current.locationId) await evaluateStock(tx, current.locationId, current.items.flatMap((i) => i.productId ? [i.productId] : []), `draft-old:${id}:${saved.updatedAt.getTime()}`);
          return saved;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
      );
    } catch (error) {
      databaseError(error);
    }
  }
  // Provenance (imported or not) no longer locks a document; its real state and lots decide.
  private requireDraft(status: string) {
    if (status !== 'DRAFT')
      throw new ConflictException({
        code: status === 'RECEIVED' ? 'PURCHASE_ALREADY_RECEIVED' : 'PURCHASE_NOT_DRAFT',
        message: 'Only a draft purchase order can be changed.',
      });
  }
  async receive(rawId: string, input: unknown, user: AuthenticatedUser) {
    const body = bodyObject(input ?? {}, ['confirmLoss']);
    const confirmed = confirmLoss(body);
    const id = uuidValue(rawId);
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const actor = await writeActor(tx, user);
          const scope = resolveLocationScope(actor);
          const order = await tx.purchaseOrder.findFirst({
            where: { id, ...(scope ? { locationId: scope } : {}) },
            include: { items: { orderBy: { id: 'asc' } } },
          });
          if (!order) throw new NotFoundException('Purchase order not found.');
          this.requireDraft(order.status);
          const locationId = await activeLocation(tx, actor, order.locationId ?? undefined);
          if (!order.items.length)
            throw new BadRequestException('A purchase order requires at least one item.');
          const now = new Date();
          const today = new Date(businessDate(now));
          const claimed = await tx.purchaseOrder.updateMany({
            where: { id, status: 'DRAFT' },
            data: { status: 'RECEIVED', receivedAt: now, revision: { increment: 1 } },
          });
          if (claimed.count !== 1)
            throw new ConflictException({
              code: 'PURCHASE_NOT_DRAFT',
              message: 'This order changed. Refresh before receiving.',
            });
          for (const item of order.items) {
            if (item.costPending) throw new BadRequestException('Nhập và lưu giá nhập thực tế trước khi nhận hàng.');
            const product =
              item.productId &&
              (await tx.product.findFirst({
                // Existing orders remain receivable after a product is discontinued.
                where: { id: item.productId, deletedAt: null },
              }));
            if (!product)
              throw new BadRequestException('All purchase items must reference existing products.');
            const setting = await tx.storeProduct.findUnique({ where: { locationId_productId: { locationId, productId: product.id } } });
            checkPriceRisk(setting?.sellingPrice, item.unitCost.mul(item.purchaseQuantity).div(item.baseQuantity), confirmed);
            const lotNumber = item.lotNumber ?? `LOT-${item.id}`;
            const unitCost = money(
              item.unitCost.mul(item.purchaseQuantity).div(item.baseQuantity),
              'Cost per base unit',
            );
            await tx.inventoryLot.create({
              data: {
                locationId,
                productId: product.id,
                lotNumber,
                quantityOnHand: item.baseQuantity,
                unitCost,
                receivedDate: today,
                expiryDate: item.expiryDate,
                purchaseOrderItemId: item.id,
                createdAt: now,
              },
            });
            if (!item.lotNumber)
              await tx.purchaseOrderItem.update({ where: { id: item.id }, data: { lotNumber } });
          }
          await evaluateStock(tx, locationId, order.items.flatMap((i) => i.productId ? [i.productId] : []), `receive:${id}`);
          return tx.purchaseOrder.findUniqueOrThrow({ where: { id }, select: detailSelect });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
      );
    } catch (error) {
      databaseError(error);
    }
  }
  /** DRAFT: cancel without stock effect. RECEIVED: reverse every line, only if all are provable. */
  async cancel(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const body = (input ?? {}) as Record<string, unknown>;
    const received = body.reason !== undefined || body.idempotencyKey !== undefined || body.expectedRevision !== undefined;
    if (received) return this.reverseReceived(id, input, user);
    bodyObject(input ?? {}, []);
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const actor = await writeActor(tx, user);
          const locationId = resolveLocationScope(actor);
          const current = await tx.purchaseOrder.findFirst({
            where: { id, ...(locationId ? { locationId } : {}) },
          });
          if (!current) throw new NotFoundException('Purchase order not found.');
          if (current.status === 'RECEIVED')
            throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Cancelling a received purchase requires a reason, request key and revision.' });
          this.requireDraft(current.status);
          const cancelled = await tx.purchaseOrder.update({
            where: { id },
            data: { status: 'CANCELLED', cancelledAt: new Date(), revision: { increment: 1 } },
            select: detailSelect,
          });
          if (current.locationId) await evaluateStock(tx, current.locationId, cancelled.items.flatMap((i) => i.productId ? [i.productId] : []), `cancel:${id}`);
          return cancelled;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      databaseError(error);
    }
  }

  /**
   * Delete a purchase from the purchase screens. A draft must be cancelled first.
   * - Cancelled draft that never touched stock and has no recommendation/import link: hard delete.
   * - Everything else (received, cancelled after receiving, linked drafts): soft delete. The order
   *   is only hidden; stock, lots, adjustments, reports and recommendation history stay unchanged.
   */
  async remove(rawId: string, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    try {
      return await serializable(this.prisma, async (tx) => {
        const actor = await writeActor(tx, user);
        const scope = resolveLocationScope(actor);
        await lockPurchase(tx, id);
        const current = await tx.purchaseOrder.findFirst({
          where: { id, ...(scope ? { locationId: scope } : {}) },
          include: { items: true, _count: { select: { adjustments: true } } },
        });
        if (!current || (await isHidden(tx, id))) throw new NotFoundException('Purchase order not found.');
        if (current.status === 'DRAFT')
          throw new ConflictException({ code: 'PURCHASE_CANCEL_FIRST', message: 'Cancel the draft before deleting it.' });
        const hard = current.status === 'CANCELLED' && !current.receivedAt && !current._count.adjustments
          && !current.replenishmentRecommendationId && !current.importJobId;
        const details = {
          orderNumber: current.orderNumber, displayCode: current.displayCode, status: current.status,
          locationId: current.locationId,
          items: current.items.map((i) => ({ productId: i.productId, purchaseQuantity: i.purchaseQuantity.toFixed(), unitCost: i.unitCost.toFixed() })),
        };
        if (hard) {
          await tx.purchaseOrderItem.deleteMany({ where: { purchaseOrderId: id } });
          await tx.purchaseOrder.delete({ where: { id } });
          await audit(tx, user.id, 'PURCHASE_DRAFT_DELETED', id, details);
          return { deleted: true, mode: 'HARD' as const };
        }
        await tx.$executeRaw(Prisma.sql`UPDATE purchase_orders SET deleted_at = now(), revision = revision + 1 WHERE id = ${id}::uuid`);
        await audit(tx, user.id, 'PURCHASE_HIDDEN', id, details);
        return { deleted: true, mode: 'SOFT' as const };
      });
    } catch (error) {
      databaseError(error);
    }
  }

  async adjust(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const request = adjustmentInput(input, false);
    const confirmed = confirmLoss(request.body);
    return this.runAdjustment(id, user, request, 'ADJUST', async (tx, order, states) => {
      const desired: DesiredLine[] = [];
      const ratios = new Map<string, Prisma.Decimal>();
      for (const value of itemArray(request.body.items)) {
        const parsed = await this.parseLine(tx, value, order.locationId!, confirmed, false, ['id']);
        const lineId = parsed.raw.id === undefined || parsed.raw.id === null ? undefined : uuidValue(parsed.raw.id);
        desired.push({ id: lineId, productId: parsed.line.productId, purchaseQuantity: parsed.line.purchaseQuantity, unitCost: parsed.line.unitCost });
        ratios.set(parsed.line.productId, parsed.ratio);
      }
      const note = request.body.note === undefined ? order.note : optionalText(request.body.note ?? null, 'Note', 4000);
      return { ...plan(states, desired, ratios), ratios, note };
    });
  }

  private reverseReceived(id: string, input: unknown, user: AuthenticatedUser) {
    const request = adjustmentInput(input, true);
    return this.runAdjustment(id, user, request, 'CANCEL', (_tx, order, states) =>
      Promise.resolve({ ...plan(states, [], new Map()), ratios: new Map<string, Prisma.Decimal>(), note: order.note }));
  }

  private async runAdjustment(
    id: string,
    user: AuthenticatedUser,
    request: ReturnType<typeof adjustmentInput>,
    kind: 'ADJUST' | 'CANCEL',
    build: (tx: Prisma.TransactionClient, order: { id: string; locationId: string | null; note: string | null },
      states: Awaited<ReturnType<typeof lineStates>>) => Promise<ReturnType<typeof plan> & { ratios: Map<string, Prisma.Decimal>; note: string | null }>,
  ) {
    try {
      return await serializable(this.prisma, async (tx) => {
        const actor = await writeActor(tx, user);
        const scope = resolveLocationScope(actor);
        const previous = await replay(tx, request.idempotencyKey, id, request.requestHash);
        if (previous) return tx.purchaseOrder.findUniqueOrThrow({ where: { id }, select: detailSelect });
        await lockPurchase(tx, id);
        const order = await tx.purchaseOrder.findFirst({ where: { id, ...(scope ? { locationId: scope } : {}) } });
        if (!order || (await isHidden(tx, id))) throw new NotFoundException('Purchase order not found.');
        if (order.status !== 'RECEIVED')
          throw new ConflictException({ code: 'PURCHASE_NOT_RECEIVED', message: 'Only a received purchase can be adjusted with a reason.' });
        requireRevision(order.revision, request.expectedRevision);
        const locationId = await activeLocation(tx, actor, order.locationId ?? undefined);
        const before = await lineStates(tx, id, true);
        const result = await build(tx, order, before);
        if (result.problems.length)
          throw new ConflictException({
            code: 'PURCHASE_ADJUSTMENT_UNSAFE',
            message: 'Some lines cannot be changed safely. Nothing was changed.',
            lines: result.problems,
            adjustability: before.map(presentState),
          });
        const changes = result.lines.filter((l) => l.action !== 'KEEP');
        if (!changes.length && result.note === order.note)
          throw new BadRequestException({ code: 'NO_CHANGES', message: 'Nothing changed in this purchase.' });
        if (kind === 'ADJUST' && !result.lines.some((l) => l.action !== 'REVERSE'))
          throw new BadRequestException({ code: 'USE_CANCEL', message: 'To reverse every line, cancel the purchase with a reason.' });
        const now = new Date();
        const delta = await apply(tx, id, locationId, result.lines, result.ratios, new Date(businessDate(now)), now);
        const active = await tx.purchaseOrderItem.findMany({ where: { purchaseOrderId: id, reversedAt: null } });
        await tx.purchaseOrder.update({ where: { id }, data: {
          note: result.note,
          revision: { increment: 1 },
          ...(kind === 'CANCEL'
            ? { status: 'CANCELLED', cancelledAt: now }
            : { totalCost: money(active.reduce((sum, i) => sum.add(i.lineTotal), new Prisma.Decimal(0)), 'Total cost') }),
        } });
        const after = await lineStates(tx, id, false);
        const adjustment = await record(tx, {
          purchaseOrderId: id, kind, reason: request.reason, actorId: user.id, idempotencyKey: request.idempotencyKey,
          requestHash: request.requestHash, revisionBefore: order.revision, before, after, delta,
          note: { before: order.note, after: result.note },
        });
        const products = [...new Set([...before, ...after].flatMap((l) => (l.productId ? [l.productId] : []))
          .concat(result.lines.flatMap((l) => (l.desired ? [l.desired.productId] : []))))];
        await evaluateStock(tx, locationId, products, `adjust:${adjustment.id}`);
        return tx.purchaseOrder.findUniqueOrThrow({ where: { id }, select: detailSelect });
      });
    } catch (error) {
      databaseError(error, 'This request key was already used.');
    }
  }
}
