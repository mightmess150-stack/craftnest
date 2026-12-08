/**
 * The orders board: the same orders as the list, in the columns a person
 * works through them. Waiting for payment, being built, install failed, live
 * this week, suspended and canceled this week. A column's title filters the
 * list to it; a card opens the order's quick view and its title the page; a
 * column that holds more than it shows says how many more and links to the
 * list. Install failed can be retried in one confirm for every card shown.
 *
 * The data is `GET staff/orders/board`; the page owns the request and this
 * draws what came back.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { navigate } from '../router.js';
import { showToast } from './toast.js';
import { SkeletonRows } from './skeleton.js';
import { retryProvisions } from '../lib/staff-billing-load.js';
import { boardLate, boardListHref, boardMore } from '../lib/staff-billing.js';
import { can } from '../lib/staff-view.js';
import {
  Button, Link, LoadError, StatusPill, ago, cx, customerName, humanize, money, needsRole, when,
} from './staff-ui.js';

const html = htm.bind(h);

const LABELS = {
  pending_payment: 'Waiting for payment',
  provisioning: 'Provisioning',
  install_failed: 'Install failed',
  active_recent: 'Active, last 7 days',
  suspended: 'Suspended',
  canceled_recent: 'Canceled, last 7 days',
};

const EMPTY = {
  pending_payment: 'No order is waiting for payment',
  provisioning: 'Nothing is being built',
  install_failed: 'No install has failed',
  active_recent: 'No order went live this week',
  suspended: 'Nothing is suspended',
  canceled_recent: 'Nothing was canceled this week',
};

const TONE = { pending_payment: 'warn', provisioning: 'info', install_failed: 'danger', active_recent: 'accent', suspended: 'danger', canceled_recent: 'muted' };

const cycle = (c) => ({ monthly: '/mo', weekly: '/wk', quarterly: '/qtr', annually: '/yr', yearly: '/yr', hourly: '/hr' }[String(c || '').toLowerCase()] || '');

/** One order as a card. The card peeks; the title is the way to the page. */
function Card({ column, order, open }) {
  const href = `/staff/orders/${order.id}`;
  const late = boardLate(column.key, order);
  const who = order.customer ? customerName(order.customer) : (order.customer_email || '—');
  const title = order.hostname || order.product_name || `Order #${order.id}`;
  const peek = () => { if (open('order', order.id, { href }) === false) navigate(href); };
  const onClick = (e) => {
    if (e.defaultPrevented || e.target.closest('a[href], button')) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) { window.open(href, '_blank', 'noopener'); return; }
    peek();
  };
  const onKey = (e) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    peek();
  };
  return html`
    <li class=${cx('mcsh-staff-board__card', late && 'is-late')} tabindex="0" onClick=${onClick} onKeyDown=${onKey}
      aria-label=${`${title}, order ${order.id}, ${who}. Press Enter for a quick view.`}>
      <div class="mcsh-staff-board__top">
        <${Link} href=${href} class="mcsh-staff-board__title" title=${title}>${title}<//>
        ${late && html`<${StatusPill} status="overdue" label="Late" size="sm" title=${`Waiting since ${when(order.created_at)}`} />`}
      </div>
      <p class="mcsh-staff-board__sub" title=${`#${order.id} · ${order.product_name || ''}`}>#${order.id}${order.product_name ? ` · ${order.product_name}` : ''}${order.is_free ? ' · free tier' : ''}</p>
      <p class="mcsh-staff-board__who" title=${who}>${who}</p>
      <div class="mcsh-staff-board__meta">
        <span>${order.amount == null || order.is_free ? html`<span class="mcsh-quiet">Free</span>` : html`${money(order.amount, order.currency)}<span class="mcsh-quiet">${cycle(order.billing_cycle)}</span>`}</span>
        <span class="mcsh-quiet" title=${when(order.created_at)}>${ago(order.created_at)}</span>
      </div>
      ${order.platform_status && order.platform_status !== order.status && html`<p class="mcsh-staff-board__sub">Server ${humanize(order.platform_status).toLowerCase()}</p>`}
    </li>
  `;
}

function Column({ column, open, me, busy, onRetry }) {
  const items = Array.isArray(column.items) ? column.items : [];
  const more = boardMore(column);
  const key = column.key;
  const retry = key === 'install_failed' && items.length > 0;
  return html`
    <section class=${cx('mcsh-staff-board__col', `is-${TONE[key] || 'muted'}`)} aria-label=${column.label || LABELS[key] || humanize(key)}>
      <header class="mcsh-staff-board__head">
        <${Link} href=${boardListHref(key)} class="mcsh-staff-board__name" title="Show these orders in the list">${column.label || LABELS[key] || humanize(key)}<//>
        <span class="mcsh-staff-board__count">${Number(column.count) || 0}</span>
      </header>
      ${retry && html`
        <${Button} size="sm" variant="outline" icon="refresh-cw" loading=${busy} disabled=${busy}
          disabledReason=${can(me, 'support') ? undefined : needsRole('support')} onClick=${() => onRetry(column)}>
          Retry ${items.length === 1 ? 'this order' : `all ${items.length}`}…
        <//>
      `}
      ${items.length === 0
        ? html`<p class="mcsh-staff-board__empty">${EMPTY[key] || 'Nothing here'}</p>`
        : html`<ul class="mcsh-staff-board__cards">${items.map((order) => html`<${Card} key=${order.id} column=${column} order=${order} open=${open} />`)}</ul>`}
      ${more > 0 && html`<${Link} href=${boardListHref(key)} class="mcsh-staff-board__more">${more} more in the list<//>`}
    </section>
  `;
}

function BoardSkeleton() {
  return html`
    <div class="mcsh-staff-board" aria-busy="true">
      ${[0, 1, 2, 3, 4, 5].map((i) => html`<section key=${i} class="mcsh-staff-board__col"><${SkeletonRows} rows=${2} height="5.5rem" panel=${false} /></section>`)}
    </div>
  `;
}

/**
 * `board` is the answer of `staff/orders/board`; `open` is the page's quick
 * view opener; `confirmDialog` is the page's `useStaffConfirm().confirm`;
 * `onChanged` reloads the board and the tiles after a retry.
 */
export function OrdersBoard({ board, loading, error, onReload, open, me, confirmDialog, onChanged }) {
  const [busy, setBusy] = useState(false);
  const columns = Array.isArray(board?.columns) ? board.columns : [];

  async function retryColumn(column) {
    const items = column.items || [];
    const more = boardMore(column);
    const ok = await confirmDialog({
      title: `Queue provisioning again for ${items.length === 1 ? '1 order' : `${items.length} orders`}?`,
      body: html`<p>The provisioning job runs once more for each order shown in this column${more ? `, ${items.length} of ${column.count}` : ''}, one after the other. Customers are not charged again, and an order waiting on an unpaid invoice is refused and left as it is.</p>`,
      confirmLabel: items.length === 1 ? 'Retry provisioning' : `Retry ${items.length} orders`,
      icon: 'refresh-cw',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const { done, failed } = await retryProvisions(items);
      const noun = (n) => (n === 1 ? '1 order' : `${n} orders`);
      if (!failed.length) showToast(`Provisioning queued for ${noun(done.length)}`);
      else if (!done.length) showToast(`Could not queue provisioning for ${noun(failed.length)} · ${failed[0].reason}`, 'error');
      else showToast(`Provisioning queued for ${done.length} of ${items.length} orders · ${noun(failed.length)} refused: ${failed[0].reason}`, 'error');
      onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  if (error && !columns.length) return html`<${LoadError} message=${error} onRetry=${onReload} />`;
  if (loading && !columns.length) return html`<${BoardSkeleton} />`;
  return html`
    <div class="mcsh-staff-board" role="group" aria-label="Orders by stage">
      ${columns.map((column) => html`<${Column} key=${column.key} column=${column} open=${open} me=${me} busy=${busy} onRetry=${retryColumn} />`)}
    </div>
  `;
}
