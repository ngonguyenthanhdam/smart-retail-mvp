'use client';
import { LoaderCircle } from 'lucide-react';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useAuth } from '@/components/auth-provider';
import { AuthAlternatives, AuthShell, PasswordInput } from '@/components/auth-shell';
import { useShopCopy } from '@/i18n/shop';
import { AuthRequestError, register } from '@/lib/auth';
import { normalizePhone } from '@/lib/shop-math';

type Field = 'fullName' | 'phone' | 'email' | 'password' | 'confirmPassword';

/** Self-service sign-up. The server always creates a CUSTOMER; the confirmation field is never stored. */
export function RegisterForm() {
  const { t } = useShopCopy();
  const { adopt } = useAuth();
  const [form, setForm] = useState<Record<Field, string>>({ fullName: '', phone: '', email: '', password: '', confirmPassword: '' });
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  function validate() {
    const next: Partial<Record<Field, string>> = {};
    if (form.fullName.trim().replace(/\s+/g, ' ').length < 2) next.fullName = t.fullNameRequired;
    if (!normalizePhone(form.phone)) next.phone = t.invalidPhone;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = t.invalidEmail;
    if ([...form.password].length < 8) next.password = t.passwordHint;
    if (!form.confirmPassword || form.confirmPassword !== form.password) next.confirmPassword = t.passwordMismatch;
    return next;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const next = validate();
    setErrors(next);
    setMessage('');
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      adopt(await register({
        fullName: form.fullName.trim(), phone: form.phone.trim(), email: form.email.trim(),
        password: form.password, confirmPassword: form.confirmPassword,
      }));
    } catch (error) {
      const code = error instanceof AuthRequestError ? error.code : undefined;
      if (error instanceof AuthRequestError && error.status === 409) setErrors({ email: t.emailTaken });
      else if (code === 'INVALID_PHONE') setErrors({ phone: t.invalidPhone });
      else if (code === 'PASSWORD_MISMATCH') setErrors({ confirmPassword: t.passwordMismatch });
      else if (code === 'INVALID_NAME') setErrors({ fullName: t.fullNameRequired });
      else setMessage(t.registerFailed);
    } finally { setBusy(false); }
  }

  const field = (key: Field, label: string, props: Record<string, unknown>) => {
    const input = {
      id: `reg-${key}`, name: key, value: form[key], disabled: busy, required: true, 'aria-invalid': Boolean(errors[key]),
      'aria-describedby': errors[key] ? `reg-${key}-error` : undefined,
      onChange: (e: ChangeEvent<HTMLInputElement>) => {
        setForm({ ...form, [key]: e.target.value });
        if (errors[key]) setErrors({ ...errors, [key]: undefined });
      },
      ...props,
    };
    return (
      <div className="form-field">
        <label htmlFor={`reg-${key}`}>{label} <span aria-hidden="true">*</span></label>
        {props.type === 'password' ? <PasswordInput {...input} /> : <input {...input} />}
        {errors[key] && <p id={`reg-${key}-error`} className="field-error">{errors[key]}</p>}
      </div>
    );
  };
  return (
    <AuthShell>
      <section className="login-card" aria-labelledby="register-title">
        <h1 id="register-title">{t.registerTitle}</h1>
        <p className="login-description">{t.registerHint}</p>
        <form noValidate onSubmit={submit} className="login-form" aria-busy={busy}>
          {field('fullName', t.fullName, { autoComplete: 'name', maxLength: 150 })}
          {field('phone', t.phone, { type: 'tel', inputMode: 'tel', autoComplete: 'tel', maxLength: 20, placeholder: '0912345678' })}
          {field('email', t.email, { type: 'email', autoComplete: 'email', autoCapitalize: 'none', maxLength: 255 })}
          {field('password', t.password, { type: 'password', autoComplete: 'new-password', maxLength: 72 })}
          {field('confirmPassword', t.confirmPassword, { type: 'password', autoComplete: 'new-password', maxLength: 72 })}
          {message && <p className="form-error" role="alert">{message}</p>}
          <button type="submit" className="primary-button sign-in-button" disabled={busy}>
            {busy ? <><LoaderCircle className="loading-icon" size={17} aria-hidden="true" /> {t.creating}</> : t.register}
          </button>
        </form>
        <AuthAlternatives question={t.haveAccount} href="/login?next=%2Fshop" label={t.signIn} />
      </section>
    </AuthShell>
  );
}
