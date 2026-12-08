/**
 * Backup list helpers shared by the panel tab.
 *
 * Status and slot rules must match the API: a failed backup stays visible
 * so it can be deleted, but it does not consume a paid slot. In-flight
 * statuses disable create / restore / delete until the webhook or reaper
 * settles the row, even after a tab switch, a login or an API reboot.
 */

export const UNSETTLED = ['pending', 'creating', 'restoring', 'deleting', 'queued', 'in_progress'];

export function statusOf(backup) {
  return String(backup?.status || '').toLowerCase();
}

export function isUnsettled(backup) {
  const s = statusOf(backup);
  return UNSETTLED.some((x) => s === x || s.includes(x));
}

export function occupiesSlot(backup) {
  return statusOf(backup) !== 'failed';
}

export function isRestorable(backup) {
  const s = statusOf(backup);
  return s === 'completed' || s === 'complete' || s === 'success' || s === 'successful';
}

/** Failed and stuck-pending rows are the escape hatch; in-flight writes are not. */
export function canDeleteBackup(backup, { serverBusy = false, anyBusy = false } = {}) {
  if (Boolean(backup?.is_locked)) return false;
  const s = statusOf(backup);
  if (s === 'restoring' || s === 'deleting' || s === 'creating') return false;
  if (s === 'pending' || s === 'failed') return !anyBusy;
  return !serverBusy;
}

export function backupId(backup) {
  return backup?.uuid || backup?.backup_uuid || backup?.id;
}

export function backupLabel(backup) {
  return backup?.name || backupId(backup) || 'Backup';
}

export function backupBytes(backup) {
  return Number(backup?.size_bytes ?? backup?.bytes ?? backup?.size ?? 0);
}

export function backupsAllowed(server) {
  const list = Array.isArray(server?.entitlements) ? server.entitlements : [];
  const ent = list.find((e) => e?.feature === 'backups');
  if (ent && ent.allowed === false) return false;
  return true;
}

export function backupLimitOf(server) {
  const list = Array.isArray(server?.entitlements) ? server.entitlements : [];
  const ent = list.find((e) => e?.feature === 'backups');
  if (ent && ent.limit != null && ent.limit !== '') return Number(ent.limit);
  const raw = server?.backup_limit;
  return raw == null || raw === '' ? 0 : Number(raw);
}

