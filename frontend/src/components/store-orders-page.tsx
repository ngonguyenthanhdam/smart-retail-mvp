'use client';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { OrderItems, Timeline, formatTime } from '@/components/customer-orders';
import { useShopCopy } from '@/i18n/shop';
import { useStoreOrdersCopy } from '@/i18n/store-orders';
import { ApiRequestError } from '@/lib/api';
import { formatVND } from '@/lib/format';
import { orderLabels, shopApi, type OrderDetail, type OrderSummary } from '@/lib/shop';

const VIEWS = ['open', 'attention', 'closed', 'all'] as const;
const REASON_ACTIONS = ['CANCEL', 'NOTE', 'DELIVERY_FAILED'];
/** Confirmations without a reason field: the customer's request (or the failed refund) is the reason. */
const NO_REASON_ACTIONS = ['HANDOVER', 'CONFIRM_CANCEL', 'RETRY_REFUND'];
const fill = (text: string, amount: string) => text.replace('{amount}', amount);
type StatusOrder = Pick<OrderDetail, 'status' | 'fulfillmentMethod' | 'fulfillmentStatus' | 'paymentMethod' | 'paymentStatus'>;
const tone = (value: string, done: string[], problem: string[]) =>
  done.includes(value) ? 'is-active' : problem.includes(value) ? 'is-danger' : 'is-warning';

/**
 * Back-office status: order, fulfilment and payment are labelled separately so "paid" is never
 * read as "delivered". Same values and transitions as the customer badges; presentation only.
 */
