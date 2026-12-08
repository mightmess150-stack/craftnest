/**
 * Orders: every service the brand sold, as a list or as a board, and one
 * order opened.
 *
 * The list is filtered by the status buckets the API counts (`orders/stats`),
 * searched by hostname, customer or id, narrowed by the audience switch, and
 * every filter lives in the address. The board (`?view=board`) is the same
 * orders in the stages a person works through them. A row or a card peeks at
 * the order in a drawer and its title opens the page: what it is, who owns
 * it, the invoices behind it, the server it became, and what can still
 * happen to it (`staff-lifecycle.js`). It also has suspend / unsuspend and a
 * way into the server's staff view.
 */
import { h } from '../vendor/preact.mjs';
import { useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Select } from '../components/select.js';
import { SkeletonRows } from '../components/skeleton.js';
import { showToast } from '../components/toast.js';
import { can, readsInvoices, useMe } from '../lib/staff-view.js';
import { LifecyclePanel, ServiceNotes, TerminatePanel, orderName } from '../components/staff-lifecycle.js';
import { ActivityTable } from '../components/staff-activity-table.js';
import { OrdersBoard } from '../components/staff-orders-board.js';
import { AttributionCard, ChannelPill, ConversionsCard } from '../components/staff-attribution.js';
import { useAudience, withAudience } from '../lib/staff-view.js';
import { useUpdatedAt } from '../lib/staff-billing-load.js';
import { ATTRIBUTION_FILTERS, filterChip, invoiceNumberOf } from '../lib/staff-acquisition.js';
import { dayText } from '../lib/staff-period.js';
import { invoiceColumns, orderColumns } from '../lib/staff-columns.js';
import {
  Button,
  Callout,
  CustomerLink,
  DataTable,
  Facts,
  LoadError,
  Menu,
  Panel,
  ReasonField,
  SearchField,
  Segmented,
  Stat,
  StatStrip,
  StaffGate,
  StaffPage,
  StaffWait,
  StatusPill,
  Toolbar,
  ViewsMenu,
  ago,
  customerName,
  dateOnly,
  describe,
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

/** What the audience switch scopes the list to, as the page's one-line subtitle. */
const SCOPE = {
  paid: 'Services sold to paying customers',
  free: 'Services on the free tier',
  all: 'Every service the brand has sold, paying customers first',
};

/** The API's status buckets; `stuck` is a paid (or never invoiced) order not built yet: pending, provisioning or failed. */
const STATUSES = [
  { value: 'all', label: 'Any status' },
  { value: 'stuck', label: 'Stuck' },
  { value: 'pending', label: 'Pending' },
  { value: 'provisioning', label: 'Provisioning' },
  { value: 'failed', label: 'Failed' },
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'cancelled', label: 'Canceled' },
  { value: 'terminated', label: 'Terminated' },
];

/**
 * The words a board column's title links to. They stay out of the Status pick
 * until one is on, so the pick never reads "Any status" over a column's list.
 * `suspended` is already a status. `building` is the Provisioning column: paid
 * for and being built, where the status word `provisioning` is every order in
 * that status.
 */
const STAGES = [
  { value: 'pending_payment', label: 'Waiting for payment' },
  { value: 'building', label: 'Paid, being built' },
  { value: 'install_failed', label: 'Install failed' },
  { value: 'active_recent', label: 'Active, last 7 days' },
  { value: 'canceled_recent', label: 'Canceled, last 7 days' },
];

const VIEWS = [
  { value: 'list', label: 'List', icon: 'list' },
  { value: 'board', label: 'Board', icon: 'grid' },
];

// The attribution filters come from a report's drill-down links (`?channel=paid_search`); they have no control of their own, only a chip.
const FILTERS = { q: '', status: 'all', plan: '', product: '', created_after: '', created_before: '', view: 'list', offset: 0, ...Object.fromEntries(ATTRIBUTION_FILTERS.map((f) => [f.key, ''])) };

