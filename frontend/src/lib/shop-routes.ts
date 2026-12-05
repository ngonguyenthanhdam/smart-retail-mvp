/** Storefront pages anyone may open, and pages that need a customer account. */
export const PUBLIC_SHOP_PATHS = ['/shop', '/register'];
export const CUSTOMER_PATHS = ['/shop/checkout', '/account'];
export function isCustomerPath(pathname: string) {
  return CUSTOMER_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'));
}
export function isPublicShopPath(pathname: string) {
  return !isCustomerPath(pathname) && PUBLIC_SHOP_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'));
}
/**
 * Storefront pages (shop, checkout, customer account) belong to CUSTOMER. A redirect target kept from an
 * earlier visit is followed after sign-in only when it fits the new account's role, so an internal
 * account signing in from the shop never lands in the storefront and a customer never in the back office.
 */
export function storefrontFitsRole(role: string, pathname: string) {
  const path = pathname.split(/[?#]/)[0] ?? '';
  if (path === '/login' || path === '/register') return false;
  const storefront = isCustomerPath(path) || isPublicShopPath(path);
  return role === 'CUSTOMER' ? storefront : !storefront;
}
/** Only same-site relative paths are followed after sign-in. */
export function safeNext(value: string | null) {
  return value && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\') ? value : null;
}
