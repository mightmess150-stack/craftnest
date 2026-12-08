/**
 * What keeps a staff page current: `usePoll` for a list or a set of tiles,
 * and `useInboxStream` for the support inbox, which listens on the chat
 * socket and leaves polling to the page while the socket is down.
 *
 * A poll never runs while the tab is hidden, and a socket that closes is
 * retried on a backoff (1s, doubling to 15s). Both stop when the page goes,
 * and the socket closes on `pagehide` so the back button can restore the
 * page.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import { getStaffToken, isStaffLoggedIn } from '../staff-auth.js';
import { staffApi } from '../staff-api.js';
import { getAudience } from './staff-view.js';
import { fetchInto, lastError, peek, publish, subscribe } from './panel-resource.js';
import { readIsFresh } from './staff-writes.js';

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/** The longest a failing poll waits between tries, in units of its own interval. */
const POLL_BACKOFF_MAX = 8;
/** The quickest a poll re-asks after the tab returns: a poll that ran this recently is not repeated. */
const FRESH_MS = 1000;

/** The wait before the next poll: the interval, doubled for each failure in a row, held at eight times it. */
export function pollDelay(interval, failures) {
  const n = Math.max(0, Number(failures) || 0);
  return interval * Math.min(POLL_BACKOFF_MAX, 2 ** n);
}

/**
 * What a poll reads, as a name the shared cache (`lib/panel-resource.js`)
 * holds: `named` when the page sets one (`inbox:queue:all`), else who is
 * asking and the loader's own text. A loader that reads something its text
 * does not show (a filter in a closure) names its read by hand.
 */
function pollKey(load, named) {
  return named ? `staff:${named}` : `staff:${getAudience()}:poll:${String(load)}`;
}

/**
 * How long the answer the cache holds for `key` stays good for a poll of
 * `interval` ms: the rest of the interval when the answer is younger than
 * that and nothing has been written since it was read, else 0 (ask now).
 */
export function pollGoodFor(key, interval, now = Date.now()) {
  if (!readIsFresh(key, interval)) return 0;
  return Math.max(0, interval - (now - peek(key).at));
}

/**
 * Ask `load()` now and then every `interval` ms (15s unless told), and keep
 * every answer in the cache under `key`. A page that was open before draws
 * what it read last time in its first frame, then updates in place when the
 * next answer lands, so a live page shows no skeleton for something seen a
 * moment ago and nothing moves when the answer is the same.
 * Answers `{ data, error, loading, updatedAt, reload }`:
 *
 *   - `loading` is true until the first answer or error for this key lands,
 *     and never for a key the cache already holds;
 *   - `data` keeps the last good answer while a later poll fails, and `error`
 *     holds that failure's text until the next answer;
 *   - a new `key` keeps the last answer on screen (`loading` true) until the
 *     answer for the new key lands, and asks for it at once;
 *   - a tick that falls while the tab is hidden is skipped, and the poll
 *     asks once more as soon as the tab is visible;
 *   - after an error the wait doubles each time, to eight times the interval;
 *   - `enabled={false}` stops everything and keeps the data;
 *   - `reload()` asks at once and answers when that ask settles.
 *
 * A poll with a `key` shares the read with everything else on that key. It
 * asks through the cache's own flight (`fetchInto`), so two polls on one key,
 * or a poll and a `useLoad`, make one request and draw one answer. An answer
 * younger than the interval, with no write since (`lib/staff-writes.js`), is
 * the one the next tick would fetch, so the poll draws it and waits out the
 * rest of the interval: a page opened again, a tab shown again and a second
 * poll on the key all ask nothing until the answer is that old. `reload()`
 * always asks. A poll without a `key` keeps to itself: it asks on mount and
 * on every tick, and only its own page draws what it reads.
 *
 * A slow answer that arrives after a newer one is dropped.
 */
