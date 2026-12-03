'use client';
import { Minus, Plus, Search, ShoppingCart, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useAuth } from '@/components/auth-provider';
import { ProductImage } from '@/components/product-image';
import { useShopCopy } from '@/i18n/shop';
import { formatQuantity, formatVND } from '@/lib/format';
import {
  compareDecimal, lineTotal, parseCart, readCart, readCartRaw, readStore, shopApi, subscribeShop, sumMoney, validQuantity, writeCart, writeStore,
  type CartLine, type ShopProduct, type ShopStore,
} from '@/lib/shop';

export function useShopCart(storeId: string | null) {
  const { user } = useAuth();
  const owner = user?.id ?? 'guest';
  const raw = useSyncExternalStore(subscribeShop, () => (storeId ? readCartRaw(owner, storeId) : '[]'), () => '[]');
  const lines = useMemo(() => parseCart(raw), [raw]);
  useEffect(() => {
    // A guest cart follows the visitor into a new sign-in when the account cart is empty.
    if (!storeId || owner === 'guest' || readCart(owner, storeId).length) return;
    const guest = readCart('guest', storeId);
    if (guest.length) { writeCart(owner, storeId, guest); writeCart('guest', storeId, []); }
  }, [owner, storeId]);
  const save = useCallback((next: CartLine[]) => {
    if (storeId) writeCart(owner, storeId, next);
  }, [owner, storeId]);
  return { lines, save };
}

