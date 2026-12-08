/**
 * One reading of the customer's services, shared by every surface that shows
 * them.
 *
 * The navbar used to fetch `portal/services` once, when it mounted, and never
 * again, so everything it showed after that went stale. A server deleted from
 * its panel stayed in the Servers dropdown. A server whose invoice had just
 * been paid still read "Waiting for payment" while the same server on
 * `/servers` read Active, because that page kept a second copy of the same
 * list on a fifteen-second poll. Two surfaces on screen at once disagreed with
 * each other, and the only way to settle it was a full page reload, which is
 * the one thing a single-page app exists to make unnecessary.
 *
 * So the list lives here, once. Surfaces subscribe; the store asks while
 * somebody is watching, faster while something is still being built or torn
 * down, and again when the tab comes back or the route changes. A write does
 * not wait to be noticed by a poll: a cancel folds in what it answered at
 * once, and anything that settles an invoice says so.
 */
import { api, isAbortError } from '../api.js';
import { isLoggedIn, onAuthChange } from '../auth.js';
import { DELETING_STATUS, isEndedService, isServerService } from './service-state.js';

/**
 * How often to ask, in milliseconds.
 *
 * A service that is mid-build moves on its own, but in minutes rather than in
 * seconds, and this endpoint is not cheap: it takes a write session and
 * several queries per service. One that is active or suspended will not move
 * until somebody does something, and that something refreshes this store
 * itself, so the idle cadence only has to catch what happened in another tab
 * or from support.
 */
export const SETTLING_POLL_MS = 8000;
export const IDLE_POLL_MS = 20000;
export const WATCH_POLL_MS = 3000;
/** How long after a write we assume the platform is still mid-flight. */
export const WATCH_MS = 45000;
/** A navigation refetches only what is older than this. */
export const STALE_MS = 8000;
/**
 * How long what a cancel answered outranks a read that says otherwise.
 *
 * The refresh after a cancel reads the primary, so the next answer normally
 * agrees and this never matters. It is here for the read that lands
 * mid-commit: a server the customer has just deleted must not flicker back to
 * Running in the navbar before it settles on being deleted.
 */
export const CANCEL_FLOOR_MS = 60000;
/** Consecutive failures stretch the cadence by this much, at most. */
export const MAX_BACKOFF = 8;

/**
 * Statuses on their way somewhere without anyone's help. A server being
 * deleted is one: the terminate job ends it, and the list has to notice when
 * it has, since that is when it leaves.
 */
export const SETTLING_STATUSES = new Set([
  'pending',
  'provisioning',
  'installing',
  'installed',
  'busy',
  DELETING_STATUS,
]);

function lower(value) {
  return String(value || '').toLowerCase();
}

export function isSettlingService(service) {
  return SETTLING_STATUSES.has(lower(service?.status));
}

export function pollIntervalFor(items, { watching = false, failures = 0 } = {}) {
  const base = watching
    ? WATCH_POLL_MS
    : ((items || []).some(isSettlingService) ? SETTLING_POLL_MS : IDLE_POLL_MS);
  return base * Math.min(2 ** Math.max(0, failures), MAX_BACKOFF);
}

/** Every shape `portal/services` has been seen to answer with. */
export function asServiceList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.services)) return data.services;
  if (Array.isArray(data?.servers)) return data.servers;
  return [];
}

/**
 * The customer's servers: everything that has not ended and is a server.
 *
 * `pending_termination` stays: that server still exists until the terminate
 * job has removed it, and the list says it is being deleted rather than
 * dropping it early. Floating IPs, mail and other non-server products come
 * back from the same endpoint and are not servers; they have their own tab
 * (`/servers?tab=networking`) and pages.
 */
export function ownServers(items) {
  return (items || []).filter((service) => !isEndedService(service) && isServerService(service));
}

/**
 * Whether two payloads say the same thing.
 *
 * Handing subscribers a new array every poll would re-render the list, and
 * with it tear down and reopen the Wings sockets behind its live stats,
 * several times a minute for no new information.
 */
