/**
 * Same-origin API proxy for the public storefront build (ngrok, Open-PublicDemo.bat).
 *
 * The browser only calls relative `/api/...` URLs; the Next server forwards that prefix to the
 * Nest backend on a loopback address. Everything else is served by the Next build.
 * Off by default: without RETAILSENSE_API_PROXY_TARGET the app keeps calling NEXT_PUBLIC_API_URL
 * directly, exactly as the localhost launchers do.
 */
export const API_PROXY_PREFIX = '/api';
/** Above the backend chat timeout (120 s) so the backend, not the proxy, reports slow answers. */
export const API_PROXY_TIMEOUT_MS = 150_000;
/** Above the largest backend multipart limit (AI dataset batch 100 MB) so uploads are never truncated. */
export const API_PROXY_MAX_BODY = '110mb';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export type ApiProxySettings = { target: string; prefix: string };

export function apiProxySettings(env: Record<string, string | undefined>): ApiProxySettings | null {
  const raw = env.RETAILSENSE_API_PROXY_TARGET?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('RETAILSENSE_API_PROXY_TARGET must be an http origin such as http://127.0.0.1:3101.');
  }
  if (
    url.protocol !== 'http:' ||
    !LOOPBACK.has(url.hostname) ||
    !url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error('RETAILSENSE_API_PROXY_TARGET must be a loopback http origin with a port, for example http://127.0.0.1:3101.');
  if (env.NEXT_PUBLIC_API_URL !== API_PROXY_PREFIX)
    throw new Error(`A same-origin proxy build requires NEXT_PUBLIC_API_URL=${API_PROXY_PREFIX}.`);
  return { target: url.origin, prefix: API_PROXY_PREFIX };
}

/** Rewrite list for next.config: only the API prefix leaves the Next server. */
export function apiProxyRewrites(settings: ApiProxySettings) {
  return [{ source: `${settings.prefix}/:path*`, destination: `${settings.target}/:path*` }];
}

/** Browser-side API base: an absolute origin for localhost profiles or `/api` behind the proxy. */
export function resolveApiBase(value: string | undefined): string {
  return (value?.trim() || 'http://localhost:3001').replace(/\/+$/, '');
}
