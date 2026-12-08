/**
 * A module that only a click needs (a form, a dialog, a bulk bar) is fetched
 * on first use, so the page that holds the button does not pay for it up
 * front. `useLazy(key, load)` hands back the module once it is in; `ready()`
 * fetches it and resolves to the module, or to null when it did not arrive,
 * so a handler can `await` it and then open the dialog. `busy` is true while
 * the fetch runs, for the control's own loading state. Modules stay cached
 * across pages by `key`.
 *
 * `warmWhenIdle([[key, load], ...])` fetches the same modules ahead of the
 * click, one at a time, once the browser has nothing else to do, so the
 * first use is as quick as the second and the warm-up never competes with
 * what the page itself is reading.
 *
 * Chrome keeps a failed dynamic import for the life of the page, so asking
 * for the same URL again makes no request. After a failure the next try
 * imports the URL with a query string that is new each time. That is safe
 * because these modules are leaves, loaded for their exports: nothing else
 * imports them, and what they import keeps its own URL and its one instance.
 */
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import { showToast } from '../components/toast.js';

const loaded = new Map();
const inFlight = new Map();
/** key -> the URL of a module whose import failed, so the next try can ask for it afresh. */
const failedUrl = new Map();

const URL_IN_MESSAGE = /https?:\/\/[^\s"')]+/;

async function fetchModule(key, load) {
  const url = failedUrl.get(key);
  if (!url) {
    try {
      return await load();
    } catch (err) {
      const found = URL_IN_MESSAGE.exec(String(err?.message || ''));
      if (found) failedUrl.set(key, found[0]);
      throw err;
    }
  }
  const bare = url.replace(/[?#].*$/, '');
  return import(`${bare}?retry=${Date.now()}`);
}

/** Load the module for `key` once; callers that arrive meanwhile share the fetch. A failure rejects and can be tried again. */
export function loadLazy(key, load) {
  if (loaded.has(key)) return Promise.resolve(loaded.get(key));
  if (!inFlight.has(key)) {
    const run = fetchModule(key, load).then(
      (mod) => { loaded.set(key, mod); failedUrl.delete(key); inFlight.delete(key); return mod; },
      (err) => { inFlight.delete(key); throw err; },
    );
    inFlight.set(key, run);
  }
  return inFlight.get(key);
}

/**
 * Fetch each module in `entries` ([key, load] pairs), one per idle slot, in
 * order. A failure is left for the click to report. Returns a function that
 * stops the rest.
 */
export function warmWhenIdle(entries, { timeout = 4000 } = {}) {
  let stopped = false;
  let handle = null;
  const later = (fn) => {
    if (typeof requestIdleCallback === 'function') handle = requestIdleCallback(fn, { timeout });
    else handle = setTimeout(fn, 200);
  };
  const next = (i) => {
    if (stopped || i >= entries.length) return;
    later(() => {
      if (stopped) return;
      const [key, load] = entries[i];
      loadLazy(key, load).catch(() => {}).then(() => next(i + 1));
    });
  };
  next(0);
  return () => {
    stopped = true;
    if (handle == null) return;
    if (typeof cancelIdleCallback === 'function') cancelIdleCallback(handle);
    clearTimeout(handle);
  };
}

export function useLazy(key, load) {
  const [busy, setBusy] = useState(false);
  const [, redraw] = useState(0);
  const alive = useRef(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => () => { alive.current = false; }, []);

  const ready = useCallback(async () => {
    if (loaded.has(key)) return loaded.get(key);
    if (alive.current) setBusy(true);
    try {
      return await loadLazy(key, loadRef.current);
    } catch {
      showToast(
        failedUrl.has(key)
          ? 'Could not load this part of the page. Check your connection and try again'
          : 'Could not load this part of the page. Reload the page to try again',
        'error',
      );
      return null;
    } finally {
      if (alive.current) { setBusy(false); redraw((n) => n + 1); }
    }
  }, [key]);

  return { mod: loaded.get(key) || null, busy, ready };
}
