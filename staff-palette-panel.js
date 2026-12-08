/**
 * The palette's window: scoring, the search and the list. `staff-palette.js`
 * holds what the shell and the pages call (the remembered pages and records,
 * the opener, the hotkey); the shell loads this module the first time the
 * palette opens, so a console page does not pay for it up front.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useId, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { navigate } from '../router.js';
import { can, readsInvoices, useAudience, withAudience } from '../lib/staff-view.js';
import { COMMAND_PREFIX, commandsFor, looksLikeIp, parseScope, scopesFor } from '../lib/staff-commands.js';
import { getDensity } from '../lib/staff-prefs.js';
import { Kbd, StatusPill, customerName, cx, money, useDialogFocus } from './staff-ui.js';
import { Portal } from './portal.js';
import { useScrollLock } from './scroll-lock.js';
import { STAFF_ACCOUNT, STAFF_NAV } from './staff-layout.js';
import { loadRecentPages, loadRecentRecords, modKey, rememberRecord } from './staff-palette.js';

const html = htm.bind(h);

/** Every page the console has, whoever is asking; the role filter is applied when they are shown. */
function allPages() {
  return [...STAFF_NAV, STAFF_ACCOUNT];
}

// --- scoring --------------------------------------------------------------------------

/** "invoices" and "invoice" are the same word to someone typing fast. */
function stem(word) {
  const w = String(word).toLowerCase();
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith('es') && !w.endsWith('ses')) return w.slice(0, -1);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** Every character of `q` appears in `text`, in order: "cstm" finds "Customers". */
function subsequence(q, text) {
  let i = 0;
  for (const ch of text) {
    if (ch === q[i]) i += 1;
    if (i === q.length) return true;
  }
  return false;
}

/**
 * Score a page against the query. Word-start matches beat substring matches
 * beat subsequence matches; keywords count a little less than the label.
 * Plurals are forgiven both ways. A query of several words ("who did what",
 * "coupon code", "api key") matches a hyphenated keyword whole ("who-did-what"),
 * else when every word lands somewhere on the page, scoring as its weakest
 * word. Returns 0 for no match.
 */
export function scorePage(query, label, keywords = '') {
  const q = String(query).trim().toLowerCase();
  if (!q) return 0;
  const words = q.split(/\s+/);
  if (words.length > 1) {
    const whole = scoreTerm(q, label, keywords) || scoreTerm(words.join('-'), label, keywords);
    if (whole) return whole;
    let low = Infinity;
    for (const w of words) {
      const s = scoreTerm(w, label, keywords);
      if (!s) return 0;
      low = Math.min(low, s);
    }
    return low;
  }
  return scoreTerm(q, label, keywords);
}

function scoreTerm(q, label, keywords) {
  const l = String(label).toLowerCase();
  if (l === q) return 100;
  if (l.startsWith(q)) return 90;
  const words = l.split(/[\s&/-]+/);
  if (words.some((w) => w.startsWith(q))) return 80;
  if (l.includes(q)) return 70;
  const qs = stem(q);
  if (qs !== q && words.some((w) => w.startsWith(qs))) return 68;
  const keys = String(keywords || '').toLowerCase().split(/\s+/).filter(Boolean);
  for (const k of keys) {
    if (k === q) return 65;
    if (k.startsWith(q)) return 60;
    if (k.includes(q)) return 50;
    if (qs !== q && k.startsWith(qs)) return 48;
  }
  // Initials: "ma" finds "My account".
  const initials = words.map((w) => w.charAt(0)).join('');
  if (q.length >= 2 && initials.startsWith(q)) return 40;
  // An abbreviation that starts where the word starts: "cstm" for Customers.
  // Three letters anywhere would match half the console, so four and a start.
  if (q.length >= 4 && l.startsWith(q[0]) && subsequence(q, l.replace(/[^a-z0-9]/g, ''))) return 25;
  return 0;
}

/** The matched part of `text` wrapped in a `<mark>`; the text as it was when there is no match. */
export function highlight(text, query) {
  const q = String(query || '').trim().toLowerCase();
  const s = text == null ? '' : String(text);
  if (!q || !s) return s;
  const at = s.toLowerCase().indexOf(q);
  if (at < 0) return s;
  return html`${s.slice(0, at)}<mark class="mcsh-staff-palette__mark">${s.slice(at, at + q.length)}</mark>${s.slice(at + q.length)}`;
}

// --- the results ------------------------------------------------------------------------

/** One order for the groups, whatever comes back first. */
const GROUP_ORDER = ['Recent', 'Pages', 'Commands', 'Recent records', 'Open by ID', 'Customers', 'Orders', 'Servers', 'Invoices', 'Tickets', 'Coupons'];
const groupRank = (g) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? GROUP_ORDER.length : i; };

