'use client';
import { useEffect, useMemo, useState } from 'react';
import { Feedback } from '@/i18n/feedback';
import { useFormatters } from '@/i18n/formatters';
import { useMessages } from '@/i18n/provider';
import { usePurchaseAdjustCopy } from '@/i18n/purchase-adjust';
import { ApiRequestError } from '@/lib/api';
import { allOptions, catalogError, saveRecord, type Product } from '@/lib/catalog';
import { formatQuantity } from '@/lib/format';
import type { PurchaseDetail } from '@/lib/operations';
import { AdminDialog } from './admin-dialog';
import { useLossConfirmation } from './price-warning';

type Line = { key: string; id?: string; productId: string; purchaseQuantity: string; unitCost: string; removed: boolean };
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Math.random()));

/** Adjust (mode="adjust") or cancel (mode="cancel") a RECEIVED purchase with a reason and revision. */
export function PurchaseAdjustDialog({ detail, mode, onClose, onSaved }: {
  detail: PurchaseDetail; mode: 'adjust' | 'cancel'; onClose: () => void; onSaved: (result: PurchaseDetail) => void;
}) {
  const k = usePurchaseAdjustCopy();
  const { vi } = useMessages();
  const o = vi.operations;
  const { unitLabel } = useFormatters();
  const loss = useLossConfirmation();
  const [idempotencyKey] = useState(newKey);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | string[]>('');
  const [problems, setProblems] = useState<Record<string, string[]>>({});
  const [products, setProducts] = useState<Product[]>([]);
  const states = useMemo(() => new Map((detail.adjustability ?? []).map((s) => [s.itemId, s])), [detail.adjustability]);
  const [lines, setLines] = useState<Line[]>(() => detail.items.filter((i) => !i.reversedAt).map((i) => ({
    key: i.id, id: i.id, productId: i.productId, purchaseQuantity: i.purchaseQuantity, unitCost: i.unitCost, removed: false })));
  useEffect(() => {
    if (mode !== 'adjust') return;
    const abort = new AbortController();
    allOptions<Product>('/products?available=true&status=active', abort.signal)
      .then((rows) => { if (!abort.signal.aborted) setProducts(rows); })
      .catch(() => undefined);
    return () => abort.abort();
  }, [mode]);
  const update = (key: string, patch: Partial<Line>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  async function submit() {
    if (!reason.trim()) { setError(k.reasonRequired); return; }
    setBusy(true); setError(''); setProblems({});
    try {
      const base = { reason: reason.trim(), idempotencyKey, expectedRevision: detail.revision ?? 0 };
      const result = mode === 'cancel'
        ? await saveRecord<PurchaseDetail>(`/purchases/${detail.id}/cancel`, base)
        : await loss.run((confirmLoss) => saveRecord<PurchaseDetail>(`/purchases/${detail.id}/adjust`, {
            ...base, ...(confirmLoss ? { confirmLoss } : {}),
            items: lines.filter((l) => !l.removed).map((l) => ({ ...(l.id ? { id: l.id } : {}), productId: l.productId,
              purchaseQuantity: l.purchaseQuantity, unitCost: l.unitCost })),
          }));
      if (result) onSaved(result);
    } catch (e) {
      const details = e instanceof ApiRequestError ? (e.details as { lines?: { itemId?: string; productId?: string; code: string }[] }) : undefined;
      if (e instanceof ApiRequestError && e.code === 'REVISION_CONFLICT') setError([catalogError(e), k.conflict]);
      else setError(catalogError(e));
      const grouped: Record<string, string[]> = {};
      for (const line of details?.lines ?? []) (grouped[line.itemId ?? line.productId ?? ''] ??= []).push(k.blocker(line.code));
      setProblems(grouped);
    } finally { setBusy(false); }
  }
  return (
    <AdminDialog titleId="purchase-adjust-title" busy={busy} onClose={onClose}>
      {loss.dialog}
      <div className="operation-dialog">
        <h2 id="purchase-adjust-title">{mode === 'cancel' ? k.cancelReceived : k.adjust}</h2>
        <p className="operation-number">{detail.displayCode} · {k.revision} {detail.revision ?? 0}</p>
        <p className="field-hint">{mode === 'cancel' ? k.cancelHint : k.adjustHint}</p>
        {error && <div className="form-error" role="alert"><Feedback text={error} /></div>}
        <div className="admin-table-scroll" tabIndex={0} role="region" aria-label={o.items}>
          <table className="admin-table">
            <thead><tr>
              <th>{vi.catalog.product}</th><th>{o.purchaseQuantity}</th><th>{o.purchaseCost}</th>
              <th>{k.received}</th><th>{k.sold}</th><th>{k.held}</th><th>{k.maxDecrease}</th>{mode === 'adjust' && <th />}
            </tr></thead>
            <tbody>
              {lines.map((line) => {
                const item = detail.items.find((i) => i.id === line.id);
                const state = line.id ? states.get(line.id) : undefined;
                const product = item?.product ?? products.find((p) => p.id === line.productId);
                const messages = [...(state?.blockers ?? []).map(k.blocker), ...(problems[line.id ?? line.productId] ?? [])];
                return <tr key={line.key} className={line.removed ? 'is-inactive' : undefined}>
                  <th scope="row">
                    {line.id ? <>{product?.name}<span className="admin-cell-note">{product?.sku}</span></> :
                      <select aria-label={vi.catalog.product} value={line.productId} disabled={mode !== 'adjust'}
                        onChange={(e) => update(line.key, { productId: e.target.value })}>
                        <option value="">{vi.catalog.choose}</option>
                        {products.map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}
                      </select>}
                    {messages.map((m) => <small key={m} className="admin-cell-note">{m}</small>)}
                    {line.removed && <small className="admin-cell-note">{k.removed}</small>}
                  </th>
                  <td><input aria-label={o.purchaseQuantity} type="number" min="0.0001" step="any" value={line.purchaseQuantity}
                    disabled={mode !== 'adjust' || line.removed || (!!state && !state.lotId)}
                    onChange={(e) => update(line.key, { purchaseQuantity: e.target.value })} /> {unitLabel(item?.product?.purchaseUnit)}</td>
                  <td><input aria-label={o.purchaseCost} type="number" min="0" step="0.01" value={line.unitCost}
                    disabled={mode !== 'adjust' || line.removed || (!!state && !state.canChangeCost)}
                    onChange={(e) => update(line.key, { unitCost: e.target.value })} /></td>
                  <td className="numeric-cell">{state ? formatQuantity(state.receivedBaseQuantity) : '—'}</td>
                  <td className="numeric-cell">{state ? formatQuantity(state.sold) : '—'}</td>
                  <td className="numeric-cell">{state ? formatQuantity(state.held) : '—'}</td>
                  <td className="numeric-cell">{state ? formatQuantity(state.maxDecrease) : '—'} {unitLabel(item?.product?.baseUnit)}</td>
                  {mode === 'adjust' && <td>{line.id ? <button type="button" className="text-button" disabled={!line.removed && !state?.canReverse}
                    onClick={() => update(line.key, { removed: !line.removed })}>{line.removed ? k.restore : k.remove}</button>
                    : <button type="button" className="text-button" onClick={() => setLines((all) => all.filter((l) => l.key !== line.key))}>{vi.admin.cancel}</button>}</td>}
                </tr>;
              })}
            </tbody>
          </table>
        </div>
        {mode === 'adjust' && <button type="button" className="secondary-button"
          onClick={() => setLines((all) => [...all, { key: newKey(), productId: '', purchaseQuantity: '', unitCost: '', removed: false }])}>{k.addLine}</button>}
        <div className="form-field">
          <label htmlFor="purchase-adjust-reason">{k.reason}</label>
          <textarea id="purchase-adjust-reason" required maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <div className="admin-form-actions">
          <button className="secondary-button" type="button" disabled={busy} onClick={onClose}>{vi.admin.cancel}</button>
          <button className={mode === 'cancel' ? 'danger-button' : 'primary-button'} type="button" disabled={busy} onClick={() => void submit()}>
            {busy ? vi.admin.saving : mode === 'cancel' ? k.confirmCancel : k.submit}
          </button>
        </div>
      </div>
    </AdminDialog>
  );
}