export function parseExcludes(text) {
  return String(text || '')
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function defaultBackupName(now = new Date()) {
  const iso = now.toISOString().slice(0, 16).replace('T', '-');
  return `manual-${iso}`;
}

// --- Snapshots ------------------------------------------------------------
//
// Everything above applies unchanged: the statuses are the same, so
// `isUnsettled`, `isRestorable` and `canDeleteBackup` are reused rather than
// duplicated. Two things differ. The limit is bytes on an account-wide
// allowance rather than slots on one server, and a snapshot can be restored
// onto a different server.

export function snapshotId(snapshot) {
  return snapshot?.uuid || snapshot?.snapshot_uuid || snapshot?.id;
}

/**
 * Still being taken, so it can be cancelled: the API stops it and removes it
 * with what it uploaded. A lock does not stop a cancel; a hold does.
 */
export function canCancelSnapshot(snapshot) {
  const s = statusOf(snapshot);
  if (s !== 'pending' && s !== 'creating') return false;
  return !String(snapshot?.hold_reason || '').trim();
}

export function snapshotLabel(snapshot) {
  return snapshot?.name || snapshotId(snapshot) || 'Snapshot';
}

/**
 * The badge a snapshot we made wears, and the sentence under it.
 *
 * `reason` is the stable value the API stores. The two old-site reasons come
 * from the free-server move; every other system snapshot is one we took before
 * stopping or removing a server. All of them restore, download and delete like
 * a snapshot the customer took.
 */
export function systemOrigin(snapshot, tt) {
  switch (String(snapshot?.reason || '')) {
    case 'legacy_move':
      return { label: tt('snapshots.movedFromOldSite'), hint: tt('snapshots.movedFromOldSiteHint') };
    case 'legacy_backup':
      return { label: tt('snapshots.oldSiteBackup'), hint: tt('snapshots.oldSiteBackupHint') };
    default:
      return { label: tt('snapshots.automatic'), hint: tt('snapshots.automaticHint') };
  }
}

/**
 * Free servers get snapshots.
 *
 * Deliberately not the same answer as `backupsAllowed`. The platform takes a
 * snapshot before the reclaim ladder deletes an abandoned free world, so
 * withholding the feature would leave exactly the servers most likely to be
 * deleted with no way back. What free servers do not get is the download.
 */
export function snapshotsAllowed(server) {
  const list = Array.isArray(server?.entitlements) ? server.entitlements : [];
  const ent = list.find((e) => e?.feature === 'snapshots');
  if (ent && ent.allowed === false) return false;
  return true;
}

export function snapshotDownloadAllowed(server) {
  const list = Array.isArray(server?.entitlements) ? server.entitlements : [];
  const ent = list.find((e) => e?.feature === 'snapshot_download');
  return !(ent && ent.allowed === false);
}

/** Bytes left in the allowance, floored so an over account reads "0 left". */
export function allowanceRemaining(allowance) {
  const total = Number(allowance?.allowance_bytes) || 0;
  const used = Number(allowance?.used_bytes) || 0;
  return Math.max(0, total - used);
}

/** How full the allowance is as a percentage, or null when there is none. */
export function allowancePercent(allowance) {
  const total = Number(allowance?.allowance_bytes);
  if (!Number.isFinite(total) || total <= 0) return null;
  const used = Number(allowance?.used_bytes) || 0;
  return Math.max(0, Math.min(100, Math.round((used / total) * 100)));
}

/** Snapshot bytes a plan includes, or null when it cannot be determined. */
export function planAllowanceBytes(plan) {
  if (!plan) return null;
  const stated = Number(
    plan.snapshot_allowance_mb ?? plan.config?.snapshot_allowance_mb,
  );
  if (Number.isFinite(stated) && stated > 0) return stated * 1024 * 1024;
  const disk = Number(plan.disk_mb ?? plan.config?.disk_mb);
  if (!Number.isFinite(disk) || disk <= 0) return null;
  // Mirrors snapshots.default_allowance_multiplier on the backend. A plan
  // stating its own allowance wins above; this is only the fallback.
  return disk * 2 * 1024 * 1024;
}

/**
 * What a plan change would do to the snapshot allowance, or null.
 *
 * Null for every case where a warning would be noise: an upgrade, a change
 * that still leaves room, or an account with no snapshots. A warning that
 * fires when nothing is wrong is one people learn to click through, which
 * costs the ones that matter.
 */
export function snapshotShortfallFor({ allowance, current, next }) {
  if (!allowance || !next) return null;
  const used = Number(allowance.used_bytes) || 0;
  if (used <= 0) return null;

  const nextBytes = planAllowanceBytes(next);
  if (nextBytes == null) return null;

  const currentBytes = planAllowanceBytes(current);
  if (currentBytes != null && nextBytes >= currentBytes) return null;
  if (used <= nextBytes) return null;

  return { usedBytes: used, allowanceBytes: nextBytes, overBytes: used - nextBytes };
}

/**
 * Servers a snapshot may be restored onto, current one first.
 *
 * Excludes anything not provisioned: restoring onto a server that is still
 * installing overwrites a disk that is about to be overwritten anyway.
 *
 * The uuid lives at `resource.uuid` on a `/portal/services` row, which is the
 * shape `_enrich_org_service` returns. This used to read `server_uuid`,
 * which that payload never carries, so the picker collapsed to "this server"
 * and the account page told everyone to order a server first.
 */
export function restoreTargets(services, current) {
  const currentUuid = current?.uuid || '';
  const out = currentUuid
    ? [{ uuid: currentUuid, name: current?.name || 'This server' }]
    : [];
  for (const svc of Array.isArray(services) ? services : []) {
    const uuid = svc?.server_uuid
      || svc?.resource?.uuid
      || svc?.module_data?.server_uuid
      || svc?.config?.server_uuid
      || svc?.uuid;
    if (!uuid || uuid === currentUuid) continue;
    const status = String(svc?.status || '').toLowerCase();
    if (status && status !== 'active' && status !== 'suspended') continue;
    const kind = String(svc?.module_name || svc?.resource?.type || '').toLowerCase();
    if (kind && kind !== 'container') continue;
    out.push({
      uuid,
      name: svc?.hostname || svc?.name || svc?.resource?.label || uuid,
      // What the target runs, when the row says. The restore picker shows it
      // next to the name so a Paper world is not aimed at a Fabric server by
      // accident.
      software: svc?.resource?.detail?.software_label || '',
    });
  }
  return out;
}

// --- Software and provenance ----------------------------------------------
//
// A snapshot carries the software it was taken on (`software`, with a
// ready-made `software_label`) and where it came from (`source_name`,
// `source_location`, `source_deleted`). On the account-scoped listing of a
// server's tab it also says how it relates to that server (`compatibility`).

export const COMPAT_SAME = 'same';
export const COMPAT_SAME_GAME = 'same_game';
export const COMPAT_INCOMPATIBLE = 'incompatible';
export const COMPAT_UNKNOWN = 'unknown';

/** One line naming the software, never empty. */
export function softwareLabel(snapshot) {
  const given = String(snapshot?.software_label || '').trim();
  // The API's placeholder for "no block" is a sentence in English; the badge
  // has its own translated one, so it reads as unknown here.
  if (given && given !== 'Unknown software') return given;
  const block = snapshot?.software || {};
  const name = String(block.name || block.slug || '').trim();
  let version = String(block.version || '').trim();
  if (version.toLowerCase() === 'latest') version = '';
  return [name, version].filter(Boolean).join(' ') || '';
}

/** Backfilled from the source server after the fact: "probably", not "was". */
export function softwareInferred(snapshot) {
  return Boolean(snapshot?.software?.inferred);
}

export function compatibilityLevel(snapshot) {
  const level = String(snapshot?.compatibility?.level || '').toLowerCase();
  return level || COMPAT_UNKNOWN;
}

export function compatibilityReason(snapshot) {
  return String(snapshot?.compatibility?.reason || '');
}

/** Whether the API will take this restore without the customer confirming a mismatch. */
export function restoreNeedsAcknowledgement(snapshot) {
  return compatibilityLevel(snapshot) === COMPAT_SAME_GAME;
}

export function restoreBlocked(snapshot) {
  return compatibilityLevel(snapshot) === COMPAT_INCOMPATIBLE;
}

/**
 * The server a snapshot came from, as a customer would name it.
 *
 * The live name while the server exists (so a rename shows), the captured
 * name once it is gone, and the uuid's head as a last resort. `deleted` is
 * separate so the UI can say so beside the name rather than instead of it.
 */
export function sourceOf(snapshot) {
  const live = String(snapshot?.source_server_name || '').trim();
  const captured = String(snapshot?.source_name || '').trim();
  const uuid = String(snapshot?.source_uuid || '');
  const deleted = Boolean(snapshot?.source_deleted) || (Boolean(snapshot?.source_id) && !live);
  return {
    name: live || captured || (uuid ? uuid.slice(0, 8) : ''),
    deleted,
    location: String(snapshot?.source_location || snapshot?.region || '').toUpperCase(),
    uuid,
  };
}

/**
 * Snapshots grouped by the server they came from, live servers first and
 * then the deleted ones, newest group first within each. The account page
 * renders one card per group, because "which server was this" is the first
 * question anyone standing there has.
 */
export function groupBySource(snapshots) {
  const groups = new Map();
  for (const s of Array.isArray(snapshots) ? snapshots : []) {
    const src = sourceOf(s);
    const key = src.uuid || `name:${src.name}` || 'unknown';
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        uuid: src.uuid,
        name: src.name,
        deleted: src.deleted,
        location: src.location,
        software: softwareLabel(s),
        rows: [],
        bytes: 0,
        newest: 0,
      });
    }
    const group = groups.get(key);
    group.rows.push(s);
    group.bytes += backupBytes(s);
    const at = Date.parse(s?.created_at || '') || 0;
    if (at > group.newest) {
      group.newest = at;
      // The newest snapshot's software is the best guess for what the
      // server runs; older rows may predate a software change.
      group.software = softwareLabel(s) || group.software;
    }
  }
  return [...groups.values()].sort((a, b) => {
    if (a.deleted !== b.deleted) return a.deleted ? 1 : -1;
    return b.newest - a.newest;
  });
}

