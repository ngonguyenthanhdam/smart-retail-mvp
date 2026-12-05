'use client';
import { ChevronRight, Flame, Tag, X, Zap } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useCartActions } from '@/components/shop-cart';
import { ShopCarousel } from '@/components/shop-carousel';
import { CategoryIcon, ProductCard } from '@/components/shop-product-card';
import { useShopCopy, type ShopCopy } from '@/i18n/shop';
import {
  availableFirst, loadStores, readQuery, readStore, shopApi, subscribeShop, writeQuery, writeStore,
  type CartLine, type ShopCategory, type ShopProduct, type ShopStore, type ShopView,
} from '@/lib/shop';

// Cart hooks moved to shop-cart.tsx; re-exported so existing imports keep working.
export { PriceChangeNotice, useCartCatalog, useShopCart } from '@/components/shop-cart';

const VIEWS: ShopView[] = ['all', 'best', 'sale'];
const HIGHLIGHT = 4;

function ProductList({ products, lines, onAdd, t, className = '' }: {
  products: ShopProduct[]; lines: CartLine[]; onAdd: (product: ShopProduct, delta: number) => void; t: ShopCopy; className?: string;
}) {
  return (
    <ul className={`shop-products ${className}`.trim()}>
      {products.map((p) => (
        <ProductCard key={p.productId} product={p} quantity={lines.find((l) => l.productId === p.productId)?.quantity ?? '0'}
          onAdd={onAdd} t={t} />
      ))}
    </ul>
  );
}

function Highlight({ id, tone, icon, title, hint, more, onMore, children }: {
  id: string; tone: 'flash' | 'best'; icon: ReactNode; title: string; hint?: string; more: string | null; onMore: () => void; children: ReactNode;
}) {
  return (
    <section id={id} className={`shop-section shop-section-${tone}`} aria-labelledby={`${id}-title`}>
      <div className="shop-section-head">
        <h2 id={`${id}-title`}>{icon}{title}</h2>
        {hint && <p className="shop-section-hint">{hint}</p>}
        {more && <button type="button" className="shop-link-button" onClick={onMore}>{more}<ChevronRight size={16} aria-hidden="true" /></button>}
      </div>
      {children}
    </section>
  );
}

