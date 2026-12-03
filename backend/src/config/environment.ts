function validateUrl(value: unknown, name: string, protocols: string[]): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} is required`);
  }

  try {
    const url = new URL(value);
    if (protocols.includes(url.protocol)) {
      return value;
    }
  } catch {}

  throw new Error(`${name} must be a valid ${protocols.join(' or ')} URL`);
}

const LOOPBACK_HOSTS = ['127.0.0.1', '::1'];

/**
 * Opt-in public demo settings (Prompt 06). Defaults keep the existing localhost behaviour:
 * one trusted FRONTEND_ORIGIN, Secure cookies only when NODE_ENV=production, and the bind
 * interface chosen by the profile. PUBLIC_ORIGIN adds exactly one HTTPS browser origin
 * (the tunnel hostname) and then requires Secure cookies and a loopback-only backend,
 * so the API is reachable only through the same-origin proxy.
 */
function validatePublicDemo(environment: Record<string, unknown>, frontendOrigin: string, nodeEnv: string) {
  const cookieSetting = String(environment.AUTH_COOKIE_SECURE ?? '').trim();
  if (cookieSetting && !['true', 'false'].includes(cookieSetting))
    throw new Error('AUTH_COOKIE_SECURE must be true or false');
  const secureCookie = cookieSetting ? cookieSetting === 'true' : nodeEnv === 'production';

  const sandbox = environment.RETAILSENSE_SANDBOX === 'true';
  const bindSetting = String(environment.BIND_HOST ?? '').trim();
  if (bindSetting && ![...LOOPBACK_HOSTS, '0.0.0.0'].includes(bindSetting))
    throw new Error('BIND_HOST must be 127.0.0.1, ::1 or 0.0.0.0');
  const bindHost = bindSetting || (sandbox ? '127.0.0.1' : '0.0.0.0');

  const rawPublic = String(environment.PUBLIC_ORIGIN ?? '').trim();
  let publicOrigin = '';
  if (rawPublic) {
    let url: URL;
    try {
      url = new URL(rawPublic);
    } catch {
      throw new Error('PUBLIC_ORIGIN must be an https origin');
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.hostname.includes('*')
    )
      throw new Error('PUBLIC_ORIGIN must contain only one https origin');
    if (!secureCookie) throw new Error('PUBLIC_ORIGIN requires AUTH_COOKIE_SECURE=true');
    if (!LOOPBACK_HOSTS.includes(bindHost))
      throw new Error('PUBLIC_ORIGIN requires a loopback BIND_HOST behind the same-origin proxy');
    publicOrigin = url.origin;
  }
  const allowedOrigins = [frontendOrigin, ...(publicOrigin && publicOrigin !== frontendOrigin ? [publicOrigin] : [])];
  return {
    AUTH_COOKIE_SECURE: secureCookie,
    BIND_HOST: bindHost,
    PUBLIC_ORIGIN: publicOrigin,
    ALLOWED_ORIGINS: allowedOrigins,
    /** Origin used in e-mailed links such as password recovery. */
    LINK_ORIGIN: publicOrigin || frontendOrigin,
  };
}

export function validateEnvironment(environment: Record<string, unknown>) {
  const port = Number(environment.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  const secret = environment.JWT_SECRET;
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32 || secret.trim().length < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes of secret material');
  }
  const expiresIn = environment.JWT_EXPIRES_IN ?? '8h';
  const duration = typeof expiresIn === 'string' && /^(\d+)(s|m|h)$/.exec(expiresIn);
  const units: Record<string, number> = { s: 1, m: 60, h: 3600 };
  const seconds = duration ? Number(duration[1]) * (units[duration[2]!] ?? 0) : 0;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86400) {
    throw new Error('JWT_EXPIRES_IN must be a duration between 1s and 24h');
  }
  const frontendUrl = validateUrl(
    environment.FRONTEND_ORIGIN ?? 'http://localhost:3000',
    'FRONTEND_ORIGIN',
    ['http:', 'https:'],
  );
  const frontend = new URL(frontendUrl);
  if (
    frontend.username ||
    frontend.password ||
    frontend.pathname !== '/' ||
    frontend.search ||
    frontend.hash
  ) {
    throw new Error('FRONTEND_ORIGIN must contain only an origin');
  }
  const nodeEnv = environment.NODE_ENV ?? 'development';
  if (!['development', 'test', 'production'].includes(String(nodeEnv))) {
    throw new Error('NODE_ENV must be development, test, or production');
  }
  const publicDemo = validatePublicDemo(environment, frontend.origin, String(nodeEnv));
  const smtpHost = String(environment.SMTP_HOST ?? '').trim();
  const smtpPort = Number(environment.SMTP_PORT ?? 587);
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535)
    throw new Error('SMTP_PORT must be a valid port');
  const smtpSecure = String(environment.SMTP_SECURE ?? 'false');
  if (!['true', 'false'].includes(smtpSecure)) throw new Error('SMTP_SECURE must be true or false');
  const smtpUser = String(environment.SMTP_USER ?? '');
  const smtpPassword = String(environment.SMTP_PASSWORD ?? '');
  if (Boolean(smtpUser) !== Boolean(smtpPassword))
    throw new Error('SMTP_USER and SMTP_PASSWORD must be configured together');
  const smtpFrom = String(environment.SMTP_FROM ?? 'no-reply@retailsense.local');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(smtpFrom))
    throw new Error('SMTP_FROM must be a valid email address');

  return {
    ...environment,
    INVENTORY_EXPIRY_WARNING_DAYS: (() => {
      const days = Number(environment.INVENTORY_EXPIRY_WARNING_DAYS ?? 7);
      if (!Number.isInteger(days) || days < 0 || days > 365)
        throw new Error('INVENTORY_EXPIRY_WARNING_DAYS must be between 0 and 365');
      return days;
    })(),
    PORT: port,
    NODE_ENV: nodeEnv,
    JWT_SECRET: secret,
    JWT_EXPIRES_SECONDS: seconds,
    FRONTEND_ORIGIN: frontend.origin,
    ...publicDemo,
    SMTP_HOST: smtpHost,
    SMTP_PORT: smtpPort,
    SMTP_SECURE: smtpSecure === 'true',
    SMTP_USER: smtpUser,
    SMTP_PASSWORD: smtpPassword,
    SMTP_FROM: smtpFrom,
    DATABASE_URL: validateUrl(environment.DATABASE_URL, 'DATABASE_URL', [
      'postgres:',
      'postgresql:',
    ]),
    ML_SERVICE_URL: validateUrl(
      environment.ML_SERVICE_URL ?? 'http://localhost:8000',
      'ML_SERVICE_URL',
      ['http:', 'https:'],
    ),
  };
}
