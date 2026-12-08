/**
 * Invoices: the brand's billing ledger, and one invoice opened.
 *
 * Status buckets mirror `invoices/stats` ("due" is unpaid + overdue) and
 * every filter lives in the address. An invoice page shows the line items,
 * what has been paid against it, the customer, why money has not come
 * (dunning), and the money tools. Mark paid is the primary, behind a
 * confirm that names the invoice and the amount, because it credits a
 * service without money having moved. The rest (send, charge, refund, PDF,
 * cancel) sit in one ⋯ menu from `staff-invoice-actions.js`.
 *
 * Both pages open for Tier 3 support and above, as the API's reads do; a
 * lower tier that reaches one by its address reads `INVOICES_ROLES_NOTE`,
 * and nothing is asked of the API for it.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Select } from '../components/select.js';
import { SkeletonRows } from '../components/skeleton.js';
import { showToast } from '../components/toast.js';
import { DunningPanel, InvoiceMoneyActions, downloadWithToken, invoiceName, transactionColumns } from '../components/staff-invoice-actions.js';
import { INVOICES_ROLES_NOTE, can, useAudience, useInvoiceReader, withAudience } from '../lib/staff-view.js';
import { NewInvoiceDrawer } from '../components/staff-invoice-form.js';
import { useUpdatedAt } from '../lib/staff-billing-load.js';
import { invoiceColumns, isOpen, pastDue } from '../lib/staff-columns.js';
import {
  Button,
  Callout,
  CustomerLink,
  DataTable,
  Facts,
  Field,
  Link,
  LoadError,
  Panel,
  RowSub,
  RowTitle,
  SearchField,
  StaffModal,
  Stat,
  StatStrip,
  StaffGate,
  StaffPage,
  StaffWait,
  StatusPill,
  TextArea,
  TextInput,
  Toolbar,
  ViewsMenu,
  ago,
  customerName,
  dateOnly,
  describe,
  duration,
  humanize,
  money,
  needsRole,
  useFirstPageOnAudience,
  useLoad,
  useQuickView,
  useSavedViews,
  useStaffConfirm,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const PAGE = 50;

/** The API's buckets; `due` is unpaid + overdue together. */
const STATUSES = [
  { value: 'all', label: 'Any status' },
  { value: 'due', label: 'Due' },
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'paid', label: 'Paid' },
  { value: 'refunded', label: 'Refunded' },
  { value: 'cancelled', label: 'Canceled' },
];

const FILTERS = { q: '', status: 'all', offset: 0 };

/** The built in views of the Views menu. */
const PRESETS = [
  { key: 'due', label: 'Due and overdue', icon: 'clock', query: { status: 'due' } },
  { key: 'overdue', label: 'Overdue', icon: 'alert-triangle', query: { status: 'overdue' } },
  { key: 'refunded', label: 'Refunded', icon: 'coins', query: { status: 'refunded' } },
];

/** What the audience switch scopes the ledger to, as the page's one-line subtitle. */
const SCOPE = {
  paid: 'Invoices to paying customers, unpaid first',
  free: 'Invoices on the free tier, unpaid first',
  all: 'Every invoice the brand has raised, unpaid first',
};

/** Why a plan-change invoice has no editable note: the notes column is the change's working record. */
const PLAN_CHANGE_NOTE = 'This invoice carries a plan change; its notes hold that record and cannot be edited until it is paid or canceled.';

// --- the list -----------------------------------------------------------------------

