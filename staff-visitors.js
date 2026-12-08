/**
 * What the Visitors section of Analytics decides without drawing: the six
 * figures it charts, the query it asks `staff/insights/visitors` with, the
 * answer read into a model the section can draw without checking, the
 * answer of `staff/insights/visitors/realtime`, and the words.
 *
 * Pure functions with no DOM and no class names, so node can test them and
 * every staff console can carry this file as a byte-identical copy. Every
 * reader answers a missing list with an empty list and a missing figure with
 * `null`, which the formatters write as the console's absent value, because
 * the API may be older than the page or hand back less than the contract says.
 *
 * The API answers from daily rollups it refreshes every 10 minutes, so the
 * ranked lists count sessions (an older server counted users in them, and the
 * reader falls back to that), a day keeps only its top values, and a period
 * of more than one day estimates its users.
 */
import { ago, compact, humanize, num, toDate } from './staff-format.js';
import { rangeText } from './staff-period.js';

/** How many rows each ranked list of the visitors report asks for. */
export const VISITORS_LIMIT = 10;

/** How often the last 30 minutes are asked again, in ms. */
export const REALTIME_POLL_MS = 30000;

/** Where the whole live view is, for the link under the last 30 minutes. */
export const LIVE_HREF = '/staff/live';

const DASH = '\u2014';

const asNumber = (v) => (v == null || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v));
const count = (v) => {
  const n = asNumber(v);
  return n == null || n < 0 ? 0 : n;
};
const text = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const record = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const rows = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);

// --- the figures ---------------------------------------------------------------------------------------

/**
 * The six figures the section charts, in the order the tabs list them.
 * `kind` says how a value is written (count, percent or duration) and
 * `invert` that a rise is the bad direction. `help` is the one sentence that
 * defines the figure, under the chart and on its tab.
 */
export const VISITOR_METRICS = [
  {
    key: 'users', label: 'Users', kind: 'count', invert: false,
    help: 'A user is a browser counted once over the period by its visitor cookie, and over more than one day the count is an estimate within about 2%.',
  },
  { key: 'new_users', label: 'New users', kind: 'count', invert: false, help: 'A new user is a browser whose first visit falls in the period.' },
  {
    key: 'sessions', label: 'Sessions', kind: 'count', invert: false,
    help: 'A session is a visit that ends after 30 minutes without activity, with bots left out, and Visits in Acquisition count the same sessions.',
  },
  { key: 'views', label: 'Views', kind: 'count', invert: false, help: 'Views are the pages visitors viewed, counted each time a page opens.' },
  { key: 'bounce_rate', label: 'Bounce rate', kind: 'percent', invert: true, help: 'Bounce rate is the share of sessions that saw one page or none.' },
  {
    key: 'avg_visit_seconds', label: 'Visit length', kind: 'duration', invert: false,
    help: 'Visit length is the average time from the first page of a visit to the last moment the visitor was active.',
  },
];

export const METRIC_KEYS = VISITOR_METRICS.map((m) => m.key);
export const DEFAULT_METRIC = 'users';

/** The metric the address names (`?metric=`), or Users for a word the section does not know. */
export function readMetric(filters) {
  const key = text(record(filters).metric);
  return METRIC_KEYS.includes(key) ? key : DEFAULT_METRIC;
}

/** The metric's whole entry for a key; Users for an unknown one. */
export function metricOf(key) {
  return VISITOR_METRICS.find((m) => m.key === key) || VISITOR_METRICS[0];
}

/** "1h 02m", "2m 04s" or "45s": a visit's length, to the second while it is short. */
export function visitLength(seconds) {
  const n = asNumber(seconds);
  if (n == null || n < 0) return DASH;
  const s = Math.round(n);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** A value as its figure: a count with thousands separators, a percent with one decimal, a duration as a visit's length. */
export function metricValue(kind, value) {
  const n = asNumber(value);
  if (n == null) return DASH;
  if (kind === 'percent') return `${num(n, { decimals: 1 })}%`;
  if (kind === 'duration') return visitLength(n);
  return num(Math.round(n));
}

/** A value on the chart's axis and in its tooltip: a long count shortened ("12.5K"), a percent without a trailing ".0". */
export function chartValue(kind, value) {
  const n = asNumber(value);
  if (n == null) return DASH;
  if (kind === 'percent') return `${num(Math.round(n * 10) / 10)}%`;
  if (kind === 'duration') return visitLength(n);
  return Math.abs(n) >= 10000 ? compact(n) : num(n);
}

/** A part of a whole as a percent with one decimal, "12.5%"; the dash when there is no whole. */
export function shareText(part, whole) {
  const p = asNumber(part);
  const w = asNumber(whole);
  if (p == null || w == null || w <= 0) return DASH;
  return `${num((p / w) * 100, { decimals: 1 })}%`;
}

/** A part of a whole from 0 to 100, for a meter; null when there is no whole. */
export function sharePercent(part, whole) {
  const p = asNumber(part);
  const w = asNumber(whole);
  if (p == null || w == null || w <= 0) return null;
  return Math.max(0, Math.min(100, (p / w) * 100));
}

/** "3 sessions", "1 user". */
export function plural(n, word) {
  return `${num(n)} ${word}${Number(n) === 1 ? '' : 's'}`;
}

// --- the words for a row ------------------------------------------------------------------------------

let regions = null;
function regionNames() {
  if (regions === null) {
    try {
      regions = typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'region' }) : false;
    } catch {
      regions = false;
    }
  }
  return regions;
}

