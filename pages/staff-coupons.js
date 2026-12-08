/**
 * Coupons: codes staff hand out that take a percentage or a fixed amount off
 * the first invoice of a new order. Behind the brand's `coupons` feature; the
 * checkout offers a code field only when it is on. Billing roles manage
 * them. The list says what each code earned and cost over the last 90 days
 * (`performance`), a row peeks at its code in a drawer, and the editor
 * (`staff-coupon-editor.js`) opens from New coupon, from a row's menu, and
 * from `?new=1`, which the palette links to. The redemptions of one code
 * (a `Drawer` off the row's menu) say who used it and what it took off.
 *
 * The API's list is small and answers `status=all`, so the page loads it
 * once and filters on the client: the tiles count the whole set and a
 * filter change costs no request.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { ChannelPill } from '../components/staff-attribution.js';
import { CouponEditor } from '../components/staff-coupon-editor.js';
import { can, useMe } from '../lib/staff-view.js';
import { useUpdatedAt } from '../lib/staff-billing-load.js';
import { couponTotals, discountText, perCurrency } from '../lib/staff-billing.js';
import {
  Button,
  Callout,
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
  StaffGate,
  StaffPage,
  StaffWait,
  Stat,
  StatStrip,
  StatusPill,
  Toolbar,
  ViewsMenu,
  ago,
  dateOnly,
  describe,
  money,
  needsRole,
  num,
  toDate,
  useLoad,
  useQuickView,
  useSavedViews,
  useStaffConfirm,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const STATUSES = [
  { value: 'all', label: 'Any status' },
  { value: 'active', label: 'Live' },
  { value: 'paused', label: 'Paused' },
  { value: 'expired', label: 'Expired' },
];

const FILTERS = { status: 'all', q: '', new: false };

const PRESETS = [
  { key: 'active', label: 'Live codes', icon: 'check-circle', query: { status: 'active' } },
  { key: 'paused', label: 'Paused', icon: 'pause', query: { status: 'paused' } },
  { key: 'expired', label: 'Expired', icon: 'x-circle', query: { status: 'expired' } },
];

const HELP = 'A coupon applies at checkout, on the first invoice of a new order, and changes that one invoice only: the recurring price is untouched. The checkout refuses a code that is unknown, paused, expired, used up, for another product, or already used by that customer.';

const future = (value) => value && toDate(value)?.getTime() > Date.now();

/** One pill: live, scheduled (live but not started), paused or expired. */
function CouponPill({ coupon, size }) {
  if (coupon.status === 'active' && future(coupon.starts_at)) return html`<${StatusPill} status="queued" label="Scheduled" size=${size} />`;
  if (coupon.status === 'active') return html`<${StatusPill} status="live" label="Live" size=${size} />`;
  return html`<${StatusPill} status=${coupon.status} size=${size} />`;
}

/** What a code earned over the 90 days: its net revenue in each currency it was used in. */
const revenueOf = (c) => perCurrency(couponTotals([c]).revenue);
const costOf = (c) => perCurrency(couponTotals([c]).cost);

// --- redemptions -------------------------------------------------------------------

