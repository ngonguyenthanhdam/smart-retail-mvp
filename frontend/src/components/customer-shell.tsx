'use client';
import { LogIn, LogOut, ReceiptText, ShoppingBag, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { useAuth } from '@/components/auth-provider';
import { LanguageSwitcher } from '@/components/language-switcher';
import { ShopAssistant } from '@/components/shop-assistant';
import { useShopCopy } from '@/i18n/shop';

/** Storefront frame for customers and anonymous visitors; separate from the back-office shell. */
export function CustomerShell({ children }: { children: ReactNode }) {
  const { t } = useShopCopy();
  const { user, signOut } = useAuth();
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);
  const link = (href: string, label: string, Icon: typeof ShoppingBag) => (
    <Link href={href} className={`shop-nav-link${pathname === href || (href !== '/shop' && pathname.startsWith(href)) ? ' is-active' : ''}`}>
      <Icon size={17} aria-hidden="true" /> <span>{label}</span>
    </Link>
  );
  return (
    <div className="shop-shell">
      <a className="skip-link" href="#shop-main">Skip</a>
      <header className="shop-header">
        <Link href="/shop" className="shop-brand">
          <span className="brand-mark" aria-hidden="true"><span /><span /><span /></span>
          <span>{t.brand}</span>
        </Link>
        <nav className="shop-nav" aria-label={t.shop}>
          {link('/shop', t.shop, ShoppingBag)}
          {user?.role === 'CUSTOMER' && link('/account/orders', t.myOrders, ReceiptText)}
          {!user && link('/login?next=%2Fshop', t.signIn, LogIn)}
          {!user && link('/register', t.register, UserPlus)}
          {user && (
            <button type="button" className="shop-nav-link" disabled={busy}
              onClick={async () => { setBusy(true); try { await signOut(); } finally { setBusy(false); } }}>
              <LogOut size={17} aria-hidden="true" /> <span>{t.signOut}</span>
            </button>
          )}
        </nav>
        <LanguageSwitcher />
      </header>
      <main id="shop-main" className="shop-main" tabIndex={-1}>{children}</main>
      {user?.role === 'CUSTOMER' && <ShopAssistant />}
    </div>
  );
}
