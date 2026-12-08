/**
 * The left pane of the ticket workspace: the list of the view the member
 * came from, so the next ticket is one key away. A row is compact (subject,
 * customer, status, how long ago), the open one is marked, and the header
 * says where in the list it is ("3 of 25+": a full page may have more behind it).
 *
 * The page loads the list with the same filters the inbox used
 * (`listRequest` in `lib/staff-tickets.js`) and keeps it current; the pane
 * only draws it. `usePaneVisible` says whether the pane is on screen at the
 * page's width, so a page that hides it does not poll for it.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useLayoutEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { TicketManagedMark, TicketTierMark, ticketCustomer, ticketNumber, ticketTitle, viewLabel } from '../lib/staff-tickets.js';
import { SkeletonRows } from './skeleton.js';
import { Link, LoadError, StatusPill, ago, cx, when } from './staff-ui.js';

const html = htm.bind(h);

/** "3 of 25+" for the ticket at `index` in a list of `count` that may be a full page, or '' when it is not in the list. */
export function positionText(index, count, full) {
  if (!(index >= 0) || !(count > 0)) return '';
  return `${index + 1} of ${count}${full ? '+' : ''}`;
}

export function TicketPane({ filters, rows, loading = false, error = '', onRetry, activeId, hrefFor, pageSize = 25, class: cls = '' }) {
  const list = Array.isArray(rows) ? rows : [];
  const index = list.findIndex((t) => Number(t.id) === Number(activeId));
  const where = positionText(index, list.length, list.length >= pageSize);
  const activeRef = useRef(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId, list.length]);

  return html`
    <nav class=${cx('mcsh-staff-ticket-pane', cls)} aria-label=${`${viewLabel(filters)} tickets`}>
      <header class="mcsh-staff-ticket-pane__head">
        <span class="mcsh-staff-ticket-pane__view"><${Icon} name="inbox" size=${13} />${viewLabel(filters)}</span>
        ${where && html`<span class="mcsh-staff-ticket-pane__count" title="Where this ticket is in the list">${where}</span>`}
      </header>
      ${error && html`<div class="mcsh-staff-ticket-pane__error"><${LoadError} message=${error} onRetry=${onRetry} /></div>`}
      ${loading && list.length === 0 && html`<div aria-busy="true"><${SkeletonRows} rows=${6} height="3.25rem" panel=${false} /></div>`}
      ${!loading && !error && list.length === 0 && html`<p class="mcsh-staff-ticket-pane__empty mcsh-quiet mcsh-sm">Nothing in this view right now</p>`}
      <ul class="mcsh-staff-ticket-pane__list">
        ${list.map((t) => {
          const on = Number(t.id) === Number(activeId);
          const customer = ticketCustomer(t);
          return html`
            <li key=${t.id} ref=${on ? activeRef : undefined}>
              <${Link} href=${hrefFor(t)} class=${cx('mcsh-staff-ticket-row', on && 'is-open', t.unread_count > 0 && 'is-unread')} aria-current=${on ? 'page' : undefined} title=${ticketTitle(t)}>
                <span class="mcsh-staff-ticket-row__top">
                  <span class="mcsh-staff-ticket-row__subject">${ticketTitle(t)}</span>
                  <span class="mcsh-staff-ticket-row__ago" title=${when(t.last_message_at || t.created_at)}>${ago(t.last_message_at || t.created_at)}</span>
                </span>
                <span class="mcsh-staff-ticket-row__sub">
                  <span class="mcsh-staff-ticket-row__who">${ticketNumber(t)}${customer ? ` · ${customer}` : ''}</span>
                  <${TicketTierMark} ticket=${t} />
                  <${TicketManagedMark} ticket=${t} />
                  <${StatusPill} status=${t.status} size="sm" />
                </span>
              <//>
            </li>
          `;
        })}
      </ul>
    </nav>
  `;
}

/**
 * Whether the pane is shown at the page's width: true while an element in it
 * has a box. A pane the stylesheet hides below a width has none, and a page
 * that hides it asks the API nothing for it. `ref` is the element to watch.
 */
export function usePaneVisible(ref, deps = []) {
  const [on, setOn] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver !== 'function') return undefined;
    const read = () => setOn(el.getClientRects().length > 0);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el.parentElement || el);
    return () => ro.disconnect();
  }, deps);
  return on;
}

/**
 * Sizes the workspace to what is left of the window: the element's own top
 * edge to the bottom of the viewport, as the custom property `--staff-ticket-h`
 * the stylesheet reads on a wide page column (a narrow one lets the page
 * scroll and ignores it). It re-reads when the window or the page above it
 * changes size, so a callout above the panes takes its room from them.
 */
export function useFillViewport(ref, deps = []) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const fit = () => {
      const top = el.getBoundingClientRect().top + window.scrollY;
      const room = window.innerHeight - top - 16;
      el.style.setProperty('--staff-ticket-h', `${Math.max(480, Math.min(1040, Math.round(room)))}px`);
    };
    fit();
    window.addEventListener('resize', fit);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
    ro?.observe(document.body);
    return () => { window.removeEventListener('resize', fit); ro?.disconnect(); };
  }, deps);
}
