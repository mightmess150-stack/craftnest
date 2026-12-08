/**
 * `?ref=CODE` on any address of the storefront (docs/architecture/MARKETING.md,
 * "Referrals and partners").
 *
 * A friend's link carries the customer's referral code. When the storefront
 * runs the referral program, the first load that holds a valid code keeps it
 * in the `_ct_ref` cookie for 30 days, and the attribution recorder reads it
 * from there when the visitor places an order. A newer valid code replaces the
 * older one. A value that is not a code sets nothing, and a storefront whose
 * program is off sets nothing at all.
 *
 * Every storefront has its own copy and tests/test_marketing_storefront_ui.py
 * holds them equal. The file imports nothing.
 */

/** The shape the attribution recorder accepts: 1 to 40 letters, digits, `_` and `-`. */
export const REF_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const COOKIE = '_ct_ref';
/** 30 days, in seconds. */
export const MAX_AGE = 30 * 24 * 60 * 60;

/**
 * The code an address names, in the case it was written, or '' when it names
 * none. A value that does not fit is dropped whole, never cut to length.
 */
export function refFromSearch(search) {
  let value;
  try {
    value = new URLSearchParams(typeof search === 'string' ? search : '').get('ref');
  } catch {
    return '';
  }
  return typeof value === 'string' && REF_RE.test(value) ? value : '';
}

/** The cookie line for `code`; `Secure` goes on whenever the page is on https. */
export function cookieFor(code, protocol = '') {
  return `${COOKIE}=${code}; Path=/; Max-Age=${MAX_AGE}; SameSite=Lax${protocol === 'https:' ? '; Secure' : ''}`;
}

/** The code in a `document.cookie` string, or '' when there is none that fits. */
export function storedRef(cookies) {
  for (const part of String(cookies || '').split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === COOKIE) {
      const value = part.slice(at + 1).trim();
      return REF_RE.test(value) ? value : '';
    }
  }
  return '';
}

/**
 * Reads the address once and keeps the code it names, when the storefront's
 * branding says the referral program is on. Returns the code kept, or ''.
 */
export function captureRefLink({
  branding,
  search = location.search,
  protocol = location.protocol,
  doc = globalThis.document,
} = {}) {
  if (branding?.referrals?.enabled !== true) return '';
  const code = refFromSearch(search);
  if (!code) return '';
  try {
    doc.cookie = cookieFor(code, protocol);
  } catch {
    return '';
  }
  return code;
}
