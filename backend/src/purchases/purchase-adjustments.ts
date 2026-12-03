import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { requiredText } from '../common/validation';
import { money } from '../common/operations';
import { jsonValue } from '../common/audit';

type Tx = Prisma.TransactionClient;
const D = (v: Prisma.Decimal | number | string) => new Prisma.Decimal(v);

/** Everything the server knows about one received line and its own lot. */
export type LineState = {
  itemId: string;
  productId: string | null;
  purchaseQuantity: Prisma.Decimal;
  baseQuantity: Prisma.Decimal;
  unitCost: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
  lotId: string | null;
  onHand: Prisma.Decimal;
  held: Prisma.Decimal;
  consumed: Prisma.Decimal;
  free: Prisma.Decimal;
  /** Largest safe decrease in base units: unsold, unreserved stock of this line's own lot. */
  maxDecrease: Prisma.Decimal;
  canReverse: boolean;
  canChangeCost: boolean;
  blockers: string[];
};

/** Lock lots of the purchase in id order and compute what can be changed safely. */
export async function lineStates(tx: Tx, purchaseOrderId: string, lock: boolean): Promise<LineState[]> {
  const items = await tx.purchaseOrderItem.findMany({
    where: { purchaseOrderId, reversedAt: null },
    orderBy: { id: 'asc' },
  });
  const ids = items.map((i) => i.id);
  if (lock && ids.length)
    await tx.$queryRaw(Prisma.sql`SELECT id FROM inventory_lots
      WHERE purchase_order_item_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`);
  const lots = ids.length
    ? await tx.inventoryLot.findMany({
        where: { purchaseOrderItemId: { in: ids } },
        include: { reservations: { select: { quantity: true } }, orderHolds: { select: { quantity: true } } },
        orderBy: { id: 'asc' },
      })
    : [];
  return items.map((item) => {
    const own = lots.filter((l) => l.purchaseOrderItemId === item.id);
    const lot = own.length === 1 ? own[0]! : null;
    const blockers: string[] = [];
    if (!lot) blockers.push(own.length ? 'LINE_HAS_MULTIPLE_LOTS' : 'LINE_WITHOUT_LOT');
    const onHand = lot?.quantityOnHand ?? D(0);
    const held = lot ? [...lot.reservations, ...lot.orderHolds].reduce((n, r) => n.add(r.quantity), D(0)) : D(0);
    const consumed = Prisma.Decimal.max(0, item.baseQuantity.sub(onHand));
    const free = Prisma.Decimal.max(0, onHand.sub(held));
    if (lot && consumed.gt(0)) blockers.push('PARTLY_SOLD');
    if (lot && held.gt(0)) blockers.push('STOCK_RESERVED');
    if (lot?.quarantinedAt) blockers.push('LOT_QUARANTINED');
    return {
      itemId: item.id,
      productId: item.productId,
      purchaseQuantity: item.purchaseQuantity,
      baseQuantity: item.baseQuantity,
      unitCost: item.unitCost,
      lineTotal: item.lineTotal,
      lotId: lot?.id ?? null,
      onHand,
      held,
      consumed,
      free,
      maxDecrease: lot && !lot.quarantinedAt ? free : D(0),
      canReverse: !!lot && !lot.quarantinedAt && consumed.isZero() && held.isZero() && free.eq(item.baseQuantity),
      canChangeCost: !!lot && !lot.quarantinedAt && consumed.isZero() && held.isZero(),
      blockers,
    };
  });
}

export const presentState = (s: LineState) => ({
  itemId: s.itemId,
  productId: s.productId,
  lotId: s.lotId,
  receivedBaseQuantity: s.baseQuantity.toFixed(),
  onHand: s.onHand.toFixed(),
  held: s.held.toFixed(),
  sold: s.consumed.toFixed(),
  maxDecrease: s.maxDecrease.toFixed(),
  canReverse: s.canReverse,
  canChangeCost: s.canChangeCost,
  blockers: s.blockers,
});

const snapshotLine = (s: LineState) => ({
  itemId: s.itemId, productId: s.productId, purchaseQuantity: s.purchaseQuantity.toFixed(),
  baseQuantity: s.baseQuantity.toFixed(), unitCost: s.unitCost.toFixed(), lineTotal: s.lineTotal.toFixed(),
  lotId: s.lotId, lotOnHand: s.onHand.toFixed(),
});

