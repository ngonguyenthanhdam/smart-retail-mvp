'use client';
import { useMessages } from '@/i18n/provider';
import { CircleAlert, LoaderCircle } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';

import { AppShell } from '@/components/app-shell';
import { LanguageSwitcher } from './language-switcher';
import { useAuth } from '@/components/auth-provider';

import { canAccessSection, defaultRoute, findSection } from '@/lib/navigation';

export function AuthBoundary({ children }: { children: ReactNode }) {
  const { vi } = usePageCopy();
  const { status, user, retry } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const isLogin = pathname === '/login';
  const isRecovery = pathname === '/forgot-password' || pathname === '/reset-password';
  const section = findSection(pathname.split('/')[1]);
  const masterPage = pathname.startsWith('/products/units');
  const deniedPos = user !== null && user.role !== 'STAFF' && pathname === '/sales';
  const denied =
    user !== null &&
    ((section !== undefined && !canAccessSection(user.role, section.id)) ||
      (masterPage && user.role !== 'ADMIN') || deniedPos);

  useEffect(() => {
    if (status === 'unauthenticated' && !isLogin && !isRecovery) router.replace('/login');
    if (user && (isLogin || denied)) router.replace(deniedPos ? '/sales/history' : defaultRoute(user.role));
  }, [status, user, isLogin, isRecovery, denied, deniedPos, router]);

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

  if (status === 'loading' || denied || (user && isLogin) || (!user && !isLogin)) {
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
