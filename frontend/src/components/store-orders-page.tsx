'use client';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { OrderBadges, OrderItems, Timeline, formatTime } from '@/components/customer-orders';
import { useShopCopy } from '@/i18n/shop';
import { useStoreOrdersCopy } from '@/i18n/store-orders';
import { ApiRequestError } from '@/lib/api';
import { formatVND } from '@/lib/format';
import { shopApi, type OrderDetail, type OrderSummary } from '@/lib/shop';

const VIEWS = ['open', 'attention', 'closed', 'all'] as const;
const REASON_ACTIONS = ['CANCEL', 'NOTE', 'DELIVERY_FAILED'];

export function StoreOrdersPage() {
  const s = useStoreOrdersCopy();
  const { t, locale } = useShopCopy();
  const { user } = useAuth();
  const [view, setView] = useState<(typeof VIEWS)[number]>('open');
  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [selected, setSelected] = useState<OrderDetail | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [cash, setCash] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useCallback(() => shopApi.orders({ view, pageSize: '50' }).then((p) => setOrders(p.items)).catch(() => setError(t.loadFailed)), [view, t.loadFailed]);
  useEffect(() => { void list(); }, [list]);
  const open = async (id: string) => {
    setError(''); setPending(null);
    try { setSelected(await shopApi.order(id)); } catch { setError(t.loadFailed); }
  };
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || !pending || busy) return;
    if (REASON_ACTIONS.includes(pending) && reason.trim().length < 3) return setError(s.reasonRequired);
    setBusy(true); setError('');
    try {
      const next = await shopApi.act(selected.id, {
        action: pending, expectedVersion: selected.version,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        ...(pending === 'HANDOVER' && selected.paymentMethod === 'CASH' ? { cashReceived: cash.trim() } : {}),
      });
      setSelected(next); setPending(null); setReason(''); setCash('');
      void list();
    } catch (e) {
      const code = e instanceof ApiRequestError ? e.code : undefined;
      setError((code && t.errors[code]) || (e instanceof ApiRequestError && e.message) || t.loadFailed);
      if (code === 'VERSION_CONFLICT') await open(selected.id);
    } finally { setBusy(false); }
  }
  return (
    <div className="store-orders">
      <header className="store-orders-head">
        <div><h1>{s.title}</h1><p className="shop-muted">{s.hint}</p>{user?.role === 'ADMIN' && <p className="shop-muted">{s.adminNote}</p>}</div>
        <button className="secondary-button" onClick={() => void list()}><RefreshCw size={15} aria-hidden="true" /> {s.refresh}</button>
      </header>
      <div className="store-orders-tabs" role="tablist">
        {VIEWS.map((v) => <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'is-active' : ''} onClick={() => { if (v !== view) setOrders(null); setView(v); }}>{s.views[v]}</button>)}
      </div>
      <div className="store-orders-body">
        <ul className="order-list">
          {orders === null ? <li role="status">{t.loading}</li> : !orders.length ? <li>{s.empty}</li> : orders.map((o) => (
            <li key={o.id}>
              <button className={`order-row${selected?.id === o.id ? ' is-active' : ''}`} onClick={() => void open(o.id)}>
                <span><strong>{o.orderNumber}</strong><span className="shop-muted">{o.customerName} · {o.store.name} · {formatTime(o.createdAt, locale)}</span>
                  {o.cancelRequested && o.status === 'OPEN' && <span className="field-error">{s.cancelRequest}</span>}</span>
                <OrderBadges order={o} t={t} />
                <strong>{formatVND(o.totalAmount)}</strong>
              </button>
            </li>
          ))}
        </ul>
        <section className="store-order-detail" aria-live="polite">
          {!selected ? <p className="shop-muted">{s.select}</p> : (
            <>
              <h2>{selected.orderNumber}</h2>
              <OrderBadges order={selected} t={t} />
              <p>{s.customer}: {selected.customer?.fullName} · {selected.fulfillmentMethod === 'PICKUP' ? t.pickup : t.delivery} · {selected.paymentMethod === 'CASH' ? t.cash : t.zalopay}</p>
              {selected.contact && <p>{selected.contact.name} · {selected.contact.phone} · {selected.contact.address}</p>}
              {selected.note && <p className="shop-muted">{selected.note}</p>}
              {selected.cancelRequestedAt && selected.status === 'OPEN' && <p className="shop-notice">{s.cancelRequest}: {selected.cancelRequestReason}</p>}
              {selected.payment && <p className="shop-muted">ZaloPay · {t.walletStatus[selected.payment.status] ?? selected.payment.status}{selected.payment.transaction ? ` · ${t.transaction} ${selected.payment.transaction}` : ''}</p>}
              <OrderItems order={selected} t={t} />
              {selected.receipt && <p>{t.receipt}: <strong>{selected.receipt.displayCode ?? selected.receipt.invoiceNumber}</strong></p>}
              {selected.cashCollectedBy && <p className="shop-muted">{s.collectedBy}: {selected.cashCollectedBy}</p>}
              {selected.handedOverBy && <p className="shop-muted">{s.handedBy}: {selected.handedOverBy}</p>}
              {selected.cancelledBy && <p className="shop-muted">{s.cancelledBy}: {selected.cancelledBy} · {selected.cancelReason}</p>}
              <div className="shop-actions">
                {selected.actions.map((a) => (
                  <button key={a} className={a === 'CANCEL' ? 'danger-button' : a === 'NOTE' ? 'secondary-button' : 'primary-button'}
                    disabled={busy} onClick={() => { setPending(a); setError(''); setReason(''); setCash(''); }}>{s.actions[a] ?? a}</button>
                ))}
              </div>
              {pending && (
                <form className="shop-fields" onSubmit={submit}>
                  <p><strong>{s.actions[pending]}</strong></p>
                  {pending === 'HANDOVER' && selected.paymentMethod === 'CASH' && (
                    <label className="form-field"><span>{s.cashReceived} ({formatVND(selected.totalAmount)})</span>
                      <input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} required />
                      <span className="shop-muted">{s.cashHint}</span></label>
                  )}
                  {pending === 'HANDOVER' && selected.paymentMethod === 'ZALOPAY' && <p className="shop-muted">{s.walletPaid}</p>}
                  {pending === 'CANCEL' && selected.paymentStatus === 'PAID' && <p className="shop-notice">{s.refundHint}</p>}
                  {(REASON_ACTIONS.includes(pending) || pending !== 'HANDOVER') && (
                    <label className="form-field"><span>{s.reason}</span><input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></label>
                  )}
                  <div className="shop-actions">
                    <button type="button" className="secondary-button" onClick={() => setPending(null)}>{s.cancel}</button>
                    <button type="submit" className="primary-button" disabled={busy}>{s.submit}</button>
                  </div>
                </form>
              )}
              {error && <p className="form-error" role="alert">{error}</p>}
              <h3>{t.timeline}</h3>
              <Timeline order={selected} t={t} locale={locale} />
            </>
          )}
          {!selected && error && <p className="form-error" role="alert">{error}</p>}
        </section>
      </div>
    </div>
  );
}
