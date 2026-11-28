'use client';
import { useEffect, useEffectEvent, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { apiRequest, ApiRequestError } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { useWalletCopy, walletStatus } from '@/i18n/payments';
import { useLocale } from '@/i18n/provider';
import type { SaleDetail } from '@/lib/operations';
import { AdminDialog } from './admin-dialog';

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

export function WalletHistory() {
  const en = useLocale().locale === 'en';
  const copy = useWalletCopy();
  const [show, setShow] = useState(false),
    [cursor, setCursor] = useState(''),
    [next, setNext] = useState<string | null>(null);
  const [rows, setRows] = useState<WalletOrder[]>([]),
    [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!show) return;
    const abort = new AbortController();
    apiRequest<{ items: WalletOrder[]; next: string | null }>(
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
  }, [show, cursor, copy, reload]);
  return (
    <section className="admin-card">
      <button
        type="button"
        className="secondary-button"
        aria-expanded={show}
        onClick={() => {
          setShow(!show);
          setCursor('');
        }}
      >
        {copy.history}
      </button>
      {show && (
        <>
          <button className="text-button" onClick={() => setReload((v) => v + 1)}>
            {copy.refresh}
          </button>
          {error && <p role="alert">{error}</p>}
          {!error && rows.length === 0 && <p>{copy.noRows}</p>}
          {rows.map((r) => (
            <p key={r.id}>
              <time>{new Date(r.createdAt).toLocaleString(en ? 'en-GB' : 'vi-VN')}</time> ·{' '}
              {r.reference} · {formatMoney(r.amount)} · {walletStatus(r.status, en)}
            </p>
          ))}
          {cursor && (
            <button className="text-button" onClick={() => setCursor('')}>
              {copy.latest}
            </button>
          )}
          {next && (
            <button className="text-button" onClick={() => setCursor(next)}>
              {copy.older}
            </button>
          )}
        </>
      )}
    </section>
  );
}
