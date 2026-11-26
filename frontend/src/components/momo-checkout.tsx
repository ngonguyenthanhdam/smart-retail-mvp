'use client';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { apiRequest, ApiRequestError } from '@/lib/api';
import { usePaymentCopy, type PaymentStatus } from '@/i18n/payments';
import { formatMoney } from '@/lib/format';
import type { SaleDetail } from '@/lib/operations';
import { AdminDialog } from './admin-dialog';

export type CheckoutPayload = {
  locationId: string;
  discountAmount: string;
  items: { productId: string; quantity: string }[];
  clientRequestId: string;
  expectedTotal: string;
};
export type Payment = {
  id: string;
  status: PaymentStatus;
  amount: number;
  location: { id: string; name: string };
  subtotal?: string;
  prices?: { productId: string; name: string; unitPrice: string; lineTotal: string }[];
  qr: string | null;
  missingQr: boolean;
  saleId: string | null;
  paidAt: string | null;
  resultCode?: number | null;
  transId: string | null;
  items: CheckoutPayload['items'];
  discountAmount: string;
};
const ended = (p: Payment) => ['FAILED', 'EXPIRED', 'CANCELLED'].includes(p.status);
type Register = { enabled: boolean; active: Payment | null };

export function useMomoCheckout(
  userId: string | undefined,
  restore: (items: CheckoutPayload['items'], discount: string) => void,
  saved: (sale: SaleDetail) => void,
  refreshCatalog: () => void,
) {
  const copy = usePaymentCopy();
  const [enabled, setEnabled] = useState(false);
  const [intent, setIntent] = useState<CheckoutPayload | null>(null);
  const [payment, setPayment] = useState<Payment | null>(null);
  const [visible, setVisible] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [issue, setIssue] = useState<'amount' | 'problem' | 'priceChanged' | 'stock' | 'unavailable' | null>(null);
  const key = 'retailsense:momo:' + userId;
  const gate = useRef(false);
  const restored = useEffectEvent(restore);
  const completed = useEffectEvent(saved);
  const refresh = useEffectEvent(refreshCatalog);
  useEffect(() => {
    if (!userId) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function recover() {
      try {
        const resume = (current: CheckoutPayload, row: Payment | null) => {
          if (gate.current) return;
          gate.current = true;
          if (row) {
            try { sessionStorage.setItem(key, JSON.stringify(current)); } catch { /* Server still owns the hold. */ }
          }
          restored(current.items, current.discountAmount);
          setPayment(row);
          setIntent(current);
          setVisible(true);
        };
        try {
          const raw = sessionStorage.getItem(key);
          const local: CheckoutPayload | null = raw ? JSON.parse(raw) : null;
          if (local?.clientRequestId && Array.isArray(local.items)) resume(local, null);
        } catch { /* Recover from the register when local storage is unavailable. */ }
        const register = await apiRequest<Register>('/payments/momo/register', {
          signal: abort.signal,
        });
        if (abort.signal.aborted) return;
        setEnabled(register.enabled);
        const active = register.active;
        if (active)
          resume(
            {
              items: active.items,
              discountAmount: active.discountAmount,
              locationId: active.location.id,
              expectedTotal: String(active.amount),
              clientRequestId: active.id,
            },
            active,
          );
      } catch {
        if (!abort.signal.aborted) {
          setEnabled(false);
          timer = setTimeout(() => void recover(), 5000);
        }
      }
    }
    void recover();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [key, userId]);

  useEffect(() => {
    if (!intent) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let delay = 1800;
    let received = false;
    async function poll() {
      try {
        let row: Payment;
        try {
          row = await apiRequest<Payment>('/payments/momo/' + intent!.clientRequestId, {
            signal: abort.signal,
          });
        } catch (error) {
          if (received || !(error instanceof ApiRequestError) || error.status !== 404) throw error;
          // An interrupted POST is retried only with its original id and cart.
          row = await apiRequest<Payment>('/payments/momo', {
            method: 'POST',
            signal: abort.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(intent),
          });
        }
        if (abort.signal.aborted) return;
        received = true;
        setPayment(row);
        setDisconnected(false);
        delay = 2500;
        if (row.status === 'PAID' && row.saleId) {
          const sale = await apiRequest<SaleDetail>('/payments/momo/receipts/' + row.saleId, {
            signal: abort.signal,
          });
          if (!abort.signal.aborted) {
            sessionStorage.removeItem(key);
            completed(sale);
          }
          return;
        }
        if (ended(row)) {
          refresh();
          return;
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        if (!received && error instanceof ApiRequestError && error.code === 'OPEN_MOMO_PAYMENT') {
          try {
            const { active } = await apiRequest<Register>('/payments/momo/register', {
              signal: abort.signal,
            });
            if (active && !abort.signal.aborted && active.id !== intent!.clientRequestId) {
              const current = {
                items: active.items,
                discountAmount: active.discountAmount,
                locationId: active.location.id,
                expectedTotal: String(active.amount),
                clientRequestId: active.id,
              };
              sessionStorage.setItem(key, JSON.stringify(current));
              restored(current.items, current.discountAmount);
              setPayment(active);
              setIntent(current);
              return;
            }
          } catch {
            /* Keep the current checkout locked and retry. */
          }
        } else if (
          !received &&
          error instanceof ApiRequestError &&
          (error.status === 400 ||
            error.code === 'PRICE_CHANGED' ||
            error.code === 'INSUFFICIENT_STOCK' ||
            error.code === 'MOMO_UNAVAILABLE')
        ) {
          sessionStorage.removeItem(key);
          gate.current = false;
          refresh();
          const messages = { MOMO_AMOUNT: 'amount', PRICE_CHANGED: 'priceChanged', INSUFFICIENT_STOCK: 'stock',
            MOMO_UNAVAILABLE: 'unavailable' } as const;
          setIssue(messages[error.code as keyof typeof messages] ?? 'problem');
          setVisible(false);
          setIntent(null);
          return;
        }
        setDisconnected(true);
        delay = Math.min(15000, delay * 2);
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), delay);
    }
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [intent, key]);

  function start(payload: CheckoutPayload) {
    if (gate.current) return;
    try {
      sessionStorage.setItem(key, JSON.stringify(payload));
    } catch {
      setIssue('problem');
      return;
    }
    gate.current = true;
    setIssue(null);
    setPayment(null);
    setDisconnected(false);
    setIntent(payload);
    setVisible(true);
  }
  function dismiss() {
    setVisible(false);
    if (payment && ended(payment)) {
      sessionStorage.removeItem(key);
      gate.current = false;
      setIntent(null);
      setPayment(null);
    }
  }
  return {
    enabled,
    intent,
    payment,
    visible,
    disconnected,
    issue: issue ? copy[issue] : '',
    start,
    dismiss,
    show: () => setVisible(true),
    retry: () => {
      if (!intent || !payment || !ended(payment)) return;
      gate.current = false;
      start({ ...intent, clientRequestId: crypto.randomUUID() });
    },
  };
}

export function MomoDialog({
  checkout,
  store,
}: {
  checkout: ReturnType<typeof useMomoCheckout>;
  store?: string;
}) {
  const t = usePaymentCopy();
  const { intent, payment } = checkout;
  if (!checkout.visible || !intent) return null;
  const status = payment?.status ?? 'CREATING';
  const reason = t.reasons[payment?.resultCode as keyof typeof t.reasons];
  return (
    <AdminDialog titleId="momo-title" onClose={checkout.dismiss}>
      <div className="operation-dialog">
        <h2 id="momo-title">{t.title}</h2>
        <p className="field-hint">{t.sandbox}</p>
        <p>{payment?.location.name ?? store}</p>
        <p className="confirm-total">{formatMoney(payment?.amount ?? intent.expectedTotal)}</p>
        <p className="operation-number" style={{ overflowWrap: 'anywhere' }}>
          {t.order} · {intent.clientRequestId}
        </p>
        {status === 'PENDING' && payment?.qr && (
          <figure style={{ margin: '1rem auto', textAlign: 'center' }}>
            <QRCodeSVG
              value={payment.qr}
              size={288}
              level="M"
              marginSize={4}
              title="MoMo QR"
              style={{ maxWidth: '100%', height: 'auto' }}
            />
            <figcaption>{t.scan}</figcaption>
          </figure>
        )}
        <p role="status">{checkout.disconnected ? t.check : t.statuses[status]}</p>
        {status === 'FAILED' && reason && <p>{reason}</p>}
        {payment?.paidAt ? (
          <p>{t.received}</p>
        ) : payment?.missingQr ? (
          <p>{t.missing}</p>
        ) : (
          (!payment || !ended(payment)) && <p className="field-hint">{t.pendingHint}</p>
        )}
        <div className="admin-form-actions">
          <button type="button" className="secondary-button" onClick={checkout.dismiss}>
            {t.close}
          </button>
          {payment && ended(payment) && (
            <button type="button" className="primary-button" onClick={checkout.retry}>
              {t.retry}
            </button>
          )}
        </div>
      </div>
    </AdminDialog>
  );
}
