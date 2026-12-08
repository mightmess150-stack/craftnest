/**
 * One status model for every surface that says whether a server is up.
 *
 * A customer saw "Running" in the header and "STOPPED" on the console page of
 * the same server. The header read the daemon's stream; the console chip read
 * `server.status`, a database column that is the *lifecycle* (installing,
 * suspended, ready) and never was a reliable mirror of power. Every surface
 * picking its own field is how two of them disagree on one screen, so from
 * here every surface derives from this function and nothing else.
 *
 * Precedence, highest first:
 *
 * 1. Lifecycle states that forbid running (`installing`, `install_failed`,
 *    `transferring`, `suspended`), whatever the daemon last said.
 * 2. A confirmed outage of the machine the server lives on (`outage.active`,
 *    `lib/server-outage.js`): "not responding". Nobody knows what the server
 *    is doing, so nothing the daemon said before is shown as fact.
 * 3. A live reading from the daemon this page is holding: the console
 *    socket's `status`/`stats`, or a `/resources` poll.
 * 4. The recorded `power` block on the server payload: the daemon's state as
 *    the panel last observed it, with an age. Fresh, it is shown as fact;
 *    stale, it is shown with its age; `unknown`, it is "checking".
 * 5. Nothing: "checking". Never "stopped" on no evidence.
 *
 * `server.status` is **never** read for power here or anywhere else.
 */
import { outageActive } from './server-outage.js';

const BLOCKING = ['installing', 'install_failed', 'transferring', 'suspended'];
const RUNNING = ['running', 'online'];
/** What a server reads while its machine is away: `status.unreachable` in the server strings. */
export const OUTAGE_STATE = 'unreachable';
/** A recorded reading older than this is not shown as fact. */
export const POWER_STALE_SECONDS = 90;

/** The daemon's vocabulary plus the aliases the UI and Docker use. */
export function normalisePower(state) {
  const raw = String(state || '').trim().toLowerCase();
  if (RUNNING.includes(raw)) return 'running';
  if (['offline', 'stopped', 'exited', 'dead'].includes(raw)) return 'offline';
  if (['starting', 'restarting'].includes(raw)) return 'starting';
  if (raw === 'stopping') return 'stopping';
  return 'unknown';
}

/** Whether `status` is a lifecycle state that forbids running. */
export function lifecycleBlocking(status) {
  return BLOCKING.includes(String(status || '').toLowerCase());
}

/**
 * The recorded power block, normalised: `{state, ageSeconds, stale, source}`.
 * Accepts a server payload, a services-list resource, or the block itself.
 */
export function recordedPower(holder) {
  const block = holder && typeof holder === 'object'
    ? (holder.power && typeof holder.power === 'object' ? holder.power : (holder.state !== undefined && holder.observed_at !== undefined ? holder : null))
    : null;
  if (!block) return { state: 'unknown', ageSeconds: null, stale: true, source: null };
  const state = normalisePower(block.state);
  const ageSeconds = block.age_seconds == null ? null : Number(block.age_seconds);
  const stale = block.stale === true
    || state === 'unknown'
    || ageSeconds == null
    || ageSeconds > POWER_STALE_SECONDS;
  return { state, ageSeconds: Number.isFinite(ageSeconds) ? ageSeconds : null, stale, source: block.source || null };
}

/**
 * Derive what to say about a server.
 *
 * @param {object} server   the server payload (`status`, `power`, …) or a services-list row's `resource`
 * @param {string} live     a state this page is holding from the daemon right now ('' if none)
 * @param {string} localIntent  a power action the page just sent ('starting' / 'stopping' / 'restarting'), if any
 * @returns {{ kind: 'lifecycle'|'outage'|'live'|'recorded'|'intent'|'unknown',
 *             state: string, ageSeconds: number|null, stale: boolean,
 *             labelKey: string, tone: string, running: boolean, checking: boolean }}
 */
export function deriveServerState({ server, live = '', localIntent = '' } = {}) {
  const lifecycle = String(server?.status || '').toLowerCase();
  if (lifecycleBlocking(lifecycle)) {
    return finish({ kind: 'lifecycle', state: lifecycle, ageSeconds: 0, stale: false });
  }
  // The word is `unreachable`, the API's own for this, and it reads "Not
  // responding". It is never "offline": a server on a machine that is away
  // may well be running.
  if (outageActive(server)) {
    return finish({ kind: 'outage', state: OUTAGE_STATE, ageSeconds: null, stale: true });
  }
  const liveState = normalisePower(live);
  if (liveState !== 'unknown') {
    return finish({ kind: 'live', state: liveState, ageSeconds: 0, stale: false });
  }
  const intent = normalisePower(localIntent);
  if (intent === 'starting' || intent === 'stopping') {
    return finish({ kind: 'intent', state: intent, ageSeconds: 0, stale: false });
  }
  const recorded = recordedPower(server);
  if (recorded.state !== 'unknown') {
    return finish({ kind: 'recorded', ...recorded });
  }
  return finish({ kind: 'unknown', state: 'unknown', ageSeconds: null, stale: true });
}

function finish(partial) {
  const state = partial.state;
  const checking = state === 'unknown';
  const running = state === 'running';
  let tone = 'muted';
  if (running) tone = 'ok';
  else if (state === 'offline' || state === 'install_failed') tone = 'bad';
  else if (['starting', 'installing', 'transferring'].includes(state)) tone = 'info';
  else if (['stopping', 'suspended', OUTAGE_STATE].includes(state)) tone = 'warn';
  return {
    ...partial,
    running,
    checking,
    tone,
    // `status.<key>` in the server i18n namespace. `offline` is written
    // "Stopped"; an unknown reading is "Checking…", never "Stopped".
    labelKey: checking ? 'status.checking' : `status.${state === 'offline' ? 'stopped' : state}`,
  };
}

/** The vocabulary the power buttons and the sidebar dot already understand. */
export function stateForPowerUi(derived) {
  if (!derived) return '';
  if (derived.checking) return '';
  // No power word for a server whose machine is away: the buttons are off.
  if (derived.kind === 'outage') return '';
  if (derived.kind === 'recorded' && derived.stale) return '';
  return derived.state;
}

/**
 * Whether a shutdown countdown may be shown, from the sleep block's own
 * `countdown` verdict. `sleeps_at` alone was not enough: after a restart the
 * previous boot's remaining minutes came back with the cached payload.
 *
 * @returns {{ show: boolean, reason: 'confirmed'|'players'|'unconfirmed'|'none',
 *             sleepsAt: string|null, playersActive: number|null }}
 */
export function countdownVerdict(sleep, { running = false } = {}) {
  const block = sleep?.countdown;
  const playersActive = block?.players_active ?? sleep?.players_active ?? null;
  if (!running || !sleep) return { show: false, reason: 'none', sleepsAt: null, playersActive };
  if (!block) {
    // A payload from before the countdown block existed: the absolute
    // deadline is the whole story, as it was.
    return { show: Boolean(sleep.sleeps_at), reason: sleep.sleeps_at ? 'confirmed' : 'none', sleepsAt: sleep.sleeps_at || null, playersActive };
  }
  const confidence = String(block.confidence || 'unconfirmed');
  if (confidence === 'players') return { show: false, reason: 'players', sleepsAt: null, playersActive };
  if (confidence === 'confirmed' && (block.sleeps_at || sleep.sleeps_at)) {
    return { show: true, reason: 'confirmed', sleepsAt: block.sleeps_at || sleep.sleeps_at, playersActive };
  }
  return { show: false, reason: 'unconfirmed', sleepsAt: null, playersActive };
}
