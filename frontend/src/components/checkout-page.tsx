'use client';
import { LoaderCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useShopCart } from '@/components/shop-page';
import { useShopCopy } from '@/i18n/shop';
import { ApiRequestError } from '@/lib/api';
import { formatQuantity, formatVND } from '@/lib/format';
import { normalizePhone } from '@/lib/shop-math';
import { lineTotal, newRequestId, readStore, shopApi, subscribeShop, sumMoney, type ShopProduct } from '@/lib/shop';

export function CheckoutPage() {
  const { t } = useShopCopy();
  const router = useRouter();
  const storeId = useSyncExternalStore(subscribeShop, readStore, () => null);
  const [storeName, setStoreName] = useState('');
  const [products, setProducts] = useState<Map<string, ShopProduct> | null>(null);
  const [reload, setReload] = useState(0);
  const { lines, save } = useShopCart(storeId);
  const [fulfillment, setFulfillment] = useState<'PICKUP' | 'DELIVERY'>('PICKUP');
  const [payment, setPayment] = useState<'CASH' | 'ZALOPAY'>('CASH');
  const [form, setForm] = useState({ name: '', phone: '', address: '', note: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => {
    if (!storeId || !lines.length) return;
    let live = true;
    (async () => {
      const found = new Map<string, ShopProduct>();
      for (let page = 1; page <= 10; page++) {
        const result = await shopApi.products(storeId, '', page);
        setStoreName(result.store.name);
        for (const p of result.items) found.set(p.productId, p);
        if (lines.every((l) => found.has(l.productId)) || page * result.pageSize >= result.total) break;
      }
      if (live) setProducts(found);
    })().catch(() => { if (live) setMessage(t.loadFailed); });
    return () => { live = false; };
    // Reload on demand (price/stock change) or when the cart changes.
  }, [storeId, lines, reload, t.loadFailed]);

  const priced = lines.map((l) => ({ ...l, product: products?.get(l.productId) }));
  const total = sumMoney(priced.flatMap((l) => (l.product ? [lineTotal(l.product.price, l.quantity)] : [])));
  const body = {
    storeId, fulfillmentMethod: fulfillment, paymentMethod: payment, items: lines, expectedTotal: total,
    ...(fulfillment === 'DELIVERY' ? { contactName: form.name.trim(), contactPhone: form.phone.trim(), deliveryAddress: form.address.trim() } : {}),
    ...(form.note.trim() ? { note: form.note.trim() } : {}),
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !storeId) return;
    const next: Record<string, string> = {};
    if (fulfillment === 'DELIVERY') {
      if (form.name.trim().length < 2) next.name = t.nameRequired;
      if (!normalizePhone(form.phone)) next.phone = t.invalidPhone;
      if (form.address.trim().length < 10) next.address = t.shortAddress;
    }
    setErrors(next);
    setMessage('');
    if (Object.keys(next).length || priced.some((l) => !l.product)) return;
    // Same content keeps the same request id, so a retry after a lost response returns the same order.
    const key = JSON.stringify(body);
    if (request.current?.key !== key) request.current = { key, id: newRequestId() };
    setBusy(true);
    try {
      const order = await shopApi.place({ ...body, requestId: request.current.id });
      save([]);
      request.current = null;
      router.push(`/account/orders/${order.id}${order.paymentMethod === 'ZALOPAY' ? '?pay=1' : ''}`);
    } catch (error) {
      const code = error instanceof ApiRequestError ? error.code : undefined;
      if (code === 'PRICE_CHANGED' || code === 'INSUFFICIENT_STOCK' || code === 'PRODUCT_NOT_AVAILABLE_AT_STORE') {
        setReload((n) => n + 1);
        setMessage(code === 'PRICE_CHANGED' ? t.priceChanged : code === 'INSUFFICIENT_STOCK' ? t.insufficient : t.unavailable);
      } else if (code === 'INVALID_PHONE') setErrors({ phone: t.invalidPhone });
      else if (code === 'INVALID_ADDRESS') setErrors({ address: t.shortAddress });
      else if (code === 'WHOLE_QUANTITY_REQUIRED') setMessage(t.wholeOnly);
      else if (code === 'WALLET_AMOUNT_INVALID') setMessage(t.walletWhole);
      else setMessage(error instanceof ApiRequestError && error.status < 500 && error.message ? error.message : t.failed);
    } finally {
      setBusy(false);
    }
  }

  if (!storeId || !lines.length)
    return <div className="shop-panel"><h1>{t.checkoutTitle}</h1><p>{t.emptyCart}</p><Link className="secondary-button" href="/shop">{t.continueShopping}</Link></div>;
  const field = (key: keyof typeof form, label: string, props: Record<string, unknown> = {}) => (
    <label className="form-field">
      <span>{label}</span>
      <input value={form[key]} disabled={busy} aria-invalid={Boolean(errors[key])}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })} {...props} />
      {errors[key] && <p className="field-error">{errors[key]}</p>}
    </label>
  );
  return (
    <form className="shop-checkout" onSubmit={submit} noValidate aria-busy={busy}>
      <h1>{t.checkoutTitle}</h1>
      <p className="shop-muted">{t.store}: <strong>{storeName}</strong></p>
      <fieldset className="shop-choice">
        <legend>{t.receive}</legend>
        {(['PICKUP', 'DELIVERY'] as const).map((m) => (
          <label key={m} className={fulfillment === m ? 'is-selected' : ''}>
            <input type="radio" name="fulfillment" checked={fulfillment === m} onChange={() => setFulfillment(m)} disabled={busy} />
            <strong>{m === 'PICKUP' ? t.pickup : t.delivery}</strong>
            <span>{m === 'PICKUP' ? t.pickupHint : t.deliveryHint}</span>
          </label>
        ))}
      </fieldset>
      {fulfillment === 'DELIVERY' && (
        <div className="shop-fields">
          {field('name', t.recipient, { autoComplete: 'name', maxLength: 150, required: true })}
          {field('phone', t.phone, { autoComplete: 'tel', inputMode: 'tel', maxLength: 20, required: true })}
          {field('address', t.address, { autoComplete: 'street-address', maxLength: 300, required: true })}
        </div>
      )}
      <div className="shop-fields">{field('note', t.note, { maxLength: 300 })}</div>
      <fieldset className="shop-choice">
        <legend>{t.payWith}</legend>
        {(['CASH', 'ZALOPAY'] as const).map((m) => (
          <label key={m} className={payment === m ? 'is-selected' : ''}>
            <input type="radio" name="payment" checked={payment === m} onChange={() => setPayment(m)} disabled={busy} />
            <strong>{m === 'CASH' ? t.cash : t.zalopay}</strong>
            <span>{m === 'CASH' ? t.cashHint : t.walletHint}</span>
          </label>
        ))}
      </fieldset>
      <section className="shop-summary" aria-label={t.items}>
        <ul>
          {priced.map((l) => (
            <li key={l.productId}>
              <span>{l.product?.name ?? '—'} × {formatQuantity(l.quantity)} {l.product?.unit.name ?? ''}</span>
              <span>{l.product ? formatVND(lineTotal(l.product.price, l.quantity)) : ''}</span>
            </li>
          ))}
        </ul>
        <p className="shop-total"><span>{t.total}</span><strong>{formatVND(total)}</strong></p>
      </section>
      {message && <p className="form-error" role="alert">{message}</p>}
      <div className="shop-actions">
        <Link className="secondary-button" href="/shop">{t.continueShopping}</Link>
        <button type="submit" className="primary-button" disabled={busy || !products}>
          {busy ? <><LoaderCircle className="loading-icon" size={16} aria-hidden="true" /> {t.placing}</> : t.placeOrder}
        </button>
      </div>
    </form>
  );
}
