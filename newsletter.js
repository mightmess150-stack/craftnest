/**
 * The newsletter form's logic: what the branding says about it, the check of
 * an address, the one API call and how a refusal is told apart
 * (docs/architecture/MARKETING.md, "Leads and the newsletter").
 *
 * Every storefront has its own copy and tests/test_marketing_storefront_ui.py
 * holds them equal. The file imports nothing: the component passes in the
 * storefront's own `api`, so a test can run it against a fake one.
 *
 * `POST storefront/newsletter` answers 202 for a new, a known and a
 * suppressed address alike, 422 `{detail, field}` for an address mail cannot
 * reach, 403 `{error: 'turnstile_failed'}`, 429 with `Retry-After`, and 404
 * while the organization has the form off.
 */

/** The longest address the API accepts: the form takes 320 characters, and its address check refuses more than 254. */
export const ADDRESS_MAX = 254;
/** The most the branding's consent words may run to (the API cuts them there). */
export const CONSENT_MAX = 300;
/** Where on the site the form is, stored with the lead. */
export const SOURCE = 'footer';
/** The words the API falls back to, for a branding that carries none. */
export const DEFAULT_CONSENT = 'Send me news and offers by email. I can unsubscribe at any time.';

const SHAPE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Control characters, then the format characters that reorder or hide text.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const HIDDEN_RE = /[\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** `text` with each `{{name}}` replaced by `values.name`; a name with no value stays as written. */
export function fill(text, values = {}) {
  return String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (found, name) => (Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : found));
}

/** One line of words: control characters gone, spaces folded, cut at `limit` characters. */
export function cleanLine(value, limit = CONSENT_MAX) {
  if (typeof value !== 'string') return '';
  const line = value.replace(CONTROL_RE, ' ').replace(HIDDEN_RE, '').replace(/\s+/g, ' ').trim();
  return Array.from(line).slice(0, limit).join('').trim();
}

/**
 * The address as the API reads it (trimmed), or '' when it cannot be one: the
 * same shape the API checks, one `@`, no control characters, at most
 * `ADDRESS_MAX` characters. It does not say that mail can reach the address;
 * only the API can.
 */
export function addressOf(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > ADDRESS_MAX || !SHAPE.test(text)) return '';
  if (text.split('@').length !== 2 || /[\u0000-\u001f\u007f-\u009f]/.test(text)) return '';
  return text;
}

/**
 * The branding's newsletter slice, checked. `enabled` is true only for a
 * literal true; `siteKey` is the Turnstile key when the form is to show the
 * check (the organization asks for it and the brand has keys), else ''.
 */
export function readNewsletter(branding) {
  const slice = branding && typeof branding === 'object' ? branding.newsletter : null;
  if (!slice || typeof slice !== 'object' || slice.enabled !== true) {
    return { enabled: false, consentText: '', siteKey: '' };
  }
  const brandKeys = branding.turnstile;
  const keyed = brandKeys && brandKeys.enabled === true && typeof brandKeys.site_key === 'string' && brandKeys.site_key;
  return {
    enabled: true,
    consentText: cleanLine(slice.consent_text) || DEFAULT_CONSENT,
    siteKey: slice.turnstile !== false && keyed ? brandKeys.site_key : '',
  };
}

/**
 * What a failed call means for the visitor, from the error's status and detail:
 * `invalid` and `undeliverable` belong to the field, `turnstile` and `busy`
 * ask for another try, `closed` is a form the organization turned off, `offline`
 * is no answer at all and `failed` is anything else.
 */
export function failureKind(err) {
  const status = Number(err?.status);
  if (status === 422) return /cannot receive/i.test(String(err?.detail ?? '')) ? 'undeliverable' : 'invalid';
  if (status === 403) return 'turnstile';
  if (status === 429) return 'busy';
  if (status === 404) return 'closed';
  if (!Number.isFinite(status) || status === 0) return 'offline';
  return 'failed';
}

/**
 * Signs `email` up. Resolves `{ ok: true }`, or `{ ok: false, kind }` with one
 * of `failureKind`'s words, or `invalid` for an address that is not worth a
 * request. `website` is the honeypot's value: a person never fills it.
 */
export async function subscribe(api, { email, consentText, token, website = '', source = SOURCE }) {
  const address = addressOf(email);
  if (!address) return { ok: false, kind: 'invalid' };
  const body = { email: address, source, website: typeof website === 'string' ? website : '' };
  const words = cleanLine(consentText);
  if (words) body.consent_text = words;
  if (token) body.turnstile_token = token;
  try {
    await api.post('storefront/newsletter', body);
  } catch (err) {
    return { ok: false, kind: failureKind(err) };
  }
  return { ok: true };
}

/** The token in an unsubscribe link's address, or '' when it holds none. */
export function unsubscribeToken(search) {
  try {
    const value = new URLSearchParams(typeof search === 'string' ? search : '').get('t');
    return typeof value === 'string' ? value.trim().slice(0, 2048) : '';
  } catch {
    return '';
  }
}

export function unsubscribePath(token) {
  return `storefront/unsubscribe?t=${encodeURIComponent(token)}`;
}

/**
 * Reads what an unsubscribe link says: `{ state: 'ready' | 'done', email, brand }`
 * (`done` when the address is already off the list), `{ state: 'invalid' }` for
 * a link the API refuses or one with no token, and `{ state: 'failed', busy }`
 * when the API cannot be asked. It changes nothing: a link scanner may open the
 * page, and only the button sends the POST.
 */
export async function readUnsubscribe(api, token) {
  if (!token) return { state: 'invalid' };
  let out;
  try {
    out = await api.get(unsubscribePath(token), { public: true });
  } catch (err) {
    if (Number(err?.status) === 404) return { state: 'invalid' };
    return { state: 'failed', busy: Number(err?.status) === 429 };
  }
  return {
    state: out && out.unsubscribed === true ? 'done' : 'ready',
    email: cleanLine(out?.email_hint, 320),
    brand: cleanLine(out?.brand_name, 120),
  };
}

/** Puts the address on the suppression list. Resolves `ready`'s successor: `done`, `invalid` or `failed`. */
export async function applyUnsubscribe(api, token) {
  if (!token) return { state: 'invalid' };
  try {
    await api.post(unsubscribePath(token), {});
  } catch (err) {
    if (Number(err?.status) === 404) return { state: 'invalid' };
    return { state: 'failed', busy: Number(err?.status) === 429 };
  }
  return { state: 'done' };
}

/**
 * The customer's own answer from `GET auth/me`: whether they agreed, and when
 * (`at` is a Date, or null when they were never asked). The API's times are UTC
 * with no zone.
 */
export function consentOf(me) {
  const at = typeof me?.marketing_consent_at === 'string' && me.marketing_consent_at ? me.marketing_consent_at : '';
  const when = at ? new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(at) ? at : `${at}Z`) : null;
  return {
    on: me?.marketing_consent === true,
    at: when && Number.isFinite(when.getTime()) ? when : null,
  };
}

/** A date for a sentence, in the page's language. */
export function sinceDate(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return '';
  try {
    const lang = globalThis.document?.documentElement?.lang || undefined;
    return date.toLocaleDateString(lang, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Saves the customer's choice. Resolves the customer the API answers with; rejects when it refuses. */
export async function saveConsent(api, value) {
  return api.patch('auth/me', { marketing_consent: Boolean(value) });
}