export function usePoll(load, { interval = 15000, enabled = true, key: named } = {}) {
  const key = pollKey(load, named);
  const shared = Boolean(named);
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState({ key: null, text: '' });
  const loadRef = useRef(load);
  loadRef.current = load;
  const keyRef = useRef(key);
  keyRef.current = key;
  const sharedRef = useRef(shared);
  sharedRef.current = shared;
  const intervalRef = useRef(interval);
  intervalRef.current = interval;
  const gen = useRef(0);
  const alive = useRef(true);
  const failures = useRef(0);
  const timer = useRef(0);
  const lastRun = useRef(0);
  const inflight = useRef(null);
  const last = useRef(null);

  /** How long the cached answer for this poll's key stays good, in ms; 0 when the poll should ask now. Only a named poll shares. */
  const goodFor = () => (sharedRef.current ? pollGoodFor(keyRef.current, intervalRef.current) : 0);

  const run = useCallback((force = false) => {
    const mine = ++gen.current;
    const asked = keyRef.current;
    lastRun.current = Date.now();
    // With a key the cache makes the request: an ask already in the air for it is joined, and `force`
    // (a reload) starts a new one. Without a key the poll asks for itself and puts its answer in.
    const ask = sharedRef.current
      ? fetchInto(asked, () => loadRef.current(), { force })
      : Promise.resolve().then(() => loadRef.current()).then((data) => {
        if (alive.current && mine === gen.current) publish(asked, data);
      });
    const p = ask
      .then(() => {
        if (!alive.current || mine !== gen.current) return;
        failures.current = 0;
        setFailed((f) => (f.key ? { key: null, text: '' } : f));
        redraw((n) => n + 1);
      })
      .catch((err) => {
        if (!alive.current || mine !== gen.current) return;
        failures.current += 1;
        const text = String(err?.detail ?? err?.message ?? err ?? 'Could not load');
        setFailed({ key: asked, text });
      })
      .finally(() => { if (inflight.current === p) inflight.current = null; });
    inflight.current = p;
    return p;
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // Another page's answer under the same key is drawn too. When the cache is emptied (the storefront's own
  // sign-in events do it, and the console mints one when it opens) the poll reads at once instead of
  // leaving the page without an answer until its next tick. A failed ask is not an emptied cache: the
  // backoff retries it.
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  useEffect(() => subscribe(key, () => {
    redraw((n) => n + 1);
    if (enabledRef.current && !peek(key) && !inflight.current && !lastError(key) && alive.current && isStaffLoggedIn() && !hidden()) run();
  }), [key]);

  useEffect(() => {
    if (!enabled) return undefined;
    let stopped = false;
    const schedule = (wait = pollDelay(interval, failures.current)) => {
      clearTimeout(timer.current);
      if (stopped) return;
      timer.current = setTimeout(tick, wait);
    };
    const tick = async () => {
      if (stopped) return;
      // A hidden tab asks nothing; the visibility handler asks once when it is back.
      if (hidden()) { schedule(); return; }
      // Someone else on the key asked a moment ago: that answer is this tick's too.
      const good = goodFor();
      if (good > 0) {
        // It also ends a failure this poll was still showing.
        failures.current = 0;
        setFailed((f) => (f.key ? { key: null, text: '' } : f));
        schedule(good);
        return;
      }
      await run();
      schedule();
    };
    const onVisible = () => {
      if (stopped || hidden()) return;
      if (Date.now() - lastRun.current < FRESH_MS) return;
      clearTimeout(timer.current);
      tick();
    };
    // A change of interval (the socket came up) restarts the clock without asking again.
    if (Date.now() - lastRun.current < FRESH_MS) schedule();
    else tick();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, interval, run]);

  const asking = useRef(key);
  useEffect(() => {
    if (asking.current === key) return;
    asking.current = key;
    // A key read less than an interval ago is drawn as it is; the clock above asks when it is due.
    if (goodFor() > 0) return;
    if (enabled && !hidden()) run();
  }, [key]);

  const known = peek(key);
  if (known) last.current = known.data;
  const error = failed.key === key ? failed.text : '';
  const stamp = known?.at || 0;
  const updatedAt = useMemo(() => (stamp ? new Date(stamp) : null), [stamp]);
  const reload = useCallback(() => run(true), [run]);
  return {
    data: known ? known.data : last.current,
    error,
    loading: Boolean(enabled) && !known && !error,
    updatedAt,
    reload,
  };
}

// --- the inbox socket ------------------------------------------------------------------------

const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 15000;
/** The server pings every 30s; this much silence means the socket is dead whatever its state says. */
const SILENCE_LIMIT_MS = 75000;
const WATCHDOG_MS = 10000;

/**
 * What the socket sends that is not news: keep-alives, acknowledgements and
 * typing. Typing reaches only a page that follows that ticket (`isHeard`);
 * the inbox list has nothing to do with it.
 */
const QUIET_FRAMES = new Set(['ping', 'pong', 'typing', 'inbox_subscribed', 'subscribed', 'unsubscribed', 'room_subscribed', 'session_ended', 'error']);

/** The delay before reconnect attempt `n` (0 is the first): 1s, 2s, 4s, 8s, then 15s. */
export function reconnectDelay(n) {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.max(0, Number(n) || 0));
}

/** Whether a frame from the socket means the inbox changed. Anything that is not a keep-alive, an acknowledgement or typing does. */
export function isInboxNews(frame) {
  return Boolean(frame && typeof frame === 'object' && typeof frame.type === 'string' && !QUIET_FRAMES.has(frame.type));
}

/** A ticket id as the socket takes it: a positive whole number, or null. */
export function ticketId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** The frames that move the socket from following ticket `from` to following ticket `to`; either may be empty. */
export function followFrames(from, to) {
  const before = ticketId(from);
  const after = ticketId(to);
  if (before === after) return [];
  const frames = [];
  if (before != null) frames.push({ type: 'unsubscribe', conversation_id: before });
  if (after != null) frames.push({ type: 'subscribe', conversation_id: after });
  return frames;
}

/** Whether the page gets a frame while the socket follows ticket `following` (or none): typing only for that ticket, the rest as `isInboxNews` says. */
export function isHeard(frame, following = null) {
  if (frame && frame.type === 'typing') return following != null && ticketId(frame.conversation_id) === ticketId(following);
  return isInboxNews(frame);
}

function socketUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/ws/chat?org_token=${encodeURIComponent(getStaffToken() || '')}`;
}

/** The close code for a member whose role does not answer tickets: the server will not change its mind, so the page polls and the socket stays shut. */
const CLOSE_DENIED = 4003;
/** Authentication failed (4001) or the session ended (4008): the token is renewed by any staff call before the socket comes back. */
const CLOSE_RENEW = [4001, 4008];

/**
 * Listen for ticket news. Opens `/ws/chat` with the staff token, sends
 * `subscribe_inbox`, and calls `onEvent(frame)` for every frame that means a
 * ticket changed. The server's own is `inbox_changed` (`conversation_id`,
 * null when the member may not read the ticket, `reason` new, assignment,
 * status or message, `org_id`); `new_message`, `conversation_updated`,
 * `new_conversation_in_queue`, `request_updated` and any event the server
 * adds count too, so a page may reload on all of them and read `frame.type`
 * when it wants to say more. With `conversationId` the page also follows
 * that ticket: once the inbox is subscribed the hook sends `subscribe` for
 * it (and `unsubscribe` for the one before when the id changes, or none
 * when it clears), and its `typing`, `new_message`, `conversation_updated`
 * and `request_updated` frames come to `onEvent` too. A `typing` frame for
 * any other ticket is dropped, and a page that follows none never sees one.
 * Answers `{ live, reconnecting, lastEventAt }`:
 * `live` is true while the socket is subscribed; while it is false the page
 * keeps its own poll. A socket error, a refusal or silence puts `live` back
 * to false and starts the retry on its backoff; a tab that is hidden does
 * not retry until it is visible again. A role the server turns away (close
 * code 4003) is not retried.
 */
export function useInboxStream({ onEvent, enabled = true, conversationId = null } = {}) {
  const [state, setState] = useState({ live: false, reconnecting: false, lastEventAt: null });
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const wanted = useRef(null);
  wanted.current = ticketId(conversationId);
  const follow = useRef(null);

  useEffect(() => {
    if (!enabled || typeof WebSocket === 'undefined' || !getStaffToken()) return undefined;
    let ws = null;
    let stopped = false;
    let attempt = 0;
    let retry = 0;
    let watchdog = 0;
    let lastFrame = 0;
    let subscribed = false;
    let following = null;

    const set = (patch) => setState((s) => ({ ...s, ...patch }));

    const closeSocket = () => {
      clearInterval(watchdog);
      const old = ws;
      ws = null;
      if (old) {
        old.onopen = null;
        old.onmessage = null;
        old.onerror = null;
        old.onclose = null;
        try { old.close(); } catch { /* already closed */ }
      }
    };

    const send = (frame) => {
      try { ws?.send(JSON.stringify(frame)); } catch { /* closing */ }
    };

    // Brings the ticket the socket follows in line with the one the page wants.
    const syncTicket = () => {
      if (!ws || !subscribed) return;
      for (const frame of followFrames(following, wanted.current)) send(frame);
      following = wanted.current;
    };
    follow.current = syncTicket;

    const scheduleRetry = () => {
      clearTimeout(retry);
      if (stopped) return;
      set({ live: false, reconnecting: true });
      if (hidden()) return;
      retry = setTimeout(connect, reconnectDelay(attempt));
      attempt += 1;
    };

    const lost = (event) => {
      closeSocket();
      if (stopped) return;
      if (event?.code === CLOSE_DENIED) {
        set({ live: false, reconnecting: false });
        return;
      }
      if (CLOSE_RENEW.includes(event?.code)) {
        set({ live: false, reconnecting: true });
        Promise.resolve(staffApi('staff/auth/me')).catch(() => {}).then(() => { if (!stopped) scheduleRetry(); });
        return;
      }
      scheduleRetry();
    };

    function connect() {
      if (stopped) return;
      clearTimeout(retry);
      closeSocket();
      subscribed = false;
      following = null;
      try {
        ws = new WebSocket(socketUrl());
      } catch {
        scheduleRetry();
        return;
      }
      const mine = ws;
      lastFrame = Date.now();
      mine.onopen = () => {
        if (mine !== ws) return;
        lastFrame = Date.now();
        mine.send(JSON.stringify({ type: 'subscribe_inbox' }));
      };
      mine.onmessage = (e) => {
        if (mine !== ws) return;
        lastFrame = Date.now();
        let frame = null;
        try { frame = JSON.parse(e.data); } catch { return; }
        if (frame?.type === 'ping') {
          try { mine.send(JSON.stringify({ type: 'pong' })); } catch { /* closing */ }
          return;
        }
        if (frame?.type === 'inbox_subscribed') {
          attempt = 0;
          subscribed = true;
          set({ live: true, reconnecting: false });
          syncTicket();
          return;
        }
        // An error before the subscription is a refusal: the page polls until the socket is good.
        if (frame?.type === 'error' && !subscribed) {
          set({ live: false });
          return;
        }
        if (!isHeard(frame, following)) return;
        // Typing is a ticket's own business: it is not a change to show as fresh.
        if (frame.type !== 'typing') set({ lastEventAt: new Date() });
        handler.current?.(frame);
      };
      mine.onerror = () => { if (mine === ws) lost(); };
      mine.onclose = (e) => { if (mine === ws) lost(e); };
      clearInterval(watchdog);
      watchdog = setInterval(() => {
        if (ws && Date.now() - lastFrame > SILENCE_LIMIT_MS) lost();
      }, WATCHDOG_MS);
    }

    const onVisible = () => {
      if (stopped || hidden()) return;
      if (!ws) { attempt = 0; connect(); }
    };
    // The back button restores a page only when nothing holds a socket open.
    const onHide = () => { closeSocket(); clearTimeout(retry); set({ live: false }); };
    const onShow = (e) => { if (e.persisted && !stopped) { attempt = 0; connect(); } };

    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    return () => {
      stopped = true;
      follow.current = null;
      clearTimeout(retry);
      closeSocket();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      set({ live: false, reconnecting: false });
    };
  }, [enabled]);

  useEffect(() => { follow.current?.(); }, [conversationId]);

  return state;
}
