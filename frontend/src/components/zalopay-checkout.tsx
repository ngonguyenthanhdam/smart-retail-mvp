'use client';
import { Fragment, useEffect, useEffectEvent, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { apiRequest, ApiRequestError } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { usePaymentCopy, useWalletCopy, walletStatus, walletStatuses } from '@/i18n/payments';
import { useLocale, useMessages } from '@/i18n/provider';
import type { SaleDetail } from '@/lib/operations';
import { AdminDialog } from './admin-dialog';
import { CopyValue } from './record-reference';
import { StatusBadge } from './status-value';
import type { StatusTone } from '@/lib/presentation-status';
import { useFormatters } from '@/i18n/formatters';
import { useSessionState } from '@/lib/use-session-state';
import { useAuth } from './auth-provider';
import { FilterPanel } from './filter-panel';
import { allOptions } from '@/lib/catalog';
import type { Location } from '@/lib/locations';

export type WalletOrder = {
  id: string;
  reference: string;
  amount: number;
  status: string;
  expiresAt: string;
  qr: string | null;
  saleId: string | null;
  cancelRequested: boolean;
  createdAt: string;
  /** Money was received from ZaloPay (kept when a reviewed payment is closed). */
  paid?: boolean;
  /** Manager's closing note of a payment under review (BUG-PAY-01). */
  resolution?: { reason: string; byName: string; at: string | null } | null;
};
export type CheckoutPayload = {
  locationId: string;
  discountAmount: string;
  items: { productId: string; quantity: string }[];
  clientRequestId: string;
  expectedTotal: string;
};
export type WalletRegister = {
  enabled: boolean;
  active: WalletOrder | null;
  items?: CheckoutPayload['items'];
  discount?: string;
};
export const walletPath = '/payments/zalopay';
export function WalletCheckout({
  payload,
  initial,
  visible,
  onHide,
  onEnd,
  onPaid,
}: {
  payload: CheckoutPayload;
  initial: WalletOrder | null;
  visible: boolean;
  onHide: () => void;
  onEnd: () => void;
  onPaid: (sale: SaleDetail) => void;
}) {
  const en = useLocale().locale === 'en';
  const copy = useWalletCopy();
  const [row, setRow] = useState(initial);
  const [clock, setClock] = useState(Date.now);
  const [confirmClose, setConfirmClose] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [rejected, setRejected] = useState(false);
  const paid = useEffectEvent(onPaid);
  const id = payload.clientRequestId;
  const terminal = !!row && ['CANCELLED', 'FAILED', 'EXPIRED'].includes(row.status);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let created = !!initial;
    async function poll() {
      try {
        const order = await apiRequest<WalletOrder>(
          created ? walletPath + '/' + id : walletPath,
          created
            ? { signal: abort.signal }
            : {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: abort.signal,
              },
        );
        if (abort.signal.aborted) return;
        created = true;
        setRow(order);
        setError('');
        if (order.saleId && order.status === 'PAID') {
          const invoice = await apiRequest<SaleDetail>('/sales/' + order.saleId, {
            signal: abort.signal,
          });
          if (!abort.signal.aborted) paid(invoice);
          return;
        }
        if (['CANCELLED', 'FAILED', 'EXPIRED'].includes(order.status)) return;
      } catch (e) {
        if (abort.signal.aborted) return;
        if (!created && e instanceof ApiRequestError && [400, 403, 409, 503].includes(e.status)) {
          setError(e.message);
          setRejected(true);
          return;
        }
        setError(copy.reconnect);
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 2000);
    }
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [id, payload, initial, copy]);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  // OBS-02: a client clock behind the server must not show more than the 5-minute window.
  const seconds = row ? Math.min(300, Math.max(0, Math.ceil((Date.parse(row.expiresAt) - clock) / 1000))) : 0;
  const review = row?.status === 'REVIEW_REQUIRED';
  async function cancel() {
    if (!row || busy) return;
    setBusy(true);
    try {
      const result = await apiRequest<WalletOrder>(walletPath + '/' + id + '/cancel', {
        method: 'POST',
      });
      setRow(result);
    } catch {
      setError(copy.cancelError);
    } finally {
      setBusy(false);
    }
  }
  function close() {
    if (terminal || rejected) onEnd();
    else setConfirmClose(true);
  }
  if (!visible) return null;
  return (
    <AdminDialog titleId="wallet-title" onClose={close}>
      <div className="operation-dialog">
        <h2 id="wallet-title">{confirmClose ? copy.confirmTitle : 'ZaloPay Sandbox'}</h2>
        {confirmClose ? (
          <>
            <p>{copy.confirmBody}</p>
            <div className="admin-form-actions">
              <button className="secondary-button" onClick={() => setConfirmClose(false)}>
                {copy.back}
              </button>
              <button
                className="primary-button"
                onClick={() => {
                  setConfirmClose(false);
                  onHide();
                }}
              >
                {copy.closeWindow}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="confirm-total">{formatMoney(row?.amount ?? payload.expectedTotal)}</p>
            {row?.qr && seconds > 0 && !row.cancelRequested && !terminal && (
              <div style={{ textAlign: 'center' }}>
                <QRCodeSVG
                  value={row.qr}
                  size={232}
                  marginSize={4}
                  style={{ maxWidth: '100%', height: 'auto' }}
                  title="ZaloPay Sandbox QR"
                />
                <p>{copy.scan}</p>
              </div>
            )}
            <p role="status">
              {review
                ? copy.reviewWait
                : row?.cancelRequested && !terminal
                ? copy.cancelling
                : row && !seconds && !terminal
                  ? copy.finalCheck
                  : walletStatus(row?.status ?? 'CREATING', en)}
            </p>
            {row && !terminal && !review && (
              <p>
                {copy.remaining} · {Math.floor(seconds / 60)}:
                {String(seconds % 60).padStart(2, '0')}
              </p>
            )}
            {row && <small>{row.reference}</small>}
            {error && <p role="alert">{error}</p>}
            <div className="admin-form-actions">
              {row && !terminal && !row.saleId && !row.cancelRequested && (
                <button className="secondary-button" disabled={busy} onClick={() => void cancel()}>
                  {copy.cancel}
                </button>
              )}
              <button className="primary-button" onClick={close}>
                {terminal || rejected ? copy.returnCart : copy.close}
              </button>
            </div>
          </>
        )}
      </div>
    </AdminDialog>
  );
}

