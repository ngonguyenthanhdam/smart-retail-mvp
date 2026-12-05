'use client';
import { useMessages } from '@/i18n/provider';
import { CircleAlert, LoaderCircle } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';

import { AppShell } from '@/components/app-shell';
import { CustomerShell } from '@/components/customer-shell';
import { LanguageSwitcher } from './language-switcher';
import { useAuth } from '@/components/auth-provider';

import {
  canAccessSection,
  defaultRoute,
  findSection,
  isCustomerPath,
  isPublicShopPath,
  safeNext,
  storefrontFitsRole,
} from '@/lib/navigation';
import type { AccountRole } from '@/lib/auth';

// The `next` target may come from a previous account (e.g. the shop's sign-in link). It is followed only
// when it belongs to the new role's own area; otherwise the role's home page is used.
function allowedAfterLogin(role: AccountRole, path: string) {
  if (!storefrontFitsRole(role, path)) return false;
  if (role === 'CUSTOMER') return true;
  const section = findSection(path.split(/[?#]/)[0]!.split('/')[1] ?? '');
  return section !== undefined && canAccessSection(role, section.id);
}

export function AuthBoundary({ children }: { children: ReactNode }) {
  const { vi } = usePageCopy();
  const { status, user, retry } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const isLogin = pathname === '/login';
  const isRegister = pathname === '/register';
  const isRecovery = pathname === '/forgot-password' || pathname === '/reset-password';
  const customerPath = isCustomerPath(pathname);
  const publicShop = isPublicShopPath(pathname) && !isRegister;
  const section = findSection(pathname.split('/')[1]);
  const masterPage = pathname.startsWith('/products/units');
  const customer = user?.role === 'CUSTOMER';
  const deniedPos = user !== null && !customer && user.role !== 'STAFF' && pathname === '/sales';
  // Each audience keeps its own interface: a customer never sees the back office, and an internal
  // account (ADMIN, STORE_MANAGER, STAFF) never sees the storefront, not even its public pages. Reaching
  // one by URL or with the browser's Back button replaces that history entry with the role's home page.
  const denied =
    user !== null &&
    (customer
      ? !(customerPath || publicShop)
      : customerPath ||
        publicShop ||
        (section !== undefined && !canAccessSection(user.role, section.id)) ||
        (masterPage && user.role !== 'ADMIN') || deniedPos);

  useEffect(() => {
    if (status === 'unauthenticated') {
      if (customerPath) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      else if (!isLogin && !isRecovery && !isRegister && !publicShop) router.replace('/login');
    }
    if (user && (isLogin || isRegister)) {
      const next = safeNext(new URLSearchParams(window.location.search).get('next'));
      router.replace(next && allowedAfterLogin(user.role, next) ? next : defaultRoute(user.role));
    } else if (user && denied) router.replace(deniedPos ? '/sales/history' : defaultRoute(user.role));
  }, [status, user, isLogin, isRegister, isRecovery, publicShop, customerPath, denied, deniedPos, pathname, router]);

  if (isRecovery)
    return (
      <>
        <LanguageSwitcher standalone />
        {children}
      </>
    );

  if (status === 'error') {
    return (
      <main className="auth-screen">
        <LanguageSwitcher standalone />
        <div className="auth-status" role="alert">
          <CircleAlert size={30} aria-hidden="true" />
          <h1>{vi.auth.unavailableTitle}</h1>
          <p>{vi.auth.unavailableDescription}</p>
          <button type="button" className="primary-button" onClick={retry}>
            {vi.auth.retry}
          </button>
        </div>
      </main>
    );
  }

  // The public storefront renders once the session is known, so an internal account reloading a shop
  // URL never sees it before being sent to its workspace.
  // Keyed by account: nothing rendered for one account (or a guest) carries over into the next sign-in.
  if (publicShop && !denied && status !== 'loading')
    return <CustomerShell key={user?.id ?? 'guest'}>{children}</CustomerShell>;

  if (
    status === 'loading' ||
    denied ||
    (user && (isLogin || isRegister)) ||
    (!user && !isLogin && !isRegister)
  ) {
    return (
      <main className="auth-screen">
        <LanguageSwitcher standalone />
        <div className="auth-status" role="status">
          <LoaderCircle className="loading-icon" size={26} aria-hidden="true" />
          <p>{vi.auth.loading}</p>
        </div>
      </main>
    );
  }

  if (user && customer) return <CustomerShell key={user.id}>{children}</CustomerShell>;
  return user ? (
    <AppShell key={`${user.id}/${user.role}/${user.locationId ?? ''}`}>{children}</AppShell>
  ) : (
    <>
      <LanguageSwitcher standalone />
      {children}
    </>
  );
}

function usePageCopy() {
  const { vi } = useMessages();

  return { vi };
}