/** A two-letter country code as its English name: "GB" is "United Kingdom". "Unknown" for none, the code itself when it names nothing. */
export function countryName(code) {
  const raw = text(code).toUpperCase();
  if (!raw) return 'Unknown';
  const names = regionNames();
  if (!names || !/^[A-Z]{2}$/.test(raw)) return raw;
  try {
    return names.of(raw) || raw;
  } catch {
    return raw;
  }
}

const DEVICE_WORDS = { desktop: 'Desktop', mobile: 'Phone', tablet: 'Tablet', unknown: 'Unknown' };

/** A device word as a person reads it: "mobile" is "Phone". */
export function deviceLabel(device) {
  const key = text(device).toLowerCase();
  return DEVICE_WORDS[key] || humanize(key) || 'Unknown';
}

/** The tone a device's slice takes, so a device keeps its colour from one period to the next. */
export function deviceTone(device) {
  const key = text(device).toLowerCase();
  return { desktop: 'accent', mobile: 'info', tablet: 'warn' }[key] || 'muted';
}

/** A page address as its path alone (no host, no query), cut to `max` characters with an ellipsis. */
export function pagePath(path, max = 64) {
  const raw = text(path);
  if (!raw) return '';
  const bare = raw.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '').split(/[?#]/)[0] || '/';
  return bare.length > max ? `${bare.slice(0, Math.max(1, max - 1))}\u2026` : bare;
}

/** A browser or system name, "Unknown" for none. */
export function nameOrUnknown(name) {
  return text(name) || 'Unknown';
}

/** "day" for the API's bucket word, "day" for one it does not know. */
export function bucketWord(bucket) {
  const b = text(bucket);
  return ['hour', 'day', 'week', 'month'].includes(b) ? b : 'day';
}

/** "29 min ago" for the minute `i` of `n`, oldest first; "This minute" for the last. */
export function minuteLabel(i, n) {
  const back = Math.max(0, Number(n) - 1 - Number(i));
  return back === 0 ? 'This minute' : `${back} min ago`;
}

// --- the query and the answer ---------------------------------------------------------------------------

/** The query the visitors route takes: the page's period (`insightPeriod(filters).query`) and how many rows each list holds. */
export function visitorsQuery(query, { limit = VISITORS_LIMIT } = {}) {
  const q = record(query);
  const out = {};
  for (const key of ['from', 'to', 'compare', 'compare_from', 'compare_to']) {
    const v = text(q[key]);
    if (v) out[key] = v;
  }
  const n = asNumber(limit);
  out.limit = n != null && n > 0 ? Math.floor(n) : VISITORS_LIMIT;
  return out;
}

const totalsOf = (t) => {
  const v = record(t);
  const users = asNumber(v.users);
  const newUsers = asNumber(v.new_users);
  const returning = asNumber(v.returning_users) ?? (users != null && newUsers != null ? Math.max(0, users - newUsers) : null);
  return {
    users, new_users: newUsers, returning_users: returning, sessions: asNumber(v.sessions), views: asNumber(v.views),
    views_per_session: asNumber(v.views_per_session), bounce_rate: asNumber(v.bounce_rate), avg_visit_seconds: asNumber(v.avg_visit_seconds),
  };
};

const pointOf = (p) => {
  const v = record(p);
  const key = text(v.key);
  return {
    key, label: text(v.label) || key, users: asNumber(v.users), new_users: asNumber(v.new_users), sessions: asNumber(v.sessions), views: asNumber(v.views),
    bounce_rate: asNumber(v.bounce_rate), avg_visit_seconds: asNumber(v.avg_visit_seconds),
  };
};

const spanOf = (v) => {
  const s = record(v);
  const from = text(s.from);
  const to = text(s.to);
  return from && to ? { from, to } : null;
};

/** Seven rows (Monday first) of 24 counts, whatever the answer held. */
function hoursOf(grid) {
  const src = Array.isArray(grid) ? grid : [];
  return Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (__, hr) => count(Array.isArray(src[d]) ? src[d][hr] : null)));
}