export function sameServices(before, after) {
  if (before === after) return true;
  if (!Array.isArray(before) || !Array.isArray(after)) return false;
  if (before.length !== after.length) return false;
  try {
    return JSON.stringify(before) === JSON.stringify(after);
  } catch {
    return false;
  }
}

/**
 * What a surface renders, and nothing else.
 *
 * When the store last asked is deliberately not in here. It moves on every
 * poll, so a snapshot carrying it would look different every time and repaint
 * lists that have not changed.
 */
const EMPTY = { items: null, error: null, loading: false };

/**
 * `load` is injected, and timers with it, so the store's behaviour can be
 * driven from a test without a browser or a clock to wait on.
 */
export function createServicesStore(options = {}) {
  const {
    load,
    now = () => Date.now(),
    startTimer = (fn, ms) => setInterval(fn, ms),
    stopTimer = (id) => clearInterval(id),
    authed = () => true,
    hidden = () => false,
  } = options;

  const listeners = new Set();
  /**
   * Subscribers that are actually showing the list, as opposed to the navbar,
   * which only has to be right when somebody looks at it.
   *
   * Without this the bar would poll a costly endpoint every twenty seconds
   * behind the pricing page, for a menu nobody has opened. It opens with a
   * refresh instead, and hears every update the pages that do poll produce.
   */
  const pollers = new Set();
  /** Service id → the status a cancel answered, and until when it stands. */
  const floors = new Map();

  let state = EMPTY;
  let inflight = null;
  let controller = null;
  let loadedAt = 0;
  let watchUntil = 0;
  let failures = 0;
  let timer = null;
  let timerMs = 0;

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch {
        // One bad subscriber must not stop the rest from hearing it.
      }
    }
  }

  function put(next) {
    const merged = { ...state, ...next };
    if (Object.keys(merged).every((key) => merged[key] === state[key])) return;
    state = merged;
    emit();
  }

  function floorOf(id) {
    if (id == null) return null;
    const floor = floors.get(String(id));
    if (!floor) return null;
    if (floor.until <= now()) {
      floors.delete(String(id));
      return null;
    }
    return floor;
  }

  /**
   * A row as the customer's own cancel left it.
   *
   * A read that still says `active` is older than the cancel and loses to it,
   * even after one read has agreed: a replica can lag behind the primary that
   * agreed. Once the row has ended there is nothing left to hold.
   */
  function floored(row) {
    const floor = floorOf(row?.id);
    if (!floor) return row;
    if (isEndedService(row)) {
      floors.delete(String(row.id));
      return row;
    }
    return lower(row.status) === floor.status ? row : { ...row, status: floor.status };
  }

  /** Filter a fresh payload through what we know the customer has just done. */
  function accept(rows) {
    const kept = rows.map(floored);
    for (const key of [...floors.keys()]) {
      // Absent means the platform has caught up and dropped the row itself.
      if (!rows.some((candidate) => String(candidate?.id) === key)) floors.delete(key);
    }
    return sameServices(state.items, kept) ? state.items : kept;
  }

  function stopPolling() {
    if (timer == null) return;
    stopTimer(timer);
    timer = null;
    timerMs = 0;
  }

  function retune() {
    const watching = watchUntil > now();
    if ((!pollers.size && !watching) || hidden() || !authed()) {
      stopPolling();
      return;
    }
    const ms = pollIntervalFor(state.items, { watching, failures });
    if (timer != null && timerMs === ms) return;
    stopPolling();
    timerMs = ms;
    timer = startTimer(() => {
      if (hidden()) {
        stopPolling();
        return;
      }
      refresh({ force: true, idle: true });
    }, ms);
  }

  /**
   * Whether a poll may read a replica.
   *
   * Only a timer tick with nothing recently written qualifies. Every other
   * read must see that write, so it reads the primary: the first load, a
   * navigation, a tab coming back, and above all the refresh a write asks for.
   * While the store is watching after a write, the timer's own ticks do too.
   */
  function idleRead(idle) {
    return Boolean(idle) && watchUntil <= now();
  }

  function abort() {
    if (!controller) return;
    try {
      controller.abort();
    } catch {
      // An environment without AbortController still gets the newer answer;
      // the superseded one is discarded when it lands.
    }
    controller = null;
    inflight = null;
  }

  function refresh({ force = false, idle = false } = {}) {
    if (!authed()) return Promise.resolve(state.items);
    if (typeof load !== 'function') return Promise.resolve(state.items);
    if (inflight) {
      if (!force) return inflight;
      // A poll already in flight was issued before whatever just happened, so
      // its answer is not worth waiting for.
      abort();
    }
    controller = typeof AbortController === 'function' ? new AbortController() : null;
    const signal = controller ? controller.signal : undefined;
    const eventual = idleRead(idle);
    // Only the first load is worth telling anyone about. A background poll
    // that flipped a `loading` flag would repaint every list on the cadence.
    if (state.items == null) put({ loading: true });
    const pending = Promise.resolve()
      .then(() => load({ signal, eventual }))
      .then((data) => {
        if (inflight !== pending) return state.items;
        const items = accept(asServiceList(data));
        failures = 0;
        loadedAt = now();
        put({ items, error: null, loading: false });
        retune();
        return items;
      })
      .catch((err) => {
        if (inflight !== pending || isAbortError(err)) return state.items;
        failures += 1;
        put({ error: err || new Error('Request failed'), loading: false });
        retune();
        return state.items;
      })
      .finally(() => {
        if (inflight === pending) {
          inflight = null;
          controller = null;
        }
      });
    inflight = pending;
    return pending;
  }

  /** Ask only if what we hold is older than `maxAge`. */
  function ensure({ maxAge = STALE_MS } = {}) {
    if (!authed()) return Promise.resolve(state.items);
    if (inflight) return inflight;
    if (state.items != null && now() - loadedAt < maxAge) {
      return Promise.resolve(state.items);
    }
    return refresh({ force: true });
  }

  /** Keep the fast cadence for a while: something is mid-flight. */
  function watch(ms = WATCH_MS) {
    watchUntil = Math.max(watchUntil, now() + ms);
    retune();
  }

  /**
   * A service the customer has just cancelled, as the cancel answered.
   *
   * Nothing is hidden. A server being deleted still exists until the
   * terminate job has removed it, so every surface says "being deleted" now,
   * not at the next poll, and the fast cadence holds until the row reads
   * terminated and leaves the list. A server the cancel moved onto the free
   * plan is not being deleted at all; the refresh says what it is now.
   */
  function noteCancelled(id, result) {
    if (id == null) return Promise.resolve(state.items);
    if (!result?.moved_to_free) {
      const status = lower(result?.status) || DELETING_STATUS;
      floors.set(String(id), { status, until: now() + CANCEL_FLOOR_MS });
      if (state.items) {
        const items = state.items.map(floored);
        if (!sameServices(state.items, items)) put({ items });
      }
    }
    watch();
    return refresh({ force: true });
  }

  /**
   * Fold in a single row somebody else has just read.
   *
   * A page that loads `portal/services/{id}` knows something newer than the
   * list does; there is no reason for the navbar to wait for its own poll to
   * find out.
   */
  function merge(incoming) {
    if (!incoming || incoming.id == null || state.items == null) return;
    const row = floored(incoming);
    if (isEndedService(row)) {
      const without = state.items.filter((item) => String(item?.id) !== String(row.id));
      if (without.length !== state.items.length) put({ items: without });
      return;
    }
    let found = false;
    const items = state.items.map((item) => {
      if (String(item?.id) !== String(row.id)) return item;
      found = true;
      return { ...item, ...row };
    });
    if (!found) items.push(row);
    if (!sameServices(state.items, items)) {
      put({ items });
      retune();
    }
  }

  /**
   * `poll` says whether this subscriber is showing the list and so wants it
   * kept live, or is merely along for the ride like the navbar.
   */
  function subscribe(listener, { poll = true } = {}) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    if (poll) pollers.add(listener);
    try {
      listener(state);
    } catch {
      // As above: a throwing subscriber is its own problem.
    }
    ensure();
    retune();
    return () => {
      listeners.delete(listener);
      pollers.delete(listener);
      retune();
    };
  }

  /** A different customer must not inherit this one's servers. */
  function reset() {
    abort();
    floors.clear();
    failures = 0;
    watchUntil = 0;
    loadedAt = 0;
    state = EMPTY;
    emit();
    retune();
  }

  return {
    subscribe,
    snapshot: () => state,
    servers: () => ownServers(state.items),
    refresh,
    ensure,
    watch,
    noteCancelled,
    merge,
    reset,
    retune,
    subscriberCount: () => listeners.size,
    pollingCount: () => pollers.size,
    pollMs: () => timerMs,
  };
}

