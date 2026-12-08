/**
 * Periods for the staff console's reports: the presets, the compare modes and
 * the date math behind them. Pure functions, no DOM, so node can test them
 * (`tests/js/staff-period.test.mjs`) and a fixture can import them.
 *
 * A day is the string `YYYY-MM-DD`. All arithmetic runs on UTC midnights so a
 * daylight saving change never moves a day; the only local reading is "today",
 * which is the browser's calendar date. The API reads the same strings in the
 * brand's own time zone.
 *
 * A period value is what `useUrlFilters` keeps in the address:
 * `{ range, from, to, compare, cfrom, cto }`. `range` is a preset key (or
 * `custom`, which reads `from` and `to`); `compare` is a compare mode (or
 * `custom`, which reads `cfrom` and `cto`).
 */

const DAY_MS = 86400000;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The longest range the insights routes take. */
export const PERIOD_MAX_DAYS = 366;

/** The preset a page opens on, and the compare mode it opens with. */
export const DEFAULT_RANGE = 'last_30';
export const DEFAULT_COMPARE = 'previous';

/** localStorage key for the last preset a member picked. Presets only: custom dates are never kept. */
export const PERIOD_STORAGE_KEY = '_mcsh_staff_period';

/**
 * The presets in the order the picker lists them. `after` draws a hairline
 * under the item: after Last month, after All time and after Last 30 days.
 */
export const PERIOD_PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'this_week', label: 'This week' },
  { key: 'last_week', label: 'Last week' },
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month', after: true },
  { key: 'year_to_date', label: 'Year to date' },
  { key: 'all_time', label: 'All time', after: true },
  { key: 'last_7', label: 'Last 7 days' },
  { key: 'last_14', label: 'Last 14 days' },
  { key: 'last_30', label: 'Last 30 days', after: true },
  { key: 'last_90', label: 'Last 90 days' },
  { key: 'quarter_to_date', label: 'Quarter to date' },
  { key: 'last_year', label: 'Last year' },
  { key: 'last_12_months', label: 'Last 12 months' },
  { key: 'custom', label: 'Custom range' },
];

/** The compare modes, under the words the API takes. */
export const COMPARE_MODES = [
  { key: 'previous', label: 'Previous period' },
  { key: 'week', label: 'Same days last week' },
  { key: 'month', label: 'Same days last month' },
  { key: 'year', label: 'Same days last year' },
  { key: 'custom', label: 'Custom dates' },
  { key: 'none', label: 'No comparison' },
];

const PRESET_KEYS = new Set(PERIOD_PRESETS.map((p) => p.key));
const COMPARE_KEYS = new Set(COMPARE_MODES.map((m) => m.key));

export const presetLabel = (key) => PERIOD_PRESETS.find((p) => p.key === key)?.label || '';
export const compareLabel = (key) => COMPARE_MODES.find((m) => m.key === key)?.label || '';

// --- days -------------------------------------------------------------------

/** `YYYY-MM-DD` of a Date's UTC day. */
export function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

/** The Date at UTC midnight of a day string, or null when it is not a real day (`2026-02-30`). */
export function parseDay(text) {
  const m = DAY.exec(String(text ?? ''));
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(date.getTime()) || isoDay(date) !== text ? null : date;
}

/** The browser's calendar date as a day string. */
export function localDay(now = new Date()) {
  const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  return isoDay(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
}

const addDays = (date, n) => new Date(date.getTime() + n * DAY_MS);
const lastOfMonth = (year, month) => new Date(Date.UTC(year, month + 1, 0));

/** The same day of the month `n` months away, held to the end of a shorter month (31 Mar less a month is 28 Feb). */
function addMonths(date, n) {
  const total = date.getUTCFullYear() * 12 + date.getUTCMonth() + n;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastOfMonth(year, month).getUTCDate())));
}

/** Days from `a` to `b`, counting both ends. */
export function daysBetween(from, to) {
  const a = parseDay(from);
  const b = parseDay(to);
  return a && b ? Math.round((b.getTime() - a.getTime()) / DAY_MS) + 1 : null;
}

/** How the insights API buckets a range: hour up to 2 days, day up to 92, week up to 220, else month. */
export function bucketFor(days) {
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 2) return 'hour';
  if (n <= 92) return 'day';
  if (n <= 220) return 'week';
  return 'month';
}

