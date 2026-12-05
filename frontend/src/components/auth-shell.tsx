'use client';
import { useMessages } from '@/i18n/provider';
import { Eye, EyeOff, ShoppingBag, Store, TrendingUp } from 'lucide-react';
import Link from 'next/link';
import { useState, type InputHTMLAttributes, type ReactNode } from 'react';

/**
 * Split layout of the sign-in and sign-up pages: a RetailSense brand panel (left on desktop,
 * a compact header on phones) and the form panel. Presentation only; no authentication logic.
 */
export function AuthShell({ children }: { children: ReactNode }) {
  const { vi } = useMessages();
  const a = vi.auth;
  const features = [
    { icon: Store, title: a.featureSales, text: a.featureSalesText },
    { icon: TrendingUp, title: a.featureForecast, text: a.featureForecastText },
    { icon: ShoppingBag, title: a.featureShop, text: a.featureShopText },
  ];
  return (
    <main className="auth-screen auth-split">
      <aside className="auth-brand-panel" aria-label={a.brandPanel}>
        <div className="auth-brand-inner">
          <div className="auth-brand-logo">
            <span className="brand-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span className="brand-name">{vi.brand}</span>
          </div>
          <div className="auth-brand-copy">
            <p className="auth-brand-title">{a.brandTitle}</p>
            <p className="auth-brand-intro">{a.brandIntro}</p>
          </div>
          <DashboardIllustration />
          <ul className="auth-brand-features">
            {features.map(({ icon: Icon, title, text }) => (
              <li key={title}>
                <span className="auth-feature-icon" aria-hidden="true">
                  <Icon size={18} />
                </span>
                <span>
                  <strong>{title}</strong>
                  <span>{text}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </aside>
      <div className="auth-form-panel">
        <div className="login-container">{children}</div>
      </div>
    </main>
  );
}

/** Password input with a show/hide button. Browser autofill and password managers keep working. */
export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement> & { id: string }) {
  const { vi } = useMessages();
  const [visible, setVisible] = useState(false);
  const label = visible ? vi.auth.hidePassword : vi.auth.showPassword;
  return (
    <div className="password-input">
      <input {...props} type={visible ? 'text' : 'password'} />
      <button
        type="button"
        className="password-toggle"
        aria-label={label}
        title={label}
        aria-controls={props.id}
        aria-pressed={visible}
        disabled={props.disabled}
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      </button>
    </div>
  );
}

/** "Create account / Sign in" and "Shop now" below the form, as real buttons. */
export function AuthAlternatives({ question, href, label }: { question: string; href: string; label: string }) {
  const a = useMessages().vi.auth;
  return (
    <div className="auth-alternatives">
      <p className="auth-divider">
        <span>{question}</span>
      </p>
      <Link className="secondary-button auth-outline-button" href={href}>
        {label}
      </Link>
      <div className="auth-shop-card">
        <span className="auth-shop-icon" aria-hidden="true">
          <ShoppingBag size={20} />
        </span>
        <span className="auth-shop-copy">
          <strong>{a.shopTitle}</strong>
          <span>{a.shopText}</span>
        </span>
        <Link className="auth-shop-button" href="/shop">
          {a.shopNow}
        </Link>
      </div>
    </div>
  );
}

/** Small dashboard sketch (decorative SVG, no image files or chart libraries). */
function DashboardIllustration() {
  const bars = [38, 52, 46, 64, 58, 76, 70];
  return (
    <div className="auth-illustration" aria-hidden="true">
      <svg viewBox="0 0 360 210" role="presentation" focusable="false">
        <rect x="0" y="0" width="360" height="210" rx="16" className="ill-card" />
        <rect x="18" y="18" width="98" height="46" rx="10" className="ill-tile" />
        <rect x="131" y="18" width="98" height="46" rx="10" className="ill-tile" />
        <rect x="244" y="18" width="98" height="46" rx="10" className="ill-tile" />
        <rect x="30" y="30" width="44" height="6" rx="3" className="ill-muted" />
        <rect x="30" y="44" width="64" height="9" rx="4" className="ill-strong" />
        <rect x="143" y="30" width="44" height="6" rx="3" className="ill-muted" />
        <rect x="143" y="44" width="56" height="9" rx="4" className="ill-strong" />
        <rect x="256" y="30" width="44" height="6" rx="3" className="ill-muted" />
        <rect x="256" y="44" width="60" height="9" rx="4" className="ill-accent" />
        {bars.map((h, i) => (
          <rect key={i} x={30 + i * 30} y={186 - h} width="16" height={h} rx="4" className={i === 5 ? 'ill-accent' : 'ill-bar'} />
        ))}
        <polyline points="38,138 68,126 98,130 128,112 158,116 188,96 218,102 252,84 286,92 330,74" className="ill-line" />
        <circle cx="330" cy="74" r="5" className="ill-dot" />
        <rect x="244" y="122" width="98" height="64" rx="10" className="ill-tile" />
        <rect x="256" y="134" width="50" height="6" rx="3" className="ill-muted" />
        <rect x="256" y="150" width="74" height="6" rx="3" className="ill-muted" />
        <rect x="256" y="166" width="40" height="8" rx="4" className="ill-accent" />
      </svg>
    </div>
  );
}