/**
 * An idle poll tells the API it may answer from a replica; the API still
 * heals a page that needs it on the primary. Everything else reads the
 * primary, which is the default and what a client that has just written must.
 */
function loadServices({ signal, eventual }) {
  return api.get('portal/services', {
    signal,
    ...(eventual ? { query: { consistency: 'eventual' } } : {}),
  });
}

export const servicesStore = createServicesStore({
  load: ({ signal, eventual }) => loadServices({ signal, eventual }),
  authed: () => isLoggedIn(),
  hidden: () => typeof document !== 'undefined' && document.hidden === true,
});

/** Ask again now. Call this after an order, a payment, a plan change or a cancel. */
export function refreshServices(options) {
  return servicesStore.refresh({ force: true, ...(options || {}) });
}

/** Something is mid-flight; keep the fast cadence for a while. */
export function watchServices(ms) {
  servicesStore.watch(ms);
}

/** A service the customer has just cancelled, with what the cancel answered. */
export function noteServiceCancelled(id, result) {
  return servicesStore.noteCancelled(id, result);
}

/** A single row read elsewhere, folded into the shared list. */
export function mergeService(row) {
  servicesStore.merge(row);
}

// ── browser wiring ─────────────────────────────────────────────────────────
//
// Attached once, at import, and only in a browser: the store is imported by
// tests too, and there it is driven by hand.

