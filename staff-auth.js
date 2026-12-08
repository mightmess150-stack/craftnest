/**
 * Brand staff sessions. A separate store from the customer tokens, so the two
 * principals cannot be confused. They still live side by side: a member is
 * signed in to the console and to the storefront as themselves at once, and
 * neither login evicts the other.
 */

const TOKEN_KEY = '_mcsh_staff_at';
const REFRESH_KEY = '_mcsh_staff_rt';
//: The console page the member was last on, so the storefront's way back
//: lands where they left rather than on the console's front door.
const LAST_PAGE_KEY = '_mcsh_staff_last';
const NOT_A_PAGE = /^\/staff\/(login|forgot-password|reset-password)(\/|\?|$)/;

function lsGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}
function lsRemove(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

export function setStaffTokens(access, refresh) {
  lsSet(TOKEN_KEY, access);
  if (refresh) lsSet(REFRESH_KEY, refresh);
  else lsRemove(REFRESH_KEY);
}

export function getStaffToken() {
  return lsGet(TOKEN_KEY);
}

export function getStaffRefreshToken() {
  return lsGet(REFRESH_KEY);
}

export function clearStaffTokens() {
  lsRemove(TOKEN_KEY);
  lsRemove(REFRESH_KEY);
  lsRemove(LAST_PAGE_KEY);
}

/** Note the console page on screen; the sign-in pages are not worth returning to. */
export function rememberStaffPage(pathWithSearch) {
  const value = String(pathWithSearch || '');
  if (!value.startsWith('/staff') || NOT_A_PAGE.test(value)) return;
  lsSet(LAST_PAGE_KEY, value.slice(0, 500));
}

/** Where "back to the staff console" goes: the last page, or the console's home. */
export function lastStaffPage() {
  const value = lsGet(LAST_PAGE_KEY);
  return value && value.startsWith('/staff') && !value.startsWith('//') && !NOT_A_PAGE.test(value) ? value : '/staff';
}

export function isStaffLoggedIn() {
  return Boolean(getStaffToken());
}

// --- remembered browsers ----------------------------------------------------------------
//
// A member who ticks "Remember this browser" at the code step is handed a
// device token once. It is kept here per email, apart from the session, so
// signing out keeps it: that is the point of remembering. Sent with the
// password at the next sign-in, it lets the API skip the code.

const DEVICE_KEY = '_mcsh_staff_device';

const emailKey = (email) => String(email || '').trim().toLowerCase();

function readDevices() {
  try {
    const parsed = JSON.parse(lsGet(DEVICE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The remembered browser for `email`: `{ id, token }`, or null. */
export function getRememberedDevice(email) {
  const entry = readDevices()[emailKey(email)];
  return entry && typeof entry === 'object' && typeof entry.token === 'string' && entry.token ? { id: entry.id ?? null, token: entry.token } : null;
}

export function setRememberedDevice(email, device) {
  const key = emailKey(email);
  if (!key || !device?.token) return;
  lsSet(DEVICE_KEY, JSON.stringify({ ...readDevices(), [key]: { id: device.id ?? null, token: device.token } }));
}

/** Forget this browser's token for `email`, as the member does by unticking the box or by forgetting the browser. */
export function forgetRememberedDevice(email) {
  const all = readDevices();
  delete all[emailKey(email)];
  if (Object.keys(all).length) lsSet(DEVICE_KEY, JSON.stringify(all));
  else lsRemove(DEVICE_KEY);
}

/** "Chrome on macOS" out of a user-agent string; how a browser is named in a list and when it is remembered. */
export function browserName(ua = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  const s = String(ua || '');
  if (!s) return '';
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(s) ? 'iOS' : /Android/.test(s) ? 'Android' : /Mac OS X|Macintosh/.test(s) ? 'macOS' : /Windows/.test(s) ? 'Windows' : /Linux|X11/.test(s) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

export function onStaffAuthStorageChange({ onLogout, onLogin } = {}) {
  if (typeof window === 'undefined') return () => {};
  const handler = (e) => {
    if (e.storageArea !== localStorage) return;
    if (e.key !== TOKEN_KEY && e.key !== REFRESH_KEY && e.key != null) return;
    if (!getStaffToken()) {
      if (typeof onLogout === 'function') onLogout();
    } else if (typeof onLogin === 'function') {
      onLogin();
    }
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
