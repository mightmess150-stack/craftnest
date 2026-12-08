/**
 * What more than one console page draws: an order row, an invoice row, the
 * billing term, a customer's name, a free order's source and a memory size.
 * They live here so a page never imports
 * another page for a helper, which would load that whole page with it.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import {
  CopyText,
  CustomerLink,
  RowSub,
  RowTitle,
  StatusPill,
  ago,
  customerName,
  dateOnly,
  duration,
  humanize,
  money,
  toDate,
  when,
} from '../components/staff-ui.js';
import { displayName } from './staff-names.js';

const html = htm.bind(h);

export { displayName };

const OPEN = new Set(['unpaid', 'overdue', 'open', 'pending']);

export const isOpen = (inv) => OPEN.has(String(inv?.status));
export const pastDue = (inv) => isOpen(inv) && (inv.status === 'overdue' || (inv.due_date && toDate(inv.due_date)?.getTime() < Date.now()));

/** What sits under the invoice number: a part payment, the free tier; nothing for the plain case. */
function invoiceSub(r) {
  const total = Number(r.total) || 0;
  const paid = Number(r.amount_paid) || 0;
  return [
    r.is_free && 'free tier',
    isOpen(r) && paid > 0 && paid < total && `${money(paid, r.currency)} of ${money(total, r.currency)} paid`,
  ].filter(Boolean).join(' · ');
}

/**
 * The one way an invoice row reads: the list and the order page's Invoices
 * panel both take these. The number over what is notable about it, who owes
 * it, its state, the total, the day it is due (red with "was due" once past)
 * and when it was issued. `compact` drops the customer for a panel whose page
 * already names them.
 */