/** Snapshot filter chips on the account view. */
export const SNAPSHOT_FILTERS = ['all', 'deleted', 'kept', 'automatic'];

export function filterSnapshots(snapshots, filter) {
  const rows = Array.isArray(snapshots) ? snapshots : [];
  switch (filter) {
    case 'deleted':
      return rows.filter((s) => sourceOf(s).deleted);
    case 'kept':
      return rows.filter((s) => Boolean(s?.is_locked));
    case 'automatic':
      return rows.filter((s) => String(s?.created_by || '') === 'system');
    default:
      return rows;
  }
}

/**
 * Whether the panel should offer a Backups tab at all.
 *
 * Creation is closed once snapshots are on, so the tab is worth a slot only
 * while there is something in it. A server with legacy backups keeps the tab,
 * because hiding them would read as us deleting them. A server with none loses
 * a permanent reminder of a feature it never used. Before snapshots, or when
 * the payload does not say, the tab stays.
 */
export function legacyBackupsTabVisible(server) {
  if (!server) return true;
  if (!snapshotsAllowed(server)) return true;
  const list = Array.isArray(server.entitlements) ? server.entitlements : [];
  const backups = list.find((e) => e?.feature === 'backups');
  const replaced = backups?.reason === 'replaced_by_snapshots';
  const count = server.legacy_backup_count;
  if (count == null && !replaced) return true;
  return Number(count || 0) > 0;
}

