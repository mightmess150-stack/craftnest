/**
 * Shape helpers for the Schedules tab and the manage page.
 *
 * The org portal returns flat cron fields and a `tasks` array. The live
 * panel also understands a nested `cron` object and Pterodactyl-style
 * `attributes` / `relationships`. Normalize here so neither caller has to.
 */
import { parseDate } from './format.js';

export function cronParts(row) {
  const src = row && typeof row === 'object' ? row : {};
  const nested = src.cron && typeof src.cron === 'object' ? src.cron : {};
  return {
    minute: String(nested.minute || src.cron_minute || '*'),
    hour: String(nested.hour || src.cron_hour || '*'),
    dayOfMonth: String(nested.day_of_month || src.cron_day_of_month || '*'),
    month: String(nested.month || src.cron_month || '*'),
    dayOfWeek: String(nested.day_of_week || src.cron_day_of_week || '*'),
  };
}

export function cronString(row) {
  const p = cronParts(row);
  return `${p.minute} ${p.hour} ${p.dayOfMonth} ${p.month} ${p.dayOfWeek}`;
}

/**
 * Human summary used on the manage page. Keys are `server.scheduleDetail.*`.
 */
export function describeCron(row, t) {
  const { minute, hour, dayOfMonth, month, dayOfWeek } = cronParts(row);
  if (minute === '*' && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return t('scheduleDetail.everyMinute');
  }
  if (
    minute.startsWith('*/')
    && hour === '*'
    && dayOfMonth === '*'
    && month === '*'
    && dayOfWeek === '*'
  ) {
    return t('scheduleDetail.everyNMinutes', { count: minute.slice(2) });
  }
  if (hour.startsWith('*/') && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return t('scheduleDetail.everyNHours', { count: hour.slice(2) });
  }
  if (dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    const h = Number.parseInt(hour, 10);
    const m = Number.parseInt(minute, 10);
    if (Number.isFinite(h) && Number.isFinite(m)) {
      return t('scheduleDetail.dailyAt', {
        time: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
      });
    }
  }
  return t('scheduleDetail.customSchedule');
}

export function presentTask(row) {
  if (!row || typeof row !== 'object') return null;
  const src = row.attributes && typeof row.attributes === 'object' ? row.attributes : row;
  return {
    id: src.id,
    sequence_id: Number(src.sequence_id || 0) || 0,
    action: String(src.action || 'command'),
    payload: src.payload && typeof src.payload === 'object' ? src.payload : {},
    time_offset: Number(src.time_offset || 0) || 0,
    continue_on_failure: Boolean(src.continue_on_failure),
    is_queued: Boolean(src.is_queued),
  };
}

/** Form value for a task: the live panel edits a string, the API stores an object. */
export function taskPayloadText(task) {
  const action = task?.action;
  const payload = task?.payload;
  if (typeof payload === 'string') return payload;
  if (!payload || typeof payload !== 'object') return '';
  if (action === 'command') return String(payload.command || '');
  if (action === 'power') return String(payload.action || payload.signal || '');
  if (action === 'backup' || action === 'snapshot') {
    const files = payload.ignored_files;
    if (Array.isArray(files)) return files.join('\n');
    return typeof files === 'string' ? files : '';
  }
  return '';
}

export function taskPayloadForApi(action, raw) {
  const text = String(raw || '');
  if (action === 'command') return { command: text.trim() };
  if (action === 'power') return { action: text.trim() };
  if (action === 'backup' || action === 'snapshot') {
    return {
      ignored_files: text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    };
  }
  return {};
}

/**
 * Why a task form cannot be saved yet, as a `server.scheduleDetail.*` leaf,
 * or null. The API refuses these too; checking here keeps the round trip
 * from being the feedback.
 */
export function taskProblem(action, raw) {
  const text = String(raw || '').trim();
  if (action === 'command' && !text) return 'commandRequired';
  if (action === 'power' && !text) return 'powerRequired';
  return null;
}

const CRON_CHARS = /^[-0-9*,/]+$/;

/** Why the cron fields cannot be saved yet, as a `server.schedules.*` leaf, or null. */
export function cronProblem(fields) {
  for (const value of Object.values(fields || {})) {
    const text = String(value ?? '').trim();
    if (!text) return 'cronRequired';
    if (!CRON_CHARS.test(text)) return 'cronInvalid';
  }
  return null;
}

// --- Run history -----------------------------------------------------------

export function presentRunStep(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    task_id: row.task_id,
    sequence_id: Number(row.sequence_id || 0) || 0,
    action: String(row.action || 'command'),
    payload: row.payload && typeof row.payload === 'object' ? row.payload : {},
    time_offset: Number(row.time_offset || 0) || 0,
    continue_on_failure: Boolean(row.continue_on_failure),
    status: String(row.status || 'pending'),
    started_at: row.started_at || null,
    finished_at: row.finished_at || null,
    error: row.error || null,
  };
}

export function presentRun(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    uuid: row.uuid || '',
    trigger: row.trigger === 'manual' ? 'manual' : 'cron',
    status: String(row.status || 'queued'),
    started_at: row.started_at || null,
    finished_at: row.finished_at || null,
    failure_message: row.failure_message || null,
    created_at: row.created_at || null,
    steps: (Array.isArray(row.steps) ? row.steps : []).map(presentRunStep).filter(Boolean),
  };
}

export function asRunList(data) {
  const raw = Array.isArray(data) ? data : Array.isArray(data?.runs) ? data.runs : [];
  return raw.map(presentRun).filter(Boolean);
}

/** The step a run stopped on, or null when every step went through. */
export function failedStep(run) {
  return (run?.steps || []).find((s) => s.status === 'failed') || null;
}