/** The built in views of the Views menu. */
const PRESETS = [
  { key: 'stuck', label: 'Stuck in setup', icon: 'alert-triangle', query: { status: 'stuck' } },
  { key: 'failed', label: 'Install failed', icon: 'ban', query: { status: 'failed' } },
  { key: 'pending', label: 'Waiting for payment', icon: 'clock', query: { status: 'pending' } },
  { key: 'suspended', label: 'Suspended', icon: 'ban', query: { status: 'suspended' } },
  { key: 'board', label: 'Board', icon: 'grid', query: { view: 'board' } },
];

// --- the list -----------------------------------------------------------------------

export function StaffOrdersPage() {
  const { filters, update, reset, isFiltered } = useUrlFilters(FILTERS);
  const [audience] = useAudience();
  const me = useMe();
  const { q, status, plan, product, created_after: after, created_before: before, offset } = filters;
  useFirstPageOnAudience(audience, offset, update);
  const board = filters.view === 'board';
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const { open, node } = useQuickView();

  const stats = useLoad(() => staffApi.get(withAudience('staff/orders/stats', audience)), [audience]);
  const list = useLoad(() => {
    if (board) return Promise.resolve(null);
    const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (status !== 'all') params.set('status_filter', status);
    if (q) params.set('q', q);
    if (plan) params.set('plan', plan);
    if (product) params.set('product', product);
    if (after) params.set('created_after', after);
    if (before) params.set('created_before', before);
    for (const spec of ATTRIBUTION_FILTERS) if (filters[spec.key]) params.set(spec.key, filters[spec.key]);
    return staffApi.get(withAudience(`staff/orders?${params}`, audience));
  }, [status, q, plan, product, after, before, offset, audience, board, ...ATTRIBUTION_FILTERS.map((f) => filters[f.key])]);
  const columns = useLoad(() => (board ? staffApi.get(withAudience('staff/orders/board', audience)) : Promise.resolve(null)), [audience, board]);
  const updatedAt = useUpdatedAt(board ? columns.data : list.data);
  // The Views menu reads the same cache entry and fills in when it lands; the page does not wait for it.
  useSavedViews('orders');
  // The rows are what the page waits for; the tiles are boxes of their own size that fill in.
  const settled = !(board ? columns.loading : list.loading);

  const counts = stats.data || {};
  const rows = Array.isArray(list.data) ? list.data : [];
  // The API has no list of plans, so the pick holds the ones this visit has seen, and the one filtered on.
  const seenPlans = useRef(new Set());
  for (const r of rows) if (r.product_name) seenPlans.current.add(r.product_name);
  const plans = Array.from(new Set([...seenPlans.current, plan].filter(Boolean))).sort();
  const paged = offset > 0 || rows.length >= PAGE;
  const stage = STAGES.find((s) => s.value === status);
  const statusLabel = STATUSES.find((s) => s.value === status)?.label || stage?.label;
  const statusOptions = [
    ...STATUSES,
    ...(status !== 'all' && !STATUSES.some((s) => s.value === status) ? [stage || { value: status, label: humanize(status) }] : []),
  ];

  const reload = () => { list.reload(); stats.reload(); columns.reload(); };
  const chips = [
    status !== 'all' && { key: 'status', label: `${stage ? 'Stage' : 'Status'}: ${statusLabel || humanize(status)}`, onRemove: () => update({ status: 'all' }) },
    plan && { key: 'plan', label: `Plan: ${plan}`, onRemove: () => update({ plan: '' }) },
    product && { key: 'product', label: `Product: ${humanize(product)}`, onRemove: () => update({ product: '' }) },
    (after || before) && {
      key: 'dates',
      label: after && before ? `Placed ${dayText(after)} to ${dayText(before)}` : after ? `Placed from ${dayText(after)}` : `Placed until ${dayText(before)}`,
      onRemove: () => update({ created_after: '', created_before: '' }),
    },
    ...ATTRIBUTION_FILTERS.filter((f) => filters[f.key]).map((f) => ({ key: f.key, label: filterChip(f.key, filters[f.key]), onRemove: () => update({ [f.key]: '' }) })),
    q && { key: 'q', label: `“${q}”`, onRemove: () => update({ q: '' }) },
  ];
  // A tile is a filter on the list; at zero an attention tile rests.
  const tile = (key, label, icon, tone, sub, { attention = false } = {}) => {
    const zero = attention && counts[key] === 0;
    return html`
      <${Stat} icon=${icon} tone=${tone} quiet=${zero} label=${label} value=${counts[key]} sub=${sub} loading=${stats.loading && !stats.data}
        href=${key === 'all' ? '/staff/orders' : `/staff/orders?status=${key}`} active=${!board && status === key} />
    `;
  };
  const rowMenu = (r) => [
    { label: 'Open order', icon: 'package', href: `/staff/orders/${r.id}` },
    r.customer_id != null && { label: 'Open customer', icon: 'user', href: `/staff/customers/${r.customer_id}`, hint: r.customer ? customerName(r.customer) : r.customer_email },
    r.server_uuid && can(me, 'tier2') && { label: 'Open server', icon: 'server', href: `/staff/servers/${r.server_uuid}`, hint: r.hostname },
  ];

  return html`
    <${StaffPage} icon="package" title="Orders" subtitle=${SCOPE[audience] || SCOPE.all} onRefresh=${reload} updatedAt=${updatedAt}
      refreshing=${(board ? columns.loading && Boolean(columns.data) : list.loading && Boolean(list.data))}
      actions=${html`<${Segmented} ariaLabel="Orders view" value=${board ? 'board' : 'list'} options=${VIEWS} onChange=${(v) => update({ view: v })} />`}
    >
      ${(list.error || stats.error) && html`<${LoadError} message=${list.error || stats.error} onRetry=${reload} />`}

      <${StaffGate} ready=${settled} wait=${html`<${StaffWait} tiles=${6} rows=${8} />`}>
      <${StatStrip} cols=${6}>
        ${tile('all', 'All orders', 'package', 'muted')}
        ${tile('pending', 'Pending', 'clock', 'warn', 'Waiting for payment', { attention: true })}
        ${tile('provisioning', 'Provisioning', 'loader', 'info', 'Being built', { attention: true })}
        ${tile('failed', 'Failed', 'alert-triangle', 'danger', 'Needs a retry', { attention: true })}
        ${tile('active', 'Active', 'check-circle', 'accent')}
        ${tile('suspended', 'Suspended', 'ban', 'danger', 'Stopped for now', { attention: true })}
      <//>

      ${board
        ? html`<${OrdersBoard} board=${columns.data} loading=${columns.loading} error=${columns.error} onReload=${columns.reload} open=${open} me=${me}
            confirmDialog=${confirmDialog} onChanged=${reload} />`
        : html`
          <${Panel} flush=${true}>
            <${Toolbar}
              active=${chips}
              onReset=${isFiltered ? reset : undefined}
              count=${list.loading && !list.data ? undefined : rows.length}
              countLabel=${`${rows.length === 1 ? 'order' : 'orders'}${paged ? ' on this page' : ''}`}
            >
              <${SearchField} value=${q} onChange=${(text) => update({ q: text })} debounce=${300} shortcut size="sm" placeholder="Hostname, customer, product or order ID" ariaLabel="Search orders" />
              <div class="mcsh-staff-toolbar__picks">
                <${Select} value=${status} options=${statusOptions} onChange=${(v) => update({ status: v })} aria-label="Status" class="mcsh-staff-pick" />
                <${Select} value=${plan} options=${[{ value: '', label: 'Any plan' }, ...plans.map((p) => ({ value: p, label: p }))]} onChange=${(v) => update({ plan: v })} aria-label="Plan" class="mcsh-staff-pick" disabled=${plans.length === 0 && !plan} />
                <${ViewsMenu} entity="orders" filters=${filters} defaults=${FILTERS} presets=${PRESETS} onApply=${(patch) => update(patch)} />
              </div>
            <//>
            <${DataTable}
              loading=${list.loading}
              rows=${rows}
              columnsId="orders"
              emptyIcon="package"
              emptyTitle=${isFiltered ? 'No orders match these filters' : audience === 'all' ? 'No orders yet' : 'No orders in this audience'}
              emptyBody=${isFiltered ? 'Clear a filter to widen the view.' : audience === 'all' ? 'The first order a customer places appears here.' : 'Switch the audience above the navigation to see every order.'}
              emptyAction=${isFiltered && html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>`}
              rowHref=${(row) => `/staff/orders/${row.id}`}
              quickView=${{ kind: 'order' }}
              rowMenu=${rowMenu}
              menuLabel=${(r) => `Actions for ${r.hostname || `order ${r.id}`}`}
              columns=${orderColumns({ channel: (value) => html`<${ChannelPill} channel=${value} />` })}
              pagination=${{ offset, limit: PAGE, count: rows.length, onPageChange: (next) => update({ offset: next }) }}
            />
          <//>
        `}
      <//>
      ${node}
      ${confirmModal}
    <//>
  `;
}

// --- one order ----------------------------------------------------------------------

function OrderSkeleton() {
  return html`
    <div class="mcsh-staff-grid mcsh-staff-grid--detail" aria-busy="true">
      <div class="mcsh-stack"><${SkeletonRows} rows=${3} height="7rem" /></div>
      <div class="mcsh-stack"><${SkeletonRows} rows=${2} height="9rem" /></div>
    </div>
  `;
}

export function StaffOrderPage({ id }) {
  const { data, error, loading, reload } = useLoad(() => staffApi.get(`staff/orders/${id}`), [id]);
  const updatedAt = useUpdatedAt(data);
  const me = useMe();
  const [busy, setBusy] = useState('');
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();

  const order = data?.order;
  const customer = data?.customer;
  const name = order ? orderName(order) : '';
  const who = customer ? customerName(customer) : 'the customer';

  async function toggleSuspend() {
    const suspended = order.status === 'suspended';
    const reason = { value: '' };
    const ok = await confirmDialog({
      title: suspended ? 'Unsuspend this service?' : 'Suspend this service?',
      body: suspended
        ? html`<p>${name} comes back for ${who} as soon as the node applies it.</p>`
        : html`<div class="mcsh-stack"><p>Players on ${name} are disconnected and ${who} sees it as suspended, with the reason below, until it is lifted.</p><${ReasonField} holder=${reason} placeholder="Unpaid invoice MCS-10455, or abuse report #12" hint="Shown to the customer on the suspended server" /></div>`,
      confirmLabel: suspended ? 'Unsuspend service' : 'Suspend service',
      danger: !suspended,
      icon: suspended ? 'play' : 'ban',
    });
    if (!ok) return;
    setBusy('suspend');
    try {
      await staffApi.post(`staff/services/${order.id}/${suspended ? 'unsuspend' : 'suspend'}`, suspended ? undefined : { reason: reason.value.trim() || null });
      showToast(suspended ? `${name} unsuspended` : `${name} suspended`);
      reload();
    } catch (err) {
      showToast(`Could not ${suspended ? 'unsuspend' : 'suspend'} ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  }

  async function retryProvision() {
    const fresh = order.status === 'pending';
    const ok = await confirmDialog({
      title: fresh ? `Provision ${name} now?` : `Queue provisioning of ${name} again?`,
      body: html`<p>${fresh ? `The provisioning job builds the server for ${name} now.` : `${name} goes back to pending and the provisioning job runs once more.`} It is refused while an invoice for this order is unpaid: paying is what starts provisioning.</p>`,
      confirmLabel: fresh ? 'Provision now' : 'Retry provisioning',
      icon: 'refresh-cw',
    });
    if (!ok) return;
    setBusy('provision');
    try {
      const out = await staffApi.post(`staff/services/${order.id}/retry-provision`);
      showToast(`${name}: provisioning queued${out?.job_id ? ` (job ${out.job_id})` : ''}`);
      reload();
    } catch (err) {
      showToast(`Could not queue provisioning of ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  }

  if (error) {
    return html`<${StaffPage} icon="package" title="Order" back=${{ href: '/staff/orders', label: 'Orders' }}><${LoadError} message=${error} onRetry=${reload} /><//>`;
  }
  if (loading || !order) {
    return html`<${StaffPage} icon="package" title="Order" back=${{ href: '/staff/orders', label: 'Orders' }}><${OrderSkeleton} /><//>`;
  }

  const supports = can(me, 'support');
  const canToggle = supports && (order.status === 'active' || order.status === 'suspended');
  // An order invoiced and never paid waits on its customer: paying starts
  // provisioning, and the API refuses a retry until then.
  const unpaid = order.unpaid === true && !data.server?.uuid;
  const openInvoice = (data.invoices || []).find((inv) => ['unpaid', 'overdue', 'draft'].includes(String(inv.status)));
  // A paid order stuck before it had a server can have its provisioning queued again.
  const stuck = ['pending', 'provisioning', 'failed'].includes(order.status) && !data.server?.uuid && !unpaid;
  const serverHref = data.server?.uuid ? `/staff/servers/${data.server.uuid}` : null;
  const suspended = order.status === 'suspended';
  const live = order.status === 'active' || suspended;

  // The console's menu order: actions on the order, the ways out of here, then suspend after a separator.
  const menu = [
    live && suspended && { label: 'Unsuspend service…', icon: 'play', onClick: toggleSuspend, hint: supports ? 'The server comes back' : needsRole('support'), disabled: !supports },
    customer && { label: 'Open customer', icon: 'user', href: `/staff/customers/${customer.id}`, hint: customerName(customer) },
    readsInvoices(me) && (data.invoices || []).length > 0 && { label: 'Open latest invoice', icon: 'receipt', href: `/staff/invoices/${data.invoices[0].id}`, hint: data.invoices[0].invoice_number || `Invoice #${data.invoices[0].id}` },
    { label: 'All orders', icon: 'package', href: '/staff/orders' },
    live && !suspended && { separator: true },
    live && !suspended && { label: 'Suspend service…', icon: 'ban', danger: true, onClick: toggleSuspend, hint: supports ? 'Stops the server; the customer sees why' : needsRole('support'), disabled: !supports },
  ];

  return html`
    <${StaffPage}
      icon="package"
      title=${name}
      badge=${html`<${StatusPill} status=${order.status} />`}
      subtitle=${order.product_name ? `${order.product_name}${order.is_free ? ' · free tier' : ''}` : undefined}
      meta=${[
        `Order #${order.id}`,
        customer && html`<${CustomerLink} customer=${customer} compact=${true} />`,
        html`<span title=${when(order.created_at)}>placed ${ago(order.created_at)}</span>`,
        order.next_due_date && order.status === 'active' && html`<span title=${when(order.next_due_date)}>next due ${dateOnly(order.next_due_date)}</span>`,
      ]}
      back=${{ href: '/staff/orders', label: 'Orders' }}
      onRefresh=${reload}
      updatedAt=${updatedAt}
      actions=${html`
        ${stuck && html`
          <${Button} variant="accent" size="sm" icon="refresh-cw" loading=${busy === 'provision'} disabled=${Boolean(busy)} onClick=${retryProvision} title="Queue the provisioning job again"
            disabledReason=${supports ? undefined : needsRole('support')}>
            ${order.status === 'pending' ? 'Provision now…' : 'Retry provisioning…'}
          <//>
        `}
        ${!stuck && serverHref && html`<${Button} variant="accent" size="sm" icon="terminal" href=${serverHref}>Open server<//>`}
        <${Menu} items=${menu} ariaLabel="More order actions" variant="ghost" disabled=${Boolean(busy)} />
      `}
    >
      ${order.suspension_reason && suspended && html`
        <${Callout} tone="danger" title="Suspended" actions=${canToggle && html`<${Button} size="sm" variant="outline" icon="play" onClick=${toggleSuspend} disabled=${Boolean(busy)}>Unsuspend…<//>`}>
          ${order.suspension_reason}
        <//>
      `}
      ${unpaid && html`
        <${Callout}
          tone="warn"
          title=${openInvoice ? 'Awaiting payment' : 'Never paid'}
          actions=${openInvoice && readsInvoices(me) && html`<${Button} size="sm" variant="outline" icon="receipt" href=${`/staff/invoices/${openInvoice.id}`}>Open invoice<//>`}
        >
          ${openInvoice
            ? `Nothing is built until ${openInvoice.invoice_number || `invoice #${openInvoice.id}`} is paid. Marking it paid starts provisioning.`
            : 'The invoice for this order was canceled, so there is nothing to build.'}
        <//>
      `}
      ${order.status === 'failed' && !data.server?.uuid && !unpaid && html`
        <${Callout} tone="danger" title="Provisioning failed">
          The server was never built. ${supports ? 'Retry provisioning (above) once the cause is fixed; the customer is not charged again.' : 'Support can retry provisioning once the cause is fixed; the customer is not charged again.'}
        <//>
      `}
      <div class="mcsh-staff-grid mcsh-staff-grid--detail">
        <div class="mcsh-stack">
          <${Panel} icon="file-text" title="Order" subtitle="Where it stands; the plan and its price are below">
            <${Facts} cols=${2} items=${[
              { label: 'Status', value: html`<${StatusPill} status=${order.status} />` },
              { label: 'Server status', value: order.platform_status ? html`<${StatusPill} status=${order.platform_status} />` : null },
              { label: 'Placed', value: when(order.created_at) },
              { label: 'Provisioned', value: when(order.provisioned_at) },
              order.termination_date ? { label: 'Ends on', value: html`<span class="mcsh-staff-late">${dateOnly(order.termination_date)}</span>` } : null,
              order.suspension_reason ? { label: 'Suspended because', value: order.suspension_reason } : null,
              { label: 'Order ID', value: String(order.id), mono: true, copy: true },
              order.server_uuid && !data.server ? { label: 'Server UUID', value: order.server_uuid, mono: true, copy: true, title: order.server_uuid } : null,
            ]} truncate />
          <//>

          <${LifecyclePanel} order=${order} me=${me} onChanged=${reload} confirmDialog=${confirmDialog} />

          <${Panel} icon="receipt" title="Invoices" subtitle=${readsInvoices(me) ? 'Every invoice that billed this service' : 'Every invoice that billed it · Tier 3 support and above open them'} flush=${true}>
            <${DataTable}
              rows=${data.invoices || []}
              emptyIcon="receipt"
              emptyTitle="No invoices for this order"
              emptyBody="The first renewal, or a manual invoice tied to it, appears here."
              rowHref=${readsInvoices(me) ? (inv) => `/staff/invoices/${inv.id}` : undefined}
              columns=${invoiceColumns({ compact: true })}
            />
          <//>

          <${ConversionsCard} invoiceNumber=${invoiceNumberOf(data)} me=${me} />
        </div>

        <div class="mcsh-stack">
          <${Panel} icon="user" title="Customer" footer=${customer && html`<${Button} size="sm" variant="ghost" iconRight="chevron-right" href=${`/staff/customers/${customer.id}`}>Open customer<//>`}>
            ${customer ? html`
              <${CustomerLink} customer=${customer} />
              <${Facts} cols=${1} items=${[
                customer.company ? { label: 'Company', value: customer.company } : null,
                { label: 'Status', value: html`<${StatusPill} status=${customer.status} />` },
                { label: 'Wallet', value: money(customer.credit_balance, customer.credit_currency || 'USD') },
              ]} />
            ` : html`<${Callout} tone="muted" compact>No customer on this order.<//>`}
          <//>

          <${AttributionCard} attribution=${data.attribution} kind="order" />

          ${data.server && html`
            <${Panel} icon="server" title="Server" subtitle="The server this order became" footer=${serverHref && html`<${Button} size="sm" variant="ghost" iconRight="chevron-right" href=${serverHref}>Open server<//>`}>
              <${Facts} cols=${1} items=${[
                { label: 'Status', value: html`<${StatusPill} status=${data.server.status} />` },
                data.server.node_name ? { label: 'Node', value: data.server.node_name } : null,
                data.server.address ? { label: 'Address', value: data.server.address, mono: true, copy: true } : null,
                { label: 'UUID', value: data.server.uuid, mono: true, copy: true, title: data.server.uuid },
              ]} truncate />
            <//>
          `}

          <${ServiceNotes} serviceId=${order.id} me=${me} name=${name} />
          <${TerminatePanel} order=${order} me=${me} onChanged=${reload} confirmDialog=${confirmDialog} />
        </div>
      </div>
      <${Panel} icon="history" title="Activity on this order" subtitle="Every staff action and lifecycle change" flush=${true}>
        <${ActivityTable} params=${{ service_id: order.id }} showResource=${false} emptyText="Nothing has happened to this order yet" />
      <//>
      ${confirmModal}
    <//>
  `;
}
