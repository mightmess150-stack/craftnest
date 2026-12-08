/**
 * Power actions for a container. Free-tier start/restart must go through
 * the wake queue, because the API refuses a direct `/power` start with "Free
 * servers must be started via the wake endpoint".
 */
import { api, ApiError, formatApiError } from '../api.js';
import { sleepAfterStop } from '../components/sleep-panel.js';
import { publishWake } from './wake-bus.js';

export { isFreeServer, sleepPolicyOf } from './sleep-policy.js';

export function isWakeChallengeError(err) {
  const detail = err?.detail;
  const code = typeof detail === 'object' && detail ? detail.error : null;
  const message = formatApiError(err) || '';
  return Boolean(
    err instanceof ApiError
    && err.status === 403
    && (code === 'turnstile_failed' || /verification/i.test(message)),
  );
}

export function isDirectFreeStartError(err) {
  return /wake endpoint/i.test(formatApiError(err) || '');
}

const powerEpoch = new Map();

/** Invalidate an in-flight start so its wake payload cannot overwrite Stop. */
export function bumpPowerEpoch(uuid) {
  const next = (powerEpoch.get(uuid) || 0) + 1;
  powerEpoch.set(uuid, next);
  return next;
}

export function isPowerStale(uuid, epoch) {
  return powerEpoch.get(uuid) !== epoch;
}

/**
 * Start / restart / stop. A free *start* enqueues a wake. A free *restart*
 * is sent to `/power` like everyone else's: a server that is up already holds
 * its capacity, so the backend restarts it in place under the daemon's own
 * lock. The old stop-then-wake raced the stop it had just sent and left the
 * customer on "starting now" with nothing starting. Only when the backend
 * refuses (the server is down) does restart become a wake. A row that looks
 * paid but is free gets the same fallback.
 *
 * Resolves `{ cancelled: true }` when a later press superseded this one
 * (Stop after a Start whose wake was still in flight): the caller must not
 * act on it as a start that went through.
 *
 * A request that fails leaves the panel with what it said before it was
 * sent (Stop and Kill publish Asleep up front), so the sleep view is read
 * back and published, and the panel shows what the queue holds instead.
 */
export async function sendServerPower(uuid, signal, { free = false } = {}) {
  const epoch = bumpPowerEpoch(uuid);
  const stale = () => isPowerStale(uuid, epoch);
  if (signal === 'stop' || signal === 'kill') {
    publishWake(uuid, sleepAfterStop(null));
  }
  try {
    return await sendPowerRequest(uuid, signal, { free, stale });
  } catch (err) {
    if (free && !stale()) republishSleep(uuid, stale);
    throw err;
  }
}

async function sendPowerRequest(uuid, signal, { free, stale }) {
  const startOrRestart = signal === 'start' || signal === 'restart';
  if (free && signal === 'start') {
    return wakeServer(uuid, signal, { stale });
  }
  try {
    await api.post(`portal/servers/${uuid}/power`, { signal });
    return { restarted: signal === 'restart' };
  } catch (err) {
    if (startOrRestart && isDirectFreeStartError(err)) {
      return wakeServer(uuid, signal, { stale });
    }
    throw err;
  }
}

/**
 * "I still want this world." One call for both the inactivity nudge's keep-it
 * link and the reactivate after it was suspended; which of the two it is is our
 * problem to work out, not the customer's.
 */
export async function keepServer(uuid) {
  return api.post(`portal/servers/${uuid}/keep`, {});
}

async function wakeServer(uuid, signal, { stale } = {}) {
  // A restart only gets here when the backend said the server is down, so
  // there is nothing to stop first: the wake is the whole restart.
  const result = await api.post(`portal/servers/${uuid}/wake`);
  if (stale?.()) return { cancelled: true, sleep: result?.sleep };
  publishWake(uuid, result?.sleep || null);
  return { ...(result || {}), woke: true, signal };
}

/** Read the queue back after a refused request; the pollers would take up to 30 s. */
async function republishSleep(uuid, stale) {
  try {
    const data = await api.get(`portal/servers/${uuid}/sleep`);
    if (stale?.()) return;
    publishWake(uuid, data?.sleep || null);
  } catch {
    /* the next poll says it */
  }
}