/** Seconds a run took, or null until it has finished. */
export function runSeconds(run) {
  const start = parseDate(run?.started_at);
  const end = parseDate(run?.finished_at);
  if (!start || !end) return null;
  return Math.max(0, Math.round((end - start) / 1000));
}

export function presentSchedule(row) {
  if (!row || typeof row !== 'object') return null;
  const src = row.attributes && typeof row.attributes === 'object' ? row.attributes : row;
  const rel = src.relationships?.tasks?.data;
  const rawTasks = Array.isArray(src.tasks)
    ? src.tasks
    : Array.isArray(rel)
      ? rel.map((item) => item.attributes || item)
      : [];
  const parts = cronParts(src);
  return {
    id: src.id,
    uuid: src.uuid || '',
    name: src.name || '',
    cron_minute: parts.minute,
    cron_hour: parts.hour,
    cron_day_of_month: parts.dayOfMonth,
    cron_month: parts.month,
    cron_day_of_week: parts.dayOfWeek,
    is_active: src.is_active !== false,
    is_processing: Boolean(src.is_processing),
    only_when_online: Boolean(src.only_when_online),
    catch_up: src.catch_up !== false,
    timezone: src.timezone || 'UTC',
    revision: Number(src.revision || 1) || 1,
    current_run_id: src.current_run_id || null,
    last_run_status: src.last_run_status || null,
    last_run_failed: Boolean(src.last_run_failed),
    last_failure_message: src.last_failure_message || null,
    next_run_at: src.next_run_at || null,
    last_run_at: src.last_run_at || null,
    tasks: rawTasks.map(presentTask).filter(Boolean),
  };
}

export function asScheduleList(data) {
  const raw = Array.isArray(data)
    ? data
    : Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.items)
        ? data.items
        : [];
  return raw.map(presentSchedule).filter(Boolean);
}

export function scheduleRef(row) {
  return row?.uuid || (row?.id != null ? String(row.id) : '');
}

/**
 * Live treats a missing capability as allowed (`!== false`). Entitlements
 * are the org-portal equivalent of a denied feature.
 */
export function canSchedule(server, cap, entitlementFeature = 'schedules') {
  if (server?.capabilities?.[cap] === false) return false;
  const ent = (server?.entitlements || []).find((e) => e.feature === entitlementFeature);
  if (ent && ent.allowed === false) return false;
  return true;
}

export function canCreateSchedule(server) {
  return canSchedule(server, 'schedule_create');
}

export function canUpdateSchedule(server) {
  return canSchedule(server, 'schedule_update');
}

export function canDeleteSchedule(server) {
  return canSchedule(server, 'schedule_delete');
}

// --- Timezones ---------------------------------------------------------------
//
// The list comes from the API, not from the browser. `Intl.supportedValuesOf`
// and `resolvedOptions().timeZone` answer with CLDR's canonical ids, and for a
// dozen zones CLDR still canonicalises to the *old* IANA name: `Europe/Kiev`,
// `Asia/Calcutta`, every `US/*`. Those resolve only where tzdata's
// backward-compatibility links are installed, which on the API's host they are
// not, so a customer in Kyiv picked their own browser default out of this
// dropdown and got "Unknown timezone: Europe/Kiev" on every save. The catalog
// is the list the API will actually accept, and it carries the renames so a
// browser's older vocabulary is translated instead of refused.

/** Enough zones to be usable if the catalog request fails. All canonical. */
const FALLBACK_ZONES = [
  'UTC',
  'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Europe/Warsaw', 'Europe/Kyiv',
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'America/Sao_Paulo', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore',
  'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland',
];

const FALLBACK_CATALOG = {
  version: '',
  zones: FALLBACK_ZONES.map((name) => ({ name, offset: '', offset_minutes: 0 })),
  aliases: {},
};

let catalogPromise = null;

/** The catalog, fetched once per page load. Never rejects. */
export function loadTimezones() {
  if (!catalogPromise) {
    catalogPromise = import('../api.js')
      .then(({ api }) => api.get('storefront/timezones', { public: true }))
      .then((data) => (Array.isArray(data?.zones) && data.zones.length ? data : FALLBACK_CATALOG))
      .catch(() => FALLBACK_CATALOG);
  }
  return catalogPromise;
}

/** The name the API stores for `value`, following the catalog's renames. */
export function canonicalTimezone(value, catalog) {
  const name = String(value || '').trim();
  if (!name) return '';
  return catalog?.aliases?.[name] || name;
}

/** The visitor's own zone, under the name the API knows it by. */
export function browserTimezone(catalog) {
  let name = 'UTC';
  try {
    name = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    name = 'UTC';
  }
  return canonicalTimezone(name, catalog) || 'UTC';
}

/**
 * Picker options, west to east, as the catalog ordered them.
 *
 * The browser's zone and the schedule's own are pushed to the front so neither
 * can be missing. A zone the catalog leaves out of its curated list, such as
 * `America/Curacao`, is still a legal value to hold.
 */
export function timezoneOptions(current, catalog) {
  const zones = catalog?.zones?.length ? catalog.zones : FALLBACK_CATALOG.zones;
  const label = (z) => (z.offset ? `(${z.offset}) ${z.name}` : z.name);
  const byName = new Map(zones.map((z) => [z.name, label(z)]));
  const options = [];
  const seen = new Set();
  for (const name of [browserTimezone(catalog), canonicalTimezone(current, catalog)]) {
    if (name && !seen.has(name)) {
      seen.add(name);
      options.push({ value: name, label: byName.get(name) || name });
    }
  }
  for (const zone of zones) {
    if (!seen.has(zone.name)) {
      seen.add(zone.name);
      options.push({ value: zone.name, label: label(zone) });
    }
  }
  return options;
}
