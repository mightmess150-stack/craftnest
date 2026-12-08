/**
 * Payments: every transaction the brand has recorded, the invoices the
 * retry job (dunning) is working, and the chargebacks raised against its
 * customers. These are three tabs on `?tab=`, each with its own figures and
 * filters in the address. A transaction or a dunning row peeks at its invoice
 * and a dispute opens in a drawer with the evidence deadline. Billing roles
 * only: the sidebar hides it from support and the API refuses them, so a role
 * that reaches the address reads why instead.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Select } from '../components/select.js';
import { SkeletonRows } from '../components/skeleton.js';
import { showToast } from '../components/toast.js';
import { can, useMe } from '../lib/staff-view.js';
import { DISPUTE_HELP, DUNNING_HELP, DunningPill, downloadWithToken, dunningWord, gatewayName, transactionColumns } from '../components/staff-invoice-actions.js';
import { useUpdatedAt } from '../lib/staff-billing-load.js';
import { dayText } from '../lib/staff-period.js';
import {
  Button,
  Callout,
  CopyText,
  CustomerLink,
  DataTable,
  Drawer,
  Facts,
  Link,
  LoadError,
  Panel,
  RowSub,
  RowTitle,
  SearchField,
  Segmented,
  Stat,
  StatStrip,
  StaffPage,
  StatusPill,
  Tabs,
  Toolbar,
  ago,
  customerName,
  dateOnly,
  describe,
  humanize,
  money,
  num,
  toDate,
  useLoad,
  readUrlFilters,
  useTab,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const PAGE = 50;

const TABS = [
  { key: 'transactions', label: 'Transactions', icon: 'credit-card' },
  { key: 'dunning', label: 'Dunning', icon: 'rotate-cw' },
  { key: 'disputes', label: 'Disputes', icon: 'shield-alert' },
];

const TYPES = [
  { value: '', label: 'Any type' },
  { value: 'payment', label: 'Payments' },
  { value: 'refund', label: 'Refunds' },
  { value: 'credit_add', label: 'Wallet credits' },
  { value: 'credit_deduct', label: 'Wallet deductions' },
  { value: 'chargeback', label: 'Chargebacks' },
];

// --- transactions ---------------------------------------------------------------

const TX_FILTERS = { type: '', q: '', customer: '', gateway: '', created_after: '', created_before: '', offset: 0 };

/** The payment methods a transaction can name, for the pick; a link from analytics may carry one that is not here, and it still filters. */
const GATEWAYS = [
  { value: '', label: 'Any method' },
  { value: 'stripe', label: 'Stripe' },
  { value: 'paypal', label: 'PayPal' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'credit', label: 'Wallet' },
  { value: 'manual', label: 'Manual' },
];

/**
 * A type's total over the window in the currency it moved in, or one figure
 * per currency when it moved in several, since dollars and euros added
 * together are no amount. An older API answers one total with no currency.
 */
function typeTotal(entry) {
  if (!entry || !Number(entry.count)) return undefined;
  if (entry.currency) return money(entry.total, entry.currency);
  const per = Object.entries(entry.by_currency || {});
  return per.length ? per.map(([code, b]) => money(b.total, code)).join(' + ') : money(entry.total);
}

/** The query the transactions list and its CSV take for the filters in the address (`since` and `until` are whole days). */
function txParams(f, extra = {}) {
  const params = new URLSearchParams(extra);
  if (f.type) params.set('type', f.type);
  if (f.q) params.set('q', f.q);
  if (f.customer) params.set('customer_id', String(f.customer));
  if (f.gateway) params.set('gateway', f.gateway);
  if (f.created_after) params.set('since', f.created_after);
  if (f.created_before) params.set('until', f.created_before);
  return params;
}

