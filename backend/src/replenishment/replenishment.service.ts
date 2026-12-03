import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { resolveLocationScope } from '../auth/location-scope';
import {
  bodyObject,
  choiceValue,
  optionalText,
  requiredText,
  uuidValue,
} from '../common/validation';
import { decimalValue } from '../common/decimal';
import { activeLocation, operationQuery, locationSelect, writeActor } from '../common/operations';
import { databaseError, serializable } from '../common/database-errors';
import { purchaseReference } from '../common/price-risk';
import { businessDate } from '../inventory/expiry';
import { AlertsService } from '../alerts/alerts.service';
import { PurchasesService } from '../purchases/purchases.service';
import { recommendedQuantity, stockSnapshot } from './stock-snapshot';
import { demandWindow } from '../forecasts/forecast-period';
import { currentRecommendation, recommendationOrder } from './current-recommendation';
import { evaluateStock, lockPair } from './evaluate-stock';

const include = {
  location: { select: locationSelect },
  product: {
    select: {
      id: true,
      sku: true,
      name: true,
      imageKey: true,
      imagePath: true,
      purchaseToBaseRatio: true,
      baseUnit: { select: { code: true, name: true, symbol: true, allowFraction: true } },
      purchaseUnit: { select: { code: true, name: true, symbol: true } },
    },
  },
  forecast: {
    select: {
      predictedQuantity: true,
      periodStart: true,
      periodEnd: true,
      createdAt: true,
      run: { select: { modelVersion: true, metrics: true } },
    },
  },
  purchaseOrder: { select: { id: true, orderNumber: true, displayCode: true, status: true } },
  monthlyBasis: {
    select: {
      id: true, periodStart: true, receivedQuantity: true, soldQuantity: true, baseQuantity: true, rule: true,
      receiptsWithoutDate: true, revisedReceivedQuantity: true, revisedSoldQuantity: true, revisedBaseQuantity: true, revisedAt: true,
    },
  },
} as const;
type Row = Prisma.ReplenishmentRecommendationGetPayload<{ include: typeof include }>;
function present(row: Row) {
  const approved =
    row.decisionStatus === 'ADJUSTED' ? row.managerQuantity : row.recommendedQuantity;
  const ratio = row.product.purchaseToBaseRatio;
  const purchaseQuantity = approved && ratio?.gt(0) ? approved.div(ratio).ceil() : null;
  const metrics = row.forecast?.run.metrics as { usageMode?: string; dataSource?: string } | null;
  return {
    ...row,
    usageMode: metrics?.usageMode ?? 'SYNTHETIC_DEMO',
    dataSource: row.source === 'STOCK_THRESHOLD' ? 'CURRENT_STOCK' : metrics?.dataSource ?? 'SYNTHETIC',
    realWorldAccuracyVerified: false,
    forecast: {
      ...row.forecast,
      run: { modelVersion: row.forecast?.run.modelVersion ?? 'Ngưỡng tồn kho (không chạy dự báo mới)' },
      createdAt: row.forecast?.createdAt ?? row.createdAt,
      predictedQuantity: row.demandQuantitySnapshot ?? row.forecast?.predictedQuantity ?? null,
      periodStart: row.demandPeriodStart ?? row.forecast?.periodStart ?? row.createdAt,
      periodEnd: row.demandPeriodEnd ?? row.forecast?.periodEnd ?? row.createdAt,
    },
    incomingPolicy: row.incomingPolicy ?? 'DRAFT_INCLUDED',
    // Which rule produced the actionable quantity. Rules are not AI forecasts.
    basis: basisOf(row),
    expectedPurchaseQuantity: purchaseQuantity?.toFixed() ?? null,
    expectedBaseQuantity: purchaseQuantity && ratio ? purchaseQuantity.mul(ratio).toFixed() : null,
  };
}
function basisOf(row: Pick<Row, 'source' | 'recommendedQuantity' | 'thresholdQuantity' | 'monthlyRemainingQuantity' | 'incomingPolicy'>) {
  if (!row.incomingPolicy) return row.source === 'FORECAST' ? 'FORECAST' : 'THRESHOLD';
  const quantity = row.recommendedQuantity;
  const monthly = !!row.monthlyRemainingQuantity?.gt(0) && row.monthlyRemainingQuantity.eq(quantity);
  const threshold = !!row.thresholdQuantity?.gt(0) && row.thresholdQuantity.eq(quantity);
  if (monthly && threshold) return 'MONTHLY_AND_THRESHOLD';
  if (monthly) return 'MONTHLY';
  if (threshold) return 'THRESHOLD';
  return row.source === 'FORECAST' && quantity.gt(0) ? 'FORECAST' : 'NONE';
}
@Injectable()
export class ReplenishmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: AlertsService,
    private readonly purchases: PurchasesService,
  ) {}
  private async presentPrice(tx: Prisma.TransactionClient, row: Row) {
    const result = present(row);
    const config = await tx.storeProduct.findUnique({ where: { locationId_productId: { locationId: row.locationId, productId: row.productId } } });
    const reference = await purchaseReference(tx, row.productId, row.locationId);
    const cost = reference && row.product.purchaseToBaseRatio?.gt(0)
      ? reference.baseCost.mul(row.product.purchaseToBaseRatio).toDecimalPlaces(2) : null;
    return { ...result, sellingPrice: config?.sellingPrice ?? null,
      suggestedUnitCost: cost, referenceBaseCost: reference?.baseCost ?? null,
      priceSource: reference ? { scope: reference.scope, location: reference.location, date: reference.date } : null,
      estimatedTotalCost: cost && result.expectedPurchaseQuantity ? cost.mul(result.expectedPurchaseQuantity).toDecimalPlaces(2) : null,
      grossDifference: reference && config ? config.sellingPrice.sub(reference.baseCost) : null,
    };
  }
  async list(input: unknown, user: AuthenticatedUser) {
    const q = operationQuery(input, ['PENDING', 'ACCEPTED', 'ADJUSTED', 'REJECTED'], ['view']);
    const view = q.query.view === undefined ? 'pending' : choiceValue(q.query.view, ['pending', 'history', 'all'], 'View');
    const locationId = resolveLocationScope(user, q.requestedLocation);
    return this.prisma.$transaction(async (tx) => {
    const active = await tx.storeProduct.findMany({ where: {
      ...(locationId ? { locationId } : {}), isActive: true,
      product: { isActive: true, deletedAt: null }, location: { isActive: true, deletedAt: null, locationType: 'STORE' },
    }, select: { locationId: true, productId: true } });
    const current = await tx.replenishmentRecommendation.findMany({
      where: locationId ? { locationId } : {},
      distinct: ['locationId', 'productId'], orderBy: recommendationOrder,
      select: { id: true, decisionStatus: true },
    });
    const where: Prisma.ReplenishmentRecommendationWhereInput = {
      hiddenAt: null,
      AND: [
        { OR: [{ decisionStatus: { not: 'PENDING' } }, { id: { in: current.filter((r) => r.decisionStatus === 'PENDING').map((r) => r.id) } }] },
        ...(view === 'pending' ? [{ decisionStatus: 'PENDING', recommendedQuantity: { gt: 0 } }] : view === 'history' ? [{ decisionStatus: { not: 'PENDING' } }] : []),
        { OR: [{ decisionStatus: { not: 'PENDING' } }, { OR: active.map((p) => ({ locationId: p.locationId!, productId: p.productId! })) }] },
      ],
      ...(locationId ? { locationId } : {}),
      ...(q.status ? { decisionStatus: q.status } : {}),
      ...(q.search
        ? {
            product: {
              OR: [
                { name: { contains: q.search, mode: 'insensitive' } },
                { sku: { contains: q.search, mode: 'insensitive' } },
              ],
            },
          }
        : {}),
    };
    const items: Awaited<ReturnType<ReplenishmentService['presentPrice']>>[] = [];
    for (const row of await tx.replenishmentRecommendation.findMany({
            where,
            include,
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            skip: (q.page - 1) * q.pageSize,
            take: q.pageSize,
          })) items.push(await this.presentPrice(tx, row));
    return {
        items,
        total: await tx.replenishmentRecommendation.count({ where }),
        page: q.page,
        pageSize: q.pageSize,
        summary: {
          pending: await tx.replenishmentRecommendation.count({
            where: { AND: [where, { decisionStatus: 'PENDING' }] },
          }),
          approved: await tx.replenishmentRecommendation.count({
            where: {
              AND: [
                where,
                { decisionStatus: { in: ['ACCEPTED', 'ADJUSTED'] }, purchaseOrder: null },
              ],
            },
          }),
          linked: await tx.replenishmentRecommendation.count({
            where: { AND: [where, { purchaseOrder: { isNot: null } }] },
          }),
          rejected: await tx.replenishmentRecommendation.count({
            where: { AND: [where, { decisionStatus: 'REJECTED' }] },
          }),
        },
      };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async detail(rawId: string, user: AuthenticatedUser) {
    const scope = resolveLocationScope(user);
    const row = await this.prisma.replenishmentRecommendation.findFirst({
      where: { id: uuidValue(rawId), ...(scope ? { locationId: scope } : {}) },
      include,
    });
    if (!row) throw new NotFoundException('Recommendation not found.');
    return this.prisma.$transaction((tx) => this.presentPrice(tx, row));
  }
  async generate(input: unknown, user: AuthenticatedUser) {
    const body = bodyObject(input, ['forecastRunId', 'locationId']);
    const forecastRunId = uuidValue(body.forecastRunId);
    try {
      return await serializable(this.prisma,
        async (tx) => {
          const actor = await writeActor(tx, user);
          const scope = resolveLocationScope(
            actor,
            body.locationId === undefined ? undefined : uuidValue(body.locationId),
          );
          const run = await tx.forecastRun.findFirst({
            where: {
              id: forecastRunId,
              status: 'COMPLETED',
              ...(scope ? { forecasts: { some: { locationId: scope } } } : {}),
            },
          });
          if (!run)
            throw new NotFoundException('Chọn một kết quả dự báo đã hoàn tất của cửa hàng.');
          const forecasts = await tx.demandForecast.findMany({
            where: { forecastRunId, ...(scope ? { locationId: scope } : {}) },
            orderBy: { periodStart: 'asc' },
            distinct: ['locationId', 'productId'],
          });
          let created = 0;
          let reused = 0;
          let skipped = 0;
          for (const forecast of forecasts) {
            const usedForecast = await tx.replenishmentRecommendation.findFirst({ where: { demandForecastId: forecast.id } });
            const current = await currentRecommendation(tx, forecast.locationId, forecast.productId);
            if (usedForecast || current?.decisionStatus === 'PENDING') {
              reused++;
              continue;
            }
            const config = await tx.storeProduct.findFirst({
              where: {
                locationId: forecast.locationId,
                productId: forecast.productId,
                isActive: true,
                location: { isActive: true, deletedAt: null, locationType: 'STORE' },
                product: { isActive: true, deletedAt: null },
              },
              include: { product: { include: { baseUnit: true } } },
            });
            const demand = demandWindow(
              run.dailyPredictions,
              forecast.locationId,
              forecast.productId,
              businessDate(),
              30,
            );
            if (!config?.product || !demand) {
              skipped++;
              continue;
            }
            const stock = await stockSnapshot(
              tx,
              forecast.locationId,
              forecast.productId,
              !!config.product.trackExpiry,
            );
            const safety = config.safetyStock ?? new Prisma.Decimal(0);
            const rawRecommendation = recommendedQuantity(
              demand.quantity,
              safety,
              stock.current,
              stock.committedIncoming,
            );
            const recommendation =
              config.product.baseUnit?.allowFraction === false
                ? rawRecommendation.ceil()
                : rawRecommendation;
            await tx.replenishmentRecommendation.create({
              data: {
                demandForecastId: forecast.id,
                pendingKey: `${forecast.locationId}/${forecast.productId}`,
                locationId: forecast.locationId,
                productId: forecast.productId,
                currentStockSnapshot: stock.current,
                incomingStockSnapshot: stock.committedIncoming,
                safetyStockSnapshot: safety,
                demandQuantitySnapshot: demand.quantity,
                demandPeriodStart: new Date(demand.start),
                demandPeriodEnd: new Date(demand.end),
                recommendedQuantity: recommendation,
                decisionStatus: 'PENDING',
              },
            });
            // The forecast stays a reference; the actionable quantity never drops below the
            // threshold/monthly rules (no additive double counting).
            await evaluateStock(tx, forecast.locationId, [forecast.productId], `forecast:${forecast.id}`);
            created++;
          }
          await this.alerts.evaluateTx(tx, scope);
          return {
            created,
            reused,
            skipped,
            operationalDays: 30,
            incomingPolicy: 'COMMITTED_LINKED_DRAFTS',
          };
        },
      );
    } catch (e) {
      databaseError(e, 'Recommendations changed. Refresh before trying again.');
    }
  }
  async decide(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const body = bodyObject(input, ['decision', 'managerQuantity', 'reason', 'unitCost', 'confirmLoss', 'expectedQuantity']);
    const expectedQuantity = body.expectedQuantity === undefined ? null : decimalValue(body.expectedQuantity, 'Expected quantity', 4);
    const decisionStatus = choiceValue(
      body.decision,
      ['ACCEPTED', 'ADJUSTED', 'REJECTED'],
      'Decision',
    );
    const managerQuantity =
      decisionStatus === 'ADJUSTED'
        ? decimalValue(body.managerQuantity, 'Adjusted base quantity', 4)
        : null;
    if (decisionStatus !== 'ADJUSTED' && body.managerQuantity !== undefined)
      throw new BadRequestException('Quantity is only supported when adjusting.');
    const decisionNote =
      decisionStatus === 'ADJUSTED'
        ? requiredText(body.reason, 'Adjustment reason', 4000)
        : optionalText(body.reason ?? null, 'Reason', 4000);
    try {
      if (decisionStatus !== 'REJECTED') {
        // Re-check stock, committed incoming and the monthly basis before approval. Committed
        // separately so a changed quantity stays visible after the approval is refused.
        await serializable(this.prisma, async (tx) => {
          const scope = resolveLocationScope(await writeActor(tx, user));
          const row = await tx.replenishmentRecommendation.findFirst({ where: { id, ...(scope ? { locationId: scope } : {}) } });
          if (row?.decisionStatus !== 'PENDING') return;
          if ((await currentRecommendation(tx, row.locationId, row.productId))?.id === row.id)
            await evaluateStock(tx, row.locationId, [row.productId], `decision:${row.id}`);
        });
      }
      return await serializable(this.prisma,
        async (tx) => {
          const actor = await writeActor(tx, user);
          const scope = resolveLocationScope(actor);
          const row = await tx.replenishmentRecommendation.findFirst({
            where: { id, ...(scope ? { locationId: scope } : {}) },
            include,
          });
          if (!row) throw new NotFoundException('Recommendation not found.');
          // Same lock order as stock evaluation (pair lock before recommendation rows): no deadlock.
          await lockPair(tx, row.locationId, row.productId);
          await activeLocation(tx, actor, row.locationId, true);
          if (
            managerQuantity &&
            row.product.baseUnit?.allowFraction === false &&
            !managerQuantity.isInteger()
          ) {
            throw new BadRequestException('Đơn vị đếm yêu cầu số lượng điều chỉnh là số nguyên.');
          }
          if (row.decisionStatus !== 'PENDING') {
            if (
              row.decisionStatus === decisionStatus &&
              row.managerQuantity?.toFixed() === managerQuantity?.toFixed() &&
              row.decisionNote === decisionNote
            )
              return present(row);
            throw new ConflictException(
              'This recommendation already has a decision. Refresh to review it.',
            );
          }
          const current = await currentRecommendation(tx, row.locationId, row.productId);
          if (current?.id !== row.id)
            throw new ConflictException('A newer recommendation supersedes this record. Refresh the pending list.');
          if (decisionStatus === 'ACCEPTED' && !row.recommendedQuantity.gt(0))
            throw new ConflictException({ code: 'RECOMMENDATION_SATISFIED', message: 'Nhu cầu đã được đáp ứng bởi tồn hoặc hàng đang về. Làm mới danh sách.' });
          if (decisionStatus === 'ACCEPTED' && expectedQuantity && !expectedQuantity.eq(row.recommendedQuantity))
            throw new ConflictException({ code: 'RECOMMENDATION_CHANGED', message: 'Số đề xuất đã thay đổi theo tồn mới. Làm mới và xem lại trước khi duyệt.', recommendedQuantity: row.recommendedQuantity.toFixed() });
          await tx.replenishmentRecommendation.update({
              where: { id },
              data: {
                decisionStatus,
                pendingKey: null,
                managerQuantity,
                decisionNote,
                decidedBy: user.id,
                decidedAt: new Date(),
              },
              include,
            });
          if (decisionStatus !== 'REJECTED' && !(decisionStatus === 'ADJUSTED' && managerQuantity?.isZero()))
            await this.draft(tx, { ...row, decisionStatus, managerQuantity }, body, user);
          return this.presentPrice(tx, await tx.replenishmentRecommendation.findUniqueOrThrow({ where: { id }, include }));
        },
      );
    } catch (e) {
      databaseError(e);
    }
  }
  async purchase(rawId: string, input: unknown, user: AuthenticatedUser) {
    const id = uuidValue(rawId);
    const body = bodyObject(input, ['unitCost', 'confirmLoss']);
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const actor = await writeActor(tx, user);
          const scope = resolveLocationScope(actor);
          const row = await tx.replenishmentRecommendation.findFirst({
            where: { id, ...(scope ? { locationId: scope } : {}) },
            include,
          });
          if (!row) throw new NotFoundException('Recommendation not found.');
          if (row.purchaseOrder) return row.purchaseOrder;
          await lockPair(tx, row.locationId, row.productId);
          if (!['ACCEPTED', 'ADJUSTED'].includes(row.decisionStatus))
            throw new ConflictException(
              'Accept or adjust this recommendation before creating a purchase draft.',
            );
          await activeLocation(tx, actor, row.locationId, true);
          return this.draft(tx, row, body, user);
        },
        { isolationLevel: 'Serializable', timeout: 15000 },
      );
    } catch (e) {
      databaseError(e, 'A purchase already exists or the recommendation changed. Refresh to open the linked order.');
    }
  }
  private async draft(tx: Prisma.TransactionClient, row: Row, body: Record<string, unknown>, user: AuthenticatedUser) {
          const config = await tx.storeProduct.findFirst({
            where: {
              locationId: row.locationId,
              productId: row.productId,
              isActive: true,
              product: { isActive: true, deletedAt: null },
            },
          });
          if (!config)
            throw new BadRequestException('This product is no longer active in the store.');
          const approved =
            row.decisionStatus === 'ADJUSTED' ? row.managerQuantity! : row.recommendedQuantity;
          if (!approved.gt(0))
            throw new BadRequestException('A zero approved quantity does not require a purchase.');
          const ratio = row.product.purchaseToBaseRatio;
          if (!ratio?.gt(0))
            throw new BadRequestException('The product needs a valid purchase conversion.');
          const quantity = decimalValue(
            approved.div(ratio).ceil().toFixed(),
            'Purchase quantity',
            4,
            true,
          );
          const reference = await purchaseReference(tx, row.productId, row.locationId);
          const unitCost = body.unitCost ?? (reference ? reference.baseCost.mul(ratio).toDecimalPlaces(2).toFixed() : null);
          return this.purchases.createDraft(
            tx,
            {
              locationId: row.locationId,
              orderedAt: new Date().toISOString(),
              note: `Đề xuất đã được xem xét. ${row.source === 'STOCK_THRESHOLD' ? 'Dựa trên ngưỡng tồn kho hiện hành; không chạy lại mô hình.' : `Phiên bản ${row.forecast?.run.modelVersion}.`} Giá tham khảo cần kiểm tra khi nhận hàng.`,
              confirmLoss: body.confirmLoss,
              items: [
                {
                  productId: row.productId,
                  purchaseQuantity: quantity.toFixed(),
                  unitCost,
                },
              ],
            },
            user,
            row.id,
          );
  }
  async hideHistory(input: unknown, user: AuthenticatedUser) {
    const body = bodyObject(input, ['ids', 'all', 'expectedCount']);
    if (body.all !== true && (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 1000))
      throw new BadRequestException('Select between 1 and 1000 history records.');
    if (body.all === true && (!Number.isInteger(body.expectedCount) || Number(body.expectedCount) < 0))
      throw new BadRequestException('Confirm the current history count.');
    const ids = body.all === true ? undefined : [...new Set((body.ids as unknown[]).map(uuidValue))];
    return serializable(this.prisma, async (tx) => {
      const actor = await writeActor(tx, user);
      const locationId = resolveLocationScope(actor);
      const where: Prisma.ReplenishmentRecommendationWhereInput = { hiddenAt: null,
        decisionStatus: { not: 'PENDING' }, ...(locationId ? { locationId } : {}), ...(ids ? { id: { in: ids } } : {}) };
      const count = await tx.replenishmentRecommendation.count({ where });
      if ((ids && count !== ids.length) || (body.all === true && count !== body.expectedCount))
        throw new ConflictException('History changed or contains records outside your store. Refresh and confirm again.');
      return tx.replenishmentRecommendation.updateMany({ where, data: { hiddenAt: new Date() } });
    });
  }
}
