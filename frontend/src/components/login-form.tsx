'use client';
import { Feedback } from '@/i18n/feedback';
import { useMessages } from '@/i18n/provider';
import { ArrowRight, LoaderCircle } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';

import { useAuth } from '@/components/auth-provider';

import { AuthRequestError } from '@/lib/auth';
import { vi as errorCopy } from '@/i18n/messages/errors';
import { AuthAlternatives, AuthShell, PasswordInput } from '@/components/auth-shell';

export function LoginForm() {
  const { vi } = usePageCopy();
  const { signIn } = useAuth();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | string[]>('');
  // BUG-SEC-01: identifiers the server locked after 5 wrong passwords (lower-case text → unlock time).
  const [locks, setLocks] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  const lockedUntil = locks[identifier.trim().toLowerCase()] ?? 0;
  const locked = lockedUntil > now;
  const anyLock = Object.values(locks).some((until) => until > now);
  useEffect(() => {
    if (!anyLock) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [anyLock]);
  const [errors, setErrors] = useState<{ identifier?: string; password?: string }>({});

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    const validation = {
      identifier: identifier.trim() ? undefined : vi.auth.identifierRequired,
      password: password ? undefined : vi.auth.passwordRequired,
    };
    setErrors(validation);
    setError('');
    if (validation.identifier || validation.password || locked) return;

    setSubmitting(true);
    try {
      await signIn({ identifier: identifier.trim(), password });
      setPassword('');
    } catch (requestError) {
      if (requestError instanceof AuthRequestError && requestError.code === 'LOGIN_LOCKED') {
        const until = Date.now() + (requestError.retryAfterSeconds ?? 300) * 1000;
        setLocks((current) => ({ ...current, [identifier.trim().toLowerCase()]: until }));
        setNow(Date.now());
      } else if (requestError instanceof AuthRequestError && requestError.code === 'STOREFRONT_CUSTOMER_ONLY') {
        // Admin / manager / staff on the public (ngrok) site: explain instead of a generic failure.
        setError(errorCopy.codes.STOREFRONT_CUSTOMER_ONLY);
      } else if (requestError instanceof AuthRequestError && (requestError.status === 401 || requestError.status === 400)) {
        const left = requestError.remainingAttempts;
        setError(left !== undefined && left < 5 ? [vi.auth.invalidCredentials, vi.auth.attemptsLeft(left)] : vi.auth.invalidCredentials);
      } else {
        setError(vi.auth.signInFailed);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell>
      <section className="login-card" aria-labelledby="login-title">
        <h1 id="login-title">{vi.auth.title}</h1>
        <form noValidate onSubmit={handleSubmit} className="login-form" aria-busy={submitting}>
          <div className="form-field">
            <label htmlFor="identifier">
              {vi.auth.identifier} <span aria-hidden="true">*</span>
            </label>
            <input
              id="identifier"
              name="identifier"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={255}
              required
              disabled={submitting}
              value={identifier}
              aria-invalid={Boolean(errors.identifier)}
              aria-describedby={errors.identifier ? 'identifier-error' : undefined}
              onChange={(event) => setIdentifier(event.target.value)}
            />
            {errors.identifier && (
              <p id="identifier-error" className="field-error">
                {<Feedback text={errors.identifier} />}
              </p>
            )}
          </div>

          <div className="form-field">
            <label htmlFor="password">
              {vi.auth.password} <span aria-hidden="true">*</span>
            </label>
            <PasswordInput
              id="password"
              name="password"
              autoComplete="current-password"
              required
              disabled={submitting || locked}
              value={password}
              aria-invalid={Boolean(errors.password)}
              aria-describedby={errors.password ? 'password-error' : undefined}
              onChange={(event) => setPassword(event.target.value)}
            />
            {errors.password && (
              <p id="password-error" className="field-error">
                {<Feedback text={errors.password} />}
              </p>
            )}
            <Link href="/forgot-password" className="auth-link forgot-link">
              {vi.auth.forgotPassword}
            </Link>
          </div>

          {locked ? (
            <p className="form-error" role="alert">
              {vi.auth.accountLocked(remaining(lockedUntil - now))}
            </p>
          ) : (
            error && (
              <p className="form-error" role="alert">
                {<Feedback text={error} />}
              </p>
            )
          )}

          <button type="submit" className="primary-button sign-in-button" disabled={submitting || locked}>
            {submitting ? vi.auth.signingIn : vi.auth.signIn}
            {submitting ? (
              <LoaderCircle className="loading-icon" size={17} aria-hidden="true" />
            ) : (
              <ArrowRight size={17} aria-hidden="true" />
            )}
          </button>
        </form>
        <AuthAlternatives question={vi.auth.noAccount} href="/register" label={vi.auth.createAccount} />
      </section>
    </AuthShell>
  );
}

/** "4:59" style time left on a lock. */
function remaining(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function usePageCopy() {
  const { vi } = useMessages();

  return { vi };
}