/** `tick` is the header's refresh: every tab reloads what it shows when it changes. `onStamp` tells the header when the list last answered. */
function Transactions({ tick, onStamp }) {
  // `customer` is how an invoice or customer page lands here on one person's money.
  const { filters, update, reset, isFiltered } = useUrlFilters(TX_FILTERS);
  const { type, q, customer, gateway, created_after: after, created_before: before, offset } = filters;
  const stats = useLoad(() => staffApi.get('staff/transactions/stats?days=30').catch(() => null), [tick]);
  const list = useLoad(() => staffApi.get(`staff/transactions?${txParams(filters, { limit: String(PAGE), offset: String(offset) })}`), [type, q, customer, gateway, after, before, offset, tick]);
  const at = useUpdatedAt(list.data);
  useEffect(() => { if (at) onStamp?.(at); }, [at]);

  const rows = Array.isArray(list.data) ? list.data : [];
  const by = stats.data?.by_type || {};
  const paged = offset > 0 || rows.length >= PAGE;
  const typeLabel = TYPES.find((t) => t.value === type)?.label;
  const customerRow = customer ? rows.find((t) => String(t.customer_id ?? t.customer?.id) === String(customer)) : null;
  const customerLabel = customerRow ? (customerRow.customer ? customerName(customerRow.customer) : customerRow.customer_email) : null;

  const chargebacks = Number(by.chargeback?.count) > 0;
  const tile = (key, label, icon, tone, verb) => html`
    <${Stat} icon=${icon} tone=${tone} label=${label} value=${typeTotal(by[key])} sub=${Number(by[key]?.count) > 0 ? `${num(by[key].count)} ${verb} in 30 days` : 'None in 30 days'}
      loading=${stats.loading && !stats.data} href=${`/staff/payments?type=${key}`} active=${type === key} />
  `;
  const chips = [
    type && { key: 'type', label: `Type: ${typeLabel || humanize(type)}`, onRemove: () => update({ type: '' }) },
    gateway && { key: 'gateway', label: `Method: ${gatewayName(gateway)}`, onRemove: () => update({ gateway: '' }) },
    (after || before) && {
      key: 'dates',
      label: after && before ? `${dayText(after)} to ${dayText(before)}` : after ? `From ${dayText(after)}` : `Until ${dayText(before)}`,
      onRemove: () => update({ created_after: '', created_before: '' }),
    },
    customer && { key: 'customer', label: `Customer: ${customerLabel || `#${customer}`}`, onRemove: () => update({ customer: '' }) },
    q && { key: 'q', label: `“${q}”`, onRemove: () => update({ q: '' }) },
  ];
  const gateways = GATEWAYS.some((g) => g.value === gateway) ? GATEWAYS : [...GATEWAYS, { value: gateway, label: gatewayName(gateway) }];

  return html`
    <div class="mcsh-stack">
      <${StatStrip} cols=${chargebacks ? 5 : 4}>
        ${tile('payment', 'Payments', 'banknote', 'accent', 'received')}
        ${tile('refund', 'Refunds', 'coins', 'info', 'sent back')}
        ${tile('credit_add', 'Wallet credits', 'wallet', 'accent', 'added')}
        ${tile('credit_deduct', 'Wallet deductions', 'arrow-down', 'warn', 'spent')}
        ${chargebacks && tile('chargeback', 'Chargebacks', 'shield-alert', 'danger', 'pulled back')}
      <//>
      <${Panel} icon="credit-card" title="Transactions" subtitle="Every payment, refund and wallet movement the brand has recorded" flush=${true}>
        <${Toolbar}
          active=${chips}
          onReset=${isFiltered ? reset : undefined}
          count=${list.loading && !list.data ? undefined : rows.length}
          countLabel=${`${rows.length === 1 ? 'transaction' : 'transactions'}${paged ? ' on this page' : ''}`}
        >
          <${SearchField} maxlength=${120} value=${q} onChange=${(text) => update({ q: text })} debounce=${300} shortcut size="sm" placeholder="Gateway reference, note, invoice or transaction ID" ariaLabel="Search transactions" />
          <div class="mcsh-staff-toolbar__picks">
            <${Select} value=${type} options=${TYPES} onChange=${(v) => update({ type: v })} aria-label="Type" class="mcsh-staff-pick" />
            <${Select} value=${gateway} options=${gateways} onChange=${(v) => update({ gateway: v })} aria-label="Payment method" class="mcsh-staff-pick" />
          </div>
        <//>
        ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          emptyIcon="credit-card"
          emptyTitle=${isFiltered ? 'No transactions match these filters' : 'No transactions yet'}
          emptyBody=${isFiltered ? 'Clear a filter to widen the view.' : 'The first payment, refund or wallet movement appears here.'}
          emptyAction=${isFiltered && html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>`}
          keyboard=${true}
          rowHref=${(t) => (t.invoice_id ? `/staff/invoices/${t.invoice_id}` : null)}
          quickView=${{ kind: 'invoice', idKey: 'invoice_id' }}
          columns=${transactionColumns()}
          pagination=${{ offset, limit: PAGE, count: rows.length, onPageChange: (next) => update({ offset: next }) }}
        />
      <//>
    </div>
  `;
}

// --- dunning ----------------------------------------------------------------------

const DUNNING_STATES = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Retrying', empty: 'No invoice is being retried' },
  { value: 'exhausted', label: 'Given up', empty: 'No invoice has been given up on' },
  { value: 'paused', label: 'Paused', empty: 'No retry is paused' },
];

/** What each row still owes, in its own currency. */
const owedOn = (r) => Number(r.total) - Number(r.amount_paid || 0);

/** The invoice's due day under its number: red with "was due" once past, which in this queue is the usual case. */
function dueNote(r) {
  if (!r.due_date) return '';
  const late = toDate(r.due_date)?.getTime() < Date.now();
  return html`<span class=${late ? 'mcsh-staff-late' : ''} title=${when(r.due_date)}>${late ? 'was due' : 'due'} ${dateOnly(r.due_date)}</span>`;
}

function Dunning({ tick, onStamp }) {
  const { filters, update, reset, isFiltered } = useUrlFilters({ status: 'all' });
  const { status } = filters;
  const stats = useLoad(() => staffApi.get('staff/dunning/stats'), [tick]);
  // The queue is small (the API caps it at 100), so it loads once and the
  // state filter narrows it here: a tile or a segment costs no request.
  const list = useLoad(() => staffApi.get('staff/dunning?status=all&limit=100'), [tick]);
  const at = useUpdatedAt(list.data);
  useEffect(() => { if (at) onStamp?.(at); }, [at]);
  const all = Array.isArray(list.data) ? list.data : [];
  const rows = status === 'all' ? all : all.filter((r) => dunningWord(r.status) === status);
  const counts = stats.data || {};
  // What the whole queue owes, per currency. `owed_by_currency` is the API's
  // own figure; an older API has only `owed` (every currency added together),
  // so for it the loaded rows are split by currency instead.
  const byCurrency = counts.owed_by_currency && typeof counts.owed_by_currency === 'object'
    ? counts.owed_by_currency
    : list.data
      ? Object.fromEntries(Array.from(new Set(all.map((r) => String(r.currency || 'USD').toUpperCase())))
        .map((c) => [c, all.filter((r) => String(r.currency || 'USD').toUpperCase() === c).reduce((sum, r) => sum + owedOn(r), 0)]))
      : null;
  const currencies = byCurrency ? Object.keys(byCurrency) : [];
  const owed = !byCurrency ? undefined
    : currencies.length === 0 ? money(counts.owed ?? 0, 'USD')
      : currencies.map((c) => money(byCurrency[c], c)).join(' + ');
  const owedLoading = (stats.loading && !stats.data) || (!byCurrency && list.loading && !list.data);
  const tile = (key, label, icon, tone, sub) => html`
    <${Stat} icon=${icon} tone=${tone} label=${label} value=${counts[key]} sub=${sub} loading=${stats.loading && !stats.data}
      href=${`/staff/payments?tab=dunning&status=${key}`} active=${status === key} />
  `;
  return html`
    <div class="mcsh-stack">
      <${StatStrip} cols=${4}>
        ${tile('active', 'Retrying', 'rotate-cw', 'info', 'The job tries again')}
        ${tile('exhausted', 'Given up', 'alert-triangle', 'danger', 'Every retry failed')}
        ${tile('paused', 'Paused', 'pause', 'muted', 'Waiting on the customer')}
        <${Stat} icon="coins" tone="warn" label="Owed" value=${owed} sub=${currencies.length > 1 ? 'Whole queue, by currency' : 'Across the whole queue'} loading=${owedLoading} />
      <//>
      <${Panel} icon="rotate-cw" title="Dunning" subtitle="Every invoice the retry job is working" help=${DUNNING_HELP} flush=${true}>
        <${Toolbar}
          onReset=${isFiltered ? reset : undefined}
          count=${list.loading && !list.data ? undefined : rows.length}
          countLabel=${rows.length === 1 ? 'invoice' : 'invoices'}
        >
          <${Segmented} ariaLabel="Dunning status" value=${status} onChange=${(v) => update({ status: v })} options=${DUNNING_STATES.map((s) => ({ ...s, count: counts[s.value] }))} />
        <//>
        ${(list.error || stats.error) && html`<${LoadError} message=${list.error || stats.error} onRetry=${() => { list.reload(); stats.reload(); }} />`}
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          emptyIcon="check-circle"
          emptyTitle=${isFiltered ? 'No invoices match these filters' : 'No invoice is in dunning'}
          emptyBody=${isFiltered ? `${DUNNING_STATES.find((s) => s.value === status)?.empty || 'No invoice is in this state'}.` : 'Every saved payment method the job has tried went through.'}
          emptyAction=${isFiltered && html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>`}
          rowHref=${(r) => (r.invoice_id ? `/staff/invoices/${r.invoice_id}` : null)}
          quickView=${{ kind: 'invoice', idKey: 'invoice_id' }}
          columns=${[
            // The number over the due day and, in red, what the gateway last said.
            { key: 'invoice', label: 'Invoice', fill: true, render: (r) => html`
              <${RowTitle}>${r.invoice_number || (r.invoice_id ? `Invoice #${r.invoice_id}` : '—')}<//>
              ${(r.due_date || r.last_error) && html`<${RowSub} title=${r.last_error || undefined}>${dueNote(r)}${r.due_date && r.last_error ? ' · ' : ''}${r.last_error && html`<span class="mcsh-staff-late">${humanize(r.last_error)}</span>`}<//>`}
            ` },
            { key: 'customer', label: 'Customer', shrink: true, render: (r) => html`<${CustomerLink} customer=${r.customer} id=${r.customer_id} email=${r.customer_email} compact=${true} />` },
            { key: 'status', label: 'State', shrink: true, render: (r) => html`<${DunningPill} status=${r.status} />` },
            { key: 'attempts', label: 'Attempts', align: 'num', hideBelow: 'md', title: 'Charges tried so far, of the most the job makes', render: (r) => (r.attempt_count == null ? '—' : r.max_attempts == null ? num(r.attempt_count) : `${num(r.attempt_count)} / ${num(r.max_attempts)}`) },
            { key: 'owed', label: 'Owed', align: 'num', render: (r) => money(owedOn(r), r.currency) },
            { key: 'next', label: 'Next attempt', align: 'right', shrink: true, render: (r) => (r.next_attempt_at ? html`<span title=${when(r.next_attempt_at)}>${ago(r.next_attempt_at)}</span>` : html`<span class="mcsh-quiet">none scheduled</span>`) },
          ]}
        />
      <//>
    </div>
  `;
}

// --- disputes ---------------------------------------------------------------------

const DISPUTE_STATES = [
  { value: 'all', label: 'All' },
  { value: 'needs_response', label: 'Needs response', empty: 'No dispute needs a response' },
  { value: 'under_review', label: 'Under review', empty: 'No dispute is under review' },
  { value: 'won', label: 'Won', empty: 'No dispute has been won yet' },
  { value: 'lost', label: 'Lost', empty: 'No dispute has been lost' },
];
const NEEDS_RESPONSE = new Set(['needs_response', 'warning_needs_response', 'open']);

/** The gateways' many dispute states folded to the four the strip counts. */
function disputeState(d) {
  const s = String(d.status || '');
  if (NEEDS_RESPONSE.has(s)) return 'needs_response';
  if (s === 'won' || d.outcome === 'won') return 'won';
  if (s === 'lost' || d.outcome === 'lost' || s === 'charge_refunded') return 'lost';
  return 'under_review';
}

/** Hours to the evidence deadline, negative once it has passed; null with no deadline. */
const hoursLeft = (d) => {
  const due = toDate(d.evidence_due_at)?.getTime();
  return due == null ? null : (due - Date.now()) / 3600000;
};

/** The deadline as a badge: red under 48 hours or past, plain after, and "Submitted" once the evidence went in. */
function DueBadge({ dispute }) {
  const hours = hoursLeft(dispute);
  if (hours == null) return html`<span class="mcsh-quiet">—</span>`;
  if (dispute.submitted_at) return html`<${StatusPill} status="completed" label="Evidence submitted" title=${when(dispute.submitted_at)} />`;
  if (!NEEDS_RESPONSE.has(String(dispute.status))) return html`<span class="mcsh-quiet" title=${when(dispute.evidence_due_at)}>Was due ${dateOnly(dispute.evidence_due_at)}</span>`;
  if (hours < 0) return html`<${StatusPill} status="overdue" label=${`Overdue · was due ${dateOnly(dispute.evidence_due_at)}`} title=${when(dispute.evidence_due_at)} />`;
  if (hours < 48) return html`<${StatusPill} status="overdue" label=${`Due in ${hours < 1 ? 'under an hour' : hours < 24 ? `${Math.floor(hours)}h` : `${Math.floor(hours / 24)}d ${Math.floor(hours % 24)}h`}`} title=${when(dispute.evidence_due_at)} />`;
  return html`<${StatusPill} status="pending" label=${`Due ${dateOnly(dispute.evidence_due_at)}`} title=${when(dispute.evidence_due_at)} />`;
}

/** A dispute in full, read only: the money and the deadline stay in view; the evidence itself is answered at the gateway. */
function DisputeDrawer({ dispute: d, onClose }) {
  const customer = d.customer || (d.customer_id ? { id: d.customer_id, email: d.customer_email, name: d.customer_name || d.customer_email } : null);
  const invoice = d.org_invoice_id ? (d.invoice_number || `Invoice #${d.org_invoice_id}`) : null;
  return html`
    <${Drawer} title=${`${d.reason ? humanize(d.reason) : 'Chargeback'} · ${money(d.amount, d.currency)}`} subtitle=${`${gatewayName(d.gateway)}${invoice ? ` · ${invoice}` : ''}`} icon="shield-alert" size="md" onClose=${onClose}
      footer=${html`
        <${Button} variant="ghost" onClick=${onClose}>Close<//>
        ${d.org_invoice_id && html`<${Button} variant="accent" icon="receipt" href=${`/staff/invoices/${d.org_invoice_id}`}>Open ${invoice}<//>`}
      `}>
      <div class="mcsh-stack">
        <div class="mcsh-staff-refund__lead">
          <${StatusPill} status=${d.status} />
          <${DueBadge} dispute=${d} />
        </div>
        ${NEEDS_RESPONSE.has(String(d.status)) && !d.submitted_at && html`
          <${Callout} tone=${hoursLeft(d) != null && hoursLeft(d) < 48 ? 'danger' : 'warn'} compact>
            The gateway holds the money until the bank decides.
          <//>
        `}
        <${Facts} cols=${2} items=${[
          { label: 'Amount', value: money(d.amount, d.currency) },
          { label: 'Reason', value: d.reason ? humanize(d.reason) : 'Chargeback' },
          { label: 'Evidence', value: d.evidence_state ? humanize(d.evidence_state) : null },
          { label: 'Due by', value: d.evidence_due_at ? when(d.evidence_due_at) : null },
          { label: 'Raised', value: when(d.created_at) },
          d.submitted_at ? { label: 'Submitted', value: when(d.submitted_at) } : null,
          { label: 'Invoice', value: d.org_invoice_id ? html`<${Link} href=${`/staff/invoices/${d.org_invoice_id}`} class="mcsh-staff-link">${invoice}<//>` : null },
          { label: 'Customer', value: customer ? html`<${CustomerLink} customer=${customer} compact=${true} />` : null },
          { label: 'Reference', value: d.gateway_dispute_id ? html`<${CopyText} value=${d.gateway_dispute_id} />` : null },
        ]} />
      </div>
    <//>
  `;
}

function Disputes({ tick, onStamp }) {
  const { filters, update, reset, isFiltered } = useUrlFilters({ state: 'all' });
  const { state } = filters;
  const [open, setOpen] = useState(null);
  const list = useLoad(() => staffApi.get('staff/disputes'), [tick]);
  const at = useUpdatedAt(list.data);
  useEffect(() => { if (at) onStamp?.(at); }, [at]);
  const all = Array.isArray(list.data) ? list.data : list.data?.disputes || [];
  const counts = all.reduce((acc, d) => { const k = disputeState(d); acc[k] = (acc[k] || 0) + 1; return acc; }, { all: all.length });
  const rows = state === 'all' ? all : all.filter((d) => disputeState(d) === state);
  const loading = list.loading && !list.data;
  const tile = (key, label, icon, tone, sub) => html`
    <${Stat} icon=${icon} tone=${tone} label=${label} value=${loading ? undefined : counts[key] || 0} sub=${sub} loading=${loading}
      href=${`/staff/payments?tab=disputes&state=${key}`} active=${state === key} />
  `;
  return html`
    <div class="mcsh-stack">
      <${StatStrip} cols=${4}>
        ${tile('needs_response', 'Needs response', 'alert-triangle', 'danger', 'Evidence is due')}
        ${tile('under_review', 'Under review', 'clock', 'info', 'The gateway is deciding')}
        ${tile('won', 'Won', 'check-circle', 'accent')}
        ${tile('lost', 'Lost', 'x-circle', 'danger', 'The money went back')}
      <//>
      <${Panel} icon="shield-alert" title="Disputes" subtitle="Payments a customer's bank or wallet pulled back from the brand" help=${DISPUTE_HELP} flush=${true}>
        <${Toolbar}
          onReset=${isFiltered ? reset : undefined}
          count=${loading ? undefined : rows.length}
          countLabel=${rows.length === 1 ? 'dispute' : 'disputes'}
        >
          <${Segmented} ariaLabel="Dispute status" value=${state} onChange=${(v) => update({ state: v })} options=${DISPUTE_STATES.map((s) => ({ ...s, count: loading ? undefined : counts[s.value] || 0 }))} />
        <//>
        ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          emptyIcon="shield-check"
          emptyTitle=${isFiltered ? 'No disputes match these filters' : 'No disputes yet'}
          emptyBody=${isFiltered ? `${DISPUTE_STATES.find((s) => s.value === state)?.empty || 'No dispute is in this state'}.` : 'No customer has charged back a payment to this brand.'}
          emptyAction=${isFiltered && html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>`}
          rowHref=${(d) => (d.org_invoice_id ? `/staff/invoices/${d.org_invoice_id}` : null)}
          quickView=${{ kind: 'dispute', open: (kind, id, opts) => { setOpen(opts.row || null); return true; } }}
          columns=${[
            // The reason the bank gave, over the gateway, its reference and the invoice (`invoice_number`; an older API leaves just the id) the row opens.
            { key: 'dispute', label: 'Dispute', fill: true, render: (d) => html`
              <${RowTitle}>${d.reason ? humanize(d.reason) : 'Chargeback'}<//>
              <${RowSub} title=${d.gateway_dispute_id || undefined}>${gatewayName(d.gateway)}${d.gateway_dispute_id ? html` · <span class="mcsh-mono">${d.gateway_dispute_id}</span>` : ''}${d.org_invoice_id ? ` · ${d.invoice_number || `Invoice #${d.org_invoice_id}`}` : ''}<//>
            ` },
            { key: 'customer', label: 'Customer', shrink: true, render: (d) => (d.customer_id
              ? html`<${CustomerLink} customer=${d.customer || { id: d.customer_id, email: d.customer_email, name: d.customer_name || d.customer_email }} id=${d.customer_id} email=${d.customer_email} compact=${true} />`
              : html`<span class="mcsh-quiet">—</span>`) },
            { key: 'status', label: 'Status', shrink: true, render: (d) => html`<${StatusPill} status=${d.status} />` },
            { key: 'amount', label: 'Amount', align: 'num', render: (d) => money(d.amount, d.currency) },
            // While the gateway is waiting on the brand, how soon matters as much as the day: the badge turns red under 48 hours.
            { key: 'due', label: 'Evidence due', shrink: true, render: (d) => html`<${DueBadge} dispute=${d} />` },
            { key: 'created_at', label: 'Raised', align: 'right', shrink: true, render: (d) => html`<span title=${when(d.created_at)}>${ago(d.created_at)}</span>` },
          ]}
        />
      <//>
      ${open && html`<${DisputeDrawer} dispute=${open} onClose=${() => setOpen(null)} />`}
    </div>
  `;
}

// --- the page ---------------------------------------------------------------------

/** What a role below billing reads at this address instead of the API's 403. */
const PAYMENTS_ROLES_NOTE = 'Payments open for billing, admin and owner. Ask one of them for the transaction you need.';

export function StaffPaymentsPage() {
  const [tab, setTab] = useTab(TABS, 'transactions');
  const me = useMe();
  const [exporting, setExporting] = useState(false);
  // The header's refresh; the open tab reloads when it moves.
  const [tick, setTick] = useState(0);
  const [stamp, setStamp] = useState(null);
  // The file holds what the list shows: its type, method, days, search and customer.
  const exportCsv = async () => {
    const params = txParams(readUrlFilters(TX_FILTERS));
    const narrowed = Boolean(params.toString());
    setExporting(true);
    try {
      await downloadWithToken(`staff/transactions/export.csv${narrowed ? `?${params}` : ''}`, 'transactions.csv');
      showToast(narrowed ? 'The filtered transactions exported as CSV' : 'Every transaction exported as CSV');
    } catch (err) {
      showToast(`Could not export the transactions · ${describe(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };
  const header = { icon: 'credit-card', title: 'Payments', subtitle: 'What has been paid, refunded, retried and disputed' };
  if (me && !can(me, 'billing')) {
    return html`<${StaffPage} ...${header}><${Callout} tone="info" icon="lock" compact>${PAYMENTS_ROLES_NOTE}<//><//>`;
  }
  return html`
    <${StaffPage} ...${header} onRefresh=${() => setTick((n) => n + 1)} updatedAt=${stamp}
      actions=${tab === 'transactions' && html`<${Button} size="sm" variant="ghost" icon="download" loading=${exporting} onClick=${exportCsv} title="The transactions this list shows, as a CSV">Export CSV<//>`}
    >
      <${Tabs} tabs=${TABS} value=${tab} onChange=${setTab} ariaLabel="Payments" />
      ${!me ? html`<div aria-busy="true"><${SkeletonRows} rows=${4} height="2.75rem" /></div>`
        : tab === 'transactions' ? html`<${Transactions} tick=${tick} onStamp=${setStamp} />` : tab === 'dunning' ? html`<${Dunning} tick=${tick} onStamp=${setStamp} />` : html`<${Disputes} tick=${tick} onStamp=${setStamp} />`}
    <//>
  `;
}