export function StaffInvoicesPage() {
  const { filters, update, reset, isFiltered } = useUrlFilters(FILTERS);
  const [audience] = useAudience();
  const { q, status, offset } = filters;
  useFirstPageOnAudience(audience, offset, update);
  const { me, reads, waiting } = useInvoiceReader();
  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const { open, node } = useQuickView();

  const stats = useLoad(() => (reads ? staffApi.get(withAudience('staff/invoices/stats', audience)) : Promise.resolve(null)), [audience, reads]);
  const list = useLoad(() => {
    if (!reads) return Promise.resolve(null);
    const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (status !== 'all') params.set('status_filter', status);
    if (q) params.set('q', q);
    return staffApi.get(withAudience(`staff/invoices?${params}`, audience));
  }, [status, q, offset, audience, reads]);

  const updatedAt = useUpdatedAt(list.data);
  // The Views menu reads the same cache entry and fills in when it lands; the page does not wait for it.
  useSavedViews('invoices');
  // The rows are what the page waits for; the tiles are boxes of their own size that fill in.
  const settled = !waiting && !list.loading;
  const counts = stats.data || {};
  const rows = Array.isArray(list.data) ? list.data : [];
  const paged = offset > 0 || rows.length >= PAGE;
  const statusLabel = STATUSES.find((s) => s.value === status)?.label;
  const needs = needsRole('billing');

  const exportCsv = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (status !== 'all') params.set('status', status);
      await downloadWithToken(`staff/invoices/export.csv?${params}`, 'invoices.csv');
      showToast(status === 'all' ? 'Every invoice exported as CSV' : `${statusLabel} invoices exported as CSV`);
    } catch (err) {
      showToast(`Could not export the invoices · ${describe(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  const chips = [
    status !== 'all' && { key: 'status', label: `Status: ${statusLabel || humanize(status)}`, onRemove: () => update({ status: 'all' }) },
    q && { key: 'q', label: `“${q}”`, onRemove: () => update({ q: '' }) },
  ];
  // A tile is a filter on the list; at zero an attention tile rests.
  const tile = (key, label, icon, tone, sub, { attention = false } = {}) => html`
    <${Stat} icon=${icon} tone=${tone} quiet=${attention && counts[key] === 0} label=${label} value=${counts[key]} sub=${sub} loading=${(stats.loading || waiting) && !stats.data}
      href=${key === 'all' ? '/staff/invoices' : `/staff/invoices?status=${key}`} active=${status === key} />
  `;
  const rowMenu = (r) => [
    { label: 'Open invoice', icon: 'receipt', href: `/staff/invoices/${r.id}` },
    r.customer_id != null && { label: 'Open customer', icon: 'user', href: `/staff/customers/${r.customer_id}`, hint: r.customer ? customerName(r.customer) : r.customer_email },
  ];

  if (me && !reads) {
    return html`
      <${StaffPage} icon="receipt" title="Invoices" subtitle=${SCOPE[audience] || SCOPE.all}>
        <${Callout} tone="info" icon="lock" compact>${INVOICES_ROLES_NOTE}<//>
      <//>
    `;
  }

  return html`
    <${StaffPage} icon="receipt" title="Invoices" subtitle=${SCOPE[audience] || SCOPE.all} onRefresh=${() => { list.reload(); stats.reload(); }} updatedAt=${updatedAt} refreshing=${list.loading && Boolean(list.data)}
      actions=${html`
        <${Button} size="sm" variant="ghost" icon="download" loading=${exporting} onClick=${exportCsv} title="This status bucket as a CSV" disabledReason=${can(me, 'billing') ? undefined : needs}>Export CSV<//>
        <${Button} size="sm" variant="accent" icon="plus" onClick=${() => setCreating(true)} disabledReason=${can(me, 'billing') ? undefined : needs}>New invoice…<//>
      `}
    >
      ${creating && html`<${NewInvoiceDrawer} onClose=${() => setCreating(false)} onCreated=${() => { setCreating(false); list.reload(); stats.reload(); }} />`}
      ${(list.error || stats.error) && html`<${LoadError} message=${list.error || stats.error} onRetry=${() => { list.reload(); stats.reload(); }} />`}

      <${StaffGate} ready=${settled} wait=${html`<${StaffWait} tiles=${6} rows=${8} />`}>
      <${StatStrip} cols=${6}>
        ${tile('all', 'All invoices', 'receipt', 'muted')}
        ${tile('unpaid', 'Unpaid', 'clock', 'warn', 'Not yet due', { attention: true })}
        ${tile('overdue', 'Overdue', 'alert-triangle', 'danger', 'Past the due date', { attention: true })}
        ${tile('paid', 'Paid', 'check-circle', 'accent')}
        ${tile('refunded', 'Refunded', 'coins', 'info')}
        ${tile('cancelled', 'Canceled', 'x-circle', 'muted')}
      <//>

      <${Panel} flush=${true}>
        <${Toolbar}
          active=${chips}
          onReset=${isFiltered ? reset : undefined}
          count=${(list.loading || waiting) && !list.data ? undefined : rows.length}
          countLabel=${`${rows.length === 1 ? 'invoice' : 'invoices'}${paged ? ' on this page' : ''}`}
        >
          <${SearchField} value=${q} onChange=${(text) => update({ q: text })} debounce=${300} shortcut size="sm" placeholder="Invoice number, customer email or name" ariaLabel="Search invoices" />
          <div class="mcsh-staff-toolbar__picks">
            <${Select} value=${status} options=${STATUSES} onChange=${(v) => update({ status: v })} aria-label="Status" class="mcsh-staff-pick" />
            <${ViewsMenu} entity="invoices" filters=${filters} defaults=${FILTERS} presets=${PRESETS} onApply=${(patch) => update(patch)} />
          </div>
        <//>
        <${DataTable}
          loading=${list.loading || waiting}
          rows=${rows}
          emptyIcon="receipt"
          emptyTitle=${isFiltered ? 'No invoices match these filters' : audience === 'all' ? 'No invoices yet' : 'No invoices in this audience'}
          emptyBody=${isFiltered ? 'Clear a filter to widen the view.' : audience === 'all' ? 'The first order a customer pays for raises one.' : 'Switch the audience above the navigation to see every invoice.'}
          emptyAction=${isFiltered && html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>`}
          rowHref=${(row) => `/staff/invoices/${row.id}`}
          quickView=${{ kind: 'invoice' }}
          rowMenu=${rowMenu}
          menuLabel=${(r) => `Actions for ${r.invoice_number || `invoice ${r.id}`}`}
          columns=${invoiceColumns()}
          pagination=${{ offset, limit: PAGE, count: rows.length, onPageChange: (next) => update({ offset: next }) }}
        />
      <//>
      <//>
      ${node}
    <//>
  `;
}

// --- one invoice --------------------------------------------------------------------

/**
 * What a plan-change invoice is for. The plan-change flow keeps its working
 * record in the invoice's notes; the API reads it back as this, so the page
 * says "from Slime 2 GB to Sheep 8 GB, 16 of 31 days" rather than printing
 * the JSON under the heading "Notes".
 */
function PlanChangePanel({ change, currency }) {
  const plan = (side) => {
    const bits = [side?.product_name || (side?.product_id ? `product #${side.product_id}` : 'current plan')];
    if (side?.ram_gb) bits.push(`${side.ram_gb} GB`);
    return bits.join(' · ');
  };
  const state = change.applied ? ['completed', 'Applied'] : change.pending ? ['pending', 'Waiting for payment'] : ['cancelled', 'Not applied'];
  return html`
    <${Panel} icon="arrow-up-right" title="Plan change" subtitle=${change.full_cycle ? 'A whole new term: the renewal date moves when paid' : 'Prorated for the rest of the current term'}>
      <${Facts} cols=${1} items=${[
        { label: 'Status', value: html`<${StatusPill} status=${state[0]} label=${state[1]} />` },
        { label: 'From', value: html`${plan(change.from)}${change.from?.amount != null ? html` <span class="mcsh-quiet">· ${money(change.from.amount, currency)}</span>` : ''}` },
        { label: 'To', value: html`${plan(change.to)}${change.to?.amount != null ? html` <span class="mcsh-quiet">· ${money(change.to.amount, currency)}</span>` : ''}` },
        change.to?.vcpu || change.to?.disk_gb ? { label: 'New limits', value: [change.to.vcpu ? `${change.to.vcpu * 100}% CPU` : null, change.to.disk_gb ? `${change.to.disk_gb} GB disk` : null].filter(Boolean).join(' · ') } : null,
        change.days_remaining != null && change.days_in_cycle ? { label: 'Term left', value: `${change.days_remaining} of ${change.days_in_cycle} days` } : null,
      ]} />
    <//>
  `;
}

/** Move the due date, change the note the customer reads; one dialog, one save. */
function EditInvoiceModal({ invoice: inv, planChange, onClose, onSaved }) {
  const open = isOpen(inv);
  const [due, setDue] = useState(inv.due_date ? String(inv.due_date).slice(0, 10) : '');
  const [notes, setNotes] = useState(inv.notes || '');
  const [busy, setBusy] = useState(false);
  const name = invoiceName(inv);
  const dueChanged = open && due && due !== String(inv.due_date || '').slice(0, 10);
  const notesChanged = !planChange && (notes || '') !== (inv.notes || '');
  const dirty = dueChanged || notesChanged;

  const submit = async (e) => {
    e?.preventDefault();
    if (!dirty || busy) return;
    setBusy(true);
    try {
      const body = {};
      if (dueChanged) body.due_date = due;
      if (notesChanged) body.notes = notes;
      await staffApi.patch(`staff/invoices/${inv.id}`, body);
      showToast(dueChanged && notesChanged ? `${name} updated: due ${dateOnly(due)}, note saved` : dueChanged ? `${name} is now due ${dateOnly(due)}` : `Note on ${name} saved`);
      onSaved?.();
    } catch (err) {
      showToast(`Could not save ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} variant="accent" icon="save" type="submit" form="staff-edit-invoice" disabled=${!dirty} loading=${busy}>Save changes<//>
  `;
  return html`
    <${StaffModal} title=${`Edit ${name}`} subtitle=${open ? 'The due date and the note the customer reads' : 'The note the customer reads on the invoice'} icon="pencil" size="sm" footer=${footer} busy=${busy} onClose=${onClose}>
      <form id="staff-edit-invoice" class="mcsh-stack" onSubmit=${submit}>
        ${open && html`
          <${Field} label="Due date" id="inv-due" hint="Suspension and the retry job follow it">
            <${TextInput} type="date" value=${due} onChange=${setDue} disabled=${busy} data-autofocus="true" />
          <//>
        `}
        ${planChange ? html`<${Callout} tone="muted" compact>${PLAN_CHANGE_NOTE}<//>` : html`
          <${Field} label="Note on the invoice" id="inv-notes" optional hint="Shown to the customer under the line items">
            <${TextArea} rows=${3} maxlength="2000" value=${notes} onChange=${setNotes} disabled=${busy} placeholder="Agreed with you on the 3rd; thanks for your patience" data-autofocus=${open ? undefined : 'true'} />
          <//>
        `}
      </form>
    <//>
  `;
}

function InvoiceSkeleton() {
  return html`
    <div class="mcsh-staff-grid mcsh-staff-grid--detail" aria-busy="true">
      <div class="mcsh-stack"><${SkeletonRows} rows=${2} height="9rem" /></div>
      <div class="mcsh-stack"><${SkeletonRows} rows=${3} height="7rem" /></div>
    </div>
  `;
}

export function StaffInvoicePage({ id }) {
  const { me, reads } = useInvoiceReader();
  const { data, error, loading, reload } = useLoad(() => (reads ? staffApi.get(`staff/invoices/${id}`) : Promise.resolve(null)), [id, reads]);
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState(false);
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const updatedAt = useUpdatedAt(data);

  const inv = data?.invoice;
  const planChange = data?.plan_change || null;
  const customer = data?.customer;
  const canBill = can(me, 'billing');
  const name = inv ? invoiceName(inv) : '';
  const who = customer ? customerName(customer) : 'the customer';
  const owed = inv ? money(inv.amount_remaining ?? inv.total, inv.currency) : '';
  const partPaid = inv ? Number(inv.amount_paid) || 0 : 0;

  // A 400 or 409 says the invoice is not what the page shows (paid or closed
  // meanwhile, or part paid through a gateway); reloading shows what it is.
  const refused = (err) => err?.status === 400 || err?.status === 409;

  async function cancelInvoice() {
    const ok = await confirmDialog({
      title: `Cancel ${name}?`,
      body: html`
        <p>${who} no longer owes ${owed}. Any checkout started for it is abandoned and a plan change waiting on it is dropped.</p>
        ${partPaid > 0 && html`<p>${money(partPaid, inv.currency)} of it is already paid. Wallet credit applied to it goes back to their wallet. Money a payment gateway took cannot stay on a canceled invoice: mark it paid, then refund what they paid.</p>`}
        <p class="mcsh-sm">A paid invoice is refunded instead, from the refund queue.</p>
      `,
      confirmLabel: 'Cancel invoice',
      cancelLabel: 'Keep it',
      danger: true,
      icon: 'x-circle',
    });
    if (!ok) return;
    setBusy('cancel');
    try {
      const res = await staffApi.post(`staff/invoices/${inv.id}/cancel`);
      const back = res?.credit_returned;
      showToast(`${name} canceled · ${who} no longer owes ${owed}${back && Number(back.amount) > 0 ? ` · ${money(back.amount, back.currency || 'USD')} back in their wallet` : ''}`);
      reload();
    } catch (err) {
      showToast(`Could not cancel ${name} · ${describe(err)}`, 'error');
      if (refused(err)) reload();
    } finally {
      setBusy('');
    }
  }

  async function markPaid() {
    const ok = await confirmDialog({
      title: `Mark ${name} as paid?`,
      body: html`
        <p>${owed} from ${who} is recorded as settled outside the gateways and the services on it are activated.</p>
        <p class="mcsh-sm">For a bank transfer or a comped invoice. It cannot be undone from here; a mistake is a refund.</p>
      `,
      confirmLabel: `Mark ${owed} paid`,
      icon: 'check',
    });
    if (!ok) return;
    setBusy('paid');
    try {
      await staffApi.post(`staff/invoices/${inv.id}/mark-paid`);
      showToast(`${name} marked paid · ${owed} settled by hand`);
      reload();
    } catch (err) {
      showToast(`Could not mark ${name} paid · ${describe(err)}`, 'error');
      if (refused(err)) reload();
    } finally {
      setBusy('');
    }
  }

  if (me && !reads) {
    return html`
      <${StaffPage} icon="receipt" title=${`Invoice #${id}`}>
        <${Callout} tone="info" icon="lock" compact>${INVOICES_ROLES_NOTE}<//>
      <//>
    `;
  }
  if (error) {
    return html`<${StaffPage} icon="receipt" title="Invoice" back=${{ href: '/staff/invoices', label: 'Invoices' }}><${LoadError} message=${error} onRetry=${reload} /><//>`;
  }
  if (loading || !inv) {
    return html`<${StaffPage} icon="receipt" title="Invoice" back=${{ href: '/staff/invoices', label: 'Invoices' }}><${InvoiceSkeleton} /><//>`;
  }

  const open = isOpen(inv);
  const late = pastDue(inv);
  const items = Array.isArray(data.items) ? data.items : [];
  const first = items[0];
  const about = items.length > 1 ? `${items.length} line items` : first ? `${first.description || humanize(first.item_type)}${first.hostname ? ` · ${first.hostname}` : ''}` : undefined;
  // The order behind the invoice, when its lines all bill one service: the way from here to the server.
  const services = items.filter((it) => it.org_service_id);
  const order = services.length && services.every((it) => it.org_service_id === services[0].org_service_id) ? services[0] : null;
  const orderHref = order ? `/staff/orders/${order.org_service_id}` : null;

  // The ⋯ menu's order is the console's: the money actions, then the ways out of here, then cancel after a separator.
  const menuItems = [
    { label: 'Open customer view', icon: 'external-link', href: `${window.location.origin}/account/invoices/${inv.id}`, hint: 'The invoice as the customer sees it' },
    orderHref && { label: 'Open order', icon: 'package', href: orderHref, hint: order.hostname || `Order #${order.org_service_id}` },
    customer && { label: 'Open customer', icon: 'user', href: `/staff/customers/${customer.id}`, hint: who },
  ];
  const dangerItems = [
    open && { label: 'Cancel invoice…', icon: 'x-circle', danger: true, hint: canBill ? `${who} no longer owes ${owed}` : needsRole('billing'), disabled: !canBill, onClick: cancelInvoice },
  ];

  return html`
    <${StaffPage}
      icon="receipt"
      title=${name}
      badge=${html`<${StatusPill} status=${inv.status} />`}
      subtitle=${inv.is_free ? `${about ? `${about} · ` : ''}free tier, nothing to collect` : about}
      meta=${[
        inv.invoice_number && `Invoice #${inv.id}`,
        customer && html`<${CustomerLink} customer=${customer} compact=${true} />`,
        html`<span title=${when(inv.created_at)}>issued ${ago(inv.created_at)}</span>`,
        open && inv.due_date && html`<span class=${late ? 'mcsh-staff-late' : ''} title=${when(inv.due_date)}>${late ? 'was due' : 'due'} ${dateOnly(inv.due_date)}</span>`,
        !open && inv.paid_at && html`<span title=${when(inv.paid_at)}>paid ${dateOnly(inv.paid_at)}</span>`,
        money(inv.total, inv.currency),
      ]}
      back=${{ href: '/staff/invoices', label: 'Invoices' }}
      onRefresh=${reload}
      updatedAt=${updatedAt}
      actions=${html`
        ${open && html`<${Button} variant="accent" size="sm" icon="check" loading=${busy === 'paid'} disabled=${Boolean(busy)} onClick=${markPaid} title="Record a payment made outside the gateways" label="Mark paid" disabledReason=${canBill ? undefined : needsRole('billing')}>Mark paid…<//>`}
        <${InvoiceMoneyActions} invoice=${inv} customer=${customer} transactions=${data.transactions || []} open=${open} canBill=${canBill} canRead=${can(me, 'support')} methodAvailable=${Boolean(data.payment_method_available)}
          busy=${Boolean(busy)} setBusy=${(on) => setBusy(on ? 'menu' : '')} reload=${reload} confirmDialog=${confirmDialog} items=${menuItems} danger=${dangerItems} />
      `}
    >
      ${late && html`
        <${Callout} tone="warn" title=${`${owed} overdue`}>
          ${inv.due_date ? `Was due ${dateOnly(inv.due_date)}${inv.waiting_seconds ? `, ${duration(inv.waiting_seconds)} ago` : ''}.` : 'Past its due date.'} ${data.charge_schedule ? 'In dunning: the retry job is on it (see Dunning below).' : data.payment_method_available ? 'Not in dunning yet; the retry job picks it up from here.' : 'No saved payment method, so the customer pays this by hand.'}
        <//>
      `}
      ${editing && html`<${EditInvoiceModal} invoice=${inv} planChange=${planChange} onClose=${() => setEditing(false)} onSaved=${() => { setEditing(false); reload(); }} />`}
      <div class="mcsh-staff-grid mcsh-staff-grid--detail">
        <div class="mcsh-stack">
          <${Panel} icon="file-text" title="Line items" subtitle=${items.length === 1 ? 'One line' : `${items.length} lines`} flush=${true}>
            <${DataTable}
              rows=${items}
              emptyIcon="file-text"
              emptyTitle="No line items"
              emptyBody="The invoice has a total and nothing itemized under it."
              columns=${[
                { key: 'description', label: 'Item', fill: true, render: (it) => html`
                  <${RowTitle}>${it.description || humanize(it.item_type) || '—'}<//>
                  ${(it.hostname || it.org_service_id) && html`
                    <${RowSub} title=${it.org_service_id ? `Open order #${it.org_service_id}` : undefined}>
                      ${it.org_service_id
                        ? html`<${Link} href=${`/staff/orders/${it.org_service_id}`} class="mcsh-staff-link">${it.hostname || `Order #${it.org_service_id}`}<//>`
                        : it.hostname}${it.service_status ? ` · ${humanize(it.service_status).toLowerCase()}` : ''}
                    <//>
                  `}
                ` },
                { key: 'quantity', label: 'Qty', align: 'num', hideBelow: 'md', render: (it) => Number(it.quantity || 1) },
                { key: 'unit_price', label: 'Unit', align: 'num', hideBelow: 'md', render: (it) => money(it.unit_price, inv.currency) },
                { key: 'total', label: 'Total', align: 'num', render: (it) => money(it.total, inv.currency) },
              ]}
            />
            <div class="mcsh-staff-totals">
              ${inv.subtotal != null && html`<div><span>Subtotal</span><span>${money(inv.subtotal, inv.currency)}</span></div>`}
              ${inv.tax != null && Number(inv.tax) > 0 && html`<div><span>Tax</span><span>${money(inv.tax, inv.currency)}</span></div>`}
              <div class="is-total"><span>Total</span><span>${money(inv.total, inv.currency)}</span></div>
              ${Number(inv.amount_paid) > 0 && html`<div><span>Paid</span><span>${money(inv.amount_paid, inv.currency)}</span></div>`}
              ${open && html`<div class="is-due"><span>Outstanding</span><span>${owed}</span></div>`}
            </div>
          <//>

          <${Panel} icon="credit-card" title="Payments" subtitle="Every transaction recorded against this invoice" flush=${true}
            footer=${canBill && customer && html`<${Button} size="sm" variant="ghost" iconRight="chevron-right" href=${`/staff/payments?customer=${customer.id}`}>All payments by ${who}<//>`}>
            <${DataTable}
              rows=${data.transactions || []}
              emptyIcon="credit-card"
              emptyTitle="No payments on this invoice yet"
              emptyBody=${open ? 'A gateway payment, a wallet deduction or a manual mark-paid appears here.' : 'The invoice was settled without a transaction on record.'}
              columns=${transactionColumns({ compact: true })}
            />
          <//>

          <${DunningPanel} schedule=${data.charge_schedule} methodAvailable=${Boolean(data.payment_method_available)} open=${open} />
        </div>

        <div class="mcsh-stack">
          <${Panel} icon="info" title="Details" action=${html`<${Button} size="sm" variant="ghost" icon="pencil" onClick=${() => setEditing(true)} disabled=${Boolean(busy)} label="Edit the invoice" disabledReason=${canBill ? undefined : needsRole('billing')}>Edit…<//>`}>
            <${Facts} cols=${1} items=${[
              { label: 'Issued', value: when(inv.created_at) },
              { label: 'Due', value: inv.due_date ? html`<span class=${late ? 'mcsh-staff-late' : ''} title=${when(inv.due_date)}>${late ? 'was due ' : ''}${dateOnly(inv.due_date)}${late && inv.waiting_seconds ? ` · ${duration(inv.waiting_seconds)} late` : ''}</span>` : null },
              inv.paid_at || !open ? { label: 'Paid', value: inv.paid_at ? when(inv.paid_at) : null } : null,
              orderHref ? { label: 'Order', value: html`<${Link} href=${orderHref} class="mcsh-staff-link">${order.hostname || `#${order.org_service_id}`}<//>${order.service_status ? html` <span class="mcsh-quiet">· ${humanize(order.service_status).toLowerCase()}</span>` : ''}`, title: `Order #${order.org_service_id}` } : null,
              { label: 'Currency', value: String(inv.currency || 'USD').toUpperCase() },
              { label: 'Invoice ID', value: String(inv.id), mono: true, copy: true },
              // The note is printed under the line items on the customer's copy; a plan change keeps its own record there instead.
              { label: 'Note to the customer', value: planChange ? html`<span class="mcsh-quiet" title=${PLAN_CHANGE_NOTE}>Holds the plan change's record</span>` : inv.notes ? html`<blockquote class="mcsh-staff-quote">${inv.notes}</blockquote>` : html`<span class="mcsh-quiet">None${canBill ? ' · Edit… to add one' : ''}</span>`, title: inv.notes || undefined },
            ]} />
          <//>

          ${planChange && html`<${PlanChangePanel} change=${planChange} currency=${inv.currency} />`}

          <${Panel} icon="user" title="Customer" footer=${customer && html`<${Button} size="sm" variant="ghost" iconRight="chevron-right" href=${`/staff/customers/${customer.id}`}>Open customer<//>`}>
            ${customer ? html`
              <${CustomerLink} customer=${customer} />
              <${Facts} cols=${1} items=${[
                customer.company ? { label: 'Company', value: customer.company } : null,
                { label: 'Status', value: html`<${StatusPill} status=${customer.status} />` },
                { label: 'Wallet', value: money(customer.credit_balance, customer.credit_currency || 'USD') },
                { label: 'Saved method', value: data.payment_method_available ? 'On file' : html`<span class="mcsh-quiet">None</span>` },
              ]} />
            ` : html`<${Callout} tone="muted" compact>No customer on this invoice.<//>`}
          <//>
        </div>
      </div>
      ${confirmModal}
    <//>
  `;
}
