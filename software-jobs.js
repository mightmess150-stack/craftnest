/**
 * Shared install-job helpers for plugins, mods, modpacks and software change.
 *
 * The API is the source of truth. sessionStorage only helps the /installing
 * page and a tab that just queued a job find the uuid again after navigation.
 */
import { api, formatApiError } from '../api.js';
import { getToken } from '../auth.js';

export const TERMINAL_JOB_STATUSES = [
  'succeeded',
  'succeeded_with_warnings',
  'failed',
  'cancelled',
];

export function isJobSuccess(job) {
  const status = String(job?.status || '').toLowerCase();
  return status === 'succeeded' || status === 'succeeded_with_warnings';
}

export function isJobTerminal(job) {
  return TERMINAL_JOB_STATUSES.includes(String(job?.status || '').toLowerCase());
}

function isTransientPollError(err) {
  const status = Number(err?.status || 0);
  if (!status) return true;
  return status === 401 || status === 408 || status === 409 || status === 429 || status >= 500;
}

export function pollSoftwareJob(uuid, jobUuid, onProgress, { intervalMs = 1500, maxErrors = 10 } = {}) {
  let cancelled = false;
  const run = async () => {
    let errors = 0;
    let lastJob = null;
    while (!cancelled) {
      try {
        const job = await api.get(`portal/servers/${uuid}/software/installs/${encodeURIComponent(jobUuid)}`);
        errors = 0;
        lastJob = job;
        rememberSoftwareJob(uuid, job);
        if (onProgress) onProgress(job);
        if (isJobTerminal(job)) {
          if (isJobSuccess(job) || String(job?.status) === 'cancelled') {
            forgetSoftwareJob(uuid, jobUuid);
          }
          return job;
        }
      } catch (err) {
        errors += 1;
        const status = Number(err?.status || 0);
        if (status === 404) {
          forgetSoftwareJob(uuid, jobUuid);
          const failed = { status: 'failed', error: formatApiError(err) || 'Install job not found' };
          if (onProgress) onProgress(failed);
          return failed;
        }
        if (status === 401 && !getToken()) {
          return lastJob;
        }
        if (!isTransientPollError(err) || errors >= maxErrors) {
          const failed = { status: 'failed', error: formatApiError(err) };
          if (onProgress) onProgress(failed);
          return failed;
        }
        if (onProgress && lastJob) onProgress({ ...lastJob, stale: true });
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs * (errors ? Math.min(4, errors) : 1)));
    }
    return lastJob;
  };
  return { promise: run(), cancel() { cancelled = true; } };
}

export async function listActiveSoftwareJobs(uuid) {
  const rows = await api.get(`portal/servers/${uuid}/software/installs`, { query: { status: 'active' } });
  return Array.isArray(rows) ? rows : [];
}

const STORE_PREFIX = 'mcsh.software.jobs.';
const LAST_JOB_PREFIX = 'mcsh.softwareJob.';

function storeKey(uuid) {
  return `${STORE_PREFIX}${uuid}`;
}

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readStore(uuid) {
  try {
    const raw = storage()?.getItem(storeKey(uuid));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeStore(uuid, list) {
  try {
    storage()?.setItem(storeKey(uuid), JSON.stringify(list.slice(0, 20)));
  } catch {
    /* private mode */
  }
  try {
    window.dispatchEvent(new CustomEvent('mcsh-software-jobs', { detail: { serverUuid: uuid, jobs: list } }));
  } catch {
    /* ignore */
  }
}

export function clearAllSoftwareJobs() {
  const store = storage();
  if (!store) return;
  const keys = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key && (key.startsWith(STORE_PREFIX) || key.startsWith(LAST_JOB_PREFIX))) keys.push(key);
  }
  keys.forEach((key) => {
    try { store.removeItem(key); } catch { /* ignore */ }
  });
}

export function rememberSoftwareJob(uuid, job) {
  if (!uuid || !job?.uuid) return;
  const next = readStore(uuid).filter((row) => row.uuid !== job.uuid);
  if (!isJobTerminal(job)) next.unshift(job);
  writeStore(uuid, next);
  try {
    storage()?.setItem(`${LAST_JOB_PREFIX}${uuid}`, job.uuid);
  } catch {
    /* ignore */
  }
}

export function forgetSoftwareJob(uuid, jobUuid) {
  writeStore(uuid, readStore(uuid).filter((row) => row.uuid !== jobUuid));
}

export function rememberedSoftwareJobs(uuid) {
  return readStore(uuid);
}

export function rememberedSoftwareJobId(uuid) {
  try {
    return storage()?.getItem(`${LAST_JOB_PREFIX}${uuid}`) || '';
  } catch {
    return '';
  }
}

const STAGE_LABELS = {
  queued: 'Queued',
  waiting: 'Waiting for another install',
  resolving: 'Resolving version',
  stopping: 'Stopping server',
  wiping: 'Wiping files',
  downloading: 'Downloading',
  extracting: 'Extracting',
  applying_config: 'Updating configuration',
  installing: 'Installing',
  pulling: 'Pulling files',
  finalizing: 'Finishing',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

/** The stage alone, which is what the bar's caption says. */
export function jobStageName(job) {
  const status = String(job?.status || '').toLowerCase();
  // A finished row still names its last stage; the outcome is what matters.
  if (status === 'succeeded') return 'Installed';
  if (status === 'succeeded_with_warnings') return 'Installed with warnings';
  const raw = String(job?.stage || job?.status || 'working');
  return STAGE_LABELS[raw] || raw;
}

/** The bar's fill, 0-100, from whatever the row says. */
export function jobPercent(job) {
  if (isJobSuccess(job)) return 100;
  const raw = Number(job?.progress);
  if (!Number.isFinite(raw)) return 0;
  return Math.min(100, Math.max(0, Math.round(raw)));
}

/**
 * How many of a modpack's files have landed, `{ done, total }`, while the
 * job is pulling them; `null` for every other moment of every other job.
 */
export function jobFileCounts(job) {
  const total = Number(job?.detail?.files_total);
  if (!Number.isFinite(total) || total <= 0) return null;
  if (String(job?.stage || '') !== 'downloading') return null;
  const done = Math.min(total, Math.max(0, Number(job?.detail?.files_done) || 0));
  return { done, total };
}

/**
 * The strip as one line of text. Every install surface draws the bar
 * (`components/job-progress.js`); this remains for the full-page wait, which
 * keeps the last stage as a caption once the container install takes over
 * and the row no longer has a length to fill a bar with.
 */
export function jobStageLabel(job) {
  const pct = job?.progress != null ? ` · ${job.progress}%` : '';
  const stale = job?.stale ? ' · reconnecting…' : '';
  return `${jobStageName(job)}${pct}${stale}`;
}