export function ShopPage() {
  const { t } = useShopCopy();
  const [stores, setStores] = useState<ShopStore[] | null>(null);
  const savedStore = useSyncExternalStore(subscribeShop, readStore, () => null);
  const query = useSyncExternalStore(subscribeShop, readQuery, () => '');
  const storeId = stores ? (stores.find((s) => s.id === savedStore)?.id ?? stores[0]?.id ?? null) : null;
  const [categories, setCategories] = useState<{ storeId: string; items: ShopCategory[] } | null>(null);
  const [parentId, setParentId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [view, setView] = useState<ShopView>('all');
  const [listing, setListing] = useState<{ key: string; items: ShopProduct[]; total: number } | null>(null);
  const [highlights, setHighlights] = useState<{ storeId: string; sale: ShopProduct[]; best: ShopProduct[] } | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const { lines, add } = useCartActions(storeId);
  const lastQuery = useRef(query);

  useEffect(() => {
    loadStores().then(setStores).catch(() => setError(t.loadFailed));
  }, [t.loadFailed, reload]);
  useEffect(() => {
    // Lưu cửa hàng mặc định đang hiển thị để trang thanh toán và giỏ hàng đọc đúng giỏ của cửa hàng đó.
    if (storeId && storeId !== savedStore) writeStore(storeId);
  }, [storeId, savedStore]);
  useEffect(() => {
    if (!storeId) return;
    let live = true;
    shopApi.categories(storeId).then((r) => { if (live) setCategories({ storeId, items: r.items ?? [] }); }).catch(() => { /* menu is optional */ });
    return () => { live = false; };
  }, [storeId, reload]);
  useEffect(() => {
    // Flash Sale and Best sellers show only what the store reports: a running promotion or a best-seller rank.
    if (!storeId) return;
    let live = true;
    Promise.all([shopApi.products(storeId, '', 1, { view: 'sale' }), shopApi.products(storeId, '', 1, { view: 'best' })])
      .then(([sale, best]) => {
        if (!live) return;
        setHighlights({
          storeId,
          sale: availableFirst(sale.items.filter((p) => p.promotion)),
          best: availableFirst(best.items.filter((p) => p.bestSellerRank).sort((a, b) => (a.bestSellerRank ?? 0) - (b.bestSellerRank ?? 0))),
        });
      })
      .catch(() => { /* highlights are optional; the full list below still loads */ });
    return () => { live = false; };
  }, [storeId, reload]);
  const listKey = `${storeId}|${query}|${categoryId}|${view}|${reload}`;
  useEffect(() => {
    if (!storeId) return;
    let live = true;
    shopApi.products(storeId, query, 1, { categoryId: categoryId || undefined, view })
      .then((page) => { if (live) setListing({ key: listKey, items: page.items, total: page.total }); })
      .catch(() => { if (live) setError(t.loadFailed); });
    return () => { live = false; };
  }, [storeId, query, categoryId, view, listKey, t.loadFailed]);
  useEffect(() => {
    // A new search from the header brings the results into view.
    if (query === lastQuery.current) return;
    lastQuery.current = query;
    if (query) document.getElementById('all-products')?.scrollIntoView({ block: 'start' });
  }, [query]);

  const products = listing?.key === listKey ? availableFirst(listing.items) : null;
  const menu = (categories?.storeId === storeId ? categories.items : []).filter((c) => c.count > 0);
  const current = highlights?.storeId === storeId ? highlights : null;
  const home = view === 'all' && !categoryId && !query;
  const sale = home ? current?.sale ?? [] : [];
  const best = home ? current?.best ?? [] : [];
  const chooseCategory = (parent: string, id: string) => { setParentId(parent); setCategoryId(id); };
  const show = (next: ShopView) => {
    setView(next);
    document.getElementById('all-products')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  const empty = view === 'best' ? t.noBest : view === 'sale' ? t.noSale : categoryId ? t.noCategory : t.noProducts;
  const active = menu.flatMap((c) => [c, ...c.children]).find((c) => c.id === categoryId);
  const heading = query ? t.searchResults(query) : active?.name ?? t.allProducts;

  if (error) return <div className="shop-panel" role="alert"><p>{error}</p><button className="secondary-button" onClick={() => { setError(''); setReload((n) => n + 1); }}>{t.retry}</button></div>;
  return (
    <div className="shop-home">
      <h1 id="shop-title" className="sr-only">{t.shop}</h1>
      <div className="shop-layout">
        <div className="shop-banner-area">
          <ShopCarousel target={sale.length ? 'flash-sale' : 'all-products'} />
        </div>
        <aside className="shop-sidebar">
          {menu.length > 0 && (
            <nav className="shop-categories" aria-label={t.categories}>
              <h2 className="shop-categories-title">{t.categories}</h2>
              <div className="shop-chip-row">
                <button type="button" className="shop-chip" aria-pressed={!categoryId} onClick={() => chooseCategory('', '')}>
                  <CategoryIcon name={null} /><span className="shop-chip-label">{t.allCategories}</span>
                </button>
                {menu.map((c) => (
                  <CategoryGroup key={c.id} category={c} open={parentId === c.id} categoryId={categoryId} onChoose={chooseCategory} />
                ))}
              </div>
            </nav>
          )}
        </aside>
        <div className="shop-content">
          {sale.length > 0 && (
            <Highlight id="flash-sale" tone="flash" icon={<Zap size={22} aria-hidden="true" />} title={t.flashSale} hint={t.flashSaleHint}
              more={sale.length > HIGHLIGHT ? t.viewAll : null} onMore={() => show('sale')}>
              <ProductList products={sale.slice(0, HIGHLIGHT)} lines={lines} onAdd={add} t={t} />
            </Highlight>
          )}
          {best.length > 0 && (
            <Highlight id="best-sellers" tone="best" icon={<Flame size={22} aria-hidden="true" />} title={t.bestSellers}
              more={best.length > HIGHLIGHT ? t.viewAll : null} onMore={() => show('best')}>
              <ProductList products={best.slice(0, HIGHLIGHT)} lines={lines} onAdd={add} t={t} />
            </Highlight>
          )}
          <section id="all-products" className="shop-section shop-section-all" aria-labelledby="all-products-title">
            <div className="shop-section-head">
              <h2 id="all-products-title">{heading}</h2>
              {query && (
                <button type="button" className="shop-clear" onClick={() => writeQuery('')}><X size={14} aria-hidden="true" />{t.clearSearch}</button>
              )}
              {products && <span className="shop-muted shop-count">{t.resultCount(listing?.total ?? products.length)}</span>}
            </div>
            <div className="shop-views" role="group" aria-label={t.filter}>
              {VIEWS.map((v) => (
                <button key={v} type="button" className="shop-view" aria-pressed={view === v} onClick={() => setView(v)}>
                  {v === 'best' && <Flame size={15} aria-hidden="true" />}{v === 'sale' && <Tag size={15} aria-hidden="true" />}{t.views[v]}
                </button>
              ))}
            </div>
            {view === 'best' && <p className="shop-hint">{t.bestHint}</p>}
            {products === null ? (
              <>
                <p className="sr-only" role="status">{t.loading}</p>
                <ul className="shop-products shop-skeletons" aria-hidden="true">
                  {Array.from({ length: 8 }, (_, i) => <li key={i} className="shop-skeleton" />)}
                </ul>
              </>
            ) : !products.length ? <p className="shop-empty">{empty}</p> : (
              <ProductList products={products} lines={lines} onAdd={add} t={t} className="shop-grid" />
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function CategoryGroup({ category: c, open, categoryId, onChoose }: {
  category: ShopCategory; open: boolean; categoryId: string; onChoose: (parent: string, id: string) => void;
}) {
  const children = c.children.filter((child) => child.count > 0);
  return (
    <>
      <button type="button" className={`shop-chip${open && categoryId !== c.id ? ' is-open' : ''}`} aria-pressed={categoryId === c.id}
        onClick={() => onChoose(c.id, c.id)}>
        <CategoryIcon name={c.name} /><span className="shop-chip-label">{c.name}</span> <small>{c.count}</small>
      </button>
      {open && children.map((child) => (
        <button key={child.id} type="button" className="shop-chip is-sub" aria-pressed={categoryId === child.id} onClick={() => onChoose(c.id, child.id)}>
          <span className="shop-chip-label">{child.name}</span> <small>{child.count}</small>
        </button>
      ))}
    </>
  );
}
