/**
 * Keyboard shortcuts for the staff console, and the sheet that lists them (`?`).
 *
 * Two-key "go to" sequences follow the convention GitHub and Linear use:
 * press `g`, then the letter beside the page in the sidebar (`g i` is Inbox,
 * `g c` Customers), within a second. Every letter comes from `key` on the
 * nav entry in `staff-layout.js`, so the sidebar, the sheet and the listener
 * cannot disagree. None of them fire while a field has focus, so typing "g"
 * into a search box does what typing does, and none fire under an open
 * dialog, so a letter typed at a confirm does not change the page beneath it.
 *
 * `/` belongs to the list's `SearchField shortcut` where a page has one; the
 * listener here only opens the palette when nothing on the page claimed it.
 * The keys inside a list (`j`, `k`, `Enter`, `o`, `x`) are the table's own
 * (`DataTable keyboard` in the kit); the sheet only lists them. The sheet is
 * `staff-shortcuts-sheet.js`, which the shell loads the first time it opens.
 */
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import { navigate } from '../router.js';
import { dialogCount } from './staff-ui.js';
import { STAFF_ACCOUNT, visibleNav } from './staff-layout.js';
import { openStaffPalette } from './staff-palette.js';

/** `g` then the key, for every page this member may open. */
export function goSequences(me) {
  return [...visibleNav(me), STAFF_ACCOUNT].filter((entry) => entry.key);
}

/** What is being typed into: a letter there is a character, not a shortcut. */
export function inField(target) {
  if (!target || !(target instanceof Element)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

// --- the sheet's open state, reachable from anywhere -----------------------------------

let _setHelp = null;
let _helpOpen = false;

/** Open (or, with `false`, close) the shortcuts sheet from outside the shell. */
export function openShortcutsHelp(open = true) {
  _setHelp?.(Boolean(open));
}

export function toggleShortcutsHelp() {
  _setHelp?.(!_helpOpen);
}

/** The shell owns the sheet's state; this hands the setter to `openShortcutsHelp`. */
export function useShortcutsHelp() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    _setHelp = setOpen;
    return () => { if (_setHelp === setOpen) _setHelp = null; };
  }, []);
  useEffect(() => { _helpOpen = open; }, [open]);
  return [open, setOpen];
}

// --- the listener ------------------------------------------------------------------------

/** How long the second key of a sequence may take. */
const SEQUENCE_MS = 1000;

/** Wire the global listener once. `getMe` answers who is signed in. Returns the disposer. */
export function installShortcuts(getMe) {
  let pendingG = 0;
  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (inField(e.target)) { pendingG = 0; return; }
    if (e.key === '?') {
      // Toggles its own sheet; never opens over another dialog.
      if (dialogCount() > 0 && !_helpOpen) return;
      e.preventDefault();
      toggleShortcutsHelp();
      return;
    }
    if (dialogCount() > 0) { pendingG = 0; return; }
    if (e.key === '/') {
      // A list's SearchField claims `/` first (it calls preventDefault). Once
      // every listener has had the key, an unclaimed `/` opens the palette.
      setTimeout(() => { if (!e.defaultPrevented && dialogCount() === 0) openStaffPalette(''); }, 0);
      return;
    }
    const now = Date.now();
    if (e.key === 'g' || e.key === 'G') {
      pendingG = now;
      return;
    }
    if (pendingG && now - pendingG < SEQUENCE_MS) {
      pendingG = 0;
      const hit = goSequences(getMe()).find((s) => s.key === e.key.toLowerCase());
      if (hit) {
        e.preventDefault();
        navigate(hit.href);
      }
      return;
    }
    pendingG = 0;
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}

/** The shell installs the listener once; `me` may arrive after mount. */
export function useStaffShortcuts(me) {
  const latest = useRef(me);
  latest.current = me;
  useEffect(() => installShortcuts(() => latest.current), []);
}