/** A row's sessions; an older server counted users in its lists, so those stand in when sessions are missing. */
const sessionsOf = (r) => asNumber(r.sessions) ?? asNumber(r.users);

/** Most first by `key`, a row without a figure last; rows that tie keep the order the API gave. */
const ranked = (list, key) => list
  .map((r, i) => ({ r, i }))
  .sort((a, b) => (b.r[key] ?? -1) - (a.r[key] ?? -1) || a.i - b.i)
  .map((x) => x.r);

/**
 * The visitors answer as the section draws it, every list an array, every
 * figure a number or null and `hours` always 7 by 24. `null` for no answer;
 * `unavailable` is true for the 404 an older server gives (`{ unavailable: true }`).
 * The pages rank by views and the other lists by sessions. `preparing` says
 * some days of the period are not rolled up yet, `updatedAt` is when the
 * figures were last computed (an ISO string, or null) and `usersEstimated`
 * that the users merge several days into an estimate.
 */
export function readVisitors(answer) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return null;
  const period = record(answer.period);
  const totals = totalsOf(answer.totals);
  return {
    unavailable: answer.unavailable === true,
    from: text(answer.from) || text(period.from),
    to: text(answer.to) || text(period.to),
    zone: text(answer.zone),
    bucket: bucketWord(answer.bucket || period.bucket),
    compare: spanOf(answer.compare),
    sessionsComplete: answer.sessions_complete !== false,
    pagesComplete: answer.pages_complete !== false,
    preparing: answer.preparing === true,
    updatedAt: toDate(answer.updated_at) ? text(answer.updated_at) : null,
    usersEstimated: answer.users_estimated === true,
    totals,
    previous: answer.previous && typeof answer.previous === 'object' && !Array.isArray(answer.previous) ? totalsOf(answer.previous) : null,
    series: rows(answer.series).map((p) => ({ ...pointOf(p), previous: p.previous && typeof p.previous === 'object' ? pointOf(p.previous) : null })),
    pages: ranked(rows(answer.pages).map((r) => ({ path: text(r.path), views: asNumber(r.views), sessions: sessionsOf(r) })), 'views'),
    countries: ranked(rows(answer.countries).map((r) => ({ code: text(r.code).toUpperCase() || null, sessions: sessionsOf(r) })), 'sessions'),
    devices: ranked(rows(answer.devices).map((r) => ({ device: text(r.device).toLowerCase() || 'unknown', sessions: sessionsOf(r) })), 'sessions'),
    browsers: ranked(rows(answer.browsers).map((r) => ({ name: text(r.name) || null, sessions: sessionsOf(r) })), 'sessions'),
    systems: ranked(rows(answer.systems).map((r) => ({ name: text(r.name) || null, sessions: sessionsOf(r) })), 'sessions'),
    referrers: ranked(rows(answer.referrers).map((r) => ({ domain: text(r.domain), sessions: sessionsOf(r) })).filter((r) => r.domain), 'sessions'),
    hours: hoursOf(answer.hours),
  };
}

/** Whether the period has no visit at all, so the section can say it is empty rather than broken. */
export function isQuiet(model) {
  if (!model) return true;
  const t = model.totals;
  return ![t.users, t.sessions, t.views].some((v) => Number(v) > 0);
}

/** Whether the period shows nothing yet because its days are still being rolled up, so an empty list says that rather than that nobody came. */
export function isPreparing(model) {
  return Boolean(model && model.preparing && !(Number(model.totals.sessions) > 0));
}

/**
 * The rows the trend chart draws for one metric: `{ x, value, previous }`
 * per point, with `labels` to write each x and `compared` when any point has
 * a figure from the comparison.
 */
export function metricRows(model, key) {
  const points = model ? model.series : [];
  const labels = new Map();
  const out = points.map((p, i) => {
    const x = p.key || String(i);
    labels.set(x, p.label || x);
    return { x, value: p[key], previous: p.previous ? p.previous[key] : null };
  });
  return { rows: out, label: (x) => labels.get(x) ?? String(x ?? ''), compared: out.some((r) => r.previous != null) };
}