function RedemptionsDrawer({ coupon, canBill, onEdit, onClose }) {
  const feed = useLoad(() => staffApi.get(`staff/coupons/${coupon.id}/redemptions`), [coupon.id]);
  const rows = feed.data?.redemptions || [];
  const footer = html`
    ${coupon.status !== 'expired' && html`<${Button} variant="ghost" icon="pencil" onClick=${onEdit} disabledReason=${canBill ? undefined : needsRole('billing')}>Edit coupon…<//>`}
    <${Button} variant="outline" onClick=${onClose}>Close<//>
  `;
  return html`
    <${Drawer} title=${coupon.code} subtitle=${`${discountText(coupon)} off · ${coupon.redemption_count || 0} ${coupon.redemption_count === 1 ? 'redemption' : 'redemptions'} · ${money(coupon.total_discounted, coupon.currency || 'USD')} taken off`} icon="percent" size="lg" footer=${footer} onClose=${onClose}>
      <div class="mcsh-stack">
        <${Facts} cols=${2} items=${[
          { label: 'Status', value: html`<${CouponPill} coupon=${coupon} />` },
          { label: 'Takes off', value: `${discountText(coupon)} of the first invoice` },
          { label: 'For', value: coupon.product_names?.length ? coupon.product_names.join(', ') : 'Every product' },
          { label: 'Limits', value: `${coupon.max_redemptions ? `${coupon.max_redemptions} uses in total` : 'Unlimited uses'} · ${coupon.per_customer_limit ? `${coupon.per_customer_limit} per customer` : 'any number per customer'}` },
          { label: 'Valid', value: `${coupon.starts_at ? dateOnly(coupon.starts_at) : coupon.status === 'expired' ? dateOnly(coupon.created_at) : 'Now'} → ${coupon.ends_at ? dateOnly(coupon.ends_at) : coupon.status === 'expired' ? 'ended' : 'open-ended'}` },
          coupon.description ? { label: 'Description', value: coupon.description } : null,
          coupon.campaign ? { label: 'Campaign', value: coupon.campaign } : null,
        ]} truncate />
        <${Panel} title="Redemptions" subtitle="Who used it, on which invoice, and what it took off" flush=${true}>
          ${feed.error && html`<${LoadError} message=${feed.error} onRetry=${feed.reload} />`}
          <${DataTable}
            loading=${feed.loading}
            rows=${rows}
            emptyIcon="percent"
            emptyTitle="Nobody has used this code yet"
            emptyBody=${coupon.status === 'paused' ? 'It is paused; the checkout refuses it until resumed.' : future(coupon.starts_at) ? `It starts ${dateOnly(coupon.starts_at)}.` : 'The first checkout that types it appears here.'}
            stack=${true}
            columns=${[
              { key: 'customer', label: 'Customer', fill: true, render: (r) => html`
                <span class="mcsh-staff-cell">
                  <${CustomerLink} customer=${r.customer} id=${r.customer_id} email=${r.customer_email} compact=${true} />
                  <${RowSub} title=${when(r.created_at)}>Used ${ago(r.created_at)}<//>
                </span>
              ` },
              { key: 'invoice', label: 'Invoice', shrink: true, render: (r) => html`
                <span class="mcsh-staff-cell">
                  ${r.invoice_id ? html`<${Link} href=${`/staff/invoices/${r.invoice_id}`} class="mcsh-staff-link">${r.invoice_number || `Invoice #${r.invoice_id}`}<//>` : html`<span class="mcsh-quiet">—</span>`}
                  ${r.invoice_status && html`<${StatusPill} status=${r.invoice_status} size="sm" />`}
                </span>
              ` },
              { key: 'amount', label: 'Taken off', align: 'num', render: (r) => money(r.amount, r.currency) },
              { key: 'channel', label: 'Came from', shrink: true, title: 'The channel of the last visit before the order, and the campaign the code had then', render: (r) => (r.channel || r.campaign ? html`
                <span class="mcsh-staff-cell">
                  ${r.channel ? html`<${ChannelPill} channel=${r.channel} />` : html`<span class="mcsh-quiet">—</span>`}
                  ${r.campaign && html`<${RowSub} title=${r.campaign}>${r.campaign}<//>`}
                </span>
              ` : html`<span class="mcsh-quiet">—</span>`) },
            ]}
          />
        <//>
      </div>
    <//>
  `;
}

// --- the page -------------------------------------------------------------------------

export function StaffCouponsPage() {
  const { filters, update, reset } = useUrlFilters(FILTERS);
  const { status, q } = filters;
  const list = useLoad(() => staffApi.get('staff/coupons?status=all'), []);
  const updatedAt = useUpdatedAt(list.data);
  // The Views menu reads the same cache entry and fills in when it lands; the page does not wait for it.
  useSavedViews('coupons');
  const me = useMe();
  const [modal, setModal] = useState(null); // null | { coupon: null } (new) | { coupon }
  const [open, setOpen] = useState(null); // the coupon whose redemptions are open
  const [busy, setBusy] = useState(false);
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const { open: peek, node } = useQuickView();
  const canBill = can(me, 'billing');
  const needs = needsRole('billing');
  const all = list.data?.coupons || [];
  const enabled = Boolean(list.data?.enabled);
  const products = list.data?.products || [];

  // The palette links here with `?new=1`: it opens the editor once the list (the products) and the member are known, then leaves the address clean.
  useEffect(() => {
    if (!filters.new || !me || !list.data) return;
    if (canBill) setModal({ coupon: null });
    update({ new: false });
  }, [filters.new, me, Boolean(list.data)]);

  const needle = q.trim().toLowerCase();
  const rows = all.filter((c) => (status === 'all' || c.status === status) && (!needle || `${c.code} ${c.description || ''}`.toLowerCase().includes(needle)));
  const count = (s) => all.filter((c) => c.status === s).length;
  // Live but not started yet: the API calls them active, the pill reads "Scheduled".
  const scheduled = all.filter((c) => c.status === 'active' && future(c.starts_at)).length;
  const totals = couponTotals(all);
  const opened = open ? all.find((c) => c.id === open.id) || open : null;
  const isFiltered = status !== 'all' || Boolean(q);

  /** `failed` is the "Could not …" the error toast opens with; the API's reason follows it. */
  async function run(fn, done, failed) {
    setBusy(true);
    try {
      await fn();
      if (done) showToast(done);
      list.reload();
    } catch (err) {
      showToast(`${failed} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  const toggleFeature = async () => {
    if (enabled) {
      const ok = await confirmDialog({ title: 'Turn coupons off?', body: html`<p>The checkout stops offering a code field and every code is refused until it is on again. The ${all.length === 1 ? 'code is' : `${all.length} codes are`} kept.</p>`, confirmLabel: 'Turn coupons off', danger: true, icon: 'power-off' });
      if (!ok) return;
    }
    run(
      () => staffApi.post('staff/coupons/feature', { enabled: !enabled }),
      enabled ? 'Coupons turned off · every code is refused until they are on again' : 'Coupons turned on · the checkout offers a code field',
      `Could not turn coupons ${enabled ? 'off' : 'on'}`,
    );
  };

  const setStatus = async (c, next) => {
    if (next === 'expired') {
      // Pausing is reversible; expiring is not, so it asks first.
      const ok = await confirmDialog({ title: `Expire ${c.code} for good?`, body: html`<p>The code stops working now and cannot be resumed. ${c.redemption_count ? `Its ${c.redemption_count} redemption${c.redemption_count === 1 ? '' : 's'} stay on the record.` : 'Nobody has used it yet.'}</p>`, confirmLabel: 'Expire coupon', danger: true, icon: 'x-circle' });
      if (!ok) return;
    }
    const verb = next === 'active' ? 'resume' : next === 'paused' ? 'pause' : 'expire';
    run(
      () => staffApi.patch(`staff/coupons/${c.id}`, { status: next }),
      next === 'active' ? `${c.code} resumed · accepted at checkout again` : next === 'paused' ? `${c.code} paused · the checkout refuses it until resumed` : `${c.code} expired for good`,
      `Could not ${verb} ${c.code}`,
    );
  };

  // The console's menu order: what can be done to the code, then expiring it after a separator.
  const ended = (c) => c.status === 'expired';
  const rowMenu = (c) => [
    { label: 'See redemptions', icon: 'check-check', hint: `${c.redemption_count || 0} so far`, onClick: () => setOpen(c) },
    !ended(c) && { label: 'Edit coupon…', icon: 'pencil', onClick: () => setModal({ coupon: c }), disabled: !canBill, hint: canBill ? undefined : needs },
    c.status === 'active' && { label: 'Pause coupon', icon: 'pause', hint: canBill ? 'The checkout refuses it until resumed' : needs, disabled: !canBill, onClick: () => setStatus(c, 'paused') },
    c.status === 'paused' && { label: 'Resume coupon', icon: 'play', hint: canBill ? 'Back on the checkout' : needs, disabled: !canBill, onClick: () => setStatus(c, 'active') },
    !ended(c) && { separator: true },
    !ended(c) && { label: 'Expire coupon…', icon: 'x-circle', danger: true, hint: canBill ? 'For good; cannot be resumed' : needs, disabled: !canBill, onClick: () => setStatus(c, 'expired') },
  ];

  const chips = [
    status !== 'all' && { key: 'status', label: `Status: ${STATUSES.find((s) => s.value === status)?.label || status}`, onRemove: () => update({ status: 'all' }) },
    q && { key: 'q', label: `“${q}”`, onRemove: () => update({ q: '' }) },
  ];
  const tile = (key, label, icon, tone, sub) => html`
    <${Stat} icon=${icon} tone=${tone} label=${label} value=${list.data ? (key === 'all' ? all.length : count(key)) : undefined} sub=${sub} loading=${list.loading && !list.data}
      href=${key === 'all' ? '/staff/coupons' : `/staff/coupons?status=${key}`} active=${status === key} />
  `;
  const closeEditor = () => setModal(null);

  return html`
    <${StaffPage} icon="percent" title="Coupons" subtitle="Codes taken off the first invoice of a new order" help=${HELP}
      onRefresh=${list.reload} updatedAt=${updatedAt} refreshing=${list.loading && Boolean(list.data)}
      actions=${html`
        <${Button} size="sm" variant="accent" icon="plus" disabled=${busy || !list.data} onClick=${() => setModal({ coupon: null })} disabledReason=${canBill ? undefined : needs}>New coupon…<//>
        ${(enabled || !list.data) && html`<${Button} size="sm" variant="ghost" icon="power-off" disabled=${busy || !list.data} title="The checkout drops the code field" onClick=${toggleFeature} disabledReason=${canBill ? undefined : needs}>Turn coupons off…<//>`}
      `}
    >
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${StaffGate} ready=${!list.loading} wait=${html`<${StaffWait} tiles=${6} rows=${5} />`}>
      ${list.data && !enabled && html`
        <${Callout} tone="warn" title="Coupons are off" actions=${html`<${Button} size="sm" variant="outline" icon="power" onClick=${toggleFeature} disabled=${busy} disabledReason=${canBill ? undefined : needs}>Turn coupons on<//>`}>
          The checkout shows no code field and refuses every code, including the live ones below.
        <//>
      `}
      <${StatStrip} cols=${6}>
        ${tile('all', 'All codes', 'percent', 'muted')}
        ${tile('active', 'Live', 'check-circle', 'accent', scheduled ? `At checkout · ${scheduled} scheduled` : 'Accepted at checkout')}
        ${tile('paused', 'Paused', 'pause', 'muted', 'Refused until resumed')}
        ${tile('expired', 'Expired', 'x-circle', 'muted', 'Ended; cannot be resumed')}
        <${Stat} icon="banknote" tone="info" label="Revenue · 90 days" value=${list.data ? perCurrency(totals.revenue) : undefined} sub=${list.data ? `${num(totals.orders)} ${totals.orders === 1 ? 'order' : 'orders'} with a code` : '\u00a0'} loading=${list.loading && !list.data} />
        <${Stat} icon="coins" tone="warn" label="Discounted · 90 days" value=${list.data ? perCurrency(totals.cost) : undefined} sub=${list.data ? `${num(totals.newcomers)} new ${totals.newcomers === 1 ? 'customer' : 'customers'}` : '\u00a0'} loading=${list.loading && !list.data} />
      <//>
      ${modal && html`<${CouponEditor} coupon=${modal.coupon} products=${products} onClose=${closeEditor} onSaved=${() => { closeEditor(); list.reload(); }} />`}
      ${opened && html`<${RedemptionsDrawer} coupon=${opened} canBill=${canBill} onEdit=${() => { setOpen(null); setModal({ coupon: opened }); }} onClose=${() => setOpen(null)} />`}
      <${Panel} flush=${true}>
        <${Toolbar}
          active=${chips}
          onReset=${isFiltered ? reset : undefined}
          count=${list.data ? rows.length : undefined}
          countLabel=${rows.length === 1 ? 'coupon' : 'coupons'}
        >
          <${SearchField} value=${q} onChange=${(text) => update({ q: text })} debounce=${200} shortcut size="sm" placeholder="Code or description" ariaLabel="Search coupons" />
          <div class="mcsh-staff-toolbar__picks">
            <${Select} value=${status} options=${STATUSES} onChange=${(v) => update({ status: v })} aria-label="Status" class="mcsh-staff-pick" />
            <${ViewsMenu} entity="coupons" filters=${filters} defaults=${FILTERS} presets=${PRESETS} onApply=${(patch) => update(patch)} />
          </div>
        <//>
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          columnsId="coupons"
          emptyIcon="percent"
          emptyTitle=${isFiltered ? 'No coupons match these filters' : 'No coupons yet'}
          emptyBody=${isFiltered ? 'Clear a filter to widen the view.' : canBill ? 'Create one and hand the code out; it comes off the first invoice of a new order.' : 'Billing staff create the first one.'}
          emptyAction=${isFiltered ? html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>` : html`<${Button} size="sm" variant="accent" icon="plus" onClick=${() => setModal({ coupon: null })} disabledReason=${canBill ? undefined : needs}>New coupon…<//>`}
          rowHref=${(c) => `/staff/coupons?q=${encodeURIComponent(c.code)}`}
          quickView=${{ kind: 'coupon', open: (kind, id, opts) => peek(kind, id, opts) }}
          rowMenu=${rowMenu}
          menuLabel=${(c) => `Actions for ${c.code}`}
          columns=${[
            // The code over what it is for and until when; the drawer and the tiles say what it has cost in all.
            { key: 'code', label: 'Code', fill: true, render: (c) => {
              const scope = c.product_names?.length ? (c.product_names.length > 1 ? `${c.product_names[0]} +${c.product_names.length - 1}` : c.product_names[0]) : 'every product';
              const until = future(c.starts_at) ? `from ${dateOnly(c.starts_at)}` : c.ends_at ? `until ${dateOnly(c.ends_at)}` : c.status === 'expired' ? 'ended' : '';
              const sub = [c.description, `for ${scope}`, until].filter(Boolean).join(' · ');
              return html`
                <${RowTitle} class="mcsh-mono">${c.code}<//>
                <${RowSub} title=${[c.description, c.product_names?.join(', ')].filter(Boolean).join(' · ') || undefined}>${sub}<//>
              `;
            } },
            { key: 'status', label: 'Status', shrink: true, render: (c) => html`<${CouponPill} coupon=${c} />` },
            { key: 'value', label: 'Discount', align: 'num', render: (c) => discountText(c) },
            { key: 'uses', label: 'Used', align: 'num', class: 'mcsh-staff-nowrap', render: (c) => html`${c.redemption_count || 0}${c.max_redemptions ? html`<span class="mcsh-quiet"> / ${c.max_redemptions}</span>` : ''}` },
            { key: 'revenue', label: 'Revenue', align: 'num', hideBelow: 'md', title: 'Net revenue on the invoices that used the code, last 90 days', render: (c) => revenueOf(c) },
            { key: 'cost', label: 'Discount cost', align: 'num', hideBelow: 'lg', title: 'What the code took off, last 90 days', render: (c) => costOf(c) },
            { key: 'campaign', label: 'Campaign', optional: true, shrink: true, title: 'The campaign the code belongs to', render: (c) => (c.campaign ? html`<span class="mcsh-staff-nowrap" title=${c.campaign}>${c.campaign}</span>` : html`<span class="mcsh-quiet">—</span>`) },
            { key: 'orders', label: 'Orders', optional: true, align: 'num', title: 'Orders that used the code, last 90 days', render: (c) => num(c.performance?.orders ?? 0) },
            { key: 'newcomers', label: 'New customers', optional: true, align: 'num', title: 'Customers who signed up in the last 90 days and used the code', render: (c) => num(c.performance?.new_customers ?? 0) },
          ]}
        />
      <//>
      <//>
      ${node}
      ${confirmModal}
    <//>
  `;
}
