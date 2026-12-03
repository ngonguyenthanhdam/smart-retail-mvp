'use client';
import { LoaderCircle } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { useShopCopy } from '@/i18n/shop';
import { AuthRequestError, register } from '@/lib/auth';

export function RegisterForm() {
  const { t } = useShopCopy();
  const { adopt } = useAuth();
  const [form, setForm] = useState({ fullName: '', email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const next: Record<string, string> = {};
    if (form.fullName.trim().length < 2) next.fullName = t.required;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = t.invalidEmail;
    if ([...form.password].length < 8) next.password = t.passwordHint;
    setErrors(next); setMessage('');
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      adopt(await register({ fullName: form.fullName.trim(), email: form.email.trim(), password: form.password }));
    } catch (error) {
      setMessage(error instanceof AuthRequestError && error.status === 409 ? t.emailTaken
        : error instanceof AuthRequestError && error.status === 400 ? t.invalidEmail : t.failed);
    } finally { setBusy(false); }
  }
  const field = (key: keyof typeof form, label: string, props: Record<string, unknown>) => (
    <div className="form-field">
      <label htmlFor={`reg-${key}`}>{label} <span aria-hidden="true">*</span></label>
      <input id={`reg-${key}`} value={form[key]} disabled={busy} aria-invalid={Boolean(errors[key])}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })} {...props} />
      {errors[key] && <p className="field-error">{errors[key]}</p>}
    </div>
  );
  return (
    <main className="auth-screen">
      <div className="login-container">
        <section className="login-card" aria-labelledby="register-title">
          <h1 id="register-title">{t.registerTitle}</h1>
          <p className="login-description">{t.registerHint}</p>
          <form noValidate onSubmit={submit} className="login-form" aria-busy={busy}>
            {field('fullName', t.fullName, { autoComplete: 'name', maxLength: 150 })}
            {field('email', t.email, { type: 'email', autoComplete: 'email', autoCapitalize: 'none', maxLength: 255 })}
            {field('password', t.password, { type: 'password', autoComplete: 'new-password', maxLength: 72 })}
            {message && <p className="form-error" role="alert">{message}</p>}
            <button type="submit" className="primary-button sign-in-button" disabled={busy}>
              {busy ? <><LoaderCircle className="loading-icon" size={17} aria-hidden="true" /> {t.creating}</> : t.register}
            </button>
          </form>
          <p className="auth-links">{t.haveAccount} <Link className="auth-link" href="/login?next=%2Fshop">{t.signIn}</Link></p>
          <p className="auth-links"><Link className="auth-link" href="/shop">{t.browse}</Link></p>
        </section>
      </div>
    </main>
  );
}
