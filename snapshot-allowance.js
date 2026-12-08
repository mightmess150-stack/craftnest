/**
 * One reading of the account's snapshot allowance, shared by every surface
 * that shows it.
 *
 * The Snapshots view used to render the retention warning ("the oldest will
 * be removed on … unless you delete one or add storage") on its own, from a
 * meter that view fetched for itself. A customer who never opened that tab
 * never saw the clock running on their data. The server list shows it now, on
 * every tab, and the two views and the per-server tab all read the meter from
 * here, so a snapshot deleted on one of them moves the warning on the others
 * without each keeping its own copy of the same number.
 *
 * Unlike `services-store.js` this does not poll. The allowance changes when
 * the customer deletes a snapshot, buys storage or changes plan, and every
 * one of those goes through code that asks again here. It also changes when
 * the nightly sweep runs, which a mount-time refresh catches up with.
 */
import { api, isAbortError } from '../api.js';
import { isLoggedIn, onAuthChange } from '../auth.js';

/** A mount refetches only what is older than this. */
export const STALE_MS = 8000;

/**
 * Whether two readings say the same thing.
 *
 * The Snapshots view polls, and every answer is a new object. Handing that to
 * subscribers would repaint the server list on the cadence for no news.
 */
export function sameReading(before, after) {
  if (before === after) return true;
  if (!before || !after) return false;
  try {
    return JSON.stringify(before) === JSON.stringify(after);
  } catch {
    return false;
  }
}

/**
 * `load` is injected so the store can be driven from a test without a browser.
 */
export function createSnapshotAllowanceStore(options = {}) {
  const {
    load,
    now = () => Date.now(),
    authed = () => true,
  } = options;

  const listeners = new Set();
  let reading = null;
  let loadedAt = 0;
  let inflight = null;

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(reading);
      } catch {
        // One bad subscriber must not stop the rest from hearing it.
      }
    }
  }

  function accept(data) {
    return data && typeof data === 'object' ? data : null;
  }

  /**
   * Ask again now.
   *
   * Rejects when the request fails, and keeps the last reading when it does:
   * a warning that was true a moment ago is better than a blank where the
   * warning was. Callers who only want the number catch and move on.
   */
  function refresh() {
    if (!authed()) return Promise.resolve(reading);
    if (typeof load !== 'function') return Promise.resolve(reading);
    if (inflight) return inflight;
    const pending = Promise.resolve()
      .then(() => load())
      .then((data) => {
        if (inflight !== pending) return reading;
        const next = accept(data);
        loadedAt = now();
        if (!sameReading(reading, next)) {
          reading = next;
          emit();
        }
        return reading;
      })
      .catch((err) => {
        if (inflight !== pending || isAbortError(err)) return reading;
        throw err;
      })
      .finally(() => {
        if (inflight === pending) inflight = null;
      });
    inflight = pending;
    return pending;
  }

  /** Ask only if what we hold is older than `maxAge`, or we hold nothing. */
  function ensure({ maxAge = STALE_MS } = {}) {
    if (!authed()) return Promise.resolve(reading);
    if (inflight) return inflight;
    if (loadedAt > 0 && now() - loadedAt < maxAge) return Promise.resolve(reading);
    return refresh();
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  /** A different customer must not inherit this one's allowance. */
  function reset() {
    inflight = null;
    loadedAt = 0;
    if (reading !== null) {
      reading = null;
      emit();
    }
  }

  return {
    subscribe,
    snapshot: () => reading,
    loadedAt: () => loadedAt,
    refresh,
    ensure,
    reset,
    subscriberCount: () => listeners.size,
  };
}

export const snapshotAllowanceStore = createSnapshotAllowanceStore({
  load: () => api.get('portal/snapshots/allowance'),
  authed: () => isLoggedIn(),
});

/** Ask again now, after a delete, a lock, a storage order or a plan change. */
export function refreshSnapshotAllowance() {
  return snapshotAllowanceStore.refresh();
}

/** The reading we hold, refetched first if it is stale. */
export function ensureSnapshotAllowance(options) {
  return snapshotAllowanceStore.ensure(options);
}

// ── browser wiring ─────────────────────────────────────────────────────────
//
// Attached once, at import, and only in a browser: the store is imported by
// tests too, and there it is driven by hand.

if (typeof window !== 'undefined') {
  // As in `services-store.js`: a rotated token is the same customer, so only
  // a change of signed-in state resets the reading.
  let signedIn = isLoggedIn();
  onAuthChange(({ loggedIn }) => {
    if (loggedIn === signedIn) return;
    signedIn = loggedIn;
    snapshotAllowanceStore.reset();
  });
}
