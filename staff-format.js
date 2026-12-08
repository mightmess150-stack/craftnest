/**
 * Formatters for the staff console.
 *
 * Every one of them answers hostile input the same way: `null`, `undefined`,
 * `''` and anything that does not parse come back as `—` (`duration` alone
 * returns `''` for an absent value, because `duration(x) || ago(y)` is the
 * console's idiom for "waiting, or else age"). Numbers may arrive as numeric
 * strings; dates may arrive as ISO strings, `Date`s, epoch seconds or epoch
 * milliseconds. Re-exported by `components/staff-ui.js`, so a page imports
 * from one place.
 */

const DASH = '—';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ZONELESS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * A `Date`, or null. Epoch seconds (10 digits) and milliseconds both read. A
 * date and time with no zone is UTC; a date alone and a value with a zone read
 * as written.
 */
export function toDate(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number' || (typeof value === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(value))) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    // Anything under 10^11 is seconds: 10^11 ms is March 1973, 10^11 s is the year 5138.
    const d = new Date(Math.abs(n) < 1e11 ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const text = typeof value === 'string' ? value.trim() : value;
  // The API writes UTC with no zone, and `new Date` would read that as local time.
  const d = new Date(typeof text === 'string' && ZONELESS.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toNumber(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function money(amount, currency = 'USD') {
  const n = toNumber(amount);
  if (n == null) return DASH;
  const code = String(currency || 'USD').toUpperCase();
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(n);
  } catch {
    return `${code} ${n.toFixed(2)}`;
  }
}

/** 12,340: grouped, with no decimals unless the value has them. */
export function num(value, { decimals } = {}) {
  const n = toNumber(value);
  if (n == null) return DASH;
  const opts = decimals != null
    ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals }
    : { maximumFractionDigits: 2 };
  return new Intl.NumberFormat('en-US', opts).format(n);
}

/** 1.2K, 3.4M, 12B: for a tile whose exact figure is a tooltip. */
export function compact(value) {
  const n = toNumber(value);
  if (n == null) return DASH;
  const abs = Math.abs(n);
  if (abs < 1000) return num(n);
  const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [size, suffix] of units) {
    if (abs >= size) {
      const v = n / size;
      return `${Number.isInteger(v) || Math.abs(v) >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')}${suffix}`;
    }
  }
  return num(n);
}

/** A calendar day with no time, such as a due date: it names a day, not a moment. */
const isDay = (value) => typeof value === 'string' && DAY.test(value.trim());

/** The viewer's own time zone; a bare day has no time to shift, so it reads as the day it names. */
export function when(value) {
  const d = toDate(value);
  if (!d) return DASH;
  if (isDay(value)) return dateOnly(value);
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace('Sept', 'Sep');
}

/**
 * The day in UTC. Days the API holds (a due date, a coupon's start) are UTC
 * midnights, and the date fields that edit them cut the UTC day, so the viewer's
 * own zone would show the day before west of UTC and disagree with the editor.
 */
export function dateOnly(value) {
  const d = toDate(value);
  if (!d) return DASH;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace('Sept', 'Sep');
}

/** "3h ago", "2d ago", "in 3m": for list columns where the exact time is a tooltip. */
export function ago(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) return DASH;
  const diff = Math.round((now - d.getTime()) / 1000);
  const future = diff < -30;
  const s = Math.abs(diff);
  if (s < 60 && !future) return 'just now';
  const say = (text) => (future ? `in ${text}` : `${text} ago`);
  if (s < 60) return say(`${s}s`);
  const m = Math.round(s / 60);
  if (m < 60) return say(`${m}m`);
  const hrs = Math.round(m / 60);
  if (hrs < 48) return say(`${hrs}h`);
  const days = Math.round(hrs / 24);
  if (days < 60) return say(`${days}d`);
  return dateOnly(isDay(value) ? value : d);
}

/**
 * Seconds → "45m", "3h", "2d". Absent input is `''` so `duration(x) || ago(y)`
 * falls through; a value that cannot be read is `—`.
 */
export function duration(seconds) {
  if (seconds == null || seconds === '') return '';
  const s = toNumber(seconds);
  if (s == null || s < 0) return DASH;
  if (s < 90) return `${Math.max(1, Math.round(s / 60))}m`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const hrs = Math.round(m / 60);
  if (hrs < 48) return `${hrs}h`;
  return `${Math.round(hrs / 24)}d`;
}

/** Bytes → "1.5 GB"; the console's disk and memory figures. */
export function bytes(value) {
  const n = toNumber(value);
  if (n == null) return DASH;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Math.abs(n);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const text = i === 0 ? String(Math.round(v)) : v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, '');
  return `${n < 0 ? '-' : ''}${text} ${units[i]}`;
}

/** Acronyms that read better upper than in Sentence case. */
const KEEP_UPPER = new Set(['ok', 'id', 'ip', 'ips', 'dns', 'ssl', 'tls', 'api', 'cpu', 'ram', 'io', 'os', 'ssh', 'sftp', 'http', 'https', 'mfa', 'sla', 'vps', 'url', 'uuid', 'ipv4', 'ipv6', 'tcp', 'udp', 'jvm', 'ftp', 'smtp', 'vat', 'usd', 'eur', 'gbp']);
/** API vocabulary spelled the British way; the console speaks US English. */
const RESPELL = {
  cancelled: 'canceled', cancelling: 'canceling', labelled: 'labeled', authorised: 'authorized',
  authorisation: 'authorization', initialising: 'initializing', synchronising: 'synchronizing',
  readonly: 'read-only', favourite: 'favorite', colour: 'color', organisation: 'organization',
};
/** Two words the API joins with an underscore that the console hyphenates. */
const PHRASES = [[/\bread only\b/g, 'read-only'], [/\btwo factor\b/g, 'two-factor'], [/\be mail\b/g, 'email']];

/** `install_failed` → "Install failed": Sentence case, underscores and dashes as spaces. */
/**
 * A humanized word inside a running sentence: only a non-acronym first letter
 * is lowered, so "Open customer #21" but "Open API key #3" and "Read-only".
 */
export function inSentence(text) {
  return String(text ?? '').replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
}

export function humanize(value) {
  if (value == null || value === '' || typeof value === 'object' || typeof value === 'function') return '';
  const s = String(value).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  let phrased = s
    .split(' ')
    .map((word) => RESPELL[word.toLowerCase()] || word.toLowerCase())
    .join(' ');
  for (const [re, to] of PHRASES) phrased = phrased.replace(re, to);
  return phrased
    .split(' ')
    .map((word, i) => {
      if (KEEP_UPPER.has(word)) return word.toUpperCase();
      if (i === 0) return word.charAt(0).toUpperCase() + word.slice(1);
      return word;
    })
    .join(' ');
}

export function initials(text) {
  const clean = String(text || '').trim();
  if (!clean) return '?';
  const parts = clean.replace(/@.*$/, '').split(/[\s._-]+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join('') || clean[0].toUpperCase();
}

/** The API's `display_name` (name, else email, else #id, composed once on the server); the same rule here for a payload without one. */
export function customerName(customer) {
  if (!customer || typeof customer !== 'object') return DASH;
  if (typeof customer.display_name === 'string' && customer.display_name.trim()) return customer.display_name;
  if (customer.name && customer.name !== customer.email) return customer.name;
  return customer.email || (customer.id != null && customer.id !== '' ? `#${customer.id}` : DASH);
}

/** The em dash every empty value in the console is written as. */
export const EMPTY = DASH;
