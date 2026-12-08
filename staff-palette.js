/**
 * The desk search as a palette: Ctrl/⌘+K (or the bar's search) opens it.
 *
 * With nothing typed it is the map: the pages visited most recently, the
 * records opened most recently, then every page this member may open, two to
 * a row so the whole map is on screen at once (`is-map`). Typing
 * scores the pages by name, keyword or abbreviation ("tickets" finds Inbox,
 * "2fa" finds My account), matches the recent records, reads an id out of the
 * query ("#1842" is a ticket, "MCS-10471" an invoice, a uuid a server) and,
 * after a short pause, runs `staff/search` for customers, orders, servers,
 * invoices, tickets and coupons. Results come back in one fixed order of
 * groups with the match highlighted; the arrow keys and Enter walk and open
 * them; Escape closes and puts focus back on whatever opened the palette.
 * Enter on an empty result set falls back to the customer directory with the
 * query, which is what the bar used to do on every search.
 *
 * A prefix narrows the search (`ticket:`, `inv:`, `server:`, `email:`, `ip:`)
 * and a leading `>` lists commands only (`lib/staff-commands.js`: take the
 * next ticket, open a filtered list, start a notice, switch the table
 * density). Commands also match by name among the pages. What a role cannot
 * open or do is not offered.
 *
 * `rememberRecord({ path, label, kind, hint })` is for a record page to call
 * once its record has loaded, so the palette can bring it back under
 * "Recent records"; the palette calls it itself for a record opened from a
 * result. `rememberVisit(path)` is the shell's, on every navigation.
 *
 * This module is what the shell and the pages import: the remembered pages and
 * records, the opener and the hotkey. The palette itself, with its scoring and
 * its search, is `staff-palette-panel.js`, which the shell loads the first time
 * the palette opens.
 */
import { useEffect } from '../vendor/hooks.mjs';
import { dialogCount } from './staff-ui.js';
import { STAFF_ACCOUNT, STAFF_NAV } from './staff-layout.js';

// --- what the palette remembers ------------------------------------------------------

const RECENT_KEY = '_mcsh_staff_recent_pages';
const RECENT_MAX = 8;
const RECORDS_KEY = '_mcsh_staff_recent_records';
const RECORDS_MAX = 12;

function readList(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function writeList(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* private mode */ }
}

/** Every page the console has, whoever is asking; the role filter is applied when they are shown. */
function allPages() {
  return [...STAFF_NAV, STAFF_ACCOUNT];
}

/** The shell calls this on every navigation. Only a page counts (a record comes through `rememberRecord`); Home is one key away and is not kept. */
export function rememberVisit(path) {
  const clean = String(path || '').split('?')[0];
  if (!clean || clean === '/staff' || !allPages().some((p) => p.href === clean)) return;
  const list = readList(RECENT_KEY).filter((p) => p !== clean);
  list.unshift(clean);
  writeList(RECENT_KEY, list.slice(0, RECENT_MAX));
}

export function loadRecentPages() {
  return readList(RECENT_KEY).filter((p) => typeof p === 'string');
}

/**
 * A record page calls this once its record has loaded, with the name its
 * header shows: `{ path, label, kind, hint }`. `kind` is customer · order ·
 * server · invoice · ticket (it picks the icon), `hint` the sub line ("Invoice
 * · ada@example.com"). Most recent first, one entry per path; an entry
 * without a label has nothing to show and is dropped. Remembering a path
 * again only moves it to the top.
 */
export function rememberRecord({ path, label, kind, hint } = {}) {
  if (!path || !label) return;
  const list = loadRecentRecords().filter((r) => r.path !== path);
  list.unshift({ path: String(path), label: String(label), kind: kind || 'record', hint: hint ? String(hint) : '' });
  writeList(RECORDS_KEY, list.slice(0, RECORDS_MAX));
}

export function loadRecentRecords() {
  return readList(RECORDS_KEY).filter((r) => r && typeof r.path === 'string' && r.label);
}

export function forgetRecent() {
  try { localStorage.removeItem(RECENT_KEY); localStorage.removeItem(RECORDS_KEY); } catch { /* ignore */ }
}

// --- opening it from elsewhere -------------------------------------------------------

let _opener = null;

/** The shell registers how the palette opens; the shortcuts and the welcome card call `openStaffPalette`. */
export function registerPaletteOpener(fn) {
  _opener = typeof fn === 'function' ? fn : null;
  return () => { if (_opener === fn) _opener = null; };
}

/** Open the palette, optionally with a query typed in. Nothing happens over an open dialog. */
export function openStaffPalette(query = '') {
  if (!_opener || dialogCount() > 0) return;
  _opener(String(query || ''));
}

/** The Mac key or the other one, for every legend that names the palette's hotkey. */
export function modKey() {
  try {
    const p = navigator.platform || navigator.userAgentData?.platform || '';
    return /Mac|iPhone|iPad/i.test(p) ? '⌘' : 'Ctrl';
  } catch {
    return 'Ctrl';
  }
}

/** Global hotkey: Ctrl/⌘+K opens the palette, and closes it again. Never opens over another dialog. */
export function usePaletteHotkey(setOpen) {
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((open) => (open ? false : dialogCount() === 0));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);
}
