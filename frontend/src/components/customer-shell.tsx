'use client';
import { LogIn, LogOut, MapPin, ReceiptText, Search, ShoppingCart, UserPlus, UserRound } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '@/components/auth-provider';
import { CustomerProfileDialog } from '@/components/customer-profile-dialog';
import { LanguageSwitcher } from '@/components/language-switcher';
import { CartDrawer, useShopCart } from '@/components/shop-cart';
import { ShopAssistant } from '@/components/shop-assistant';
import { useShopCopy } from '@/i18n/shop';
import { loadStores, readQuery, readStore, subscribeShop, writeQuery, writeStore, type ShopStore } from '@/lib/shop';

/** Storefront frame for customers and anonymous visitors only; internal accounts are kept out by AuthBoundary. */
export function CustomerShell({ children }: { children: ReactNode }) {
  const { t } = useShopCopy();
  const { user, signOut } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const customer = user?.role === 'CUSTOMER';
  const link = (href: string, label: string, Icon: typeof ShoppingCart) => (
    <Link href={href} className={`shop-nav-link${pathname === href || pathname.startsWith(`${href}/`) ? ' is-active' : ''}`}>
      <Icon size={17} aria-hidden="true" /> <span>{label}</span>
    </Link>
  );

  // Store, search and cart live in the header on every storefront page.
  const [stores, setStores] = useState<ShopStore[] | null>(null);
  useEffect(() => {
    let live = true;
    loadStores().then((list) => { if (live) setStores(list); }).catch(() => { if (live) setStores([]); });
    return () => { live = false; };
  }, []);
  const savedStore = useSyncExternalStore(subscribeShop, readStore, () => null);
  const storeId = stores?.find((s) => s.id === savedStore)?.id ?? stores?.[0]?.id ?? savedStore;
  const { lines } = useShopCart(storeId);
  const query = useSyncExternalStore(subscribeShop, readQuery, () => '');
  // The field shows the typed text until the applied query changes elsewhere (for example "Clear search").
  const [draft, setDraft] = useState({ for: query, value: query });
  const search = draft.for === query ? draft.value : query;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    writeQuery(search.trim());
    if (pathname !== '/shop') router.push('/shop');
  };
  // Checkout works on the selected store's cart, so the store is fixed there.
  const storeLocked = pathname.startsWith('/shop/checkout');
  // The drawer belongs to the page it was opened on and closes when the customer navigates.
  const [cartPath, setCartPath] = useState<string | null>(null);
  const cartOpen = cartPath === pathname;

  return (
    <div className="shop-shell">
      <a className="skip-link" href="#shop-main">Skip</a>
      <header className="shop-header">
        <div className="shop-header-inner">
          <Link href="/shop" className="shop-brand" aria-label={t.home}>
            <span className="brand-mark" aria-hidden="true"><span /><span /><span /></span>
            <span className="shop-brand-text">RetailSense <em>Shop</em></span>
          </Link>
          <div className="shop-header-tools">
            <label className="shop-store-picker" title={t.storeChanged}>
              <MapPin size={17} aria-hidden="true" />
              <span className="sr-only">{t.store}</span>
              <select value={storeId ?? ''} disabled={!stores?.length || storeLocked}
                onChange={(e) => { if (e.target.value !== storeId) writeStore(e.target.value); }}>
                {!stores?.length && <option value="">{t.chooseStore}</option>}
                {stores?.map((s) => <option key={s.id} value={s.id}>{s.name}{s.district ? ` · ${s.district}` : ''}</option>)}
              </select>
            </label>
            <form className="shop-search" role="search" onSubmit={submit}>
              <Search size={18} aria-hidden="true" />
              <input type="search" value={search} maxLength={150} placeholder={t.search} aria-label={t.search}
                onChange={(e) => setDraft({ for: query, value: e.target.value })} />
              <button type="submit" className="shop-search-submit">{t.searchButton}</button>
            </form>
          </div>
          <nav className="shop-nav" aria-label={t.shop}>
            {customer && link('/account/orders', t.myOrders, ReceiptText)}
            {!user && link('/login?next=%2Fshop', t.signIn, LogIn)}
            {!user && link('/register', t.register, UserPlus)}
            {customer && (
              <button type="button" className="shop-nav-link shop-account" aria-haspopup="dialog"
                aria-label={`${t.account}: ${user.fullName}`} title={t.profileTitle} onClick={() => setProfileOpen(true)}>
                <UserRound size={17} aria-hidden="true" /> <span className="shop-account-name">{user.fullName || t.account}</span>
              </button>
            )}
            {user && (
              <button type="button" className="shop-nav-link shop-signout" disabled={busy} title={t.signOut}
                onClick={async () => { setBusy(true); try { await signOut(); } finally { setBusy(false); } }}>
                <LogOut size={17} aria-hidden="true" /> <span className="shop-signout-label">{t.signOut}</span>
              </button>
            )}
          </nav>
          <button type="button" className="shop-cart-button" aria-label={t.openCart(lines.length)} aria-haspopup="dialog"
            aria-expanded={cartOpen} onClick={() => setCartPath(pathname)}>
            <ShoppingCart size={20} aria-hidden="true" />
            <span className="shop-cart-label">{t.cart}</span>
            {lines.length > 0 && <span className="shop-cart-count" aria-hidden="true">{lines.length}</span>}
          </button>
          <LanguageSwitcher />
        </div>
      </header>
      <main id="shop-main" className="shop-main" tabIndex={-1}>{children}</main>
      {cartOpen && <CartDrawer storeId={storeId} onClose={() => setCartPath(null)} />}
      {customer && <ShopAssistant />}
      {customer && profileOpen && <CustomerProfileDialog onClose={() => setProfileOpen(false)} />}
    </div>
  );
}