export function invoiceColumns({ compact = false } = {}) {
  const cols = [
    {
      key: 'invoice_number',
      label: 'Invoice',
      fill: true,
      render: (r) => {
        const sub = invoiceSub(r);
        return html`
          <${RowTitle}>${r.invoice_number || `Invoice #${r.id}`}<//>
          ${sub && html`<${RowSub}>${sub}<//>`}
        `;
      },
    },
  ];
  if (!compact) cols.push({ key: 'customer', label: 'Customer', shrink: true, render: (r) => html`<${CustomerLink} customer=${r.customer} id=${r.customer_id} email=${r.customer_email} compact=${true} />` });
  cols.push(
    { key: 'status', label: 'Status', shrink: true, render: (r) => html`<${StatusPill} status=${r.status} />` },
    { key: 'total', label: 'Total', align: 'num', render: (r) => money(r.total, r.currency) },
    {
      key: 'due_date',
      // The brief rows an order or a customer page lists carry `paid_at` but no
      // due date, so there the column is the day it was paid; a `—` is "not yet".
      label: compact ? 'Paid' : 'Due',
      hideBelow: 'md',
      shrink: true,
      render: (r) => {
        if (isOpen(r)) {
          if (!r.due_date) return html`<span class="mcsh-quiet">—</span>`;
          const late = pastDue(r);
          return html`<span class=${late ? 'mcsh-staff-late' : ''} title=${`${when(r.due_date)}${late && r.waiting_seconds ? ` · ${duration(r.waiting_seconds)} late` : ''}`}>${late ? 'was due ' : ''}${dateOnly(r.due_date)}</span>`;
        }
        return r.paid_at
          ? html`<span class="mcsh-quiet" title=${when(r.paid_at)}>${compact ? '' : 'paid '}${dateOnly(r.paid_at)}</span>`
          : html`<span class="mcsh-quiet">—</span>`;
      },
    },
    // On a phone the order and customer panels keep number, state and total and
    // fit their box; the invoice page has the issue date.
    { key: 'created_at', label: 'Issued', align: 'right', shrink: true, hide: compact, render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
  );
  return cols;
}

export function cycleLabel(cycle) {
  return { monthly: '/mo', weekly: '/wk', quarterly: '/qtr', annually: '/yr', yearly: '/yr', hourly: '/hr' }[String(cycle || '').toLowerCase()] || '';
}

/**
 * The one way an order row reads: the hostname over its number and plan, who
 * owns it, its state, the price, when it next renews and when it was placed.
 * `compact` is the home page's recent-orders panel: three columns, with the
 * customer under the hostname since there is no column for them. The
 * optional columns (term, when it was built, the server's own state, and the channel when `channel` draws one) are off
 * until a member picks them from the table's Columns menu.
 */
export function orderColumns({ compact = false, channel } = {}) {
  const plan = (r) => `${r.product_name || (r.product_type ? humanize(r.product_type) : '')}${r.is_free ? ' · free tier' : ''}`;
  const cols = [
    {
      key: 'hostname',
      label: 'Order',
      fill: true,
      render: (r) => html`
        <${RowTitle}>${r.hostname || r.product_name || `Order #${r.id}`}<//>
        <${RowSub} title=${compact ? undefined : plan(r) || undefined}>${compact
          ? `#${r.id} · ${r.customer ? customerName(r.customer) : r.customer_email || '—'}`
          : [`#${r.id}`, plan(r)].filter(Boolean).join(' · ')}<//>
      `,
    },
  ];
  if (!compact) cols.push({ key: 'customer', label: 'Customer', shrink: true, render: (r) => html`<${CustomerLink} customer=${r.customer} id=${r.customer_id} email=${r.customer_email} compact=${true} />` });
  cols.push({
    key: 'status',
    label: 'Status',
    shrink: true,
    render: (r) => html`
      <div class="mcsh-staff-cell">
        <${StatusPill} status=${r.status} />
        ${r.platform_status && r.platform_status !== r.status && html`<span class="mcsh-quiet mcsh-xs">server ${humanize(r.platform_status).toLowerCase()}</span>`}
        ${r.waiting_seconds != null && r.waiting_seconds > 0 && html`<span class="mcsh-staff-late mcsh-xs">waiting ${duration(r.waiting_seconds)}</span>`}
      </div>`,
  });
  if (!compact) {
    cols.push({ key: 'amount', label: 'Price', align: 'num', render: (r) => (r.amount == null ? html`<span class="mcsh-quiet">—</span>` : html`${money(r.amount, r.currency)}<span class="mcsh-quiet mcsh-xs">${cycleLabel(r.billing_cycle)}</span>`) });
    cols.push({ key: 'next_due_date', label: 'Next due', hideBelow: 'lg', shrink: true, render: (r) => (r.next_due_date ? html`<span title=${when(r.next_due_date)}>${dateOnly(r.next_due_date)}</span>` : html`<span class="mcsh-quiet">—</span>`) });
  }
  cols.push({
    key: 'created_at',
    label: 'Placed',
    align: 'right',
    shrink: true,
    hideBelow: compact ? undefined : 'md',
    render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>`,
  });
  if (!compact) {
    cols.push({ key: 'term', label: 'Term', optional: true, shrink: true, render: (r) => (r.billing_cycle ? humanize(r.billing_cycle) : html`<span class="mcsh-quiet">—</span>`) });
    cols.push({ key: 'provisioned_at', label: 'Built', optional: true, shrink: true, render: (r) => (r.provisioned_at ? html`<span title=${when(r.provisioned_at)}>${dateOnly(r.provisioned_at)}</span>` : html`<span class="mcsh-quiet">—</span>`) });
    cols.push({ key: 'platform_status', label: 'Server', optional: true, shrink: true, render: (r) => (r.platform_status ? html`<${StatusPill} status=${r.platform_status} size="sm" />` : html`<span class="mcsh-quiet">—</span>`) });
    if (channel) cols.push({ key: 'channel', label: 'Channel', optional: true, shrink: true, title: 'The channel of the last visit before the order', render: (r) => (r.channel ? channel(r.channel) : html`<span class="mcsh-quiet">—</span>`) });
  }
  return cols;
}

const NETWORK_WORDS = { residential: 'home connection', hosting: 'hosting', vpn: 'VPN', proxy: 'proxy', tor: 'Tor exit', private: 'private address' };
const NETWORK_SOURCES = { maxmind: 'MaxMind', tor: 'the Tor exit list', x4bnet_vpn: 'the VPN list', x4bnet_datacenter: 'the datacenter list' };

/**
 * Where a free server's order came from, as one fact for the page header:
 * the address, the kind of network, and when. Null for a paid server or one
 * ordered before the free-tier checks recorded it.
 */
export function grantMeta(grant) {
  if (!grant || !grant.ip) return null;
  const kind = NETWORK_WORDS[grant.ip_kind] || grant.ip_kind || 'unknown network';
  const rule = String(grant.ip_source || '').match(/^rule:(\d+)$/);
  const by = rule ? `rule #${rule[1]}` : NETWORK_SOURCES[grant.ip_source];
  const title = `Free order from ${grant.ip}${grant.created_at ? ` on ${when(grant.created_at)}` : ''}: ${kind}${by ? `, going by ${by}` : ''}`;
  return html`<span title=${title}>free order from <${CopyText} value=${grant.ip} label="Copy address" /> · ${kind}${grant.created_at ? ` · ${dateOnly(grant.created_at)}` : ''}</span>`;
}

/** `2048` → `2 GB`, `512` → `512 MB`. */
export function mib(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1024 && n % 256 === 0) return `${(n / 1024).toFixed(n % 1024 === 0 ? 0 : 1)} GB`;
  return `${n} MB`;
}