const startOfWeek = (date) => addDays(date, -((date.getUTCDay() + 6) % 7));

// --- ranges --------------------------------------------------------------------

/** What a preset covers on the day `today`: `{ from, to }` as days, `from` null for all time. */
function presetRange(key, today) {
  const t = parseDay(today);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  switch (key) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const d = isoDay(addDays(t, -1)); return { from: d, to: d }; }
    case 'this_week': return { from: isoDay(startOfWeek(t)), to: today };
    case 'last_week': { const s = addDays(startOfWeek(t), -7); return { from: isoDay(s), to: isoDay(addDays(s, 6)) }; }
    case 'this_month': return { from: isoDay(new Date(Date.UTC(y, m, 1))), to: today };
    case 'last_month': return { from: isoDay(new Date(Date.UTC(y, m - 1, 1))), to: isoDay(lastOfMonth(y, m - 1)) };
    case 'year_to_date': return { from: `${String(y).padStart(4, '0')}-01-01`, to: today };
    case 'quarter_to_date': return { from: isoDay(new Date(Date.UTC(y, Math.floor(m / 3) * 3, 1))), to: today };
    case 'last_year': return { from: `${String(y - 1).padStart(4, '0')}-01-01`, to: `${String(y - 1).padStart(4, '0')}-12-31` };
    case 'last_12_months': return { from: isoDay(addDays(addMonths(t, -12), 1)), to: today };
    case 'last_7': return { from: isoDay(addDays(t, -6)), to: today };
    case 'last_14': return { from: isoDay(addDays(t, -13)), to: today };
    case 'last_30': return { from: isoDay(addDays(t, -29)), to: today };
    case 'last_90': return { from: isoDay(addDays(t, -89)), to: today };
    case 'all_time': return { from: null, to: today };
    default: return null;
  }
}

/** Whether a range is exactly one calendar month. */
function isWholeMonth(a, b) {
  return a.getUTCDate() === 1
    && a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth()
    && b.getUTCDate() === lastOfMonth(b.getUTCFullYear(), b.getUTCMonth()).getUTCDate();
}

/**
 * The range a main range is compared with. `previous` is the same number of
 * days straight before it, except for one whole calendar month, which meets
 * the whole month before it (Last month against the month before, not the 30
 * days before it). `week`, `month` and `year` move both ends back by that
 * much, the same day of the month held to the end of a shorter one, and one
 * whole month still meets a whole month. `custom` takes the two days given.
 * `none` and anything unreadable is null.
 */
export function compareRange(from, to, mode, cfrom = '', cto = '') {
  const a = parseDay(from);
  const b = parseDay(to);
  if (!a || !b || !COMPARE_KEYS.has(mode) || mode === 'none') return null;
  if (mode === 'custom') {
    const x = parseDay(cfrom);
    const y = parseDay(cto);
    if (!x || !y) return compareRange(from, to, DEFAULT_COMPARE);
    return x <= y ? { from: cfrom, to: cto } : { from: cto, to: cfrom };
  }
  const month = isWholeMonth(a, b);
  if (mode === 'week') return { from: isoDay(addDays(a, -7)), to: isoDay(addDays(b, -7)) };
  if (mode === 'year') return { from: isoDay(addMonths(a, -12)), to: isoDay(addMonths(b, -12)) };
  if (mode === 'month' || (mode === 'previous' && month)) {
    if (month) {
      const first = addMonths(a, -1);
      return { from: isoDay(first), to: isoDay(lastOfMonth(first.getUTCFullYear(), first.getUTCMonth())) };
    }
    return { from: isoDay(addMonths(a, -1)), to: isoDay(addMonths(b, -1)) };
  }
  const days = Math.round((b.getTime() - a.getTime()) / DAY_MS) + 1;
  return { from: isoDay(addDays(a, -days)), to: isoDay(addDays(a, -1)) };
}

/**
 * A period value as the dates it means, on the day `now`:
 * `{ range, from, to, days, bucket, compareMode, compare, all }`.
 *
 * `from` is null for All time (`all` is true, `days` null, the bucket a
 * month, and there is nothing to compare with). A custom range with missing
 * or unreadable days reads as the default range; one running backwards is
 * turned round; a day after today is held to today.
 */
