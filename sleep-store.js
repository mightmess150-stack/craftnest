/**
 * One reading of a server's sleep state, shared by every surface that shows it.
 *
 * The sidebar countdown, the start-queue line and the dashboard block each
 * kept a timer of their own on `portal/servers/{uuid}/sleep`, and the phone
 * sheet mounted the sidebar pair a second time. An open panel asked the same
 * question up to five times over, and kept asking in a tab nobody was looking
 * at. That route is the most frequent read on every database node.
 *
 * So the poll lives here, once per server. A surface subscribes and says how
 * often it wants an answer. The store keeps one timer at the shortest interval
 * any subscriber asks for, sends one request per tick, and hands every
 * subscriber the same response. It stops when the last subscriber leaves and
 * while the tab is hidden, and asks once when the tab is shown again.
 *
 * Every read here goes out as any other read does: within ten seconds of a
 * write it carries `Coritan-Read-After` and reads the primary database, so a
 * replica that has not applied a wake yet cannot put the old state back on
 * screen. One poller per server is what keeps those reads few.
 */
import { api } from '../api.js';

/** The cadence of a subscriber that names none. The surfaces name their own. */
export const DEFAULT_POLL_MS = 30000;

/**
 * `load` is injected, and timers with it, so the store's behaviour can be
 * driven from a test without a browser or a clock to wait on.
 */
export function createSleepStore(options = {}) {
  const {
    load,
    startTimer = (fn, ms) => setInterval(fn, ms),
    stopTimer = (id) => clearInterval(id),
    hidden = () => false,
  } = options;

  /** Server uuid → its subscribers, its timer and the request in flight. */
  const entries = new Map();

  function entryFor(uuid) {
    let entry = entries.get(uuid);
    if (!entry) {
      entry = { uuid, subs: new Map(), timer: null, timerMs: 0, inflight: null, asked: 0 };
      entries.set(uuid, entry);
    }
    return entry;
  }

  /** Drop an entry nobody watches and nothing is in flight for. */
  function forget(entry) {
    if (entry.subs.size || entry.inflight) return;
    if (entries.get(entry.uuid) === entry) entries.delete(entry.uuid);
  }

  function stopPolling(entry) {
    if (entry.timer == null) return;
    stopTimer(entry.timer);
    entry.timer = null;
    entry.timerMs = 0;
  }

  /** The shortest interval any subscriber asks for right now. */
  function wantedMs(entry) {
    let ms = Infinity;
    for (const sub of entry.subs.values()) ms = Math.min(ms, sub.intervalMs);
    return ms;
  }

  function tell(entry, { data, error }) {
    for (const sub of [...entry.subs.values()]) {
      try {
        if (error) sub.onError?.(error);
        else sub.listener(data);
      } catch {
        // One bad subscriber must not stop the rest from hearing it.
      }
    }
  }

  /**
   * Send one request. Only the newest one's answer reaches the subscribers:
   * a read that a `refresh()` overtook was sent before whatever the refresh
   * is about. The promise never rejects; it answers `{ data, error }`.
   */
  function ask(entry) {
    entry.asked += 1;
    const turn = entry.asked;
    const pending = Promise.resolve()
      .then(() => load(entry.uuid))
      .then((data) => ({ data, error: null }), (error) => ({ data: null, error: error || new Error('Request failed') }))
      .then((result) => {
        if (entry.inflight === pending) entry.inflight = null;
        if (turn === entry.asked) tell(entry, result);
        forget(entry);
        return result;
      });
    entry.inflight = pending;
    return pending;
  }

  function retune(entry) {
    if (!entry.subs.size || hidden()) {
      stopPolling(entry);
      return;
    }
    const ms = wantedMs(entry);
    if (entry.timer != null && entry.timerMs === ms) return;
    stopPolling(entry);
    entry.timerMs = ms;
    entry.timer = startTimer(() => {
      if (hidden()) {
        stopPolling(entry);
        return;
      }
      // An answer already on its way serves this tick too.
      if (!entry.inflight) ask(entry);
    }, ms);
  }

  /**
   * Hear every answer for `uuid`, asked for at least every `intervalMs`.
   *
   * A new subscriber gets a reading at once: the one in flight when there is
   * one, a request of its own otherwise. A surface whose cadence changes
   * subscribes again, which is also how it asks again when its state moves.
   * `onError` hears a failed read; most surfaces keep what they had.
   */
  function subscribe(uuid, listener, { intervalMs = DEFAULT_POLL_MS, onError } = {}) {
    if (!uuid || typeof listener !== 'function') return () => {};
    const entry = entryFor(uuid);
    const token = {};
    entry.subs.set(token, { listener, onError, intervalMs });
    if (!entry.inflight && !hidden()) ask(entry);
    retune(entry);
    return () => {
      entry.subs.delete(token);
      retune(entry);
      forget(entry);
    };
  }

  /**
   * Ask again now, for a wake, a power action or a state the daemon reported
   * a moment ago. Every subscriber hears the answer, and a poll already in
   * flight is not waited for: it was sent before that happened. Answers the
   * response, or null when the read failed.
   */
  function refresh(uuid) {
    if (!uuid || typeof load !== 'function') return Promise.resolve(null);
    return ask(entryFor(uuid)).then((result) => result.data);
  }

  /**
   * The tab was hidden or shown. A hidden tab stops asking. A tab coming back
   * asks once, at once, for whatever happened while it was not looking, and
   * takes up its cadence again.
   */
  function revisit() {
    for (const entry of [...entries.values()]) {
      const paused = entry.timer == null;
      retune(entry);
      if (paused && entry.timer != null && !entry.inflight) ask(entry);
    }
  }

  return {
    subscribe,
    refresh,
    revisit,
    subscriberCount: (uuid) => entries.get(uuid)?.subs.size ?? 0,
    pollMs: (uuid) => entries.get(uuid)?.timerMs ?? 0,
  };
}

function loadSleep(uuid) {
  return api.get(`portal/servers/${uuid}/sleep`);
}

export const sleepStore = createSleepStore({
  load: loadSleep,
  hidden: () => typeof document !== 'undefined' && document.hidden === true,
});

/** Hear the sleep state of `uuid`; answers the way to stop. */
export function subscribeSleep(uuid, listener, options) {
  return sleepStore.subscribe(uuid, listener, options);
}

/** Ask again now. Call this after a wake or a power action. */
export function refreshSleep(uuid) {
  return sleepStore.refresh(uuid);
}

// Attached once, at import, and only in a browser: the store is imported by
// tests too, and there it is driven by hand.
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => sleepStore.revisit());
}
