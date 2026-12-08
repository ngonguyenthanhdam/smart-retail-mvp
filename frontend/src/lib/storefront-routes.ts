/**
 * Customer-only public build (ngrok). The Next proxy uses these lists to serve the storefront pages
 * and the customer API only; the back office stays on http://localhost:3000 of the host computer.
 * Keep in sync with the backend storefront channel (backend/src/auth/storefront-channel.ts).
 */
export const STOREFRONT_CHANNEL_HEADER = 'x-retailsense-channel';
export const STOREFRONT_CHANNEL = 'storefront';
export const STOREFRONT_HOME = '/shop';

const PAGES = ['/shop', '/account', '/login', '/register', '/forgot-password', '/reset-password'];

/** Storefront pages and the static files they need. Everything else redirects to the shop. */
export function storefrontPageAllowed(pathname: string): boolean {
  if (pathname.startsWith('/_next/') || pathname.startsWith('/assets/')) return true;
  // Root files from public/ and app metadata (icon.svg, favicon.ico, robots.txt); no page route has an extension.
  if (/^\/[^/]+\.[a-z0-9]+$/i.test(pathname)) return true;
  return PAGES.some((page) => pathname === page || pathname.startsWith(page + '/'));
}

const ID = '[^/]+';
const API: Array<[methods: string[], pattern: RegExp]> = [
  [['GET'], /^\/health$/],
  [['POST'], /^\/auth\/(login|logout|register|forgot-password|reset-password)$/],
  [['GET', 'PATCH'], /^\/auth\/me$/],
  [['GET'], new RegExp(`^/shop/(stores|products|categories|images/${ID}|assistant/status)$`)],
  [['POST'], /^\/shop\/assistant\/(messages|reset)$/],
  [['GET', 'POST'], /^\/orders$/],
  [['GET'], new RegExp(`^/orders/${ID}$`)],
  [['POST'], new RegExp(`^/orders/${ID}/(cancel|payments|payments/${ID}/cancel)$`)],
];

/** Customer API calls (path after the /api prefix). Internal endpoints are never forwarded. */
export function storefrontApiAllowed(method: string, path: string): boolean {
  const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  if (path.includes('..') || path.includes('\\') || /%2f|%5c/i.test(path)) return false;
  return API.some(([methods, pattern]) => methods.includes(verb) && pattern.test(path));
}
