'use client';
import { useFormatters } from '@/i18n/formatters';
import { vi as initialCopy } from '@/i18n/vi';
import { vi as initialSaleCopy } from '@/i18n/screens/sale_form';
import { Feedback } from '@/i18n/feedback';
import { useDynamic } from '@/i18n/dynamic';
import { useMessages, useScreen } from '@/i18n/provider';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  Minus,
  Plus,
  Search,
  ShoppingBasket,
  Store,
  Trash2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { usePaymentCopy } from '@/i18n/payments';
import { AdminDialog } from './admin-dialog';
import { useAuth } from './auth-provider';
import { ProductImage } from './product-image';
import { WalletCheckout, walletPath, type CheckoutPayload, type WalletOrder, type WalletRegister } from './zalopay-checkout';
import { apiRequest, ApiRequestError } from '@/lib/api';
import {
  catalogError,
  allOptions,
  saveRecord,
  type StoreProduct,
  type InventoryRow,
} from '@/lib/catalog';
import type { Location } from '@/lib/locations';
import type { SaleDetail } from '@/lib/operations';
import { cents, formatCents, lineCents } from '@/lib/money';
import { formatMoney, formatQuantity } from '@/lib/format';

type Line = { productId: string; quantity: string };
type Payload = CheckoutPayload;
export function SaleForm({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (sale: SaleDetail) => void;
}) {
  const { unitLabel } = useFormatters();
  const dynamic = useDynamic();
  const { vi, t } = usePageCopy();
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const canDiscount = user?.role === 'ADMIN' || user?.role === 'STORE_MANAGER';
  const [store, setStore] = useState('');
  const locationId = admin ? store : (user?.locationId ?? '');
  const [stores, setStores] = useState<Location[]>([]);
  const [catalog, setCatalog] = useState<{
    locationId: string;
    products: StoreProduct[];
    inventory: InventoryRow[];
  } | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [discount, setDiscount] = useState('0');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [revision, setRevision] = useState(0);
  const attempt = useRef<Payload | null>(null);
  const sending = useRef(false);
  const storageKey = user ? `retailsense:pending-sale:${user.id}` : '';
  const pay = usePaymentCopy();
  const [walletEnabled, setWalletEnabled] = useState(false);
  const [method, setMethod] = useState('CASH');
  const [wallet, setWallet] = useState<Payload | null>(null);
  const [initialOrder, setInitialOrder] = useState<WalletOrder | null>(null);
  const [walletVisible, setWalletVisible] = useState(true);
  const walletKey = storageKey + ':zalopay:' + locationId;
  const locked = busy || uncertain || !!wallet;
  useEffect(() => {
    if (!locationId || user?.role !== 'STAFF') return;
    const abort = new AbortController();
    async function restore() {
      try {
        const state = await apiRequest<WalletRegister>(walletPath+'/register', {signal:abort.signal});
        if (abort.signal.aborted) return;
        setWalletEnabled(state.enabled);
        const raw = sessionStorage.getItem(walletKey);
        const draft: Payload | null = state.active && state.items ? {
          locationId, clientRequestId:state.active.id, discountAmount:state.discount ?? '0',
          expectedTotal:String(state.active.amount), items:state.items,
        } : raw ? JSON.parse(raw) : null;
        if (draft && draft.locationId === locationId && Array.isArray(draft.items)) {
          setInitialOrder(state.active); setWallet(draft); setMethod('ZALOPAY');
          setLines(draft.items); setDiscount(draft.discountAmount);
        }
      } catch { /* Cash is independently available. */ }
    }
    void restore();
    return () => abort.abort();
  }, [walletKey, locationId, user?.role]);
  useEffect(() => {
    if (!storageKey) return;

    const restore = async () => {
      try {
        const raw = sessionStorage.getItem(storageKey);
        if (!raw) return;
        const saved: Payload = JSON.parse(raw);
        if (!saved.clientRequestId || !saved.locationId || !Array.isArray(saved.items))
          throw new Error('Invalid saved sale');
        attempt.current = saved;
        setStore(saved.locationId);
        setLines(saved.items);
        setDiscount(saved.discountAmount);
        setUncertain(true);
        setError(initialCopy.operations.uncertainSale);
      } catch {
        setUncertain(true);
        setError(initialSaleCopy.couldNotReadThePendingTransactionCheck);
      }
    };
    void restore();
  }, [storageKey]);
  useEffect(() => {
    if (!locked) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [locked]);
  useEffect(() => {
    if (!admin) return;
    const abort = new AbortController();
    allOptions<Location>('/locations?status=active', abort.signal)
      .then((rows) => {
        if (abort.signal.aborted) return;
        const active = rows.filter((row) => row.locationType === 'STORE' && row.isActive);
        setStores(active);
        setStore((previous) => previous || active[0]?.id || '');
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [admin]);
  useEffect(() => {
    if (!locationId) return;
    const abort = new AbortController();
    Promise.all([
      allOptions<StoreProduct>(
        `/store-products?status=active&locationId=${locationId}`,
        abort.signal,
      ),
      allOptions<InventoryRow>(`/inventory?locationId=${locationId}`, abort.signal),
    ])
      .then(([products, inventory]) => {
        if (!abort.signal.aborted)
          setCatalog({
            locationId,
            products: products.filter((p) => p.product.isActive),
            inventory,
          });
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [locationId, revision]);
  const products = catalog?.locationId === locationId ? catalog.products : [];
  const ready = catalog?.locationId === locationId;
  const stock = (id: string) =>
    Number(catalog?.inventory.find((row) => row.productId === id)?.sellableQuantity ?? '0');
  const setting = (id: string) => products.find((p) => p.productId === id);
  // POS charges the same effective price as the shop (store promotion in effect, else regular price).
  const unitPrice = (row?: StoreProduct) => row?.effectivePrice ?? row?.sellingPrice ?? '0';
  const fractional = (id: string) => setting(id)?.product.baseUnit?.allowFraction === true;
  const subtotal = lines.reduce(
    (sum, line) => sum + lineCents(line.quantity, unitPrice(setting(line.productId))),
    BigInt(0),
  );
  const discountValue = canDiscount ? discount : '0';
  const validDiscount = /^\d+(\.\d{1,2})?$/.test(discountValue) && cents(discountValue) <= subtotal;
  const total = subtotal - cents(discountValue);
  const validLines =
    lines.length > 0 &&
    lines.every(
      (line) =>
        !!setting(line.productId) &&
        /^\d+(\.\d{1,4})?$/.test(line.quantity) &&
        Number(line.quantity) > 0 &&
        Number(line.quantity) <= stock(line.productId) &&
        (fractional(line.productId) || Number.isInteger(Number(line.quantity))),
    );
  const normalized = (text: string) =>
    text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .toLowerCase();
  const visible = products.filter(
    (p) =>
      normalized(`${p.product.name} ${p.product.sku} ${p.product.barcode ?? ''}`).includes(
        normalized(search),
      ),
  );
  function updateQuantity(id: string, quantity: string) {
    attempt.current = null;
    setLines((previous) =>
      previous.map((line) => (line.productId === id ? { ...line, quantity } : line)),
    );
  }
  function add(productId: string) {
    if (locked) return;
    const existing = lines.find((line) => line.productId === productId);
    const amount = Math.min(Number(existing?.quantity ?? 0) + 1, stock(productId));
    if (amount <= 0 || (!existing && lines.length >= 100)) return;
    attempt.current = null;
    setError('');
    setLines((previous) =>
      existing
        ? previous.map((line) =>
            line.productId === productId ? { ...line, quantity: String(amount) } : line,
          )
        : [...previous, { productId, quantity: String(amount) }],
    );
  }
  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validLines || !validDiscount) return;
    setError('');
    if (wallet) { setWalletVisible(true); return; }
    if (method === 'ZALOPAY' && walletEnabled) {
      const payload = {locationId, discountAmount:discountValue, items:lines.map(l=>({...l})),
        clientRequestId:crypto.randomUUID(), expectedTotal:formatCents(total)};
      try { sessionStorage.setItem(walletKey, JSON.stringify(payload)); }
      catch {setError(t.theBrowserCannotSaveThePendingTransaction); return;}
      setWalletVisible(true); setWallet(payload); return;
    }
    setConfirm(true);
  }
  async function complete() {
    if (sending.current || !locationId || (uncertain && !attempt.current)) return;
    sending.current = true;
    setBusy(true);
    setError('');
    attempt.current ??= {
      locationId,
      discountAmount: discountValue,
      items: lines.map((line) => ({ ...line })),
      clientRequestId: crypto.randomUUID(),
      expectedTotal: formatCents(total),
    };
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(attempt.current));
    } catch {
      sending.current = false;
      setBusy(false);
      setConfirm(false);
      setError(t.theBrowserCannotSaveThePendingTransaction);
      return;
    }
    try {
      const saved = await saveRecord<SaleDetail>('/sales', attempt.current);
      sessionStorage.removeItem(storageKey);
      attempt.current = null;
      setUncertain(false);
      setConfirm(false);
      onSaved(saved);
    } catch (e) {
      const unknown =
        !(e instanceof ApiRequestError) ||
        e.status >= 500 ||
        (e.status === 409 &&
          !['PRICE_CHANGED', 'SALE_REQUEST_CONFLICT', 'INSUFFICIENT_STOCK', 'OPEN_PAYMENT'].includes(e.code ?? ''));
      setUncertain(unknown);
      setConfirm(false);
      setError(unknown ? vi.operations.uncertainSale : catalogError(e));
      if (!unknown) {
        sessionStorage.removeItem(storageKey);
        attempt.current = null;
        setCatalog(null);
        setRevision((value) => value + 1);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="pos-workspace">
      <section className="pos-catalog" aria-label={t.selectProductsToSell}>
        <div className="pos-store-row">
          <span className="eyebrow">
            <Store size={15} /> {t.pointOfSale}
          </span>
          {admin ? (
            <label className="pos-store-select">
              <span className="sr-only">{t.store}</span>
              <select
                disabled={locked || lines.length > 0}
                value={store}
                onChange={(e) => {
                  if (e.target.value === store) return;
                  setStore(e.target.value);
                  setCatalog(null);
                  setError('');
                }}
              >
                <option value="">{t.selectAStore}</option>
                {stores.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <strong>{user?.location?.name}</strong>
          )}
        </div>
        <div className="pos-search">
          <Search size={20} aria-hidden="true" />
          <input
            type="search"
            aria-label={t.findAProductOrScanABarcode}
            placeholder={t.searchProductsSkusOrScanABarcode}
            value={search}
            disabled={locked}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              const exact = products.find(
                (p) => p.product.barcode === search.trim() || p.product.sku === search.trim(),
              );
              if (exact) {
                add(exact.productId);
                setSearch('');
              }
            }}
          />
          <kbd>↵</kbd>
        </div>
        {!ready && !error && (
          <p className="admin-loading" role="status">
            {locationId ? t.loadingProductsAndInventory : t.selectAStoreToStartSelling}
          </p>
        )}
        {ready && !visible.length && (
          <div className="retail-empty">
            <ShoppingBasket size={38} />
            <h2>{t.noProductsFound}</h2>
            <p>{t.tryDifferentNameOrSku}</p>
          </div>
        )}
        <div className="pos-product-grid">
          {visible.map((row) => {
            const available = stock(row.productId);
            const selected = lines.find((line) => line.productId === row.productId);
            return (
              <button
                className={`pos-product ${selected ? 'is-selected' : ''}`}
                key={row.id}
                disabled={
                  locked || available <= 0 || (!!selected && Number(selected.quantity) >= available)
                }
                onClick={() => add(row.productId)}
                aria-label={dynamic.addProduct(row.product.name, formatMoney(unitPrice(row)))}
              >
                <ProductImage
                  name={row.product.name}
                  imageKey={row.product.imageKey} imagePath={row.product.imagePath}
                />
                {selected && (
                  <span className="product-selected-count">
                    <Check size={12} /> {formatQuantity(selected.quantity)}
                  </span>
                )}
                <div className="pos-product-info">
                  <span className="product-sku">{row.product.sku}</span>
                  <h3>{row.product.name}</h3>
                  <strong>
                    {formatMoney(unitPrice(row))}{' '}
                    <small>/ {unitLabel(row.product.baseUnit)}</small>
                    {row.promotion && <s className="pos-regular-price pos-regular-block">{formatMoney(row.sellingPrice)}</s>}
                  </strong>
                  <span
                    className={`stock-label ${available <= 0 ? 'is-empty' : available <= Number(row.minStockLevel ?? 0) ? 'is-low' : ''}`}
                  >
                    {available > 0
                      ? dynamic.available(
                          formatQuantity(available),
                          unitLabel(row.product.baseUnit),
                          available <= Number(row.minStockLevel ?? 0)
                            ? ' ' + t.atOrBelowMinimumStock
                            : '',
                        )
                      : t.noUnexpiredStock}
                  </span>
                </div>
                <span className="product-add" aria-hidden="true">
                  <Plus size={16} />
                </span>
              </button>
            );
          })}
        </div>
        <p className="illustration-note">{t.illustrationHint}</p>
      </section>
      <form className="pos-cart" onSubmit={review}>
        <div className="pos-cart-heading">
          <div>
            <span className="eyebrow">{t.newSale}</span>
            <h2>
              <ShoppingBasket size={22} /> {t.cart} <span>{lines.length}</span>
            </h2>
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label={t.clearTheEntireCart}
            disabled={locked || !lines.length}
            onClick={() => {
              setLines([]);
              setDiscount('0');
              setError('');
              attempt.current = null;
            }}
          >
            <Trash2 size={17} />
          </button>
        </div>
        {error && (
          <p className="form-error" role="alert">
            {<Feedback text={error} />}
            {!uncertain && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setError('');
                  setCatalog(null);
                  setRevision((value) => value + 1);
                }}
              >
                {t.reloadProducts}
              </button>
            )}
          </p>
        )}
        {!lines.length && (
          <div className="cart-empty">
            <ShoppingBasket size={46} strokeWidth={1.2} />
            <h3>{t.yourCartIsEmpty}</h3>
            <p>{t.selectProductsAlongsideToBegin}</p>
          </div>
        )}
        <div className="cart-lines">
          {lines.map((line) => {
            const row = setting(line.productId);
            if (!row)
              return (
                <p key={line.productId} className="form-error">
                  {t.thisProductNeedsToBeCheckedAgain}
                  <button
                    type="button"
                    onClick={() =>
                      setLines((current) =>
                        current.filter((item) => item.productId !== line.productId),
                      )
                    }
                    disabled={locked}
                  >
                    {t.removeFromCart}
                  </button>
                </p>
              );
            const invalid = Number(line.quantity) > stock(line.productId) ||
              (!fractional(line.productId) && !Number.isInteger(Number(line.quantity)));
            return (
              <article className="cart-line" key={line.productId}>
                <ProductImage
                  name={row.product.name}
                  imageKey={row.product.imageKey} imagePath={row.product.imagePath}
                />
                <div className="cart-line-content">
                  <h3>{row.product.name}</h3>
                  <p>
                    {formatMoney(unitPrice(row))}{row.promotion && <> <s className="pos-regular-price">{formatMoney(row.sellingPrice)}</s></>} / {unitLabel(row.product.baseUnit)}
                  </p>
                  <div className="quantity-control">
                    <button
                      type="button"
                      disabled={locked || Number(line.quantity) <= 1}
                      aria-label={dynamic.decreaseProduct(row.product.name)}
                      onClick={() =>
                        updateQuantity(
                          line.productId,
                          String(Math.max(1, Number(line.quantity) - 1)),
                        )
                      }
                    >
                      <Minus size={14} />
                    </button>
                    <input
                      aria-label={dynamic.productQuantity(row.product.name)}
                      type="number"
                      required
                      disabled={locked}
                      min={fractional(line.productId) ? '0.0001' : '1'}
                      step={fractional(line.productId) ? '0.0001' : '1'}
                      max={stock(line.productId)}
                      value={line.quantity}
                      onChange={(e) => updateQuantity(line.productId, e.target.value)}
                      aria-invalid={invalid}
                    />
                    <button
                      type="button"
                      disabled={locked || Number(line.quantity) >= stock(line.productId)}
                      aria-label={dynamic.increaseProduct(row.product.name)}
                      onClick={() => add(line.productId)}
                    >
                      <Plus size={14} />
                    </button>
                  </div>
                  {invalid && (
                    <p className="field-error">
                      {!fractional(line.productId) && !Number.isInteger(Number(line.quantity))
                        ? t.thisUnitRequiresAWholeQuantity
                        : t.exceedsAvailableUnexpiredStock}
                    </p>
                  )}
                </div>
                <div className="cart-line-end">
                  <button
                    type="button"
                    className="icon-button"
                    disabled={locked}
                    aria-label={dynamic.removeProduct(row.product.name)}
                    onClick={() => {
                      attempt.current = null;
                      setLines((current) =>
                        current.filter((item) => item.productId !== line.productId),
                      );
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                  <strong>
                    {formatMoney(formatCents(lineCents(line.quantity, unitPrice(row))))}
                  </strong>
                </div>
              </article>
            );
          })}
        </div>
        <div className="cart-checkout">
          <dl>
            <div>
              <dt>{t.subtotal}</dt>
              <dd>{formatMoney(formatCents(subtotal))}</dd>
            </div>
            <div>
              <dt>{t.discount}</dt>
              <dd>
                {canDiscount ? (
                  <label>
                    <span className="sr-only">{t.invoiceDiscountVnd}</span>
                    <input
                      className="cart-discount"
                      type="number"
                      min="0"
                      max={formatCents(subtotal)}
                      step="0.01"
                      required
                      disabled={locked}
                      value={discount}
                      onChange={(e) => {
                        attempt.current = null;
                        setDiscount(e.target.value);
                      }}
                    />{' '}
                    VND
                  </label>
                ) : (
                  formatMoney(0)
                )}
              </dd>
            </div>
            <div className="cart-grand-total">
              <dt>{t.totalPayment}</dt>
              <dd>{validDiscount ? formatMoney(formatCents(total)) : '—'}</dd>
            </div>
          </dl>
          {!validDiscount && <p className="field-error">{vi.operations.discountInvalid}</p>}
          <label className="form-field">{pay.method}
            <select value={method} disabled={locked} onChange={e=>setMethod(e.target.value)}>
              <option value="CASH">{pay.cash}</option>
              {(walletEnabled || wallet) && <option value="ZALOPAY">ZaloPay Sandbox</option>}
            </select>
          </label>
          {wallet ? (
            <button className="primary-button checkout-button" type="button" onClick={()=>setWalletVisible(true)}>ZaloPay Sandbox</button>
          ) : uncertain ? (
            <>
              <button
                type="button"
                className="primary-button checkout-button"
                disabled={busy}
                onClick={() => void complete()}
              >
                <RefreshCw size={18} />
                {busy ? t.checking : t.checkThisTransactionAgain}
              </button>
              <p className="field-hint">{t.resendsTheSameTransactionWithoutCreatingA}</p>
            </>
          ) : (
            <button
              className="primary-button checkout-button"
              disabled={busy || !ready || !validLines || !validDiscount}
            >
              {t.completeSale} <ArrowRight size={19} />
            </button>
          )}
          <p className="checkout-note">
            <ShieldCheck size={15} /> {t.inventoryIsCheckedWhenYouConfirm}
          </p>
          <button className="text-button" type="button" disabled={locked} onClick={onClose}>
            <ChevronLeft size={15} /> {t.viewSalesHistory}
          </button>
        </div>
      </form>
      {wallet && <WalletCheckout payload={wallet} initial={initialOrder} visible={walletVisible}
        onHide={()=>setWalletVisible(false)}
        onEnd={()=>{sessionStorage.removeItem(walletKey);setWallet(null);setInitialOrder(null);setRevision(n=>n+1);}}
        onPaid={sale=>{sessionStorage.removeItem(walletKey);setWallet(null);onSaved(sale);}} />}
      {confirm && (
        <AdminDialog titleId="sale-confirm-title" busy={busy} onClose={() => setConfirm(false)}>
          <div className="confirm-icon">
            <ShoppingBasket size={28} />
          </div>
          <h2 id="sale-confirm-title">{t.confirmSale}</h2>
          <p>
            {lines.length} {t.products}{' '}
            {admin ? stores.find((row) => row.id === store)?.name : user?.location?.name}
          </p>
          <p className="confirm-total">{formatMoney(formatCents(total))}</p>
          <p className="page-description">{vi.operations.salePrompt}</p>
          <div className="admin-form-actions">
            <button className="secondary-button" disabled={busy} onClick={() => setConfirm(false)}>
              {t.revalidate}
            </button>
            <button className="primary-button" disabled={busy} onClick={() => void complete()}>
              {busy ? t.saving : t.confirmSale}
            </button>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}

function usePageCopy() {
  const { vi } = useMessages();
  const t = useScreen('sale_form');

  return { vi, t };
}
