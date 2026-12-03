// ---- exact money helpers (same rounding as the server: per line, half up, 2 decimals)
const SCALE = BigInt(1_000_000);
function scaled(value: string) {
  const [whole, fraction = ''] = value.trim().split('.');
  return BigInt(whole || '0') * SCALE + BigInt((fraction + '000000').slice(0, 6));
}
function money(value: bigint) {
  const cents = (value + BigInt(5_000)) / BigInt(10_000);
  const text = (cents / BigInt(100)).toString();
  const rest = (cents % BigInt(100)).toString().padStart(2, '0');
  return rest === '00' ? text : `${text}.${rest}`.replace(/0$/, '');
}
export function lineTotal(price: string, quantity: string) {
  return money((scaled(price) * scaled(quantity)) / SCALE);
}
export function sumMoney(values: string[]) {
  return money(values.reduce((sum, v) => sum + scaled(v), BigInt(0)));
}
export function compareDecimal(a: string, b: string) {
  const x = scaled(a), y = scaled(b);
  return x === y ? 0 : x > y ? 1 : -1;
}
export function validQuantity(value: string, allowFraction: boolean) {
  return allowFraction ? /^\d+(\.\d{1,4})?$/.test(value) && scaled(value) > BigInt(0) : /^[1-9]\d*$/.test(value);
}

/** Vietnamese phone: 0xxxxxxxxx or +84/84 prefix; returns the 10-digit local form or null. */
export function normalizePhone(value: string) {
  const compact = value.trim().replace(/[\s.()-]/g, '');
  const local = compact.replace(/^(?:\+?84)(?=\d{9}$)/, '0');
  return /^0[35789]\d{8}$/.test(local) ? local : null;
}
