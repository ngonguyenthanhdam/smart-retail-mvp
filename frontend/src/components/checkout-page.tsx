'use client';
import { LoaderCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { PriceChangeNotice, useCartCatalog, useShopCart } from '@/components/shop-page';
import { useShopCopy } from '@/i18n/shop';
import { ApiRequestError } from '@/lib/api';
import { formatQuantity, formatVND } from '@/lib/format';
import { normalizePhone } from '@/lib/shop-math';
import { changedPrices, confirmPrices, lineTotal, newRequestId, readStore, shopApi, subscribeShop, sumMoney } from '@/lib/shop';

export function CheckoutPage() {
  const { t } = useShopCopy();
  const router = useRouter();
  const { user } = useAuth();
  const storeId = useSyncExternalStore(subscribeShop, readStore, () => null);
  const [reload, setReload] = useState(0);
  const { lines, save } = useShopCart(storeId);
  const { products, storeName, failed } = useCartCatalog(storeId, lines, reload);
  // Delivery is the default; recipient name and phone start from the signed-in account and may be
  // changed for this order only (the account profile is never updated from checkout).
  const [fulfillment, setFulfillment] = useState<'PICKUP' | 'DELIVERY'>('DELIVERY');
  const [payment, setPayment] = useState<'CASH' | 'ZALOPAY'>('CASH');
  const [form, setForm] = useState(() => ({ name: user?.fullName ?? '', phone: user?.phone ?? '', address: '', note: '' }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<{ key: string; id: string } | null>(null);

  // Lines from before price tracking get the current price as their confirmed price.
  useEffect(() => {
    if (products && lines.some((l) => l.price === undefined)) save(confirmPrices(lines, products));
  }, [products, lines, save]);
  const changes = products ? changedPrices(lines, products) : [];

  const priced = lines.map((l) => ({ ...l, product: products?.get(l.productId) }));
  const total = sumMoney(priced.flatMap((l) => (l.product ? [lineTotal(l.product.price, l.quantity)] : [])));
  const body = {
    storeId, fulfillmentMethod: fulfillment, paymentMethod: payment, expectedTotal: total,
    items: lines.map(({ productId, quantity }) => ({ productId, quantity })),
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
    // The customer confirms any price change (e.g. a promotion started or ended) before paying.
    if (Object.keys(next).length || priced.some((l) => !l.product) || changes.length) return;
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
        aria-describedby={errors[key] ? `checkout-${key}-error` : undefined}
        onChange={(e) => {
          setForm({ ...form, [key]: e.target.value });
          if (errors[key]) setErrors({ ...errors, [key]: '' });
        }} {...props} />
      {errors[key] && <p id={`checkout-${key}-error`} className="field-error">{errors[key]}</p>}
    </label>
  );
  return (
    <form className="shop-checkout" onSubmit={submit} noValidate aria-busy={busy}>
      <h1>{t.checkoutTitle}</h1>
      <p className="shop-muted">{t.store}: <strong>{storeName}</strong></p>
      <fieldset className="shop-choice">
        <legend>{t.receive}</legend>
        {(['DELIVERY', 'PICKUP'] as const).map((m) => (
          <label key={m} className={fulfillment === m ? 'is-selected' : ''}>
            <input type="radio" name="fulfillment" checked={fulfillment === m} onChange={() => setFulfillment(m)} disabled={busy} />
            <strong>{m === 'PICKUP' ? t.pickup : t.delivery}</strong>
            <span>{m === 'PICKUP' ? t.pickupHint : t.deliveryHint}</span>
          </label>
        ))}
      </fieldset>
      {fulfillment === 'DELIVERY' && (
        <div className="shop-fields">
          <p className="shop-muted shop-contact-hint">{t.contactHint}</p>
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
              <span>{l.product?.name ?? '—'} × {formatQuantity(l.quantity)} {l.product?.unit.name ?? ''}
                {l.product?.promotion && <> · <s className="shop-regular-price">{formatVND(l.product.promotion.regularPrice)}</s> <strong className="shop-sale-price">{formatVND(l.product.price)}</strong></>}</span>
              <span>{l.product ? formatVND(lineTotal(l.product.price, l.quantity)) : ''}</span>
            </li>
          ))}
        </ul>
        <p className="shop-total"><span>{t.total}</span><strong>{formatVND(total)}</strong></p>
      </section>
      {products && <PriceChangeNotice changes={changes} products={products} t={t} onConfirm={() => save(confirmPrices(lines, products))} />}
      {(message || failed) && <p className="form-error" role="alert">{message || t.loadFailed}</p>}
      <div className="shop-actions">
        <Link className="secondary-button" href="/shop">{t.continueShopping}</Link>
        <button type="submit" className="primary-button" disabled={busy || !products || changes.length > 0}>
          {busy ? <><LoaderCircle className="loading-icon" size={16} aria-hidden="true" /> {t.placing}</> : t.placeOrder}
        </button>
      </div>
    </form>
  );
}
