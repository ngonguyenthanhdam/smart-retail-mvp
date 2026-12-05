'use client';
import { useState, type FormEvent } from 'react';
import { AdminDialog } from '@/components/admin-dialog';
import { useAuth } from '@/components/auth-provider';
import { useShopCopy } from '@/i18n/shop';
import { AuthRequestError } from '@/lib/auth';
import { normalizePhone } from '@/lib/shop-math';

/** A customer views and edits their own name and phone. Email and role are shown or kept as they are. */
export function CustomerProfileDialog({ onClose }: { onClose: () => void }) {
  const { t } = useShopCopy();
  const { user, updateProfile } = useAuth();
  const [form, setForm] = useState({ fullName: user?.fullName ?? '', phone: user?.phone ?? '' });
  const [errors, setErrors] = useState<{ fullName?: string; phone?: string }>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const next: typeof errors = {};
    if (form.fullName.trim().replace(/\s+/g, ' ').length < 2) next.fullName = t.fullNameRequired;
    if (form.phone.trim() && !normalizePhone(form.phone)) next.phone = t.invalidPhone;
    setErrors(next);
    setMessage(null);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      await updateProfile({ fullName: form.fullName.trim(), phone: form.phone.trim() });
      setMessage({ ok: true, text: t.profileSaved });
    } catch (error) {
      const code = error instanceof AuthRequestError ? error.code : undefined;
      if (code === 'INVALID_PHONE') setErrors({ phone: t.invalidPhone });
      else if (code === 'INVALID_NAME') setErrors({ fullName: t.fullNameRequired });
      else setMessage({ ok: false, text: t.profileFailed });
    } finally {
      setBusy(false);
    }
  }

  const field = (key: 'fullName' | 'phone', label: string, required: boolean, props: Record<string, unknown>) => (
    <div className="form-field">
      <label htmlFor={`profile-${key}`}>
        {label} {required && <span aria-hidden="true">*</span>}
      </label>
      <input id={`profile-${key}`} name={key} value={form[key]} aria-invalid={Boolean(errors[key])}
        aria-describedby={errors[key] ? `profile-${key}-error` : undefined}
        onChange={(e) => { setForm({ ...form, [key]: e.target.value }); setMessage(null); }} {...props} />
      {errors[key] && <p id={`profile-${key}-error`} className="field-error">{errors[key]}</p>}
    </div>
  );

  return (
    <AdminDialog titleId="customer-profile-title" busy={busy} onClose={onClose}>
      <h2 id="customer-profile-title">{t.profileTitle}</h2>
      <p className="shop-muted">{t.profileHint}</p>
      <form className="admin-form" onSubmit={submit} noValidate aria-busy={busy}>
        <fieldset className="admin-fieldset" disabled={busy}>
          <div className="admin-form-grid">
            <div className="form-field admin-span-full">
              <span className="shop-muted">{t.email}</span>
              <strong className="shop-profile-email">{user?.email}</strong>
            </div>
            {field('fullName', t.fullName, true, { autoComplete: 'name', maxLength: 150 })}
            {field('phone', t.phone, false, { type: 'tel', inputMode: 'tel', autoComplete: 'tel', maxLength: 20, placeholder: '0912345678' })}
          </div>
        </fieldset>
        {!user?.phone && !form.phone.trim() && <p className="shop-muted">{t.phoneMissing}</p>}
        {message && <p className={message.ok ? 'form-success' : 'form-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
        <div className="admin-form-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{t.cancel}</button>
          <button type="submit" className="primary-button" disabled={busy}>{busy ? t.saving : t.save}</button>
        </div>
      </form>
    </AdminDialog>
  );
}
