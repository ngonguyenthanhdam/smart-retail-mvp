/** Storefront pages anyone may open, and pages that need a customer account. */
export const PUBLIC_SHOP_PATHS = ['/shop', '/register'];
export const CUSTOMER_PATHS = ['/shop/checkout', '/account'];
export function isCustomerPath(pathname: string) {
  return CUSTOMER_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'));
}
export function isPublicShopPath(pathname: string) {
  return !isCustomerPath(pathname) && PUBLIC_SHOP_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'));
}
/** Only same-site relative paths are followed after sign-in. */
export function safeNext(value: string | null) {
  return value && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\') ? value : null;
}
