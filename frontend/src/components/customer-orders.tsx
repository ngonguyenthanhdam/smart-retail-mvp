'use client';
import { CopyValue } from './record-reference';
import { QRCodeSVG } from 'qrcode.react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useShopCopy, type ShopCopy } from '@/i18n/shop';
import { usePromotionsCopy } from '@/i18n/promotions';
import { ApiRequestError } from '@/lib/api';
import { formatQuantity, formatVND } from '@/lib/format';
import { newRequestId, orderLabels, shopApi, type OrderDetail, type OrderSummary } from '@/lib/shop';

export function formatTime(value: string | null | undefined, locale: string) {
  return value ? new Date(value).toLocaleString(locale === 'en' ? 'en-GB' : 'vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '—';
}

export function OrderBadges({ order, t }: { order: Parameters<typeof orderLabels>[0]; t: ShopCopy }) {
  const { fulfillment, payment } = orderLabels(order);
  return (
    <span className="order-badges">
      <span className={`status-badge order-${order.status.toLowerCase()}`}>{t.status[order.status] ?? order.status}</span>
      {order.status !== 'CANCELLED' && <span className="status-badge">{t.fulfillment[fulfillment] ?? fulfillment}</span>}
      <span className={`status-badge pay-${order.paymentStatus.toLowerCase()}`}>{t.payment[payment] ?? payment}</span>
    </span>
  );
}

export function MyOrdersPage() {
  const { t, locale } = useShopCopy();
  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { shopApi.orders({ pageSize: '50' }).then((p) => setOrders(p.items)).catch(() => setError(t.loadFailed)); }, [t.loadFailed]);
  if (error) return <p role="alert">{error}</p>;
  if (!orders) return <p role="status">{t.loading}</p>;
  return (
    <section className="shop-orders" aria-labelledby="orders-title">
      <h1 id="orders-title">{t.myOrders}</h1>
      {!orders.length ? <p>{t.noOrders} <Link href="/shop">{t.continueShopping}</Link></p> : (
        <ul className="order-list">
          {orders.map((o) => (
            <li key={o.id}>
              <Link href={`/account/orders/${o.id}`} className="order-row">
                <span><strong>{o.orderNumber}</strong><span className="shop-muted">{o.store.name} · {formatTime(o.createdAt, locale)}</span></span>
                <OrderBadges order={o} t={t} />
                <strong>{formatVND(o.totalAmount)}</strong>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function nextStepKey(order: OrderDetail) {
  if (order.status === 'COMPLETED') return 'DONE';
  if (order.paymentStatus === 'REFUND_REQUIRED' || order.paymentStatus === 'REFUND_FAILED') return 'REFUND';
  if (order.paymentStatus === 'REFUNDING') return 'REFUNDING';
  if (order.paymentStatus === 'REFUNDED') return 'REFUNDED';
  if (order.status === 'CANCELLED') return 'CANCELLED';
  if (order.paymentStatus === 'REVIEW_REQUIRED') return 'REVIEW';
  if (order.paymentMethod === 'ZALOPAY' && ['UNPAID', 'PENDING'].includes(order.paymentStatus)) return 'PAY';
  return order.fulfillmentStatus as keyof ShopCopy['next'];
}

export function Timeline({ order, t, locale }: { order: OrderDetail; t: ShopCopy; locale: string }) {
  return (
    <ol className="order-timeline">
      {order.timeline.map((e, i) => (
        <li key={i}>
          <strong>{t.events[e.action] ?? e.action}</strong>
          <span className="shop-muted">{formatTime(e.at, locale)}{e.actor ? ` · ${e.actor.name}` : ''}</span>
          {e.detail && typeof e.detail.reason === 'string' && <span>{e.detail.reason}</span>}
          {e.detail && typeof e.detail.note === 'string' && <span>{e.detail.note}</span>}
        </li>
      ))}
    </ol>
  );
}

export function OrderItems({ order, t }: { order: OrderDetail; t: ShopCopy }) {
  const { p: promo } = usePromotionsCopy();
  return (
    <section className="shop-summary" aria-label={t.items}>
      <ul>
        {order.items.map((i) => (
          <li key={i.productId}>
            <span>{i.productName} × {formatQuantity(i.quantity)} {i.unitName ?? ''} <span className="shop-muted">@ {formatVND(i.unitPrice)}{i.promotionFlag ? ` · ${promo.promoTag}` : ''}</span></span>
            <span>{formatVND(i.lineTotal)}</span>
          </li>
        ))}
      </ul>
      <p className="shop-total"><span>{t.total}</span><strong>{formatVND(order.totalAmount)}</strong></p>
    </section>
  );
}

export function CustomerOrderPage({ id }: { id: string }) {
  const { t, locale } = useShopCopy();
  const router = useRouter();
  const params = useSearchParams();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const autoPay = useRef(false);
  const load = useCallback(() => shopApi.order(id).then(setOrder).catch((e) => setError(e instanceof ApiRequestError && e.status === 404 ? '404' : t.loadFailed)), [id, t.loadFailed]);
  useEffect(() => { void load(); }, [load]);
  const live = order?.payment && ['CREATING', 'VERIFYING', 'PENDING'].includes(order.payment.status) && !order.payment.paidAt;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [live, load]);
  const run = async (action: () => Promise<OrderDetail>) => {
    setBusy(true); setError('');
    try { setOrder(await action()); setConfirming(false); }
    catch (e) {
      const code = e instanceof ApiRequestError ? e.code : undefined;
      setError((code && t.errors[code]) || (e instanceof ApiRequestError && e.message) || t.loadFailed);
      void load();
    } finally { setBusy(false); }
  };
  useEffect(() => {
    if (!order || autoPay.current || params.get('pay') !== '1') return;
    autoPay.current = true;
    router.replace(`/account/orders/${id}`);
    if (order.actions.includes('PAY')) setTimeout(() => void run(() => shopApi.pay(id, newRequestId())), 0);
    // run is stable enough for a one-time start
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, params, id, router]);

  if (error === '404') return <div className="shop-panel"><p>404</p><Link href="/account/orders">{t.back}</Link></div>;
  if (!order) return error ? <p role="alert">{error}</p> : <p role="status">{t.loading}</p>;
  const step = nextStepKey(order);
  return (
    <article className="shop-order" aria-labelledby="order-title">
      <Link href="/account/orders" className="text-button">← {t.back}</Link>
      <header className="shop-order-head">
        <h1 id="order-title">{t.orderNo} {order.orderNumber}</h1>
        <OrderBadges order={order} t={t} />
      </header>
      <p className="shop-muted">{order.store.name}{order.store.address ? ` · ${order.store.address}` : ''} · {formatTime(order.createdAt, locale)}</p>
      <p className="shop-next"><strong>{t.nextStep}:</strong> {t.next[step]}</p>
      {order.cancelRequestedAt && order.status === 'OPEN' && <p className="shop-notice">{t.cancelRequested}</p>}
      <p>{order.fulfillmentMethod === 'PICKUP' ? t.pickup : t.delivery} · {order.paymentMethod === 'CASH' ? t.cash : t.zalopay}</p>
      {order.contact && <p className="shop-muted">{order.contact.name} · {order.contact.phone} · {order.contact.address}</p>}
      {order.holdExpiresAt && order.status === 'OPEN' && <p className="shop-muted">{t.holdUntil}: {formatTime(order.holdExpiresAt, locale)}</p>}
      {order.payment && (
        <section className="shop-wallet" aria-live="polite">
          <p><strong>ZaloPay Sandbox</strong> · {t.walletStatus[order.payment.status] ?? order.payment.status}</p>
          {(order.payment.reference || order.payment.transaction) && (
            <dl className="reference-list">
              {order.payment.reference && <CopyValue label={t.reference} value={order.payment.reference} />}
              {order.payment.transaction && <CopyValue label={t.transaction} value={order.payment.transaction} />}
            </dl>
          )}
          {order.payment.qr && (
            <div className="shop-qr">
              <QRCodeSVG value={order.payment.qr} size={184} marginSize={2} title={t.scanQr} />
              <div>
                <p>{t.scanQr}</p>
                <p className="shop-muted">{t.expiresAt}: {formatTime(order.payment.expiresAt, locale)}</p>
                <a className="secondary-button" href={order.payment.qr} target="_blank" rel="noreferrer noopener">{t.openWallet}</a>
              </div>
            </div>
          )}
          {order.payment.paidAt && <p className="shop-muted">{t.paidAt}: {formatTime(order.payment.paidAt, locale)}</p>}
          {order.refund && (
            <p className={`order-refund-line is-${order.refund.status.toLowerCase()}`}>
              <strong>{t.refundTitle}:</strong> {t.refundStatus[order.refund.status] ?? order.refund.status}
              {order.refund.completedAt ? ` · ${t.refundedAt} ${formatTime(order.refund.completedAt, locale)}` : ''}
            </p>
          )}
        </section>
      )}
      <OrderItems order={order} t={t} />
      {order.receipt && <p>{t.receipt}: <strong>{order.receipt.displayCode ?? order.receipt.invoiceNumber}</strong> · {formatTime(order.receipt.soldAt, locale)}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="shop-actions">
        {order.actions.includes('PAY') && <button className="primary-button" disabled={busy} onClick={() => run(() => shopApi.pay(id, newRequestId()))}>{t.payNow}</button>}
        {order.actions.includes('CANCEL_PAYMENT') && order.payment && <button className="secondary-button" disabled={busy} onClick={() => run(() => shopApi.cancelPayment(id, order.payment!.id))}>{t.cancelPayment}</button>}
        {(order.actions.includes('CANCEL') || order.actions.includes('REQUEST_CANCEL')) && !confirming &&
          <button className="danger-button" disabled={busy} onClick={() => setConfirming(true)}>{order.actions.includes('CANCEL') ? t.cancelOrder : t.requestCancel}</button>}
      </div>
      {confirming && (
        <form className="shop-fields" onSubmit={(e) => { e.preventDefault(); void run(() => shopApi.cancel(id, { reason: reason.trim() || undefined, expectedVersion: order.version })); }}>
          <label className="form-field"><span>{t.cancelReason}</span><input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="shop-actions">
            <button type="button" className="secondary-button" onClick={() => setConfirming(false)}>{t.back}</button>
            <button type="submit" className="danger-button" disabled={busy}>{t.confirmCancel}</button>
          </div>
        </form>
      )}
      <section aria-labelledby="timeline-title"><h2 id="timeline-title">{t.timeline}</h2><Timeline order={order} t={t} locale={locale} /></section>
    </article>
  );
}
