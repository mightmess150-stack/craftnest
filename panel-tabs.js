/**
 * The server panel's tabs, each fetched the first time it is wanted.
 *
 * The panel opens on the Dashboard tab, so that tab is the only one in the
 * panel's own module graph. Every other tab is a module of its own: `lazyTab`
 * wraps it, the panel warms it when its link is pointed at or focused (and,
 * once the visitor first moves or after a few seconds, every tab the rail
 * shows: `warmTabsWhenIdle`), and the wrapper draws the panel's loading block
 * until it arrives. Once a tab's module is in hand the wrapper renders it in
 * the same frame, so switching back to a tab is a re-render.
 *
 * What the panel reads from a tab before showing it lives here as well, so
 * reading it fetches nothing: whether Advanced Settings is in the sidebar, and
 * the lines the panel's socket writes into the console.
 *
 * A tab may export a `warm` on its component (`Tab.warm = ({ uuid, server }) => …`)
 * to start the reads it will make once opened; the panel calls it when the
 * tab's link is pointed at or focused, after the module is in hand.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { BlockSkeleton } from '../components/skeleton.js';
import { ErrorState } from '../components/ui.js';
import { useT } from './i18n.js';
import { allows } from './subusers.js';

const html = htm.bind(h);
const te = useT('errors');

/** What the console prints when the daemon reports a power state. */
export const POWER_LINES = {
  starting: 'Server marked as starting...',
  running: 'Server marked as running.',
  stopping: 'Server marked as stopping...',
  stopped: 'Server marked as stopped.',
  offline: 'Server marked as offline.',
};

/**
 * Whether Advanced Settings has anything to show a visitor. The owner always
 * has the naming rows; a subuser needs `allocation.read` for the ports,
 * `settings.rename` for the name or `startup.read` for the Java rows.
 */
export function advancedTabVisible(server) {
  if (server?.is_owner !== false) return true;
  return allows(server, 'allocation.read')
    || allows(server, 'settings.rename')
    || allows(server, 'startup.read');
}

/**
 * A tab component whose module loads on first use. `load` resolves to the
 * component; the wrapper takes the tab's own props, and `prefetch()` starts
 * the fetch without rendering anything and returns its promise.
 *
 * `ready()` says the module is in hand, `failed()` that the fetch was refused
 * (the panel stops holding the tab before it, so the error shows), and
 * `warmData(props)` runs the tab's own `warm` once the module is in hand.
 *
 * The browser remembers a module fetch that failed for as long as the
 * document lives, so the error's button reloads the page, which reopens
 * this tab, rather than asking for the module again.
 */
export function lazyTab(load) {
  let Tab = null;
  let pending = null;
  let refused = false;

  function fetchTab() {
    if (!pending) {
      refused = false;
      pending = load().then((loaded) => {
        Tab = loaded;
        return loaded;
      });
      pending.catch(() => {
        pending = null;
        refused = true;
      });
    }
    return pending;
  }

  function LazyTab(props) {
    // Readiness is state set from the load's promise: the module can arrive
    // between the first render and this effect.
    const [ready, setReady] = useState(() => Boolean(Tab));
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      if (ready) return undefined;
      let alive = true;
      fetchTab().then(
        () => {
          if (alive) setReady(true);
        },
        () => {
          if (alive) setFailed(true);
        },
      );
      return () => {
        alive = false;
      };
    }, [ready]);

    if (Tab) return h(Tab, props);
    if (failed) {
      return html`<${ErrorState} message=${te('route.checkConnection')} onRetry=${() => location.reload()} />`;
    }
    return html`<${BlockSkeleton} height="20rem" />`;
  }

  LazyTab.prefetch = () => {
    const promise = fetchTab();
    promise.catch(() => {});
    return promise;
  };
  LazyTab.ready = () => Boolean(Tab);
  LazyTab.failed = () => refused;
  LazyTab.warmData = (props) => {
    try {
      if (Tab && typeof Tab.warm === 'function') Tab.warm(props);
    } catch {
      /* a read that cannot start is the tab's own error to show */
    }
  };
  return LazyTab;
}

/** How long the visitor can leave the panel alone before its tabs are fetched anyway. */
export const WARM_AFTER_MS = 6000;

/** What counts as the visitor's first sign of being there. */
const FIRST_SIGNS = ['pointermove', 'pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll'];

/**
 * Fetch every tab module in `loaders` once the panel has drawn, one at a time,
 * when the visitor first moves, types, touches or scrolls, or after
 * `WARM_AFTER_MS`, whichever comes first. Never on load: the first screen is
 * measured on a phone, and a burst of imports there would be paid for by the
 * paint the visitor is waiting on. Each module is asked for in an idle moment,
 * so the page the visitor is using is not held up by the next one. Returns the
 * way to stop.
 */
export function warmTabsWhenIdle(loaders) {
  if (typeof window === 'undefined' || !loaders.length) return () => {};
  let stopped = false;
  let started = false;
  let timer = 0;

  const idle = (fn) => {
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(fn, { timeout: 1500 });
    else setTimeout(fn, 60);
  };

  function next(index) {
    if (stopped || index >= loaders.length) return;
    idle(() => {
      if (stopped) return;
      const asked = loaders[index]();
      // One at a time: the next waits for this one, answered or refused.
      Promise.resolve(asked).then(() => next(index + 1), () => next(index + 1));
    });
  }

  function start() {
    if (started || stopped) return;
    started = true;
    clearTimeout(timer);
    for (const type of FIRST_SIGNS) window.removeEventListener(type, start, true);
    next(0);
  }

  for (const type of FIRST_SIGNS) window.addEventListener(type, start, { capture: true, passive: true });
  timer = setTimeout(start, WARM_AFTER_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
    for (const type of FIRST_SIGNS) window.removeEventListener(type, start, true);
  };
}
