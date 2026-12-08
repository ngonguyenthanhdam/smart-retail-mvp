import { ForbiddenException } from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';

/**
 * Public storefront channel (ngrok). The customer-only Next build sets this request header on every
 * /api call it forwards and overwrites any value sent by the browser. The backend listens on loopback
 * only, so requests from the Internet always carry it; the local back office never does.
 */
export const STOREFRONT_CHANNEL_HEADER = 'x-retailsense-channel';
export const STOREFRONT_CHANNEL = 'storefront';

export function isStorefrontRequest(headers: IncomingHttpHeaders): boolean {
  return headers[STOREFRONT_CHANNEL_HEADER] === STOREFRONT_CHANNEL;
}

/** Internal accounts (ADMIN, STORE_MANAGER, STAFF) work on this computer only, never through the public URL. */
export function storefrontCustomerOnly(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: 'STOREFRONT_CUSTOMER_ONLY',
    message: 'Internal accounts sign in on the store computer only.',
    error: 'Forbidden',
  });
}