export function ShopPage() {
  const { t } = useShopCopy();
  const { user } = useAuth();
  const [stores, setStores] = useState<ShopStore[] | null>(null);
  const savedStore = useSyncExternalStore(subscribeShop, readStore, () => null);
  const storeId = stores ? (stores.find((s) => s.id === savedStore)?.id ?? stores[0]?.id ?? null) : null;
  const [products, setProducts] = useState<ShopProduct[] | null>(null);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const { lines, save } = useShopCart(storeId);

  useEffect(() => {
    shopApi.stores().then(setStores).catch(() => setError(t.loadFailed));
  }, [t.loadFailed, reload]);
  useEffect(() => {
    // Lưu cửa hàng mặc định đang hiển thị để trang thanh toán đọc đúng giỏ hàng của cửa hàng đó.
    if (storeId && storeId !== savedStore) writeStore(storeId);
  }, [storeId, savedStore]);
  useEffect(() => {
    if (!storeId) return;
    let live = true;
    shopApi.products(storeId, query).then((page) => { if (live) setProducts(page.items); })
      .catch(() => { if (live) setError(t.loadFailed); });
    return () => { live = false; };
  }, [storeId, query, t.loadFailed, reload]);

  const byId = useMemo(() => new Map((products ?? []).map((p) => [p.productId, p])), [products]);
  const setQuantity = (product: ShopProduct, quantity: string) => {
    const rest = lines.filter((l) => l.productId !== product.productId);
    if (!quantity || compareDecimal(quantity, '0') <= 0) return save(rest);
    save([...rest, { productId: product.productId, quantity }].sort((a, b) => a.productId.localeCompare(b.productId)));
  };
  const add = (product: ShopProduct, delta: number) => {
    const current = Number(lines.find((l) => l.productId === product.productId)?.quantity ?? '0');
    const next = Math.max(0, Math.min(Number(product.maxQuantity), current + delta));
    setQuantity(product, String(next));
  };
  const priced = lines.map((l) => ({ line: l, product: byId.get(l.productId) }));
  const total = sumMoney(priced.flatMap(({ line, product }) => (product ? [lineTotal(product.price, line.quantity)] : [])));
  const blocked = priced.some(({ line, product }) => !product || !product.available ||
    !validQuantity(line.quantity, product.unit.allowFraction) || compareDecimal(line.quantity, product.maxQuantity) > 0);

  if (error) return <div className="shop-panel" role="alert"><p>{error}</p><button className="secondary-button" onClick={() => { setError(''); setReload((n) => n + 1); }}>{t.retry}</button></div>;
  return (
    <div className="shop-layout">
      <section className="shop-catalog" aria-labelledby="shop-title">
        <div className="shop-toolbar">
          <h1 id="shop-title">{t.shop}</h1>
          <label className="form-field">
            <span>{t.store}</span>
            <select value={storeId ?? ''} onChange={(e) => { if (e.target.value === storeId) return; setProducts(null); writeStore(e.target.value); }} disabled={!stores?.length}>
              {!stores?.length && <option value="">{t.chooseStore}</option>}
              {stores?.map((s) => <option key={s.id} value={s.id}>{s.name}{s.district ? ` · ${s.district}` : ''}</option>)}
            </select>
          </label>
          <form className="shop-search" role="search" onSubmit={(e) => { e.preventDefault(); if (search.trim() !== query) setProducts(null); setQuery(search.trim()); }}>
            <Search size={16} aria-hidden="true" />
            <input type="search" value={search} maxLength={150} placeholder={t.search} aria-label={t.search} onChange={(e) => setSearch(e.target.value)} />
          </form>
        </div>
        <p className="shop-hint">{t.storeChanged}</p>
        {products === null ? <p role="status">{t.loading}</p> : !products.length ? <p>{t.noProducts}</p> : (
          <ul className="shop-grid">
            {products.map((p) => {
              const inCart = lines.find((l) => l.productId === p.productId)?.quantity ?? '0';
              const full = compareDecimal(inCart, p.maxQuantity) >= 0;
              return (
                <li key={p.productId} className="shop-card">
                  <ProductImage name={p.name} imageKey={p.imageKey} imagePath={p.imagePath} />
                  <div className="shop-card-body">
                    <h2>{p.name}</h2>
                    <p className="shop-price">{formatVND(p.price)} <span>{t.perUnit}{p.unit.name ?? ''}</span></p>
                    {!p.available ? <p className="shop-muted">{t.outOfStock}</p> : (
                      <div className="shop-stepper">
                        <button type="button" className="icon-button" aria-label={t.decrease} disabled={compareDecimal(inCart, '0') <= 0} onClick={() => add(p, -1)}><Minus size={16} /></button>
                        <span aria-live="polite">{formatQuantity(inCart)}</span>
                        <button type="button" className="icon-button" aria-label={t.add} disabled={full} onClick={() => add(p, 1)}><Plus size={16} /></button>
                      </div>
                    )}
                    {full && p.available && <p className="shop-muted">{t.maxReached}</p>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <aside className="shop-cart" aria-labelledby="cart-title">
        <h2 id="cart-title"><ShoppingCart size={18} aria-hidden="true" /> {t.cart}</h2>
        {!lines.length ? <p className="shop-muted">{t.emptyCart}</p> : (
          <ul className="shop-cart-lines">
            {priced.map(({ line, product }) => (
              <li key={line.productId}>
                <div>
                  <strong>{product?.name ?? '—'}</strong>
                  {product && <span className="shop-muted">{formatVND(product.price)} × </span>}
                  <input aria-label={t.quantity} inputMode="decimal" value={line.quantity} size={5}
                    onChange={(e) => product && setQuantity(product, e.target.value.trim())} />
                  {product && !validQuantity(line.quantity, product.unit.allowFraction) && <p className="field-error">{t.wholeOnly}</p>}
                  {(!product || !product.available) && <p className="field-error">{t.unavailable}</p>}
                  {product && compareDecimal(line.quantity, product.maxQuantity) > 0 && <p className="field-error">{t.insufficient}</p>}
                </div>
                <div className="shop-cart-side">
                  <span>{product ? formatVND(lineTotal(product.price, line.quantity)) : ''}</span>
                  <button type="button" className="icon-button" aria-label={t.remove} onClick={() => save(lines.filter((l) => l.productId !== line.productId))}><Trash2 size={15} /></button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="shop-total"><span>{t.subtotal}</span><strong>{formatVND(total)}</strong></p>
        {user && user.role !== 'CUSTOMER' ? <p className="shop-muted">{t.staffCannotOrder}</p> : (
          <Link aria-disabled={!lines.length || blocked} className={`primary-button${!lines.length || blocked ? ' is-disabled' : ''}`}
            href={!lines.length || blocked ? '#' : user ? '/shop/checkout' : '/login?next=%2Fshop%2Fcheckout'}
            onClick={(e) => { if (!lines.length || blocked) e.preventDefault(); }}>
            {t.checkout}
          </Link>
        )}
        {!user && <p className="shop-muted">{t.signInToOrder}</p>}
      </aside>
    </div>
  );
}
