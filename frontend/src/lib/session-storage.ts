const prefix = 'retailsense:ui:v1:';
export function uiSessionKey(account: string, role: string, store: string, route: string, key: string) {
  return prefix + [account, role, store, route, key].map(encodeURIComponent).join(':');
}
export function readUiSession<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return fallback;
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== typeof fallback || Array.isArray(value) !== Array.isArray(fallback)) return fallback;
    return value as T;
  } catch { return fallback; }
}
export function writeUiSession(key: string, value: unknown) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* Storage may be disabled or full. */ }
}
export function removeUiSession(key: string) {
  try { sessionStorage.removeItem(key); } catch { /* UI remains usable. */ }
}
export function clearUiSession() {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch { /* UI remains usable. */ }
}
