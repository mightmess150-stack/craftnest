/**
 * Staff console view state that every page shares.
 *
 * The audience switch (paid / all / free) narrows every list the console
 * shows; the API takes it as `?audience=`. Kept in localStorage so a staff
 * member who works the paid queue does not re-pick it on every page.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import { staffApi } from '../staff-api.js';

const KEY = '_mcsh_staff_audience';
const AUDIENCES = ['paid', 'all', 'free'];
const listeners = new Set();

export function getAudience() {
  try {
    const raw = localStorage.getItem(KEY);
    return AUDIENCES.includes(raw) ? raw : 'all';
  } catch {
    return 'all';
  }
}

export function setAudience(next) {
  if (!AUDIENCES.includes(next)) return;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* private mode */
  }
  for (const fn of listeners) fn(next);
}

export function useAudience() {
  const [audience, set] = useState(getAudience);
  useEffect(() => {
    listeners.add(set);
    return () => listeners.delete(set);
  }, []);
  return [audience, setAudience];
}

/** `path` with `audience=` appended, respecting an existing query string. */
export function withAudience(path, audience = getAudience()) {
  if (!audience || audience === 'all') return path;
  return `${path}${path.includes('?') ? '&' : '?'}audience=${encodeURIComponent(audience)}`;
}

// --- who is signed in, and what their role lets them do ---------------------------
//
// The API is the authority: every route checks the role itself. This mirror
// exists so the console does not show a button that would answer 403:
// support does not see "Delete database", and readonly sees no forms at all.
//
// The same ladder as app/core/staff_roles.py. 'support' is Tier 3, so a button
// written as can(me, 'support') keeps meaning "full support"; 'tier1' and
// 'tier2' guard what the lower tiers may also do.

const ROLE_LEVEL = {
  readonly: 0, support_tier1: 1, support_tier2: 2, support_tier3: 3, support: 3, billing: 4, admin: 5, owner: 5,
};
const LEVEL_NEEDED = { readonly: 0, tier1: 1, tier2: 2, support: 3, billing: 4, admin: 5 };

/** 0 (no support work) to 3 (Tier 3 and every role above it), as the API counts it. */
export function supportTier(me) {
  const have = ROLE_LEVEL[String(me?.role || '').toLowerCase()];
  return have == null ? 0 : Math.min(3, have);
}

export const ROLE_LABELS = {
  owner: 'Owner',
  admin: 'Admin',
  billing: 'Billing',
  support_tier3: 'Tier 3 support',
  support_tier2: 'Tier 2 support',
  support_tier1: 'Tier 1 support',
  readonly: 'Read-only',
};

export function roleLabel(role) {
  const key = String(role || '').toLowerCase();
  return ROLE_LABELS[key === 'support' ? 'support_tier3' : key] || (key ? key.replace(/_/g, ' ') : 'Member');
}

//: The member is remembered for the tab (sessionStorage), so a reload draws the
//: sidebar with every link the role may open at once, and the API's answer
//: replaces it a moment later. Without it the links a role's level opens
//: arrive after the first paint and push the others down.
const ME_KEY = '_mcsh_staff_me';

