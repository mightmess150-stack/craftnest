/**
 * The customer's referral panel: the one read of `GET portal/referrals`, the
 * answer checked, and the share helpers (docs/architecture/MARKETING.md,
 * "Referrals and partners").
 *
 * Every storefront has its own copy and tests/test_marketing_storefront_ui.py
 * holds them equal. The file imports nothing: the component passes in the
 * storefront's own `api`, so a test can run it against a fake one.
 *
 * The API answers `{enabled, code, link, reward_amount, referee_reward_amount,
 * threshold_amount, currency, hold_days, stats: {pending, qualified, credited,
 * earned}, referrals[]}`. Amounts are wallet money as decimal strings. A
 * storefront with the program off answers `enabled: false` and no code, and
 * a support session that has no code yet gets none made, so the panel has
 * nothing to show in either case.
 */

/** The panel shows this many referrals before "Show all". */
export const SHOWN = 5;
/** The API lists the last 50. */
export const LIST_MAX = 50;
export const LINK_MAX = 2048;
/** The words the API's statuses stand for. `pending` is never written, and is read as waiting. */
export const STATUS = Object.freeze({ pending: 'waiting', qualified: 'waiting', credited: 'credited', void: 'void' });

const AMOUNT_RE = /^\d{1,9}(?:\.\d{1,4})?$/;

function amountOf(value) {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
  return AMOUNT_RE.test(text) ? text : '0.00';
}

function countOf(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n < 1e9 ? n : 0;
}

function currencyOf(value) {
  return typeof value === 'string' && /^[A-Za-z]{3}$/.test(value) ? value.toUpperCase() : 'USD';
}

function linkOf(value) {
  if (typeof value !== 'string' || !value || value.length > LINK_MAX) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

function timeOf(value) {
  if (typeof value !== 'string' || !value) return null;
  const at = new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`);
  return Number.isFinite(at.getTime()) ? at : null;
}

/** First name or "Someone" as the API sends it, on one line, at most 30 characters. */
function nameOf(value) {
  // eslint-disable-next-line no-control-regex
  const line = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return Array.from(line).slice(0, 30).join('') || 'Someone';
}

/**
 * The program, checked: `null` when the panel has nothing to show (the
 * program is off, there is no link, or the answer is not an object). Money
 * stays text, so no figure is added up in the browser.
 */
export function programOf(raw) {
  if (!raw || typeof raw !== 'object' || raw.enabled !== true) return null;
  const link = linkOf(raw.link);
  if (!link) return null;
  const stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  const rows = Array.isArray(raw.referrals) ? raw.referrals.slice(0, LIST_MAX) : [];
  return {
    link,
    currency: currencyOf(raw.currency),
    reward: amountOf(raw.reward_amount),
    welcome: amountOf(raw.referee_reward_amount),
    threshold: amountOf(raw.threshold_amount),
    holdDays: countOf(raw.hold_days),
    waiting: countOf(stats.pending) + countOf(stats.qualified),
    credited: countOf(stats.credited),
    earned: amountOf(stats.earned),
    referrals: rows
      .filter((row) => row && typeof row === 'object')
      .map((row, index) => ({
        id: Number.isInteger(row.id) ? row.id : index,
        name: nameOf(row.referee),
        status: Object.prototype.hasOwnProperty.call(STATUS, row.status) ? STATUS[row.status] : 'waiting',
        amount: amountOf(row.reward_amount),
        currency: currencyOf(row.currency),
        paysAt: timeOf(row.hold_until),
        paidAt: timeOf(row.credited_at),
      })),
  };
}

/**
 * Reads the panel. `{ program }` is the checked program, or null when there is
 * nothing to show; a read that fails for any reason shows nothing too, since
 * the panel is an extra and the page does not wait for it.
 */
export async function readReferrals(api) {
  try {
    return { program: programOf(await api.get('portal/referrals')) };
  } catch {
    return { program: null };
  }
}

/** An amount of wallet money for a sentence: `$5.00`, in the page's language. */
export function walletMoney(amount, currency, lang = globalThis.document?.documentElement?.lang || undefined) {
  const number = Number(amount);
  if (!Number.isFinite(number)) return `${currency} ${amount}`;
  const places = /\.\d{3,4}$/.test(String(amount)) ? 4 : 2;
  try {
    return new Intl.NumberFormat(lang, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: places }).format(number);
  } catch {
    return `${currency} ${number.toFixed(2)}`;
  }
}

/** A date for a line of the list, in the page's language. */
export function shortDate(date, lang = globalThis.document?.documentElement?.lang || undefined) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return '';
  try {
    return date.toLocaleDateString(lang, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Puts `text` on the clipboard. Resolves true once it is there. */
export async function copyText(text, { clipboard = globalThis.navigator?.clipboard, doc = globalThis.document } = {}) {
  try {
    if (clipboard && typeof clipboard.writeText === 'function') {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    /* a blocked clipboard falls through to the older way */
  }
  try {
    const field = doc.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.className = 'ct-ref__scratch';
    doc.body.appendChild(field);
    field.select();
    const done = doc.execCommand('copy');
    field.remove();
    return Boolean(done);
  } catch {
    return false;
  }
}
