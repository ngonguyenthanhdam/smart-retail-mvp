import { createHash } from 'node:crypto';
import { callbackUrls } from './momo-callbacks.cjs';

export const sandboxOrigin = 'https://test-payment.momo.vn';

// Fingerprints of the pinned official example; a mixed configuration must never trust its IPNs.
const sampleKeyHashes = new Set([
  'aeb0dc495d3bfefd39987eac2f2a19b7b056a8d35a8689b11674067af7efd2ec',
  '8543d84d103b426558d2bc79484448283f9675a79f7f4985c60a21a7335b2eb2',
]);

export function momoConfig(env: Record<string, unknown>) {
  const enabled = String(env.MOMO_ENABLED ?? 'false');
  if (!['true', 'false'].includes(enabled)) throw new Error('MOMO_ENABLED must be true or false');
  if (enabled === 'false') return null;
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('MoMo requires TLS verification');
  const mode = String(env.MOMO_MODE ?? 'merchant_sandbox');
  if (!['merchant_sandbox', 'public_sandbox'].includes(mode)) throw new Error('Unknown MoMo mode');
  if (mode === 'merchant_sandbox' && (env.MOMO_PARTNER_CODE === 'MOMO' ||
      [env.MOMO_ACCESS_KEY, env.MOMO_SECRET_KEY].some(key => typeof key === 'string' &&
        sampleKeyHashes.has(createHash('sha256').update(key).digest('hex')))))
    throw new Error('Public example credentials require public_sandbox mode');
  if (
    (env.MOMO_ENV ?? 'sandbox') !== 'sandbox' ||
    (env.MOMO_API_URL ?? sandboxOrigin) !== sandboxOrigin
  )
    throw new Error('Only the MoMo Sandbox API is enabled in this build');
  const db = new URL(String(env.DATABASE_URL));
  if (!/^\/[a-zA-Z0-9_]+_momo_sandbox$/.test(db.pathname))
    throw new Error('MoMo Sandbox requires a separate database ending in _momo_sandbox');
  if (mode === 'public_sandbox') {
    const local = ['127.0.0.1', 'localhost', '[::1]'];
    if (env.NODE_ENV === 'production' ||
        env.MOMO_PARTNER_CODE !== 'MOMO' || !local.includes(db.hostname) ||
        !['postgres:', 'postgresql:'].includes(db.protocol) ||
        [...db.searchParams].some(([k,v]) => k !== 'schema' || v !== 'public') ||
        !local.includes(new URL(String(env.FRONTEND_ORIGIN)).hostname))
      throw new Error('Public Sandbox requires a loopback POS, local Sandbox database and the example partner');
  }
  function required(key: string) {
    const value = env[key];
    if (typeof value !== 'string' || !value.trim() || value !== value.trim())
      throw new Error(key + ' is required when MoMo is enabled');
    return value;
  }
  return {
    mode,
    partnerCode: required('MOMO_PARTNER_CODE'),
    accessKey: required('MOMO_ACCESS_KEY'),
    secretKey: required('MOMO_SECRET_KEY'),
    ...callbackUrls(required('MOMO_IPN_URL'), required('MOMO_REDIRECT_URL')),
  };
}
export type MomoConfig = NonNullable<ReturnType<typeof momoConfig>>;