/** The realtime answer: the active count, 30 counts a minute (oldest first) and the pages, countries and devices right now. */
export function readRealtime(answer) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return null;
  const minutes = Math.max(1, Math.min(120, Math.floor(asNumber(answer.minutes) ?? 30)));
  const raw = Array.isArray(answer.per_minute) ? answer.per_minute.map(count) : [];
  const perMinute = raw.length ? [...Array(Math.max(0, minutes - raw.length)).fill(0), ...raw].slice(-minutes) : [];
  return {
    unavailable: answer.unavailable === true,
    at: answer.at ?? null,
    minutes,
    active: asNumber(answer.active),
    perMinute,
    pages: rows(answer.pages).map((r) => ({ path: text(r.path), users: asNumber(r.users) })),
    countries: rows(answer.countries).map((r) => ({ code: text(r.code).toUpperCase() || null, users: asNumber(r.users) })),
    devices: rows(answer.devices).map((r) => ({ device: text(r.device).toLowerCase() || 'unknown', users: asNumber(r.users) })),
  };
}

// --- the notes under the heading ---------------------------------------------------------------------------

export const BOTS_NOTE = 'Bots are left out.';
export const SESSIONS_PARTIAL_NOTE = 'Visits are kept 180 days, so these figures leave out older ones.';
export const PAGES_PARTIAL_NOTE = 'The pages list leaves out page views older than 90 days.';
/** The quiet line under the pages list when the period reaches past what the page views keep. */
export const PAGES_KEPT_NOTE = 'Page views are kept 90 days, so this list leaves out older ones.';
export const ESTIMATE_NOTE = 'Users across more than one day are estimated, within about 2%.';
export const PREPARING_NOTE = 'Some days in this period are still being prepared, so their figures are missing for now.';
/** What an empty chart or list says while the period's days are still being prepared. */
export const PREPARING_EMPTY = 'The figures for this period are still being prepared and show here once they are ready.';
/** What a ranked list leaves out: the rollups keep a day's top values only. Its panel's help says it. */
export const DAILY_TOP_NOTE = "Each day keeps its top 100 values, so a value too small to make a day's list is left out of that day.";
/** How often the API computes the figures again, in minutes. */
export const REFRESH_MINUTES = 10;

/** "Days and hours are in Europe/London time." for the zone the API cut the days in. */
export function zoneNote(zone) {
  const z = text(zone);
  return z ? `Days and hours are in ${z} time.` : '';
}

/** "Figures update every 10 minutes and were last updated 4m ago." for when they were computed; empty without a time. */
export function freshnessNote(updatedAt, now = Date.now()) {
  const at = toDate(updatedAt);
  if (!at) return '';
  // A server clock a little ahead reads as just now, never as a time to come.
  const shown = at.getTime() > now ? new Date(now) : at;
  return `Figures update every ${REFRESH_MINUTES} minutes and were last updated ${ago(shown, now)}.`;
}

/**
 * The comparison in one line: the range the changes are measured against, or
 * that there is none when the page asked for one and the answer has none.
 */
export function compareNote(model, compareMode) {
  if (model && model.compare) return `Changes compare with ${rangeText(model.compare.from, model.compare.to)}.`;
  if (compareMode && compareMode !== 'none') return 'These figures are not set against another period.';
  return '';
}

/** Every quiet line the section shows under its heading, in order. `now` is for a test; the page leaves it out. */
export function visitorNotes(model, compareMode, now = Date.now()) {
  if (!model) return [];
  return [
    zoneNote(model.zone),
    BOTS_NOTE,
    model.preparing ? PREPARING_NOTE : '',
    model.sessionsComplete ? '' : SESSIONS_PARTIAL_NOTE,
    model.pagesComplete ? '' : PAGES_PARTIAL_NOTE,
    model.usersEstimated ? ESTIMATE_NOTE : '',
    compareNote(model, compareMode),
    freshnessNote(model.updatedAt, now),
  ].filter(Boolean);
}

/** The legend's words for the two lines: each the range it covers, or the plain names when a range is unknown. */
export function seriesLabels(model) {
  const now = model && model.from && model.to ? rangeText(model.from, model.to) : '';
  const then = model && model.compare ? rangeText(model.compare.from, model.compare.to) : '';
  return { current: now && now !== DASH ? now : 'This period', previous: then && then !== DASH ? then : 'Previous period' };
}
