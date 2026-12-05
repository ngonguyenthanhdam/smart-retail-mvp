'use client';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { AdminDialog } from '@/components/admin-dialog';
import { useAuth } from '@/components/auth-provider';
import { PriceWarning, useLossConfirmation, usePriceReference } from '@/components/price-warning';
import { StatusBadge } from '@/components/status-value';
import { usePromotionsCopy } from '@/i18n/promotions';
import { apiRequest, ApiRequestError } from '@/lib/api';
import { formatMoney } from '@/lib/format';

export type Promotion = {
  id: string; product: { id: string; sku: string; name: string; unitName: string | null };
  regularPrice: string | null; promoPrice: string; percentOff: number;
  startsAt: string; endsAt: string; endedEarlyAt: string | null; status: 'UPCOMING' | 'ACTIVE' | 'ENDED';
  createdBy: string; createdAt: string; updatedAt: string;
};
type Option = { productId: string; sku: string; name: string; unitName: string | null; sellingPrice: string };
const VIEWS = ['active', 'upcoming', 'ended', 'all'] as const;
const tone = { ACTIVE: 'success', UPCOMING: 'warning', ENDED: 'neutral' } as const;

/** yyyy-MM-ddTHH:mm in the browser's zone for <input type="datetime-local">. */
export function toLocalInput(value: Date | string) {
  const d = new Date(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** datetime-local value -> ISO timestamp with offset (what the API requires). */
export function fromLocalInput(value: string) {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : '';
}

function useErrorText() {
  const { p } = usePromotionsCopy();
  return useCallback((error: unknown) => (error instanceof ApiRequestError && error.code && p.errors[error.code]) ||
    (error instanceof ApiRequestError && error.status < 500 && error.message) || p.errors.required, [p]);
}

export function PromotionsPage() {
  const { p, locale } = usePromotionsCopy();
  const { user } = useAuth();
  const errorText = useErrorText();
  const [view, setView] = useState<(typeof VIEWS)[number]>('active');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [data, setData] = useState<{ key: string; items: Promotion[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null);
  const [confirming, setConfirming] = useState<{ promotion: Promotion; action: 'end' | 'delete' } | null>(null);
  const [busy, setBusy] = useState(false);
  const confirmTitle = useId();
  const key = `${view}|${query}|${revision}`;
  useEffect(() => {
    const abort = new AbortController();
    apiRequest<{ items: Promotion[]; total: number }>(`/promotions?${new URLSearchParams({ view, pageSize: '100', ...(query ? { search: query } : {}) })}`, { signal: abort.signal })
      .then((r) => { if (!abort.signal.aborted) { setData({ key, items: r.items, total: r.total }); setError(''); } })
      .catch((e) => { if (!abort.signal.aborted) setError(errorText(e)); });
    return () => abort.abort();
  }, [view, query, key, errorText]);
  const rows = data?.key === key ? data.items : null;
  const when = (value: string) => new Date(value).toLocaleString(locale === 'en' ? 'en-GB' : 'vi-VN', { dateStyle: 'short', timeStyle: 'short' });

  async function act() {
    if (!confirming) return;
    setBusy(true);
    try {
      const { promotion, action } = confirming;
      await apiRequest(`/promotions/${promotion.id}${action === 'end' ? '/end' : ''}`, { method: action === 'end' ? 'POST' : 'DELETE' });
      setNotice(action === 'end' ? p.ended : p.deleted);
      setConfirming(null);
      setRevision((n) => n + 1);
    } catch (e) {
      setError(errorText(e));
      setConfirming(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page-content promotions-page">
      <div className="page-heading">
        <div>
          <h1>{p.title}</h1>
          <p className="page-description">{p.hint}{user?.location ? ` ${p.store}: ${user.location.name}.` : ''}</p>
        </div>
        <button className="primary-button" onClick={() => { setNotice(''); setEditing('new'); }}>
          <Plus size={17} aria-hidden="true" />{p.add}
        </button>
      </div>
      {notice && <p className="form-success" role="status">{notice}</p>}
      {error && <p className="form-error admin-notice" role="alert">{error} <button className="text-button" onClick={() => { setError(''); setRevision((n) => n + 1); }}>{p.retry}</button></p>}
      <section className="admin-card" aria-label={p.title}>
        <div className="admin-filters promotion-filters">
          <div className="segmented-control" role="group" aria-label={p.state}>
            {VIEWS.map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{p.views[v]}</button>
            ))}
          </div>
          <form className="form-field admin-search" role="search" onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()); }}>
            <label htmlFor="promotion-search">{p.search}</label>
            <input id="promotion-search" type="search" maxLength={150} value={search} onChange={(e) => setSearch(e.target.value)} />
          </form>
        </div>
        <p className="field-hint promotion-rules">{p.rules}</p>
        {rows === null ? <p className="admin-loading" role="status">{p.loading}</p> : !rows.length ? <div className="empty-state"><p>{p.empty}</p></div> : (
          <div className="admin-table-scroll" tabIndex={0} role="region" aria-label={p.title}>
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">{p.product}</th><th scope="col">{p.currentPrice}</th><th scope="col">{p.promoPrice}</th>
                  <th scope="col">{p.percent}</th><th scope="col">{p.startsAt}</th><th scope="col">{p.endsAt}</th>
                  <th scope="col">{p.state}</th><th scope="col">{p.actions}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <th scope="row">{r.product.name}<span className="admin-cell-note">{r.product.sku}</span></th>
                    <td className="numeric-cell">{r.regularPrice ? formatMoney(r.regularPrice) : '—'}</td>
                    <td className="numeric-cell"><strong>{formatMoney(r.promoPrice)}</strong></td>
                    <td className="numeric-cell">{r.percentOff ? `-${r.percentOff}%` : '—'}</td>
                    <td>{when(r.startsAt)}</td>
                    <td>{when(r.endsAt)}{r.endedEarlyAt && <span className="admin-cell-note">{p.endedEarly} {when(r.endedEarlyAt)}</span>}</td>
                    <td><StatusBadge tone={tone[r.status]}>{p.status[r.status]}</StatusBadge></td>
                    <td>
                      <div className="admin-row-actions">
                        {r.status !== 'ENDED' && <button className="text-button" aria-label={`${p.edit}: ${r.product.name}`} onClick={() => { setNotice(''); setEditing(r); }}>{p.editShort}</button>}
                        {r.status === 'ACTIVE' && <button className="text-button" aria-label={`${p.endNow}: ${r.product.name}`} onClick={() => setConfirming({ promotion: r, action: 'end' })}>{p.endShort}</button>}
                        {r.status !== 'ACTIVE' && <button className="text-button" aria-label={`${p.delete}: ${r.product.name}`} onClick={() => setConfirming({ promotion: r, action: 'delete' })}>{p.delete}</button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {editing && <PromotionForm record={editing === 'new' ? null : editing} locationId={user?.locationId ?? undefined}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setNotice(p.saved); setRevision((n) => n + 1); }} />}
      {confirming && (
        <AdminDialog titleId={confirmTitle} busy={busy} onClose={() => setConfirming(null)}>
          <h2 id={confirmTitle}>{confirming.action === 'end' ? p.endNow : p.delete}: {confirming.promotion.product.name}</h2>
          <p>{confirming.action === 'end' ? p.confirmEnd : p.confirmDelete}</p>
          <div className="admin-form-actions">
            <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirming(null)}>{p.cancel}</button>
            <button type="button" className="danger-button" disabled={busy} onClick={() => void act()}>{confirming.action === 'end' ? p.endNow : p.delete}</button>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}

function PromotionForm({ record, locationId, onClose, onSaved }: {
  record: Promotion | null; locationId?: string; onClose: () => void; onSaved: () => void;
}) {
  const { p } = usePromotionsCopy();
  const errorText = useErrorText();
  const loss = useLossConfirmation();
  const [options, setOptions] = useState<Option[] | null>(null);
  const [productId, setProductId] = useState(record?.product.id ?? '');
  const [price, setPrice] = useState(record ? String(Number(record.promoPrice)) : '');
  const now = new Date();
  const [startsAt, setStartsAt] = useState(toLocalInput(record?.startsAt ?? now));
  const [endsAt, setEndsAt] = useState(toLocalInput(record?.endsAt ?? new Date(now.getTime() + 7 * 86_400_000)));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = record?.status === 'ACTIVE';
  useEffect(() => {
    const abort = new AbortController();
    apiRequest<{ items: Option[] }>('/promotions/options', { signal: abort.signal })
      .then((r) => { if (!abort.signal.aborted) setOptions(r.items); })
      .catch((e) => { if (!abort.signal.aborted) setError(errorText(e)); });
    return () => abort.abort();
  }, [errorText]);
  const option = options?.find((o) => o.productId === productId);
  const regular = option?.sellingPrice ?? record?.regularPrice ?? null;
  const reference = usePriceReference(productId, locationId);
  const validPrice = /^[1-9]\d{0,11}$/.test(price);
  const lower = validPrice && regular !== null && Number(price) < Number(regular);
  const percent = lower && regular ? Math.floor((1 - Number(price) / Number(regular)) * 100) : 0;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const start = fromLocalInput(startsAt), end = fromLocalInput(endsAt);
    if (!productId || !price || !start || !end) return setError(p.errors.required);
    if (!validPrice) return setError(p.errors.price);
    if (!lower) return setError(p.errors.notLower);
    if (new Date(end) <= new Date(start) || new Date(end) <= new Date()) return setError(p.errors.time);
    setError('');
    setBusy(true);
    try {
      const body = { promoPrice: price, ...(running ? {} : { startsAt: start }), endsAt: end };
      const result = await loss.run((confirmLoss) => apiRequest(`/promotions${record ? `/${record.id}` : ''}`, {
        method: record ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(record ? {} : { productId }), ...body, ...(confirmLoss ? { confirmLoss: true } : {}) }),
      }));
      if (result !== undefined) onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminDialog titleId="promotion-title" busy={busy} onClose={onClose}>
      {loss.dialog}
      <h2 id="promotion-title">{record ? p.edit : p.add}</h2>
      {error && <p className="form-error" role="alert">{error}</p>}
      {options === null && !error && <p className="admin-loading" role="status">{p.loading}</p>}
      {options && !options.length && !record && <p>{p.noProducts}</p>}
      <form className="admin-form" onSubmit={submit} noValidate>
        <fieldset className="admin-fieldset" disabled={busy || options === null}>
          <div className="admin-form-grid">
            <div className="form-field admin-span-full">
              <label htmlFor="promotion-product">{p.product}</label>
              <select id="promotion-product" value={productId} disabled={!!record} required
                aria-describedby={record ? 'promotion-product-hint' : undefined} onChange={(e) => setProductId(e.target.value)}>
                <option value="">{p.choose}</option>
                {record && !option && <option value={record.product.id}>{record.product.name}</option>}
                {options?.map((o) => <option key={o.productId} value={o.productId}>{o.name} ({o.sku})</option>)}
              </select>
              {record && <p className="field-hint" id="promotion-product-hint">{p.productLocked}</p>}
            </div>
            <div className="form-field">
              <label htmlFor="promotion-current">{p.currentPrice}</label>
              <input id="promotion-current" readOnly value={regular ? formatMoney(regular) : '—'} />
            </div>
            <div className="form-field">
              <label htmlFor="promotion-price">{p.promoPrice} ({p.vnd})</label>
              <input id="promotion-price" inputMode="numeric" required value={price} maxLength={12}
                aria-invalid={!!price && (!validPrice || !lower)} onChange={(e) => setPrice(e.target.value.replace(/\s/g, ''))} />
              {!!price && !validPrice && <p className="field-error">{p.errors.price}</p>}
              {validPrice && regular !== null && !lower && <p className="field-error">{p.errors.notLower}</p>}
              {lower && <p className="field-hint">{p.percent}: -{percent}%</p>}
            </div>
            {/* Existing gross-loss rule: warn as soon as the sale price is below the cost reference. */}
            {validPrice && <PriceWarning selling={price} cost={reference?.baseCost ?? null} unit={option?.unitName ?? record?.product.unitName ?? ''} />}
            <div className="form-field">
              <label htmlFor="promotion-start">{p.startsAt}</label>
              <input id="promotion-start" type="datetime-local" required value={startsAt} disabled={running}
                aria-describedby={running ? 'promotion-start-hint' : undefined} onChange={(e) => setStartsAt(e.target.value)} />
              {running && <p className="field-hint" id="promotion-start-hint">{p.startLocked}</p>}
            </div>
            <div className="form-field">
              <label htmlFor="promotion-end">{p.endsAt}</label>
              <input id="promotion-end" type="datetime-local" required value={endsAt} min={startsAt} onChange={(e) => setEndsAt(e.target.value)} />
            </div>
          </div>
        </fieldset>
        <div className="admin-form-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{p.cancel}</button>
          <button type="submit" className="primary-button" disabled={busy || options === null}>{busy ? p.saving : p.save}</button>
        </div>
      </form>
    </AdminDialog>
  );
}
