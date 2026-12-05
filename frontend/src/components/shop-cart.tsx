'use client';
import { Minus, Plus, ShoppingCart, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { ProductImage } from '@/components/product-image';
import { useShopCopy, type ShopCopy } from '@/i18n/shop';
import { formatVND } from '@/lib/format';
import {
  changedPrices, compareDecimal, confirmPrices, lineTotal, parseCart, readCart, readCartRaw, shopApi, subscribeShop, sumMoney,
  validQuantity, writeCart, type CartLine, type ShopProduct,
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

/** Quantity changes shared by the product cards and the cart drawer (same rules as before the redesign). */
export function useCartActions(storeId: string | null) {
  const { lines, save } = useShopCart(storeId);
  const setQuantity = useCallback((product: ShopProduct, quantity: string) => {
    const rest = lines.filter((l) => l.productId !== product.productId);
    if (!quantity || compareDecimal(quantity, '0') <= 0) return save(rest);
    // Keep the price the customer already saw for this line; a new line records the current price.
    const previous = lines.find((l) => l.productId === product.productId);
    save([...rest, { productId: product.productId, quantity, price: previous?.price ?? product.price }]
      .sort((a, b) => a.productId.localeCompare(b.productId)));
  }, [lines, save]);
  const add = useCallback((product: ShopProduct, delta: number) => {
    const current = Number(lines.find((l) => l.productId === product.productId)?.quantity ?? '0');
    const next = Math.max(0, Math.min(Number(product.maxQuantity), current + delta));
    setQuantity(product, String(next));
  }, [lines, setQuantity]);
  return { lines, save, setQuantity, add };
}

/**
 * Current listing (effective prices, availability) of the cart's products at the store, independent of
 * the category/search/filter of the grid, so the cart and checkout always price every line.
 */
export function useCartCatalog(storeId: string | null, lines: CartLine[], reload: number) {
  const [state, setState] = useState<{ key: string; products: Map<string, ShopProduct>; storeName: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const ids = lines.map((l) => l.productId).sort().join(',');
  const key = `${storeId}|${ids}|${reload}`;
  useEffect(() => {
    if (!storeId || !ids) return;
    let live = true;
    (async () => {
      const wanted = ids.split(',');
      const found = new Map<string, ShopProduct>();
      let storeName = '';
      for (let page = 1; page <= 10; page++) {
        const result = await shopApi.products(storeId, '', page);
        storeName = result.store.name;
        for (const p of result.items) if (wanted.includes(p.productId)) found.set(p.productId, p);
        if (wanted.every((id) => found.has(id)) || page * result.pageSize >= result.total) break;
      }
      if (live) { setState({ key, products: found, storeName }); setFailed(null); }
    })().catch(() => { if (live) setFailed(key); });
    return () => { live = false; };
  }, [storeId, ids, key]);
  const current = state?.key === key ? state : null;
  return { products: current?.products ?? null, storeName: current?.storeName ?? '', failed: failed === key };
}

export function PriceChangeNotice({ changes, products, t, onConfirm }: {
  changes: { productId: string; before: string; after: string }[]; products: Map<string, ShopProduct>; t: ShopCopy; onConfirm: () => void;
}) {
  if (!changes.length) return null;
  return (
    <div className="shop-notice shop-price-change" role="alert">
      <strong>{t.priceChangedTitle}</strong>
      <ul>
        {changes.map((c) => (
          <li key={c.productId}>{products.get(c.productId)?.name ?? '—'}: <s>{formatVND(c.before)}</s> → <strong>{formatVND(c.after)}</strong></li>
        ))}
      </ul>
      <p>{t.priceChangedHint}</p>
      <button type="button" className="secondary-button" onClick={onConfirm}>{t.confirmNewPrices}</button>
    </div>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Cart drawer opened from the header. It prices every line from the store's current listing. */
export function CartDrawer({ storeId, onClose }: { storeId: string | null; onClose: () => void }) {
  const { t } = useShopCopy();
  const { user } = useAuth();
  const { lines, save, setQuantity, add } = useCartActions(storeId);
  const [reload, setReload] = useState(0);
  const cart = useCartCatalog(storeId, lines, reload);
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Modal behaviour: the page behind does not scroll, focus starts on the close button and returns to the opener.
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();
    return () => { document.body.style.overflow = overflow; opener?.focus?.(); };
  }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); return; }
    if (event.key !== 'Tab' || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0], last = items.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };

  const priced = lines.map((line) => ({ line, product: cart.products?.get(line.productId) }));
  const total = sumMoney(priced.flatMap(({ line, product }) => (product ? [lineTotal(product.price, line.quantity)] : [])));
  const changes = cart.products ? changedPrices(lines, cart.products) : [];
  const checking = lines.length > 0 && !cart.products;
  const blocked = checking || changes.length > 0 || priced.some(({ line, product }) => !product || !product.available ||
    !validQuantity(line.quantity, product.unit.allowFraction) || compareDecimal(line.quantity, product.maxQuantity) > 0);
  const disabled = !lines.length || blocked;

  return (
    <>
      <div className="shop-drawer-backdrop" aria-hidden="true" onClick={onClose} />
      <aside ref={panel} className="shop-drawer" role="dialog" aria-modal="true" aria-labelledby="cart-title" onKeyDown={onKeyDown}>
        <header className="shop-drawer-head">
          <h2 id="cart-title"><ShoppingCart size={20} aria-hidden="true" /> {t.cartTitle(lines.length)}</h2>
          <button ref={closeButton} type="button" className="icon-button shop-drawer-close" aria-label={t.closeCart} onClick={onClose}><X size={20} /></button>
        </header>
        {cart.storeName && <p className="shop-drawer-store">{t.cartStore(cart.storeName)}</p>}
        <div className="shop-drawer-body">
          {!lines.length ? (
            <div className="shop-drawer-empty">
              <ShoppingCart size={44} aria-hidden="true" />
              <p>{t.emptyCart}</p>
              <button type="button" className="secondary-button" onClick={onClose}>{t.continueShopping}</button>
            </div>
          ) : (
            <ul className="shop-cart-lines">
              {priced.map(({ line, product }) => (
                <li key={line.productId}>
                  {product ? <ProductImage name={product.name} imageKey={product.imageKey} imagePath={product.imagePath} className="shop-line-image" />
                    : <span className="product-image shop-line-image" aria-hidden="true" />}
                  <div className="shop-line-main">
                    <strong>{product?.name ?? (checking ? t.loading : '—')}</strong>
                    {product && (
                      <span className="shop-muted shop-cart-unit">
                        {formatVND(product.price)}{product.unit.name ? ` / ${product.unit.name}` : ''}
                        {product.promotion && <> <s className="shop-regular-price">{formatVND(product.promotion.regularPrice)}</s></>}
                      </span>
                    )}
                    <div className="shop-line-qty">
                      <button type="button" className="icon-button" aria-label={t.decrease} disabled={!product}
                        onClick={() => product && add(product, -1)}><Minus size={15} /></button>
                      <input aria-label={t.quantity} inputMode="decimal" value={line.quantity} size={4}
                        onChange={(e) => product && setQuantity(product, e.target.value.trim())} />
                      <button type="button" className="icon-button" aria-label={t.add}
                        disabled={!product || !product.available || compareDecimal(line.quantity, product.maxQuantity) >= 0}
                        onClick={() => product && add(product, 1)}><Plus size={15} /></button>
                    </div>
                    {product && !validQuantity(line.quantity, product.unit.allowFraction) && <p className="field-error">{t.wholeOnly}</p>}
                    {!checking && (!product || !product.available) && <p className="field-error">{t.unavailable}</p>}
                    {product && compareDecimal(line.quantity, product.maxQuantity) > 0 && <p className="field-error">{t.insufficient}</p>}
                  </div>
                  <div className="shop-cart-side">
                    <span className="shop-line-total">{product ? formatVND(lineTotal(product.price, line.quantity)) : ''}</span>
                    <button type="button" className="icon-button" aria-label={t.remove}
                      onClick={() => save(lines.filter((l) => l.productId !== line.productId))}><Trash2 size={15} /></button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {cart.failed && (
            <p className="shop-notice" role="alert">{t.loadFailed}{' '}
              <button type="button" className="secondary-button" onClick={() => setReload((n) => n + 1)}>{t.retry}</button>
            </p>
          )}
          {cart.products && <PriceChangeNotice changes={changes} products={cart.products} t={t} onConfirm={() => save(confirmPrices(lines, cart.products!))} />}
        </div>
        <footer className="shop-drawer-foot">
          <p className="shop-total"><span>{t.subtotal}</span><strong>{formatVND(total)}</strong></p>
          {user && user.role !== 'CUSTOMER' ? <p className="shop-muted">{t.staffCannotOrder}</p> : (
            <Link aria-disabled={disabled} className={`primary-button shop-checkout-button${disabled ? ' is-disabled' : ''}`}
              href={disabled ? '#' : user ? '/shop/checkout' : '/login?next=%2Fshop%2Fcheckout'}
              onClick={(e) => { if (disabled) e.preventDefault(); else onClose(); }}>
              {t.checkout}
            </Link>
          )}
          {!user && <p className="shop-muted">{t.signInToOrder}</p>}
          <p className="shop-muted shop-drawer-note">{t.storeChanged}</p>
        </footer>
      </aside>
    </>
  );
}