function StoreOrderStatus({ order }: { order: StatusOrder }) {
  const s = useStoreOrdersCopy();
  const { t } = useShopCopy();
  const { fulfillment, payment } = orderLabels(order);
  const items = [
    { key: 'order', label: s.statusLabels.order, text: t.status[order.status] ?? order.status,
      className: tone(order.status, ['COMPLETED'], ['CANCELLED']) },
    ...(order.status !== 'CANCELLED' ? [{ key: 'fulfillment', label: s.statusLabels.fulfillment, text: t.fulfillment[fulfillment] ?? fulfillment,
      className: tone(fulfillment, ['HANDED_OVER_PICKUP', 'HANDED_OVER_DELIVERY'], ['DELIVERY_FAILED']) }] : []),
    { key: 'payment', label: s.statusLabels.payment, text: t.payment[payment] ?? payment,
      className: tone(payment, ['PAID_CASH', 'PAID_DONE', 'PAID', 'REFUNDED'], ['REFUND_REQUIRED', 'REVIEW_REQUIRED', 'REFUND_FAILED']) },
  ];
  return (
    <span className="order-status-group">
      {items.map((item) => (
        <span key={item.key} className="order-status-item">
          <small>{item.label}</small>
          <span className={`record-status ${item.className}`}>{item.text}</span>
        </span>
      ))}
    </span>
  );
}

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
    <div className="page-content store-orders">
      <div className="page-heading">
        <div><h1>{s.title}</h1></div>
        <button type="button" className="secondary-button" onClick={() => void list()}><RefreshCw size={16} aria-hidden="true" /> {s.refresh}</button>
      </div>
      <div className="store-orders-tabs" role="tablist">
        {VIEWS.map((v) => <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'is-active' : ''} onClick={() => { if (v !== view) setOrders(null); setView(v); }}>{s.views[v]}</button>)}
      </div>
      <div className="store-orders-body">
        <ul className="order-list">
          {orders === null ? <li role="status">{t.loading}</li> : !orders.length ? <li>{s.empty}</li> : orders.map((o) => (
            <li key={o.id}>
              <button type="button" className={`order-row${selected?.id === o.id ? ' is-active' : ''}${o.cancelRequested && o.status === 'OPEN' ? ' is-cancel-requested' : ''}`}
                aria-pressed={selected?.id === o.id} onClick={() => void open(o.id)}>
                <span className="order-row-main">
                  <strong className="operation-number">{o.orderNumber}</strong>
                  <span className="order-row-meta">{o.customerName} · {o.store.name}</span>
                  <span className="order-row-meta">{formatTime(o.createdAt, locale)} · {o.fulfillmentMethod === 'PICKUP' ? t.pickup : t.delivery} · {o.paymentMethod === 'CASH' ? t.cash : t.zalopay}</span>
                  {o.cancelRequested && o.status === 'OPEN' && (
                    <span className="order-cancel-flag"><AlertTriangle size={15} aria-hidden="true" /> {s.cancelRequest}</span>
                  )}
                </span>
                <StoreOrderStatus order={o} />
                <strong className="order-row-total">{formatVND(o.totalAmount)}</strong>
              </button>
            </li>
          ))}
        </ul>
        <section className="store-order-detail admin-card" aria-live="polite">
          {!selected ? <p className="shop-muted">{s.select}</p> : (
            <>
              <div className="store-order-title">
                <h2 className="operation-number">{selected.orderNumber}</h2>
                <strong className="order-row-total">{formatVND(selected.totalAmount)}</strong>
              </div>
              <StoreOrderStatus order={selected} />
              <p>{s.customer}: {selected.customer?.fullName} · {selected.fulfillmentMethod === 'PICKUP' ? t.pickup : t.delivery} · {selected.paymentMethod === 'CASH' ? t.cash : t.zalopay}</p>
              {selected.contact && <p>{selected.contact.name} · {selected.contact.phone} · {selected.contact.address}</p>}
              {selected.note && <p className="shop-muted">{selected.note}</p>}
              {selected.cancelRequestedAt && selected.status === 'OPEN' && (
                <div className="order-cancel-banner" role="alert">
                  <AlertTriangle size={22} aria-hidden="true" />
                  <div>
                    <strong>{s.cancelRequestTitle}</strong>
                    <p>{s.cancelRequestReason}: {selected.cancelRequestReason || '—'} · {s.requestedAt} {formatTime(selected.cancelRequestedAt, locale)}</p>
                    <p>{s.cancelRequestBody}</p>
                  </div>
                </div>
              )}
              {selected.payment && <p className="shop-muted">ZaloPay · {t.walletStatus[selected.payment.status] ?? selected.payment.status}{selected.payment.transaction ? ` · ${t.transaction} ${selected.payment.transaction}` : ''}</p>}
              {selected.refund && (
                <div className={`order-refund-panel is-${selected.refund.status.toLowerCase()}`}>
                  <strong>{s.refundTitle}: {formatVND(String(selected.refund.amount))}</strong>
                  <span>{t.refundStatus[selected.refund.status] ?? selected.refund.status}
                    {selected.refund.completedAt ? ` · ${s.refundedAt} ${formatTime(selected.refund.completedAt, locale)}` : ''}</span>
                  {selected.refund.attempts > 0 && selected.refund.status !== 'SUCCEEDED' && <small>{s.refundAttempts}: {selected.refund.attempts}</small>}
                  {selected.refund.lastError && selected.refund.status !== 'SUCCEEDED' && <small>{s.refundError}: {selected.refund.lastError}</small>}
                </div>
              )}
              <OrderItems order={selected} t={t} />
              {selected.receipt && <p>{t.receipt}: <strong>{selected.receipt.displayCode ?? selected.receipt.invoiceNumber}</strong></p>}
              {selected.cashCollectedBy && <p className="shop-muted">{s.collectedBy}: {selected.cashCollectedBy}</p>}
              {selected.handedOverBy && <p className="shop-muted">{s.handedBy}: {selected.handedOverBy}</p>}
              {selected.cancelledBy && <p className="shop-muted">{s.cancelledBy}: {selected.cancelledBy} · {selected.cancelReason}</p>}
              {user?.role === 'ADMIN' && <p className="shop-muted">{s.readOnlyAdmin}</p>}
              <div className="shop-actions store-order-actions" role="group" aria-label={s.actionsTitle}>
                {selected.actions.map((a) => (
                  <button key={a} className={a === 'CANCEL' || a === 'CONFIRM_CANCEL' ? 'danger-button' : a === 'NOTE' ? 'secondary-button' : 'primary-button'}
                    disabled={busy} onClick={() => { setPending(a); setError(''); setReason(''); setCash(''); }}>
                    {a === 'CONFIRM_CANCEL' && selected.paymentMethod === 'ZALOPAY' ? s.confirmCancelRefund : s.actions[a] ?? a}
                  </button>
                ))}
              </div>
              {pending && (
                <form className="shop-fields" onSubmit={submit}>
                  <p><strong>{pending === 'CONFIRM_CANCEL' && selected.paymentMethod === 'ZALOPAY' ? s.confirmCancelRefund : s.actions[pending]}</strong></p>
                  {pending === 'CONFIRM_CANCEL' && (
                    <p className="shop-notice">{selected.paymentStatus === 'PAID' ? fill(s.confirmCancelHint, formatVND(selected.totalAmount)) : s.confirmCancelHintCash}</p>
                  )}
                  {pending === 'RETRY_REFUND' && <p className="shop-notice">{fill(s.retryRefundHint, formatVND(selected.totalAmount))}</p>}
                  {pending === 'HANDOVER' && selected.paymentMethod === 'CASH' && (
                    <label className="form-field"><span>{s.cashReceived} ({formatVND(selected.totalAmount)})</span>
                      <input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} required />
                      <span className="shop-muted">{s.cashHint}</span></label>
                  )}
                  {pending === 'HANDOVER' && selected.paymentMethod === 'ZALOPAY' && <p className="shop-muted">{s.walletPaid}</p>}
                  {pending === 'CANCEL' && selected.paymentStatus === 'PAID' && <p className="shop-notice">{fill(s.refundHint, formatVND(selected.totalAmount))}</p>}
                  {(REASON_ACTIONS.includes(pending) || !NO_REASON_ACTIONS.includes(pending)) && (
                    <label className="form-field"><span>{s.reason}</span><input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></label>
                  )}
                  <div className="shop-actions">
                    <button type="button" className="secondary-button" onClick={() => setPending(null)}>{s.cancel}</button>
                    <button type="submit" className={pending === 'CONFIRM_CANCEL' || pending === 'CANCEL' ? 'danger-button' : 'primary-button'} disabled={busy}>
                      {pending === 'CONFIRM_CANCEL' && selected.paymentMethod === 'ZALOPAY' ? s.confirmCancelRefund : s.submit}
                    </button>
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
