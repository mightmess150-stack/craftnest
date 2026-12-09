/**
 * Keep a tree mounted through its leave animation.
 *
 * Live overlays enter with fade/scale/slide and unmount on close. The snap
 * people read as missing "React smoothness" is that unmount: this helper
 * toggles `is-leaving`, waits out the CSS, then lets the parent drop the node.
 */
import { createContext } from '../vendor/preact.mjs';
import { useCallback, useContext, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { useScrollLock } from './scroll-lock.js';

const html = htm.bind(h);

/** Matches live `duration-150` / `scaleIn_150ms`. */
export const PRESENCE_MS = 150;
/** Matches live drawer `slideInRight_200ms` and toast slide. */
export const DRAWER_MS = 200;
export const TOAST_EXIT_MS = 200;

export function prefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function presenceMs(ms = PRESENCE_MS) {
  return prefersReducedMotion() ? 0 : ms;
}

export function leavingClass(base, leaving) {
  return leaving ? `${base} is-leaving` : base;
}

/**
 * @param {boolean} present
 * @param {number} [durationMs]
 * @returns {{ shown: boolean, leaving: boolean }}
 */
export function usePresence(present, durationMs = PRESENCE_MS) {
  const [state, setState] = useState(present ? 'in' : 'out');
  const timer = useRef(0);

  useEffect(() => {
    if (present) {
      clearTimeout(timer.current);
      setState('in');
      return undefined;
    }
    setState((cur) => (cur === 'out' ? 'out' : 'leaving'));
    const wait = presenceMs(durationMs);
    timer.current = setTimeout(() => setState('out'), wait);
    return () => clearTimeout(timer.current);
  }, [present, durationMs]);

  return {
    shown: state !== 'out',
    leaving: state === 'leaving',
  };
}

/**
 * For overlays that only mount while open: intercept close, play leave, then
 * call the parent's onClose so the tree can unmount.
 */
export function useExitClose(onClose, durationMs = PRESENCE_MS) {
  const [present, setPresent] = useState(true);
  const { shown, leaving } = usePresence(present, durationMs);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const finished = useRef(false);

  useEffect(() => {
    if (present || shown || finished.current) return;
    finished.current = true;
    onCloseRef.current?.();
  }, [present, shown]);

  const requestClose = useCallback(() => {
    setPresent(false);
  }, []);

  return { leaving, requestClose };
}

export const OverlayClose = createContext(() => {});

export function useOverlayClose() {
  return useContext(OverlayClose);
}

/** Footer Cancel that goes through the overlay's delayed close. */
export function OverlayCancel({ class: cls, disabled, children }) {
  const close = useOverlayClose();
  return html`
    <button type="button" class=${cls} disabled=${disabled} onClick=${close}>${children}</button>
  `;
}

/**
 * Busy-aware close for a modal shell. `close` is a no-op while `busy`.
 *
 * The page behind the shell holds still for as long as it is mounted, leave
 * animation included. Every dialog scrim goes through here, so none of them
 * has to remember the lock on its own.
 */
export function useOverlay(onClose, { busy = false, durationMs = PRESENCE_MS } = {}) {
  useScrollLock();
  const { leaving, requestClose } = useExitClose(onClose, durationMs);
  const close = useCallback(() => {
    if (busy) return;
    requestClose();
  }, [busy, requestClose]);
  return { leaving, close };
}