function readStoredMe() {
  try {
    const raw = sessionStorage.getItem(ME_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function storeMe(me) {
  try {
    if (me) sessionStorage.setItem(ME_KEY, JSON.stringify(me));
    else sessionStorage.removeItem(ME_KEY);
  } catch { /* private mode */ }
}

let meCache = readStoredMe();
//: True once this page load has asked the API; a remembered member is shown
//: first and read again once.
let meFresh = false;
let mePromise = null;
const meListeners = new Set();

export function fetchMe({ force = false } = {}) {
  if (meCache && meFresh && !force) return Promise.resolve(meCache);
  if (!mePromise) {
    mePromise = staffApi.get('staff/auth/me')
      .then((me) => {
        meCache = me || null;
        meFresh = true;
        storeMe(meCache);
        for (const fn of meListeners) fn(meCache);
        return meCache;
      })
      .catch(() => meCache)
      .finally(() => { mePromise = null; });
  }
  return mePromise;
}

export function clearMe() {
  meCache = null;
  meFresh = false;
  storeMe(null);
}

/** The signed-in staff member (`staff/auth/me`), cached for the session. */
export function useMe() {
  const [me, setMe] = useState(meCache);
  useEffect(() => {
    meListeners.add(setMe);
    // A `me` that landed between the first render and this effect was never
    // announced to this component; read the cache again now that we listen.
    if (meCache) setMe(meCache);
    if (!meCache || !meFresh) fetchMe();
    return () => meListeners.delete(setMe);
  }, []);
  return me;
}

/**
 * Whether `me` may do what `level` guards: 'tier1' (work the ticket queue,
 * triage the community), 'tier2' (watch servers, ask for access, decide on
 * what Tier 1 held), 'support' (Tier 3: act on customers and servers),
 * 'billing' (move money), 'admin' (destroy or manage the team). Billing sits
 * above support the way the API's deps nest them.
 */
export function can(me, level = 'support') {
  if (!me) return false;
  // The owner sits at admin's level everywhere but here: what only the owner decides (the assistant's chats with
  // customers) is asked for as 'owner' and opens to nobody else.
  if (level === 'owner') return String(me.role || '').toLowerCase() === 'owner';
  const have = ROLE_LEVEL[String(me.role || '').toLowerCase()];
  if (have == null) return false;
  return have >= (LEVEL_NEEDED[level] ?? 3);
}

/** `can`, read as "at least this role": the name the workspace pages use beside `disabledReason`. */
export function canAtLeast(me, level = 'support') {
  return can(me, level);
}

const LEVEL_WORDS = {
  tier1: 'Tier 1 support', tier2: 'Tier 2 support', support: 'Tier 3 support', billing: 'billing', admin: 'admin', owner: 'the owner',
};

/**
 * The role a level asks for, as it reads in a running sentence: `billing`,
 * `admin`, "Tier 3 support". Empty for a level every member holds.
 */
export function roleNeeded(level = 'support') {
  return LEVEL_WORDS[level] || '';
}

/** "Needs billing or higher": what `Button disabledReason` says to a member below `level`; empty when nothing is needed. */
export function needsRole(level = 'support') {
  const word = roleNeeded(level);
  return word ? `Needs ${word} or higher` : '';
}

/**
 * Invoices and refund requests open for Tier 3 support and every role above
 * it: the API answers 403 below that. A lower tier still reads the invoice
 * summaries a customer's or an order's page carries, as text without a link.
 */
export function readsInvoices(me) {
  return can(me, 'support');
}

/** What the invoice and refund pages say to a role below Tier 3 instead of the API's 403. */
export const INVOICES_ROLES_NOTE = "Invoices and refund requests open for Tier 3 support, billing, admin and owner. Tier 1 and Tier 2 support and the read-only role see a customer's invoices on their Billing tab, but cannot open one.";

/** `/staff/invoices/<id>` for a role that may open it; null otherwise. */
export function invoiceHref(me, id) {
  return id != null && id !== '' && readsInvoices(me) ? `/staff/invoices/${id}` : null;
}

/**
 * For a page that only Tier 3 and above may read: the member, whether they
 * read it, and `waiting` while the member is not known yet, so the page asks
 * the API nothing until then. A member `staff/auth/me` could not name is
 * left to the route's own answer.
 */
export function useInvoiceReader() {
  const known = useMe();
  const [settled, setSettled] = useState(Boolean(meCache));
  useEffect(() => {
    let alive = true;
    fetchMe().then(() => { if (alive) setSettled(true); });
    return () => { alive = false; };
  }, []);
  const me = known || meCache;
  return { me, reads: me ? readsInvoices(me) : settled, waiting: !me && !settled };
}

// --- filters that live in the address bar ------------------------------------------
//
// A list's filters are part of where you are: `/staff/servers?status=suspended`
// can be sent to a colleague, Back finds the same view, and a customer's page
// can link straight to their servers. `useUrlFilters` keeps a filter object
// and the query string in step, without a history entry per keystroke.
//
//   const { filters, update, reset, active, isFiltered } = useUrlFilters({
//     q: '', status: '', offset: 0,
//   });
//
//   update({ status: 'active' })   // also resets the page key to its default
//   update({ offset: 100 })        // paging keeps the other filters
//   reset()                        // everything back to defaults
//
// `defaults` names every filter and its empty value; numbers stay numbers and
// booleans read `1`/`0`. The page key (`offset` or `page`, whichever the
// defaults carry) goes back to its default whenever any other filter changes,
// because page 4 of a different query is not a place. Keys the defaults do
// not name (`tab`, say) are left in the query untouched.

const PAGE_KEYS = ['offset', 'page'];

function coerce(raw, fallback) {
  if (raw == null) return fallback;
  if (typeof fallback === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }
  if (typeof fallback === 'boolean') return raw === '1' || raw === 'true';
  return String(raw);
}

/** The filters as the address has them. `aliases` = { key: 'oldName' | ['a', 'b'] } read older links. */
export function readUrlFilters(defaults, aliases = {}) {
  const query = new URLSearchParams(window.location.search || '');
  const out = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    let raw = query.get(key);
    if (raw == null && aliases[key]) {
      for (const alt of [].concat(aliases[key])) {
        raw = query.get(alt);
        if (raw != null) break;
      }
    }
    out[key] = coerce(raw, fallback);
  }
  return out;
}

/**
 * Write the filters into the query with `replaceState`, keeping the router's
 * own history state (its index and trail) so Back still knows where it is.
 * A value equal to its default, empty or null leaves the query.
 */
export function writeUrlFilters(filters, defaults) {
  const url = new URL(window.location.href);
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = filters[key];
    if (value === fallback || value === '' || value == null) url.searchParams.delete(key);
    else if (typeof fallback === 'boolean') url.searchParams.set(key, value ? '1' : '0');
    else url.searchParams.set(key, String(value));
  }
  const next = url.pathname + url.search + url.hash;
  const here = window.location.pathname + window.location.search + window.location.hash;
  if (next !== here) window.history.replaceState(window.history.state, '', next);
}

/**
 * @param {object} defaults  every filter with its empty value
 * @param {object} [options]
 * @param {object} [options.aliases]  read-only fallbacks for older links
 * @returns {{ filters, update(patch), reset(), active: string[], isFiltered: boolean }}
 */
export function useUrlFilters(defaults, options = {}) {
  const latest = useRef({ defaults, aliases: options.aliases });
  latest.current = { defaults, aliases: options.aliases };
  const [filters, setFilters] = useState(() => readUrlFilters(defaults, options.aliases));
  const pageKey = useMemo(() => PAGE_KEYS.find((k) => k in defaults) || null, [Object.keys(defaults).join(',')]);

  // The address can change under the page without the page changing: a link
  // to `/staff/servers?status=suspended` while on /staff/servers, or Back
  // between two queries of the same list. The router dispatches `popstate`
  // for both; our own writes go through replaceState and fire nothing, so
  // this only ever answers to somebody else's navigation.
  useEffect(() => {
    const onPop = () => {
      const { defaults: d, aliases } = latest.current;
      const fromUrl = readUrlFilters(d, aliases);
      setFilters((prev) => (Object.keys(d).every((k) => prev[k] === fromUrl[k]) ? prev : fromUrl));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const update = useCallback((patch) => {
    const d = latest.current.defaults;
    const page = PAGE_KEYS.find((k) => k in d) || null;
    setFilters((prev) => {
      const next = { ...prev, ...patch };
      if (page && !(page in patch)) next[page] = d[page];
      writeUrlFilters(next, d);
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    const d = latest.current.defaults;
    setFilters(() => {
      writeUrlFilters(d, d);
      return { ...d };
    });
  }, []);

  // Which filters differ from their defaults, paging aside: what the toolbar
  // shows as chips and what decides whether an empty list is "no match".
  const active = useMemo(
    () => Object.keys(defaults).filter((k) => k !== pageKey && filters[k] !== defaults[k] && filters[k] !== ''),
    [filters, defaults, pageKey],
  );

  return { filters, update, reset, active, isFiltered: active.length > 0 };
}

export { AUDIENCES };
