import { NextResponse, type NextRequest } from 'next/server';
import { API_PROXY_PREFIX } from './lib/api-proxy-config';
import {
  STOREFRONT_CHANNEL,
  STOREFRONT_CHANNEL_HEADER,
  STOREFRONT_HOME,
  storefrontApiAllowed,
  storefrontPageAllowed,
} from './lib/storefront-routes';

/**
 * Active only in the customer-only public build (RETAILSENSE_STOREFRONT_ONLY=true, started by
 * Open-PublicDemo.bat behind ngrok). Localhost dev servers pass every request through unchanged.
 */
export function proxy(request: NextRequest) {
  if (process.env.RETAILSENSE_STOREFRONT_ONLY !== 'true') return NextResponse.next();
  const { pathname } = request.nextUrl;

  if (pathname === API_PROXY_PREFIX || pathname.startsWith(API_PROXY_PREFIX + '/')) {
    const path = pathname.slice(API_PROXY_PREFIX.length) || '/';
    if (!storefrontApiAllowed(request.method, path))
      return NextResponse.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
    // Always overwrite the channel header so the backend accepts CUSTOMER sessions only.
    const headers = new Headers(request.headers);
    headers.set(STOREFRONT_CHANNEL_HEADER, STOREFRONT_CHANNEL);
    return NextResponse.next({ request: { headers } });
  }

  if (storefrontPageAllowed(pathname)) return NextResponse.next();
  return NextResponse.redirect(new URL(STOREFRONT_HOME, request.url));
}

export const config = { matcher: ['/((?!_next/static|_next/image).*)'] };