if (typeof window !== 'undefined') {
  // A staff page shows no services, so nothing here reads them while the
  // console is on screen. The session the console mints for its own member
  // is the same customer's, and the first storefront page it opens reads them.
  const inStaffConsole = () => /^\/staff(\/|$)/.test(window.location.pathname);
  const ensureOffStaff = (options) => {
    if (!inStaffConsole()) servicesStore.ensure(options);
  };
  // A hidden tab stops asking; a tab coming back has to catch up on whatever
  // happened while it was not looking.
  const revisit = () => {
    servicesStore.retune();
    if (document.visibilityState === 'visible') ensureOffStaff();
  };
  document.addEventListener('visibilitychange', revisit);
  window.addEventListener('focus', revisit);
  window.addEventListener('online', () => ensureOffStaff({ maxAge: 0 }));
  // The router dispatches `popstate` for its own navigations as well, so this
  // covers moving between pages inside the app.
  window.addEventListener('popstate', () => ensureOffStaff());
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) ensureOffStaff({ maxAge: 0 });
  });
  // A rotated access token is the same customer, and `onAuthChange` reports it
  // the same way it reports a sign-in. Resetting on it would blank the bar and
  // refetch on every 401 the API refreshes through, which is the mistake
  // `auth.js` warns about where it distinguishes the two.
  let signedIn = isLoggedIn();
  // The storefront session the staff console mints for its own member is
  // `quiet`: the first storefront page that asks reads the services (the
  // `popstate` above).
  onAuthChange(({ loggedIn, quiet }) => {
    if (loggedIn === signedIn) return;
    signedIn = loggedIn;
    if (quiet) return;
    servicesStore.reset();
    if (loggedIn) servicesStore.ensure({ maxAge: 0 });
  });
}