export function adjustmentInput(input: unknown, cancel: boolean) {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const allowed = cancel
    ? ['reason', 'idempotencyKey', 'expectedRevision']
    : ['reason', 'idempotencyKey', 'expectedRevision', 'note', 'items', 'confirmLoss'];
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new BadRequestException(`Unsupported fields: ${unknown.join(', ')}.`);
  const reason = requiredText(body.reason, 'Adjustment reason', 2000);
  const key = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(key))
    throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Provide an idempotency key (8-100 safe characters).' });
  if (!Number.isInteger(body.expectedRevision) || (body.expectedRevision as number) < 0)
    throw new BadRequestException({ code: 'REVISION_REQUIRED', message: 'Provide the purchase revision you reviewed.' });
  const { idempotencyKey: _ignored, ...hashed } = body;
  void _ignored;
  const requestHash = createHash('sha256').update(JSON.stringify(hashed, Object.keys(hashed).sort())).digest('hex');
  return { body, reason, idempotencyKey: key, expectedRevision: body.expectedRevision as number, requestHash };
}

/** Returns the stored result for a retried request, or rejects a reused key. */
export async function replay(tx: Tx, key: string, purchaseOrderId: string, requestHash: string) {
  const previous = await tx.purchaseAdjustment.findUnique({ where: { idempotencyKey: key } });
  if (!previous) return null;
  if (previous.purchaseOrderId !== purchaseOrderId || previous.requestHash !== requestHash)
    throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', message: 'This request key was already used for a different change.' });
  return previous;
}

