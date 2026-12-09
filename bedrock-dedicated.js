/**
 * Notes for a Bedrock Dedicated Server: its player slots, the API's warning
 * about them, the `max-players` check, and the unreachable listener banner.
 * The rules live in lib/bedrock-dedicated.js.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { useT } from '../lib/i18n.js';
import { PING_EVERY_MS, UNREACHABLE_AFTER_MS, maxPlayersOverSlots, nextReachability } from '../lib/bedrock-dedicated.js';
import { Alert } from './ui.js';

const html = htm.bind(h);

/**
 * The transport each server's last `status-ping` answered on, `nethernet` or
 * `raknet`, kept so the chip beside the Bedrock label reads the polls the
 * unreachable banner already makes instead of asking again.
 */
const transports = new Map();
const watchers = new Set();

function rememberTransport(uuid, value) {
  const next = value === 'raknet' || value === 'nethernet' ? value : null;
  if (transports.get(uuid) === next) return;
  transports.set(uuid, next);
  watchers.forEach((notify) => notify());
}

/** `raknet`, `nethernet` or null while no ping has said. */
export function useBedrockTransport(uuid) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const notify = () => redraw((n) => n + 1);
    watchers.add(notify);
    return () => watchers.delete(notify);
  }, []);
  return transports.get(uuid) ?? null;
}

/**
 * A small warning chip, shown only for a server that answers on RakNet. The
 * edge cannot carry RakNet to a Bedrock 26.50 or newer client, so its owner
 * is told why those players cannot join.
 */
export function RakNetChip({ transport }) {
  const tt = useT('server');
  if (transport !== 'raknet') return null;
  return html`
    <span class="mcsh-pill mcsh-pill--warn" title=${tt('dashboard.raknetTitle')}>
      ${tt('dashboard.raknetChip')}
    </span>
  `;
}

/**
 * Asks `status-ping` every 15 seconds while `active` and the page is visible.
 * Returns true once the listener has failed for 30 seconds in a row. The timer
 * stops when the tab hides, on `pagehide` and on unmount, so the back button
 * can restore the page, and it starts again when the page is shown.
 */
export function useBedrockUnreachable(uuid, active) {
  const [unreachable, setUnreachable] = useState(false);
  const state = useRef({ since: null, show: false });

  useEffect(() => {
    state.current = { since: null, show: false };
    setUnreachable(false);
    if (uuid && !active) rememberTransport(uuid, null);
    if (!uuid || !active || typeof document === 'undefined') return undefined;

    let alive = true;
    let timer = null;
    let recheck = null;
    let ticket = 0;

    // Polls land every 15 seconds, give or take a few milliseconds, so the 30
    // second mark can fall just short of the poll that should show the banner.
    // A timer for the remaining time shows it on the mark instead of 15
    // seconds late.
    const fold = (reachable, on = true) => {
      clearTimeout(recheck);
      recheck = null;
      const now = Date.now();
      state.current = nextReachability(state.current, reachable, now, { active: on });
      setUnreachable(state.current.show);
      if (alive && on && state.current.since !== null && !state.current.show) {
        recheck = setTimeout(() => fold(null), UNREACHABLE_AFTER_MS - (now - state.current.since));
      }
    };
    const poll = () => {
      const mine = ++ticket;
      api
        .get(`portal/servers/${uuid}/status-ping`)
        .then((data) => {
          if (!alive || mine !== ticket) return;
          rememberTransport(uuid, data?.reachable === true ? data.transport : null);
          fold(typeof data?.reachable === 'boolean' ? data.reachable : null);
        })
        .catch(() => {});
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
      ticket += 1;
      fold(null, false);
    };
    const start = () => {
      if (!alive || timer !== null || document.visibilityState === 'hidden') return;
      poll();
      timer = setInterval(poll, PING_EVERY_MS);
    };
    const onVisibility = () => (document.visibilityState === 'hidden' ? stop() : start());
    const onShow = (event) => { if (event.persisted) start(); };

    start();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', stop);
    window.addEventListener('pageshow', onShow);
    return () => {
      alive = false;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('pageshow', onShow);
    };
  }, [uuid, active]);

  return unreachable;
}

export function BedrockUnreachable() {
  const tt = useT('server');
  return html`
    <${Alert} tone="warn">
      <span role="status">${tt('bedrockDedicated.unreachable')}</span>
    <//>
  `;
}

/** "Player slots: 32" and what it means, or nothing when the server has no window. */
export function PlayerSlots({ windowInfo }) {
  const tt = useT('server');
  const size = Number(windowInfo?.size);
  if (!Number.isFinite(size) || size <= 0) return null;
  return html`
    <div>
      <p class="mcsh-sm"><strong>${tt('bedrockDedicated.slots', { size })}</strong></p>
      <p class="mcsh-quiet mcsh-xs">${tt('bedrockDedicated.slotsHint')}</p>
    </div>
  `;
}

/** The API's own warning about the window, word for word. */
export function UdpWindowWarning({ windowInfo }) {
  const warning = typeof windowInfo?.warning === 'string' ? windowInfo.warning : '';
  if (!warning.trim()) return null;
  return html`<${Alert} tone="warn"><span role="status">${warning}</span><//>`;
}

/** A warning when the typed `max-players` is past the server's player slots. */
export function MaxPlayersWarning({ value, windowInfo }) {
  const tt = useT('server');
  const n = maxPlayersOverSlots(value, windowInfo);
  if (n === null) return null;
  return html`
    <${Alert} tone="warn">
      <span role="status">${tt('bedrockDedicated.maxPlayers', { n, size: windowInfo.size })}</span>
    <//>
  `;
}