type WalletLedgerRow = WalletOrder & { transId: string | null; locationName: string; saleCode: string | null };
type WalletFilters = { search: string; locationId: string; status: string; from: string; to: string };
const noWalletFilters: WalletFilters = { search: '', locationId: '', status: '', from: '', to: '' };

function walletTone(status: string): StatusTone {
  if (status === 'PAID') return 'success';
  if (status === 'FAILED' || status === 'EXPIRED' || status === 'CANCELLED') return 'danger';
  if (status === 'REVIEW_REQUIRED' || status === 'PENDING') return 'warning';
  return 'neutral';
}

const shortTransaction = (value: string) => (value.length > 10 ? '…' + value.slice(-8) : value);

/**
 * Sổ giao dịch ZaloPay Sandbox: phân trang theo con trỏ (không có tổng số/số trang),
 * vì vậy không đánh STT. Bộ lọc chạy ở máy chủ trên toàn bộ sổ thuộc phạm vi cửa hàng;
 * áp dụng bộ lọc mới luôn quay về trang mới nhất. Mã dài nằm trong phần chi tiết có nút sao chép.
 */
export function WalletHistory() {
  const en = useLocale().locale === 'en';
  const copy = useWalletCopy();
  const payment = usePaymentCopy();
  const { vi, statusCopy } = useMessages();
  const { formatTimestamp } = useFormatters();
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const o = vi.operations;
  const a = vi.admin;
  const [filters, setFilters] = useSessionState<WalletFilters>('filters:wallet', noWalletFilters);
  const [locations, setLocations] = useState<Location[]>([]);
  const [cursor, setCursor] = useState(''),
    [next, setNext] = useState<string | null>(null);
  const [rows, setRows] = useState<WalletLedgerRow[] | null>(null),
    [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [reload, setReload] = useState(0);
  const [openId, setOpenId] = useState('');
  // BUG-PAY-01: store managers and admins close a payment stuck in review and restock its goods.
  const canResolve = admin || user?.role === 'STORE_MANAGER';
  const [resolving, setResolving] = useState<WalletLedgerRow | null>(null);
  const [reason, setReason] = useState('');
  const [resolveError, setResolveError] = useState('');
  const [resolveBusy, setResolveBusy] = useState(false);
  async function confirmResolve() {
    if (!resolving || resolveBusy) return;
    if (reason.trim().length < 5) {
      setResolveError(copy.reasonShort);
      return;
    }
    setResolveBusy(true);
    setResolveError('');
    try {
      await apiRequest<WalletOrder>(walletPath + '/' + resolving.id + '/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      setResolving(null);
      setReason('');
      setRows(null);
      setReload((value) => value + 1);
    } catch {
      setResolveError(copy.resolveError);
    } finally {
      setResolveBusy(false);
    }
  }
  useEffect(() => {
    if (!admin) return;
    const abort = new AbortController();
    allOptions<Location>('/locations', abort.signal)
      .then((value) => { if (!abort.signal.aborted) setLocations(value); })
      .catch(() => undefined);
    return () => abort.abort();
  }, [admin]);
  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
    if (!admin) params.delete('locationId');
    if (cursor) params.set('cursor', cursor);
    const query = params.toString();
    apiRequest<{ items: WalletLedgerRow[]; next: string | null }>(
      walletPath + '/history' + (query ? '?' + query : ''),
      { signal: abort.signal },
    )
      .then((data) => {
        if (!abort.signal.aborted) {
          setRows(data.items);
          setNext(data.next);
          setError('');
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setError(copy.historyError);
      });
    return () => abort.abort();
  }, [cursor, copy, reload, filters, admin]);
  const filtered = Object.values(filters).some(Boolean);
  return (
    <section className="admin-card wallet-ledger" aria-label={copy.history}>
      <FilterPanel>
        <form
          className="admin-filters"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const v = (key: string) => String(form.get(key) ?? '').trim();
            const nextFilters = { search: v('search'), locationId: v('locationId'), status: v('status'), from: v('from'), to: v('to') };
            if (nextFilters.from && nextFilters.to && nextFilters.from > nextFilters.to) {
              setFormError(o.invalidRange);
              return;
            }
            setFormError('');
            setOpenId('');
            setRows(null);
            setNext(null);
            // A new filter always restarts from the newest page (cursor reset).
            setCursor('');
            setFilters(nextFilters);
            setReload((value) => value + 1);
          }}
        >
          <div className="form-field admin-search">
            <label htmlFor="wallet-search">{a.search}</label>
            <input id="wallet-search" name="search" type="search" maxLength={150}
              placeholder={copy.searchPlaceholder} defaultValue={filters.search} />
          </div>
          {admin ? (
            <div className="form-field">
              <label htmlFor="wallet-location">{o.location}</label>
              <select key={locations.length} id="wallet-location" name="locationId" defaultValue={filters.locationId}>
                <option value="">{o.allLocations}</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </div>
          ) : (
            <p>{user?.location?.name}</p>
          )}
          <div className="form-field">
            <label htmlFor="wallet-status">{copy.status}</label>
            <select id="wallet-status" name="status" defaultValue={filters.status}>
              <option value="">{copy.allStatuses}</option>
              {walletStatuses.map((status) => <option key={status} value={status}>{walletStatus(status, en)}</option>)}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="wallet-from">{o.from}</label>
            <input id="wallet-from" name="from" type="date" defaultValue={filters.from}
              aria-invalid={formError ? true : undefined} aria-describedby={formError ? 'wallet-filter-error' : undefined} />
          </div>
          <div className="form-field">
            <label htmlFor="wallet-to">{o.to}</label>
            <input id="wallet-to" name="to" type="date" defaultValue={filters.to}
              aria-invalid={formError ? true : undefined} aria-describedby={formError ? 'wallet-filter-error' : undefined} />
          </div>
          <button type="submit" className="primary-button">{a.applyFilters}</button>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setRows(null);
              setReload((v) => v + 1);
            }}
          >
            {copy.refresh}
          </button>
          {formError && <p id="wallet-filter-error" className="form-error admin-filter-error" role="alert">{formError}</p>}
        </form>
      </FilterPanel>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!error && rows === null && <p className="admin-loading" role="status">{copy.loading}</p>}
      {!error && rows?.length === 0 && (
        <div className="empty-state">
          <h2>{filtered ? copy.noMatch : copy.noRows}</h2>
        </div>
      )}
      {!!rows?.length && <p className="table-scroll-hint">{statusCopy.tableHint}</p>}
      {!!rows?.length && (
        <div className="admin-table-scroll" tabIndex={0} role="region" aria-label={copy.history}>
          <table className="admin-table responsive-table wallet-table">
            <thead>
              <tr>
                <th scope="col">{copy.code}</th>
                <th scope="col">{copy.time}</th>
                <th scope="col">{copy.store}</th>
                <th scope="col" className="numeric-cell">{copy.amount}</th>
                <th scope="col">{copy.status}</th>
                <th scope="col">{copy.invoice}</th>
                <th scope="col">{copy.detail}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Fragment key={r.id}>
                  <tr>
                    {/* Short form of the provider transaction id (its last digits are searchable);
                        unpaid requests have none. Full ids stay in the row details with copy buttons. */}
                    <th scope="row" className="operation-number" data-label={copy.code}>
                      {r.transId ? <span title={r.transId}>{shortTransaction(r.transId)}</span> : '—'}
                    </th>
                    <td className="nowrap-cell" data-label={copy.time}>
                      <time dateTime={r.createdAt}>{formatTimestamp(r.createdAt)}</time>
                    </td>
                    <td data-label={copy.store}>{r.locationName}</td>
                    <td className="numeric-cell" data-label={copy.amount}>{formatMoney(r.amount)}</td>
                    <td data-label={copy.status}>
                      <StatusBadge tone={walletTone(r.status)}>{walletStatus(r.status, en)}</StatusBadge>
                    </td>
                    <td className="operation-number" data-label={copy.invoice}>{r.saleCode ?? '—'}</td>
                    <td className="actions-cell" data-label={copy.detail}>
                      <button
                        type="button"
                        className="text-button table-action"
                        aria-expanded={openId === r.id}
                        aria-controls={`wallet-ref-${r.id}`}
                        onClick={() => setOpenId(openId === r.id ? '' : r.id)}
                      >
                        {openId === r.id ? copy.hide : copy.detail}
                      </button>
                    </td>
                  </tr>
                  {openId === r.id && (
                    <tr id={`wallet-ref-${r.id}`} className="wallet-ledger-detail">
                      <td colSpan={7}>
                        <dl className="reference-list">
                          <CopyValue label={copy.reference} value={r.reference} />
                          {r.transId && <CopyValue label={payment.transaction} value={r.transId} />}
                          {r.resolution && (
                            <div className="reference-row">
                              <dt>{copy.resolved}</dt>
                              <dd>
                                {r.resolution.reason}
                                {r.resolution.byName ? ` · ${r.resolution.byName}` : ''}
                                {r.resolution.at ? ` · ${formatTimestamp(r.resolution.at)}` : ''}
                                {r.paid ? ` · ${copy.paidRefund}` : ''}
                              </dd>
                            </div>
                          )}
                        </dl>
                        {canResolve && r.status === 'REVIEW_REQUIRED' && !r.saleId && (
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => {
                              setReason('');
                              setResolveError('');
                              setResolving(r);
                            }}
                          >
                            {copy.resolve}
                          </button>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {resolving && (
        <AdminDialog titleId="wallet-resolve-title" busy={resolveBusy} onClose={() => !resolveBusy && setResolving(null)}>
          <form
            className="operation-dialog"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void confirmResolve();
            }}
          >
            <h2 id="wallet-resolve-title">{copy.resolveTitle}</h2>
            <p>
              {formatMoney(resolving.amount)} · {resolving.reference}
            </p>
            <p>{copy.resolveBody}</p>
            <p className="form-error">{resolving.paid ? copy.resolvePaid : copy.resolveMaybePaid}</p>
            <div className="form-field">
              <label htmlFor="wallet-resolve-reason">
                {copy.reason} <span aria-hidden="true">*</span>
              </label>
              <textarea
                id="wallet-resolve-reason"
                maxLength={300}
                rows={3}
                value={reason}
                disabled={resolveBusy}
                aria-invalid={resolveError ? true : undefined}
                aria-describedby="wallet-resolve-hint"
                onChange={(event) => setReason(event.target.value)}
              />
              <small id="wallet-resolve-hint">{copy.reasonHint}</small>
            </div>
            {resolveError && <p className="form-error" role="alert">{resolveError}</p>}
            <div className="admin-form-actions">
              <button type="button" className="secondary-button" disabled={resolveBusy} onClick={() => setResolving(null)}>
                {copy.back}
              </button>
              <button type="submit" className="primary-button" disabled={resolveBusy}>
                {resolveBusy ? copy.resolving : copy.confirmResolve}
              </button>
            </div>
          </form>
        </AdminDialog>
      )}
      {(cursor || next) && (
        <div className="admin-pagination">
          <div>
            <button className="secondary-button" disabled={!cursor} onClick={() => { setRows(null); setOpenId(''); setCursor(''); }}>
              {copy.latest}
            </button>
            <button className="secondary-button" disabled={!next} onClick={() => { setRows(null); setOpenId(''); setCursor(next ?? ''); }}>
              {copy.older}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
