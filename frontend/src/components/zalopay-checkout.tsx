'use client';
import { Fragment, useEffect, useEffectEvent, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { apiRequest, ApiRequestError } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { usePaymentCopy, useWalletCopy, walletStatus } from '@/i18n/payments';
import { useLocale, useMessages } from '@/i18n/provider';
import type { SaleDetail } from '@/lib/operations';
import { AdminDialog } from './admin-dialog';
import { CopyValue } from './record-reference';
import { StatusBadge } from './status-value';
import type { StatusTone } from '@/lib/presentation-status';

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
  const seconds = row ? Math.max(0, Math.ceil((Date.parse(row.expiresAt) - clock) / 1000)) : 0;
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
              {row?.cancelRequested && !terminal
                ? copy.cancelling
                : row && !seconds && !terminal
                  ? copy.finalCheck
                  : walletStatus(row?.status ?? 'CREATING', en)}
            </p>
            {row && !terminal && (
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

function walletTone(status: string): StatusTone {
  if (status === 'PAID') return 'success';
  if (status === 'FAILED' || status === 'EXPIRED' || status === 'CANCELLED') return 'danger';
  if (status === 'REVIEW_REQUIRED' || status === 'PENDING') return 'warning';
  return 'neutral';
}

/**
 * Sổ giao dịch ZaloPay Sandbox: phân trang theo con trỏ (không có tổng số/số trang),
 * vì vậy không đánh STT. Mã yêu cầu và mã giao dịch dài nằm trong phần chi tiết có nút sao chép.
 */
export function WalletHistory({ hint }: { hint?: string }) {
  const en = useLocale().locale === 'en';
  const copy = useWalletCopy();
  const payment = usePaymentCopy();
  const { statusCopy } = useMessages();
  const [cursor, setCursor] = useState(''),
    [next, setNext] = useState<string | null>(null);
  const [rows, setRows] = useState<WalletLedgerRow[] | null>(null),
    [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [openId, setOpenId] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    apiRequest<{ items: WalletLedgerRow[]; next: string | null }>(
      walletPath + '/history' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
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
  }, [cursor, copy, reload]);
  return (
    <section className="admin-card wallet-ledger" aria-label={copy.history}>
      <div className="wallet-ledger-head">
        {hint && <p className="field-hint">{hint}</p>}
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
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!error && rows === null && <p className="admin-loading" role="status">{copy.loading}</p>}
      {!error && rows?.length === 0 && <p>{copy.noRows}</p>}
      {!!rows?.length && <p className="table-scroll-hint">{statusCopy.tableHint}</p>}
      {!!rows?.length && (
        <div className="admin-table-scroll" tabIndex={0} role="region" aria-label={copy.history}>
          <table className="admin-table">
            <thead>
              <tr>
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
                    <td>
                      <time dateTime={r.createdAt}>{new Date(r.createdAt).toLocaleString(en ? 'en-GB' : 'vi-VN')}</time>
                    </td>
                    <td>{r.locationName}</td>
                    <td className="numeric-cell">{formatMoney(r.amount)}</td>
                    <td>
                      <StatusBadge tone={walletTone(r.status)}>{walletStatus(r.status, en)}</StatusBadge>
                    </td>
                    <td className="operation-number">{r.saleCode ?? '—'}</td>
                    <td>
                      <button
                        type="button"
                        className="text-button"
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
                      <td colSpan={6}>
                        <dl className="reference-list">
                          <CopyValue label={copy.reference} value={r.reference} />
                          {r.transId && <CopyValue label={payment.transaction} value={r.transId} />}
                        </dl>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(cursor || next) && (
        <div className="admin-pagination">
          <div>
            <button className="secondary-button" disabled={!cursor} onClick={() => { setRows(null); setCursor(''); }}>
              {copy.latest}
            </button>
            <button className="secondary-button" disabled={!next} onClick={() => { setRows(null); setCursor(next ?? ''); }}>
              {copy.older}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
