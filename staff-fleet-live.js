/**
 * The fleet's readings as pure functions: what a row's `power` block says
 * and how old it is, what its `usage` block reads as against the limits, how
 * long the process has been up, and how a live answer
 * (`GET staff/servers/live?uuids=`) folds into the rows on screen.
 *
 * Ported from the platform admin console's `lib/server-state.js`,
 * `lib/usage.js` and `lib/container-live.js`, so the brand's Servers list and
 * the platform's Container Apps list derive the same words from the same
 * fields. Nothing here touches the DOM: `components/staff-fleet-cells.js`
 * renders what these return, and a test can import this module in Node.
 *
 * A row is read defensively. `power` and `usage` may be absent (an API from
 * before the blocks existed) or null (the sweep has not read the server):
 * absent `power` falls back to the row's `power_state` / `power_state_at`,
 * which are the same fact in the older shape; null shows "no reading yet".
 */

import { toDate } from './staff-format.js';
import { outageActive } from './staff-node-outage.js';

const BLOCKING = ['installing', 'install_failed', 'transferring', 'suspended'];

/** A recorded power state older than this is doubted, whoever recorded it. */
export const POWER_STALE_SECONDS = 90;

/** How often the rows on screen ask their nodes what they are doing right now. */
export const LIVE_POLL_MS = 8000;

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** A finite number, or null: numbers may arrive as numeric strings. */
export function toNumber(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

// --- power ----------------------------------------------------------------------

export function normalizePower(state) {
  const raw = String(state || '').trim().toLowerCase();
  if (raw === 'running' || raw === 'online') return 'running';
  if (['offline', 'stopped', 'exited', 'dead'].includes(raw)) return 'offline';
  if (raw === 'starting' || raw === 'restarting') return 'starting';
  if (raw === 'stopping') return 'stopping';
  return 'unknown';
}

/** Whether the lifecycle column forbids running, so power is not the question. */
export function lifecycleBlocking(status) {
  return BLOCKING.includes(String(status || '').toLowerCase());
}

/** Seconds since `value` (an ISO string, a Date, an epoch), or null. */
function secondsSince(value, now = Date.now()) {
  if (value == null || value === '') return null;
  const t = toDate(value)?.getTime();
  if (t == null) return null;
  return Math.max(0, Math.floor((now - t) / 1000));
}

/**
 * `{ state, ageSeconds, stale, source }` from a row's `power` block. A row from
 * before the block existed carries the same fact as `power_state` and
 * `power_state_at` (the sweep's word and when it was last seen), so a row with
 * no `power` key is read from those. A `power` of null stays unknown.
 */
export function recordedPower(server, now = Date.now()) {
  const none = { state: 'unknown', ageSeconds: null, stale: true, source: null };
  let block = server?.power && typeof server.power === 'object' ? server.power : null;
  if (!block && server && server.power === undefined && server.power_state) {
    block = { state: server.power_state, observed_at: server.power_state_at, source: 'sweep' };
  }
  if (!block) return none;
  const state = normalizePower(block.state);
  let ageSeconds = block.age_seconds == null ? null : Number(block.age_seconds);
  if (!Number.isFinite(ageSeconds)) ageSeconds = secondsSince(block.observed_at, now);
  return {
    state,
    ageSeconds,
    stale: block.stale === true || state === 'unknown' || ageSeconds == null || ageSeconds > POWER_STALE_SECONDS,
    source: block.source || null,
  };
}

/**
 * What to show for a server: the lifecycle if it forbids running, else a live
 * reading this page holds, else the recorded power block with its age.
 */
export function deriveServerState({ server, live = '', localIntent = '' } = {}) {
  const lifecycle = String(server?.status || '').toLowerCase();
  if (lifecycleBlocking(lifecycle)) {
    return { kind: 'lifecycle', state: lifecycle, ageSeconds: 0, stale: false, source: 'lifecycle' };
  }
  const liveState = normalizePower(live);
  if (liveState !== 'unknown') return { kind: 'live', state: liveState, ageSeconds: 0, stale: false, source: 'live' };
  const intent = normalizePower(localIntent);
  if (intent === 'starting' || intent === 'stopping') {
    return { kind: 'intent', state: intent, ageSeconds: 0, stale: false, source: 'panel' };
  }
  const recorded = recordedPower(server);
  if (recorded.state !== 'unknown') return { kind: 'recorded', ...recorded };
  return { kind: 'unknown', state: 'unknown', ageSeconds: null, stale: true, source: null };
}

/** "21s", "3m", "2h": the age of a reading, in one unit. */
export function ageLabel(seconds) {
  if (seconds == null) return 'never';
  const s = Math.max(0, Math.floor(Number(seconds)));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

/** The pill's word: `unknown` reads "Checking", `offline` reads "Stopped"; a stale reading keeps its word. */
export function pillStatus(derived) {
  if (!derived || derived.state === 'unknown') return 'checking';
  return derived.state === 'offline' ? 'stopped' : derived.state;
}

/** Who last reported the power state: the word on the line, and the sentence behind it. */
const SOURCES = {
  resources: ['node', 'the node, asked for the server\u2019s resources'],
  sweep: ['sweep', 'the fleet sweep, which asks every node twice a minute'],
  reconcile: ['reconcile', 'a reconcile of the node'],
  websocket: ['live', 'the console stream'],
  live: ['live', 'a live poll of the node'],
  panel: ['requested', 'a power action just requested; the daemon has not answered yet'],
  lifecycle: ['', ''],
  console: ['console', 'the console'],
  wings: ['node', 'the node'],
  daemon: ['node', 'the node'],
};

function sourceOf(source) {
  if (!source) return ['', ''];
  if (source in SOURCES) return SOURCES[source];
  const word = String(source).replace(/[_-]+/g, ' ');
  return [word, word];
}

/** "seen 21s ago · sweep": the reading's age and who took it, in a few words. */
export function readingLine(derived) {
  if (!derived || derived.state === 'unknown') return 'no reading yet';
  const [word] = sourceOf(derived.source);
  const age = derived.ageSeconds;
  const at = age == null ? 'unknown age' : `${derived.stale ? 'as of' : 'seen'} ${ageLabel(age)} ago`;
  return word ? `${at} · ${word}` : at;
}

/** The sentence the tooltip says: "Recorded 21s ago by the fleet sweep, which asks every node twice a minute." */
export function readingSentence(derived) {
  if (!derived || derived.state === 'unknown') return 'Nothing has read this server\u2019s power state yet.';
  const [, who] = sourceOf(derived.source);
  const age = derived.ageSeconds;
  const at = age == null ? 'at an unknown time' : `${ageLabel(age)} ago`;
  const stale = derived.stale ? ' The reading is old enough to doubt.' : '';
  return `Recorded ${at}${who ? ` by ${who}` : ''}.${stale}`;
}

// --- players -----------------------------------------------------------------------

/** The count as a whole number, or null when the fleet cannot say. */
export function playersValue(server) {
  const n = toNumber(server?.players_online);
  if (n == null || n < 0 || !Number.isInteger(n)) return null;
  return n;
}

// --- uptime --------------------------------------------------------------------------

/**
 * How long the process has been up, in seconds, or null: the row's
 * `uptime_seconds` (the daemon's figure carried forward to now by the API),
 * else the `usage` block's, and only while the derived state says running.
 * A server on a node that is down has none: the figure is the last reading
 * carried forward, and nobody knows whether the process is still up.
 */
export function uptimeSeconds(server) {
  if (outageActive(server)) return null;
  if (deriveServerState({ server }).state !== 'running') return null;
  const n = toNumber(server?.uptime_seconds ?? server?.usage?.uptime_seconds);
  return n == null || n < 0 ? null : Math.floor(n);
}

/**
 * When the process started, as a Date. It is `started_at` if the row carries
 * one. Otherwise it is worked back from the reading: `sampled_at` less the
 * uptime the daemon reported then (`uptime_seconds` is that figure plus the
 * reading's age). Failing that it is now less the uptime, since the API
 * carries the figure forward to the moment it answered. Null only while
 * there is no uptime.
 */
export function uptimeSince(server, now = Date.now()) {
  const up = uptimeSeconds(server);
  if (up == null) return null;
  const given = server?.started_at ?? server?.uptime_since ?? null;
  if (given) {
    const d = toDate(given);
    if (d) return d;
  }
  const usage = server?.usage;
  const sampled = toDate(usage?.sampled_at);
  const read = toNumber(usage?.uptime_seconds);
  const age = toNumber(usage?.age_seconds) ?? 0;
  if (sampled && read != null) return new Date(sampled.getTime() - (read - age) * 1000);
  return new Date(now - up * 1000);
}

// --- usage ---------------------------------------------------------------------------

function trim(n, decimals) {
  const s = n.toFixed(decimals);
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

/** "3.1 / 8 GB", "120 / 512 MB": both figures in the unit the limit is best read in. */
export function fmtPair(used, limit) {
  const u = toNumber(used);
  const l = toNumber(limit);
  if (u == null && l == null) return '\u2014';
  const base = l != null && l > 0 ? l : (u || 0);
  const unit = base >= GIB ? 'GB' : 'MB';
  const div = unit === 'GB' ? GIB : MIB;
  const one = (v) => (v == null ? '\u2014' : trim(v / div, v / div < 10 ? 1 : 0));
  if (l == null || l <= 0) return `${one(u)} ${unit}`;
  return `${one(u)} / ${one(l)} ${unit}`;
}

/** "170 / 400%": percent of one core in use, against the limit in the same unit. */
export function fmtCpuPair(used, limit) {
  const u = toNumber(used);
  const l = toNumber(limit);
  if (u == null && l == null) return '\u2014';
  const one = (v) => (v == null ? '\u2014' : trim(v, v < 10 ? 1 : 0));
  if (l == null || l <= 0) return `${one(u)}%`;
  return `${one(u)} / ${one(l)}%`;
}

/** Share of the limit, 0–100, or null when either side is missing. */
export function share(used, limit) {
  const u = toNumber(used);
  const l = toNumber(limit);
  if (u == null || l == null || l <= 0) return null;
  return Math.min(100, Math.max(0, (u / l) * 100));
}

/** A meter's tone: amber from 80% of the limit, red from 95%; muted while unread. */
export function usageTone(pct) {
  if (pct == null) return 'muted';
  if (pct >= 95) return 'danger';
  if (pct >= 80) return 'warn';
  return 'accent';
}

/** "live from the node · 3s ago", "from the sweep · 25s ago": who measured, and when. */
export function usageProvenance(usage) {
  if (!usage) return 'no reading yet';
  const age = toNumber(usage.age_seconds);
  const who = usage.source === 'live' ? 'live from the node' : 'from the sweep';
  return age == null ? who : `${who} · ${ageLabel(age)} ago`;
}

/** The limits a row states even before any reading: from `usage`, else the row's own columns. */
export function usageLimits(server) {
  const usage = server?.usage && typeof server.usage === 'object' ? server.usage : null;
  const mb = (v) => (toNumber(v) != null ? toNumber(v) * MIB : null);
  return {
    cpu: toNumber(usage?.cpu_limit_percent) ?? toNumber(server?.cpu_percent),
    memory: toNumber(usage?.memory_limit_bytes) ?? mb(server?.memory_mb),
    disk: toNumber(usage?.disk_limit_bytes) ?? mb(server?.disk_mb),
  };
}

// --- the live poll ---------------------------------------------------------------------

const LIVE_POWER_WORDS = new Set(['running', 'starting', 'stopping', 'offline']);

/**
 * The uuids a page asks about, as one key: the same rows in another order are
 * the same question. A row whose node is down (`outage.active`) is left out,
 * because nothing may ask a node that is down. The list's own read, which
 * comes from the database, is what says the node is back.
 */
export function liveKey(servers) {
  if (!Array.isArray(servers)) return '';
  const asked = servers.filter((s) => !outageActive(s));
  return Array.from(new Set(asked.map((s) => (s?.uuid != null ? String(s.uuid).toLowerCase() : '')).filter(Boolean))).sort().join(',');
}

/** Whether a live answer says a node went down since the list was read: news the list's own read carries. */
export function liveOutageNews(live) {
  const items = live?.items;
  if (!items || typeof items !== 'object') return false;
  return Object.values(items).some((item) => outageActive(item));
}

/**
 * The answers a page holds after one more arrives: the new items over the
 * old, so a server the daemons skipped this time (`degraded`) keeps its last
 * answer, and only the uuids still asked about are kept.
 */
export function mergeLive(prev, next, uuids = '') {
  if (!next || typeof next !== 'object') return prev;
  const keep = new Set(String(uuids || '').split(',').filter(Boolean));
  const items = {};
  for (const source of [prev?.items, next.items]) {
    if (!source || typeof source !== 'object') continue;
    for (const [uuid, item] of Object.entries(source)) {
      const key = String(uuid).toLowerCase();
      if (keep.size && !keep.has(key)) continue;
      if (item && typeof item === 'object') items[key] = item;
    }
  }
  return { ...next, items };
}

/**
 * The rows with what the daemons just said. A row the daemons did not answer
 * for keeps what it had; a `missing` state (the daemon no longer knows the
 * server) leaves the recorded power alone, and so does anything that is not
 * a power word. An answer that carries `uptime_seconds` (a figure while the
 * daemon says running, null once it says anything else) replaces the row's;
 * an answer without the key leaves it be. An answer names an `outage` only
 * for a server on a node that is not answering, so one without it clears the
 * row's. Returns the same array when nothing changed, so a render is not
 * spent on an empty answer.
 */
export function applyLive(servers, live) {
  const items = live?.items;
  if (!Array.isArray(servers) || !items || typeof items !== 'object') return servers;
  const checkedAt = live.checked_at || new Date().toISOString();
  let changed = false;
  const next = servers.map((server) => {
    const key = server?.uuid != null ? String(server.uuid) : '';
    const item = key ? (items[key.toLowerCase()] || items[key]) : null;
    if (!item || typeof item !== 'object') return server;
    // A row whose node is down is not asked about, so an answer the page still holds for it is from before the outage.
    if (outageActive(server)) return server;
    changed = true;
    const out = { ...server };
    if (item.usage && typeof item.usage === 'object') out.usage = item.usage;
    if (item.uptime_seconds !== undefined) out.uptime_seconds = item.uptime_seconds;
    else if (item.usage && item.usage.uptime_seconds != null) out.uptime_seconds = item.usage.uptime_seconds;
    if (item.players_online !== undefined) out.players_online = item.players_online;
    if (item.join_address) out.join_address = item.join_address;
    const outage = item.outage && typeof item.outage === 'object' ? item.outage : null;
    if (outage || out.outage) out.outage = outage;
    const state = String(item.state || '').toLowerCase();
    if (LIVE_POWER_WORDS.has(state)) {
      out.power = { state, observed_at: item.checked_at || checkedAt, age_seconds: 0, source: 'live', stale: false };
    }
    return out;
  });
  return changed ? next : servers;
}