// --- Seeds ----------------------------------------------------------------
//
// A server ordered from a snapshot carries `snapshot_seed`: the restore it is
// waiting on, running, done with, or failed. Null on every other server.

export function seedOf(server) {
  const seed = server?.snapshot_seed;
  return seed && typeof seed === 'object' ? seed : null;
}

export function seedPhase(seed) {
  const status = String(seed?.status || '').toLowerCase();
  if (!status) return '';
  if (status === 'pending' || status === 'restoring') return 'working';
  return status;
}

/**
 * Seed timestamps arrive as naive UTC ("2026-09-05T14:55:12", no zone). Read
 * as local time, as Date.parse does, they are off by the browser's UTC offset,
 * so a window ran hours long west of Greenwich and had already closed east of
 * it.
 */
function seedTime(value) {
  if (!value) return 0;
  const text = String(value);
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? text : `${text.replace(' ', 'T')}Z`;
  return Date.parse(iso) || 0;
}

/**
 * A finished seed is only worth a line for a little while: the minutes right
 * after it lands, when the customer is waiting on it. Half an hour from when
 * it finished; after that the server is simply their server.
 */
export function seedIsRecent(seed, now = Date.now(), withinMs = 30 * 60 * 1000) {
  const at = seedTime(seed?.finished_at || seed?.started_at || seed?.created_at);
  return at > 0 && now - at < withinMs;
}

/**
 * A seed the customer has closed stays closed on this browser. It is keyed by
 * the attempt and its outcome, so a failed seed they dismissed comes back when
 * a retry finishes, because that is news. The same failure again is not.
 */
const SEED_DISMISSED_KEY = 'mcsh_seed_dismissed';
const SEED_DISMISSED_MAX = 20;

function seedDismissKey(seed) {
  const uuid = String(seed?.uuid || '');
  const status = String(seed?.status || '').toLowerCase();
  return uuid && status ? `${uuid}:${status}` : '';
}

function readDismissed(storage) {
  try {
    const raw = storage?.getItem(SEED_DISMISSED_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

export function seedDismissed(seed, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const key = seedDismissKey(seed);
  return Boolean(key) && readDismissed(storage).includes(key);
}

export function dismissSeed(seed, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const key = seedDismissKey(seed);
  if (!key || !storage) return;
  const list = readDismissed(storage).filter((k) => k !== key);
  list.push(key);
  try {
    storage.setItem(SEED_DISMISSED_KEY, JSON.stringify(list.slice(-SEED_DISMISSED_MAX)));
  } catch {
    /* private mode or a full store: the line comes back next visit, no worse */
  }
}

/** Bytes a restored snapshot needs on disk: the larger of archive and source usage. */
export function snapshotBytesNeeded(snapshot) {
  return Math.max(
    Number(snapshot?.size_bytes) || 0,
    Number(snapshot?.source_used_bytes) || 0,
  );
}

/** Whether a plan with `disk_gb` of disk can hold a restored snapshot. */
export function planFitsSnapshot(diskGb, snapshot) {
  const disk = Number(diskGb) || 0;
  if (!disk) return true;
  return snapshotBytesNeeded(snapshot) <= disk * 1024 ** 3;
}