const KIND_ICON = { customer: 'user', order: 'package', server: 'server', invoice: 'receipt', ticket: 'inbox', coupon: 'percent', page: 'arrow-right', record: 'history' };

//: A page is one line: its group's heading ("Recent", "Pages") already says
//: what it is, and a sub would only make the map twice as tall.
const pageItem = (p, group) => ({ kind: 'page', icon: p.icon, title: p.label, sub: '', href: p.href, group, remember: false });
const recordItem = (r) => ({ kind: r.kind || 'record', icon: KIND_ICON[r.kind] || 'history', title: r.label, sub: r.hint || '', href: r.path, group: 'Recent records' });
const commandItem = (c) => ({ kind: 'command', id: c.id, icon: c.icon, title: c.label, sub: '', href: c.href, run: c.run, keywords: c.keywords, group: 'Commands', remember: false });

/** The pages this member may open, in nav order. */
function pagesFor(me) {
  return allPages().filter((p) => !p.min || can(me, p.min));
}

/**
 * What an id in the query would open, before the API answers and whether or
 * not it does: "#1842" is a ticket, "MCS-10471" an invoice, eight or more hex
 * digits a server, and a bare number could be a ticket, a customer, an order
 * or an invoice by id. The `?` sheet lists the same forms; keep them in step.
 * Given `me`, an invoice is offered only to a role that may open one.
 */
export function openById(query, me) {
  const q = String(query || '').trim();
  const out = [];
  const id = (kind, icon, title, sub, href) => out.push({ kind: 'id', icon, title, sub, href, group: 'Open by ID', remember: false, ref: kind });
  const invoices = me === undefined || readsInvoices(me);
  const tickets = me === undefined || can(me, 'tier1');
  let m;
  if ((m = /^#\s?(\d{1,9})$/.exec(q))) {
    if (tickets) id('ticket', 'inbox', `Ticket #${m[1]}`, 'Open the ticket with this number', `/staff/inbox?q=${m[1]}`);
  } else if ((m = /^(\d{1,9})$/.exec(q))) {
    if (tickets) id('ticket', 'inbox', `Ticket #${m[1]}`, 'The ticket with this number', `/staff/inbox?q=${m[1]}`);
    id('customer', 'user', `Customer ${m[1]}`, 'The customer with this ID', `/staff/customers/${m[1]}`);
    id('order', 'package', `Order ${m[1]}`, 'The order with this ID', `/staff/orders/${m[1]}`);
    if (invoices) id('invoice', 'receipt', `Invoice ${m[1]}`, 'The invoice with this ID', `/staff/invoices/${m[1]}`);
  } else if ((m = /^([a-z]{1,6})-?(\d{2,})$/i.exec(q))) {
    const number = `${m[1].toUpperCase()}-${m[2]}`;
    if (invoices) id('invoice', 'receipt', `Invoice ${number}`, 'Find the invoice by its number', `/staff/invoices?q=${encodeURIComponent(number)}`);
  } else if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(q)) {
    id('server', 'server', `Server ${q.slice(0, 8)}…`, 'Open the server with this UUID', `/staff/servers/${q.toLowerCase()}`);
  } else if (/^[0-9a-f]{8,}[0-9a-f-]*$/i.test(q) && /[0-9]/.test(q) && /[a-f]/i.test(q)) {
    id('server', 'server', `Server ${q.slice(0, 8)}…`, 'Find the server by its UUID', `/staff/servers?status=all&q=${encodeURIComponent(q)}`);
  }
  return out;
}

