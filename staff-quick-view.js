/**
 * Quick view: a record's peek in a drawer, without leaving the list.
 *
 *   const { open, node } = useQuickView();
 *   ...
 *   <${DataTable} quickView=${{ kind: 'customer' }} ... />
 *   ${node}
 *
 * `open(kind, id, { href, row })` shows a skeleton, then the record's card
 * (`lib/staff-quick.js` reads the routes and builds the card), and answers
 * `false`, doing nothing, for a kind the member's role cannot read, so the
 * row stays a link. A failed read says why and offers Retry. The drawer is
 * the kit's `Drawer`: Escape and the backdrop close it, and focus goes back
 * to the row it came from.
 *
 * A card may carry `actions` (a server's Suspend, Unsuspend and Delete server,
 * for the roles that may use them); the footer shows them beside Close and
 * Open (`components/staff-service-actions.js`). After one, the drawer reads
 * its card again, or closes when the record is gone, and the page that
 * opened it hears `useQuickView({ onChanged })` so it can reload its list.
 *
 * Pages import from `components/staff-ui.js`, which re-exports this module.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { currentQuickOpener, canQuickView, loadQuickCard, quickAdapter, quickHref, setQuickOpener } from '../lib/staff-quick.js';
import { useMe } from '../lib/staff-view.js';
import { SkeletonRows } from './skeleton.js';
import { Button, Link, cx } from './staff-controls.js';
import { Drawer } from './staff-dialog.js';
import { QuickActions } from './staff-service-actions.js';
import { Facts, LoadError, StatusPill } from './staff-ui.js';

const html = htm.bind(h);

const KIND_ICONS = {
  customer: 'user', order: 'shopping-bag', invoice: 'receipt', server: 'server', ticket: 'inbox', coupon: 'ticket', refund: 'coins',
};

const STAT_TONES = new Set(['danger', 'warn', 'accent', 'info', 'muted']);

/** What went wrong, in the API's words. */
function reason(err) {
  const detail = err?.detail ?? err?.message;
  if (typeof detail === 'string' && detail) return detail;
  if (detail && typeof detail === 'object') return detail.message || detail.detail || 'The record could not be read';
  return 'The record could not be read';
}

/** One card, every kind: badges, figures, facts, short lists, links. Display only. */
export function QuickCard({ card }) {
  if (!card || typeof card !== 'object') return null;
  const badges = (card.badges || []).filter(Boolean);
  const stats = (card.stats || []).filter(Boolean);
  const sections = (card.sections || []).filter((s) => s && (s.items || []).length);
  const lists = (card.lists || []).filter(Boolean);
  const links = (card.links || []).filter((l) => l && l.href);
  return html`
    <div class="mcsh-staff-quick">
      ${badges.length > 0 && html`
        <div class="mcsh-staff-quick__badges">
          ${badges.map((b, i) => html`<${StatusPill} key=${i} status=${b.status} label=${b.label} size="sm" />`)}
        </div>
      `}
      ${stats.length > 0 && html`
        <div class="mcsh-staff-quick__stats">
          ${stats.map((s, i) => {
            const shown = s.value == null || s.value === '' ? '—' : String(s.value);
            return html`
              <div key=${i} class="mcsh-staff-quick__stat">
                <span class="mcsh-staff-quick__statlabel" title=${String(s.label ?? '')}>${s.label}</span>
                <strong class=${cx('mcsh-staff-quick__statvalue', STAT_TONES.has(s.tone) && `is-${s.tone}`)} title=${shown}>${shown}</strong>
              </div>
            `;
          })}
        </div>
      `}
      ${sections.map((section, i) => html`
        <section key=${i} class="mcsh-staff-quick__section">
          <h3 class="mcsh-staff-quick__heading">${section.title}</h3>
          <${Facts} items=${section.items} cols=${1} layout="rows" />
        </section>
      `)}
      ${lists.map((list, i) => html`
        <section key=${i} class="mcsh-staff-quick__section">
          <h3 class="mcsh-staff-quick__heading">${list.title}</h3>
          ${(list.items || []).length === 0
            ? html`<p class="mcsh-quiet mcsh-sm">${list.empty || 'Nothing here'}</p>`
            : html`
              <ul class="mcsh-staff-quick__list">
                ${list.items.map((item, j) => {
                  const body = html`
                    <span class="mcsh-staff-quick__item">
                      <span class="mcsh-staff-quick__itemtitle" title=${String(item.title ?? '')}>${item.title == null || item.title === '' ? '—' : item.title}</span>
                      ${item.sub != null && item.sub !== '' && html`<span class="mcsh-staff-quick__itemsub" title=${String(item.sub)}>${item.sub}</span>`}
                    </span>
                    ${item.meta != null && item.meta !== '' && html`<span class="mcsh-staff-quick__itemmeta">${item.meta}</span>`}
                  `;
                  return html`<li key=${j}>${item.href ? html`<${Link} href=${item.href} class="mcsh-staff-quick__row is-link">${body}<//>` : html`<div class="mcsh-staff-quick__row">${body}</div>`}</li>`;
                })}
              </ul>
            `}
        </section>
      `)}
      ${links.length > 0 && html`
        <div class="mcsh-staff-quick__links">
          ${links.map((l, i) => html`<${Button} key=${i} href=${l.href} variant="outline" size="sm" iconRight="arrow-up-right">${l.label}<//>`)}
        </div>
      `}
    </div>
  `;
}