export async function lockPurchase(tx: Tx, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT id FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`);
}

export function requireRevision(current: number, expected: number) {
  if (current !== expected)
    throw new ConflictException({ code: 'REVISION_CONFLICT', message: 'This purchase was changed by someone else. Reload it and review again.', revision: current });
}

export type DesiredLine = { id?: string; productId: string; purchaseQuantity: Prisma.Decimal; unitCost: Prisma.Decimal };

type PlanLine = {
  action: 'KEEP' | 'CHANGE' | 'REVERSE' | 'ADD';
  state?: LineState;
  desired?: DesiredLine;
  baseDelta: Prisma.Decimal;
  newBase?: Prisma.Decimal;
  newBaseCost?: Prisma.Decimal;
};

/**
 * Build a plan that only touches each line's own lot. Any line that cannot be proven safe
 * rejects the whole request: nothing is partially applied.
 */
export function plan(states: LineState[], desired: DesiredLine[], ratios: Map<string, Prisma.Decimal>) {
  const byId = new Map(states.map((s) => [s.itemId, s]));
  const seen = new Set<string>();
  const lines: PlanLine[] = [];
  const problems: { itemId?: string; productId?: string; code: string; maxDecrease?: string }[] = [];
  for (const line of desired) {
    if (line.id) {
      const state = byId.get(line.id);
      if (!state) throw new BadRequestException({ code: 'UNKNOWN_PURCHASE_LINE', message: 'A line does not belong to this purchase or was already reversed.' });
      if (seen.has(line.id)) throw new BadRequestException('Each purchase line can appear only once.');
      seen.add(line.id);
      if (state.productId !== line.productId) {
        // Changing the product: reverse the old line and receive the new one atomically.
        lines.push({ action: 'REVERSE', state, baseDelta: state.baseQuantity.neg() });
        lines.push({ action: 'ADD', desired: { ...line, id: undefined }, baseDelta: D(0) });
        continue;
      }
      // The line keeps its locked conversion (base per purchase unit), not today's product ratio.
      const lineRatio = state.baseQuantity.div(state.purchaseQuantity);
      const newBase = line.purchaseQuantity.mul(lineRatio);
      const baseDelta = newBase.sub(state.baseQuantity);
      const costChanged = !line.unitCost.eq(state.unitCost);
      if (baseDelta.isZero() && !costChanged) {
        lines.push({ action: 'KEEP', state, baseDelta });
        continue;
      }
      if (!state.lotId) problems.push({ itemId: state.itemId, code: 'LINE_WITHOUT_LOT' });
      else if (baseDelta.lt(0) && state.maxDecrease.lt(baseDelta.abs()))
        problems.push({ itemId: state.itemId, code: 'DECREASE_EXCEEDS_FREE_STOCK', maxDecrease: state.maxDecrease.toFixed() });
      if (state.lotId && costChanged && !state.canChangeCost)
        problems.push({ itemId: state.itemId, code: 'COST_CHANGE_AFTER_SALE' });
      lines.push({ action: 'CHANGE', state, desired: line, baseDelta, newBase,
        newBaseCost: line.unitCost.mul(line.purchaseQuantity).div(newBase) });
    } else {
      lines.push({ action: 'ADD', desired: line, baseDelta: D(0) });
    }
  }
  for (const state of states)
    if (!seen.has(state.itemId) && !lines.some((l) => l.state?.itemId === state.itemId))
      lines.push({ action: 'REVERSE', state, baseDelta: state.baseQuantity.neg() });
  for (const line of lines.filter((l) => l.action === 'REVERSE'))
    if (!line.state!.canReverse) problems.push({ itemId: line.state!.itemId, code: line.state!.lotId ? 'LINE_NOT_FULLY_REVERSIBLE' : 'LINE_WITHOUT_LOT' });
  for (const line of lines.filter((l) => l.action === 'ADD')) {
    const ratio = ratios.get(line.desired!.productId);
    if (!ratio?.gt(0)) problems.push({ productId: line.desired!.productId, code: 'INVALID_CONVERSION' });
  }
  return { lines, problems };
}

/** Apply a validated plan. Returns the delta document. */
export async function apply(tx: Tx, purchaseOrderId: string, locationId: string, lines: PlanLine[],
  ratios: Map<string, Prisma.Decimal>, today: Date, now: Date) {
  const delta: Record<string, unknown>[] = [];
  for (const line of lines) {
    if (line.action === 'KEEP') continue;
    if (line.action === 'REVERSE') {
      const s = line.state!;
      const updated = await tx.inventoryLot.updateMany({
        where: { id: s.lotId!, quantityOnHand: { gte: s.baseQuantity } },
        data: { quantityOnHand: { decrement: s.baseQuantity } },
      });
      if (updated.count !== 1) throw new ConflictException({ code: 'STOCK_CHANGED', message: 'Stock changed. Reload and review again.' });
      await tx.purchaseOrderItem.update({ where: { id: s.itemId }, data: { reversedAt: now } });
      delta.push({ action: 'REVERSE', itemId: s.itemId, productId: s.productId, lotId: s.lotId, baseDelta: s.baseQuantity.neg().toFixed() });
      continue;
    }
    if (line.action === 'CHANGE') {
      const s = line.state!;
      const d = line.desired!;
      if (line.baseDelta.lt(0)) {
        const updated = await tx.inventoryLot.updateMany({
          where: { id: s.lotId!, quantityOnHand: { gte: line.baseDelta.abs() } },
          data: { quantityOnHand: { decrement: line.baseDelta.abs() } },
        });
        if (updated.count !== 1) throw new ConflictException({ code: 'STOCK_CHANGED', message: 'Stock changed. Reload and review again.' });
      } else if (line.baseDelta.gt(0)) {
        await tx.inventoryLot.update({ where: { id: s.lotId! }, data: { quantityOnHand: { increment: line.baseDelta } } });
      }
      const costChanged = !d.unitCost.eq(s.unitCost);
      if (costChanged)
        await tx.inventoryLot.update({ where: { id: s.lotId! }, data: { unitCost: money(line.newBaseCost!, 'Cost per base unit') } });
      await tx.purchaseOrderItem.update({ where: { id: s.itemId }, data: {
        purchaseQuantity: d.purchaseQuantity, baseQuantity: line.newBase!, unitCost: d.unitCost,
        lineTotal: money(d.purchaseQuantity.mul(d.unitCost), 'Line total'), costPending: false,
      } });
      delta.push({ action: 'CHANGE', itemId: s.itemId, productId: s.productId, lotId: s.lotId,
        baseDelta: line.baseDelta.toFixed(), unitCostBefore: s.unitCost.toFixed(), unitCostAfter: d.unitCost.toFixed() });
      continue;
    }
    const d = line.desired!;
    const ratio = ratios.get(d.productId)!;
    const base = d.purchaseQuantity.mul(ratio);
    const item = await tx.purchaseOrderItem.create({ data: {
      purchaseOrderId, productId: d.productId, purchaseQuantity: d.purchaseQuantity, baseQuantity: base,
      unitCost: d.unitCost, lineTotal: money(d.purchaseQuantity.mul(d.unitCost), 'Line total'),
    } });
    const lotNumber = `LOT-${item.id}`;
    await tx.purchaseOrderItem.update({ where: { id: item.id }, data: { lotNumber } });
    const lot = await tx.inventoryLot.create({ data: {
      locationId, productId: d.productId, lotNumber, quantityOnHand: base,
      unitCost: money(d.unitCost.div(ratio), 'Cost per base unit'), receivedDate: today,
      purchaseOrderItemId: item.id, createdAt: now,
    } });
    delta.push({ action: 'ADD', itemId: item.id, productId: d.productId, lotId: lot.id, baseDelta: base.toFixed() });
  }
  return delta;
}

export async function record(tx: Tx, data: {
  purchaseOrderId: string; kind: 'ADJUST' | 'CANCEL'; reason: string; actorId: string; idempotencyKey: string;
  requestHash: string; revisionBefore: number; before: LineState[]; after: LineState[]; delta: unknown; note?: { before: string | null; after: string | null };
}) {
  return tx.purchaseAdjustment.create({ data: {
    purchaseOrderId: data.purchaseOrderId, kind: data.kind, reason: data.reason, actorId: data.actorId,
    idempotencyKey: data.idempotencyKey, requestHash: data.requestHash,
    revisionBefore: data.revisionBefore, revisionAfter: data.revisionBefore + 1,
    before: jsonValue({ lines: data.before.map(snapshotLine), note: data.note?.before }),
    after: jsonValue({ lines: data.after.map(snapshotLine), note: data.note?.after }),
    delta: jsonValue(data.delta),
  } });
}