/** Search results as items, keeping only the kinds in `kinds` (every kind when null). */
function resultItems(data, me, kinds = null) {
  const out = [];
  const push = (kind, group, rows, map) => {
    if (kinds && !kinds.includes(kind)) return;
    for (const r of rows || []) out.push({ kind, icon: KIND_ICON[kind], group, ...map(r) });
  };
  push('customer', 'Customers', data?.customers, (r) => ({ title: customerName(r), sub: `${r.email || ''}${r.is_free ? ' · free tier' : ''}`, status: r.status, href: `/staff/customers/${r.id}` }));
  push('order', 'Orders', data?.services, (r) => ({ title: r.hostname || `Order ${r.id}`, sub: r.customer?.email || '', status: r.status, href: `/staff/orders/${r.id}` }));
  push('server', 'Servers', data?.servers, (r) => ({ title: r.hostname || r.server_uuid || `Order ${r.org_service_id}`, sub: r.server_uuid ? `${r.server_uuid.slice(0, 8)} · ${r.customer?.email || ''}` : r.customer?.email || '', status: r.status, href: r.server_uuid ? `/staff/servers/${r.server_uuid}` : `/staff/orders/${r.org_service_id}` }));
  if (readsInvoices(me)) push('invoice', 'Invoices', data?.invoices, (r) => ({ title: r.invoice_number || `Invoice ${r.id}`, sub: `${money(r.total, r.currency)}${r.customer?.email ? ` · ${r.customer.email}` : ''}`, status: r.status, href: `/staff/invoices/${r.id}` }));
  if (can(me, 'tier1')) push('ticket', 'Tickets', data?.tickets, (r) => ({ title: r.subject || `Ticket #${r.conversation_number || r.id}`, sub: `#${r.conversation_number || r.id}${r.department ? ` · ${r.department}` : ''}`, status: r.status, href: `/staff/inbox/${r.id}` }));
  push('coupon', 'Coupons', data?.coupons, (r) => ({ title: r.code, sub: `${r.kind === 'percent' ? `${Number(r.value)}% off` : money(r.value)} · ${r.redemption_count || 0} used`, status: r.status, href: `/staff/coupons?q=${encodeURIComponent(r.code)}`, remember: false }));
  return out;
}

/**
 * Everything the list shows for `q`, grouped and in order. A prefix (`ticket:`,
 * `inv:`, `server:`, `email:`, `ip:`) keeps only what that prefix looks for,
 * and a leading `>` keeps only commands.
 */