/**
 * The drawer. `status` is loading, ready or error; `card` holds the card once
 * it is ready. `useQuickView` renders it as `node`, so a page rarely does.
 */
export function QuickView({ kind, id, href, status = 'loading', card, error = '', onClose, onRetry, onChanged }) {
  const adapter = quickAdapter(kind);
  const label = adapter?.label || 'Record';
  const to = quickHref(kind, id, card, href);
  const actions = status === 'ready' && card?.actions?.length ? card.actions : undefined;
  return html`
    <${Drawer} title=${card?.title || label} subtitle=${card?.subtitle || undefined} icon=${KIND_ICONS[kind] || 'file-text'} size="md" onClose=${onClose}
      footer=${html`
        <${QuickActions} actions=${actions} onChanged=${onChanged} />
        <${Button} variant="ghost" onClick=${onClose}>Close<//>
        ${to && html`<${Button} href=${to} variant="accent" iconRight="arrow-up-right">Open ${label.toLowerCase()}<//>`}
      `}>
      ${status === 'loading' && html`<div aria-busy="true"><${SkeletonRows} rows=${6} height="2.5rem" panel=${false} /></div>`}
      ${status === 'error' && html`<${LoadError} message=${`Could not load this ${label.toLowerCase()} · ${error}`} onRetry=${onRetry} />`}
      ${status === 'ready' && html`<${QuickCard} card=${card} />`}
    <//>
  `;
}

/**
 * `{ open, close, node }`. Render `node` once, at the page's root. The hook
 * also registers its `open` for `DataTable quickView`, so a table needs
 * nothing passed to it. `onChanged()` is called after a card's action
 * changed the record, so the page that opened the drawer can reload what it
 * lists; a page that passes nothing keeps what it shows until its next load.
 */
export function useQuickView({ onChanged } = {}) {
  const me = useMe();
  const meRef = useRef(me);
  meRef.current = me;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const [state, setState] = useState(null);
  const shown = useRef(null);
  shown.current = state;
  const gen = useRef(0);

  const load = useCallback((req) => {
    const mine = ++gen.current;
    setState({ ...req, status: 'loading', card: null, error: '' });
    loadQuickCard(req.kind, req.id, { me: meRef.current, row: req.row })
      .then((card) => { if (mine === gen.current) setState((s) => (s ? { ...s, status: 'ready', card } : s)); })
      .catch((err) => { if (mine === gen.current) setState((s) => (s ? { ...s, status: 'error', error: reason(err) } : s)); });
  }, []);

  const open = useCallback((kind, id, opts = {}) => {
    if (!canQuickView(meRef.current, kind)) return false;
    load({ kind, id, href: opts.href, row: opts.row });
    return true;
  }, [load]);

  const close = useCallback(() => {
    gen.current += 1;
    setState(null);
  }, []);

  // Reads the card again and swaps it in, so the drawer does not go back to a skeleton under the member's hand.
  const refresh = useCallback(() => {
    const req = shown.current;
    if (!req) return;
    const mine = ++gen.current;
    loadQuickCard(req.kind, req.id, { me: meRef.current, row: req.row })
      .then((card) => { if (mine === gen.current) setState((s) => (s ? { ...s, status: 'ready', card, error: '' } : s)); })
      .catch((err) => { if (mine === gen.current) setState((s) => (s ? { ...s, status: 'error', error: reason(err) } : s)); });
  }, []);

  const changed = useCallback(({ ended = false } = {}) => {
    if (ended) close(); else refresh();
    changedRef.current?.();
  }, [close, refresh]);

  useEffect(() => {
    setQuickOpener(open);
    return () => { if (currentQuickOpener() === open) setQuickOpener(null); };
  }, [open]);

  const node = state
    ? html`<${QuickView} kind=${state.kind} id=${state.id} href=${state.href} status=${state.status} card=${state.card} error=${state.error}
        onClose=${close} onRetry=${() => load(state)} onChanged=${changed} />`
    : null;
  return { open, close, node };
}

export { html };