export function resolvePeriod(value, now = new Date()) {
  const today = localDay(now);
  const v = value || {};
  let range = PRESET_KEYS.has(v.range) ? v.range : DEFAULT_RANGE;
  let span = null;
  if (range === 'custom') {
    const a = parseDay(v.from);
    const b = parseDay(v.to);
    if (a && b) {
      let from = isoDay(a <= b ? a : b);
      let to = isoDay(a <= b ? b : a);
      if (to > today) to = today;
      if (from > to) from = to;
      span = { from, to };
    } else range = DEFAULT_RANGE;
  }
  if (!span) span = presetRange(range, today);
  const all = span.from == null;
  const days = all ? null : daysBetween(span.from, span.to);
  let compareMode = COMPARE_KEYS.has(v.compare) ? v.compare : 'none';
  if (all) compareMode = 'none';
  const compare = all ? null : compareRange(span.from, span.to, compareMode, v.cfrom, v.cto);
  if (compareMode === 'custom' && !(parseDay(v.cfrom) && parseDay(v.cto))) compareMode = compare ? DEFAULT_COMPARE : 'none';
  return {
    range, from: span.from, to: span.to, days, bucket: all ? 'month' : bucketFor(days), compareMode, compare, all,
  };
}

/**
 * The insights routes' query for a period value: `from`, `to`, `compare` and,
 * for custom dates, `compare_from` and `compare_to`. All time sends no days
 * (the route's own default window applies), so a page that offers it reads
 * `resolvePeriod(value).all` and decides what to ask.
 */
export function periodQuery(value, now = new Date()) {
  const r = resolvePeriod(value, now);
  const query = {};
  if (r.from) query.from = r.from;
  if (r.from && r.to) query.to = r.to;
  query.compare = r.compareMode;
  if (r.compareMode === 'custom' && r.compare) {
    query.compare_from = r.compare.from;
    query.compare_to = r.compare.to;
  }
  return query;
}

/** The query as a string, `?` excluded, in a fixed order. */
export function periodQueryString(value, now = new Date()) {
  return Object.entries(periodQuery(value, now)).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

// --- words for a range -------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "11 Oct 2026". */
export function dayText(day, { year = true } = {}) {
  const d = parseDay(day);
  if (!d) return '—';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year ? ` ${d.getUTCFullYear()}` : ''}`;
}

/** "11 Oct 2026", "1–11 Oct 2026", "1 Oct–11 Nov 2026", "1 Oct 2025–11 Nov 2026"; `—` when either end is missing. */
export function rangeText(from, to) {
  const a = parseDay(from);
  const b = parseDay(to);
  if (!a || !b) return '—';
  if (from === to) return dayText(from);
  const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
  if (sameYear && a.getUTCMonth() === b.getUTCMonth()) return `${a.getUTCDate()}–${dayText(to)}`;
  if (sameYear) return `${dayText(from, { year: false })}–${dayText(to)}`;
  return `${dayText(from)}–${dayText(to)}`;
}

// --- what is kept and what a page starts from -------------------------------------------

export const PERIOD_KEYS = ['range', 'from', 'to', 'compare', 'cfrom', 'cto'];

function storage() {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** Keep a preset for the next page. Custom dates and unknown words are not kept. */
export function rememberPeriod(range) {
  if (!PRESET_KEYS.has(range) || range === 'custom') return;
  try { storage()?.setItem(PERIOD_STORAGE_KEY, range); } catch { /* private mode */ }
}

/** The preset last kept, or null. */
export function readRememberedPeriod() {
  try {
    const raw = storage()?.getItem(PERIOD_STORAGE_KEY);
    return PRESET_KEYS.has(raw) && raw !== 'custom' ? raw : null;
  } catch { return null; }
}

/**
 * The defaults to give `useUrlFilters` beside a page's own filters:
 * `useUrlFilters({ q: '', ...periodDefaults() })`. The range is the remembered
 * preset when there is one. A period in the address overrides it, and a
 * default left out of the address is still what the page uses.
 */
export function periodDefaults({ range = DEFAULT_RANGE, compare = DEFAULT_COMPARE } = {}) {
  return { range: readRememberedPeriod() || range, from: '', to: '', compare, cfrom: '', cto: '' };
}