export function buildItems({ q, me, data, recent, density = getDensity() }) {
  const { scope, term, commands: onlyCommands } = parseScope(q, me);
  const commands = commandsFor(me, density).map(commandItem);
  const byScore = (needle) => commands
    .map((c) => ({ c, s: scorePage(needle, c.title, c.keywords) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map(({ c }) => c);
  if (onlyCommands) return term ? byScore(term) : commands;
  if (scope) {
    const out = [];
    if (scope.ref) out.push(...openById(term, me).filter((i) => i.ref === scope.ref));
    out.push(...resultItems(data, me, scope.kinds));
    return out.sort((a, b) => groupRank(a.group) - groupRank(b.group));
  }
  const needle = String(q || '').trim();
  const pages = pagesFor(me);
  const records = recent.records.filter((r) => r.kind !== 'invoice' || readsInvoices(me));
  const out = [];
  if (!needle) {
    // The map: where you were, what you opened, what can be done, everything
    // there is. Four recent pages are two rows of the two-column map and three
    // records are three rows on a phone.
    const seen = new Set();
    for (const path of recent.pages) {
      const p = pages.find((x) => x.href === path);
      if (p && !seen.has(p.href) && seen.size < 4) { seen.add(p.href); out.push(pageItem(p, 'Recent')); }
    }
    for (const r of records.slice(0, 3)) out.push(recordItem(r));
    out.push(...commands);
    for (const p of pages) out.push(pageItem(p, 'Pages'));
    return out;
  }
  const lower = needle.toLowerCase();
  pages
    .map((p) => ({ p, s: scorePage(needle, p.label, p.keywords) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 6)
    .forEach(({ p }) => out.push(pageItem(p, 'Pages')));
  out.push(...byScore(needle).slice(0, 4));
  records
    .filter((r) => r.label.toLowerCase().includes(lower) || (r.hint || '').toLowerCase().includes(lower))
    .slice(0, 4)
    .forEach((r) => out.push(recordItem(r)));
  out.push(...openById(needle, me));
  out.push(...resultItems(data, me));
  return out.sort((a, b) => groupRank(a.group) - groupRank(b.group));
}

/** The line under the search box: the prefixes this member may use, or what the typed one is searching. */
function ScopeHint({ parsed, me }) {
  if (parsed.scope) {
    return html`<p class="mcsh-staff-palette__hint mcsh-quiet mcsh-xs">Searching ${parsed.scope.label} only · delete <${Kbd}>${parsed.scope.prefix}<//> to search everything</p>`;
  }
  if (parsed.commands) {
    return html`<p class="mcsh-staff-palette__hint mcsh-quiet mcsh-xs">Commands only · delete <${Kbd}>${COMMAND_PREFIX}<//> to search everything</p>`;
  }
  return html`
    <p class="mcsh-staff-palette__hint mcsh-quiet mcsh-xs">
      <span>Narrow the search with</span>
      ${scopesFor(me).map((s) => html`<${Kbd} key=${s.prefix}>${s.prefix}<//>`)}
      <span>or list commands with</span>
      <${Kbd}>${COMMAND_PREFIX}<//>
    </p>
  `;
}

export function StaffPalette({ open, onClose, me, initial = '' }) {
  const [q, setQ] = useState(initial);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [recent, setRecent] = useState({ pages: [], records: [] });
  const [density, setDensityNow] = useState(getDensity);
  const [audience] = useAudience();
  const panel = useRef(null);
  const list = useRef(null);
  const timer = useRef(null);
  const pressedOutside = useRef(false);
  const listId = useId();

  // The palette is a dialog like any other in the console: focus moves in,
  // the page behind is inert, Escape closes the topmost only, and focus
  // returns to whatever opened it.
  useDialogFocus(panel, open, onClose);
  useScrollLock(open);

  useEffect(() => {
    if (!open) return undefined;
    setQ(initial);
    setData(null);
    setCursor(0);
    setRecent({ pages: loadRecentPages(), records: loadRecentRecords() });
    setDensityNow(getDensity());
    return undefined;
  }, [open, initial]);

  // What was typed, split into its prefix and the term. The API is asked for
  // the term: `staff/search` for everything but `ip:`, which the customer
  // directory answers (it matches a sign-up address exactly).
  const parsed = useMemo(() => parseScope(q, me), [q, me]);
  const term = parsed.commands ? '' : parsed.term;
  const scoped = Boolean(parsed.scope);
  const ipScope = Boolean(parsed.scope?.ip);
  useEffect(() => {
    if (!open) return undefined;
    const long = scoped ? 1 : 2;
    if (term.length < long || (ipScope && !looksLikeIp(term))) { setData(null); setLoading(false); return undefined; }
    setLoading(true);
    clearTimeout(timer.current);
    let cancelled = false;
    // A search that is overtaken (more was typed, or the palette closed) is taken back from the server too:
    // its answer would be dropped here, and the server would still have worked for it.
    const control = typeof AbortController === 'function' ? new AbortController() : null;
    timer.current = setTimeout(() => {
      const path = ipScope ? `staff/customers?q=${encodeURIComponent(term)}&limit=8` : `staff/search?q=${encodeURIComponent(term)}`;
      staffApi.get(withAudience(path, audience), control ? { signal: control.signal } : {})
        .then((out) => { if (!cancelled) setData(ipScope ? { customers: Array.isArray(out) ? out : [] } : out); })
        .catch(() => { if (!cancelled) setData(null); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 180);
    return () => { cancelled = true; clearTimeout(timer.current); control?.abort(); };
  }, [term, scoped, ipScope, open, audience]);

  const items = useMemo(() => buildItems({ q, me, data, recent, density }), [q, me, data, recent, density]);
  useEffect(() => { setCursor(0); }, [items.length, q]);
  useEffect(() => {
    list.current?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const go = (item) => {
    if (item.remember !== false && item.kind !== 'page' && item.kind !== 'id') {
      rememberRecord({ path: item.href, label: item.title, kind: item.kind, hint: typeof item.sub === 'string' ? item.sub : '' });
    }
    onClose();
    if (item.run) item.run({ audience });
    else navigate(item.href);
  };

  const onKey = (e) => {
    const n = items.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => (n ? (c + 1) % n : 0)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => (n ? (c - 1 + n) % n : 0)); }
    else if (e.key === 'PageDown') { e.preventDefault(); setCursor((c) => Math.min(n - 1, c + 8)); }
    else if (e.key === 'PageUp') { e.preventDefault(); setCursor((c) => Math.max(0, c - 8)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[cursor]) go(items[cursor]);
      else if (parsed.commands) onClose();
      else if (scoped && term) go({ href: `${parsed.scope.list}${encodeURIComponent(term)}`, kind: 'page', remember: false });
      else if (q.trim()) go({ href: `/staff/customers?q=${encodeURIComponent(q.trim())}`, kind: 'page', remember: false });
    } else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };

  // The scrim closes only when the press began on it, so a drag that ends outside is not a dismissal.
  const onScrimDown = (e) => { pressedOutside.current = !panel.current?.contains(e.target); };
  const onScrimClick = (e) => {
    const outside = pressedOutside.current && !panel.current?.contains(e.target);
    pressedOutside.current = false;
    if (outside) onClose();
  };

  if (!open) return null;

  const needle = q.trim();
  const mark = parsed.commands || scoped ? parsed.term : needle;
  const optionId = (i) => `${listId}-o${i}`;
  let lastGroup = null;
  return html`
    <${Portal}>
      <div class="mcsh-staff-palette__scrim" data-staff-dialog onPointerDown=${onScrimDown} onClick=${onScrimClick}>
        <div ref=${panel} class="mcsh-staff-palette" role="dialog" aria-modal="true" aria-label="Search the console">
          <div class="mcsh-staff-palette__bar">
            <${Icon} name="search" size=${16} />
            <input
              maxlength="200"
              autofocus
              class="mcsh-staff-palette__input"
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls=${listId}
              aria-activedescendant=${items[cursor] ? optionId(cursor) : undefined}
              aria-autocomplete="list"
              aria-label="Search the console"
              value=${q}
              placeholder="Search pages, customers, orders, servers, invoices, tickets, coupons…"
              onInput=${(e) => setQ(e.target.value)}
              onKeyDown=${onKey}
              autocomplete="off"
              spellcheck="false"
            />
            ${loading ? html`<${Icon} name="loader" size=${14} class="mcsh-spin-icon" />` : html`<${Kbd}>Esc<//>`}
          </div>
          <${ScopeHint} parsed=${parsed} me=${me} />
          <ul id=${listId} ref=${list} class=${cx('mcsh-staff-palette__list', !needle && 'is-map')} role="listbox" aria-label="Results">
            ${items.map((item, i) => {
              const head = item.group !== lastGroup ? item.group : null;
              lastGroup = item.group;
              return html`
                ${head && html`<li class="mcsh-staff-palette__head" role="presentation" key=${`h-${item.group}`}>${head}</li>`}
                <li
                  key=${`${item.kind}-${item.id || item.href}-${i}`}
                  id=${optionId(i)}
                  role="option"
                  aria-selected=${i === cursor ? 'true' : 'false'}
                  class=${cx('mcsh-staff-palette__item', i === cursor && 'is-active', item.sub && 'has-sub', item.kind === 'command' && 'is-command')}
                  onMouseMove=${() => { if (cursor !== i) setCursor(i); }}
                  onClick=${() => go(item)}
                >
                  <span class="mcsh-staff-palette__icon"><${Icon} name=${item.icon} size=${14} /></span>
                  <span class="mcsh-staff-palette__copy">
                    <strong>${highlight(item.title, mark)}</strong>
                    ${item.sub && html`<span class="mcsh-quiet mcsh-xs">${highlight(item.sub, mark)}</span>`}
                  </span>
                  ${item.status && html`<${StatusPill} status=${item.status} size="sm" />`}
                  ${i === cursor && html`<span class="mcsh-staff-palette__go" aria-hidden="true"><${Kbd}>↵<//></span>`}
                </li>
              `;
            })}
            ${!items.length && !scoped && !parsed.commands && needle.length >= 2 && !loading && html`<li class="mcsh-staff-palette__empty" role="presentation">No page or record matches “${needle}” · Enter searches the customer directory for it</li>`}
            ${!items.length && !scoped && !parsed.commands && needle.length >= 2 && loading && html`<li class="mcsh-staff-palette__empty" role="presentation">Searching…</li>`}
            ${!items.length && !scoped && !parsed.commands && needle.length < 2 && html`<li class="mcsh-staff-palette__empty" role="presentation">Type a page, a name, hostname, email, invoice number, ticket number or server UUID</li>`}
            ${!items.length && parsed.commands && html`<li class="mcsh-staff-palette__empty" role="presentation">${parsed.term ? `No command matches “${parsed.term}”` : 'No commands for your role'}</li>`}
            ${!items.length && scoped && !parsed.term && html`<li class="mcsh-staff-palette__empty" role="presentation">Type ${parsed.scope.hint}</li>`}
            ${!items.length && scoped && parsed.term && ipScope && !looksLikeIp(parsed.term) && html`<li class="mcsh-staff-palette__empty" role="presentation">Type a full IP address, such as 203.0.113.9</li>`}
            ${!items.length && scoped && parsed.term && !(ipScope && !looksLikeIp(parsed.term)) && loading && html`<li class="mcsh-staff-palette__empty" role="presentation">Searching…</li>`}
            ${!items.length && scoped && parsed.term && !(ipScope && !looksLikeIp(parsed.term)) && !loading && html`<li class="mcsh-staff-palette__empty" role="presentation">No ${parsed.scope.label} match “${parsed.term}” · Enter opens the list filtered by it</li>`}
          </ul>
          <div class="mcsh-staff-palette__foot mcsh-quiet mcsh-xs">
            <span><${Kbd}>↑<//><${Kbd}>↓<//> move</span>
            <span><${Kbd}>↵<//> open</span>
            <span><${Kbd}>Esc<//> close</span>
            <span class="mcsh-staff-palette__foot-end"><${Kbd}>${modKey()}<//><${Kbd}>K<//> anywhere</span>
          </div>
        </div>
      </div>
    <//>
  `;
}
