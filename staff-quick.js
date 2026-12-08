/**
 * Quick views: a record's peek, read from the same routes as its page.
 *
 * One adapter per kind turns a route's answer into a card, and one renderer
 * (`components/staff-quick-view.js`) draws every card:
 *
 *   {
 *     title, subtitle,
 *     badges:   [{ status }] or [{ label }],
 *     stats:    [{ label, value, tone }],
 *     sections: [{ title, items: [{ label, value, mono, copy }] }],
 *     lists:    [{ title, items: [{ title, sub, meta, href }], empty }],
 *     links:    [{ label, href }],
 *     actions:  [{ kind, label, order: { id, name, hostname } }],   (optional)
 *   }
 *
 * An adapter is `{ label, role, load(id, ctx), href(id, card) }`. `role` is
 * the least role that may read the route behind it, as `can(me, role)` reads
 * it, so a kind the member cannot read has no peek and its row stays a link.
 * `ctx` is `{ me, row }`: the signed-in member and, when the list had one,
 * the row that was clicked (a coupon has no route of its own, so its card
 * is built from the row). A card holds data only, never markup. Its optional
 * `actions` ask the drawer's footer for buttons (a server's `suspend`,
 * `unsuspend` and `terminate`); the card lists only the ones the member's role
 * may use and the order's state allows, and the footer never checks again.
 *
 * This module also holds the one place a table finds the page's
 * `useQuickView` opener, so `DataTable quickView` needs nothing passed down.
 */
import { staffApi } from '../staff-api.js';
import {
  bytes, compact, customerName, dateOnly, ago, duration, humanize, money, num, toDate, when,
} from './staff-format.js';
import { can, invoiceHref, readsInvoices } from './staff-view.js';

const present = (v) => v != null && v !== '';
const asList = (v) => (Array.isArray(v) ? v : []);
/** The records of a list: what is not an object (a null, a string) is left out. */
const records = (v) => asList(v).filter((x) => x && typeof x === 'object');
const text = (v) => (present(v) ? String(v) : '');

/** Money from the API's own currency, `—` for what is not a number. */
const cash = (amount, currency) => money(amount, currency || 'USD');

/** Customer name over email, the way the console names a person. */
const who = (customer, email) => (customer ? customerName(customer) : (email || '—'));

/** Only a link a member may follow: a list item without an `href` is plain text. */
const link = (allowed, href) => (allowed ? href : undefined);

// --- cards ------------------------------------------------------------------------

/** A customer, from `staff/customers/{id}`. */
export function customerCard(data, ctx = {}) {
  const c = data?.customer || {};
  const me = ctx.me;
  const services = records(data?.services);
  const invoices = records(data?.invoices);
  const tickets = records(data?.tickets);
  const currency = c.currency || 'USD';
  const unpaid = Number(c.unpaid_invoices) || invoices.filter((i) => i.status === 'unpaid' || i.status === 'overdue').length;
  const open = Number(c.open_tickets) || 0;
  const name = customerName(c);
  return {
    title: name,
    subtitle: c.email && c.email !== name ? c.email : (c.company || ''),
    badges: [
      c.status ? { status: c.status } : null,
      present(c.email_verified_at) || c.email_verified ? { status: 'verified' } : { status: 'unverified' },
      ...asList(c.tags).slice(0, 4).map((tag) => ({ label: String(tag) })),
    ].filter(Boolean),
    stats: [
      { label: 'Lifetime paid', value: present(c.lifetime_paid) ? cash(c.lifetime_paid, currency) : '—' },
      { label: 'Credit', value: cash(c.credit_balance, c.credit_currency || currency) },
      { label: 'Active servers', value: `${num(c.services_active ?? services.filter((s) => s.status === 'active').length)} of ${num(c.services_total ?? services.length)}` },
      { label: 'Unpaid invoices', value: num(unpaid), tone: unpaid > 0 ? 'warn' : undefined },
      { label: 'Open tickets', value: num(open), tone: open > 0 ? 'warn' : undefined },
    ],
    sections: [{
      title: 'Account',
      items: [
        { label: 'Customer ID', value: text(c.id), mono: true, copy: true },
        { label: 'Email', value: text(c.email), copy: true },
        { label: 'Company', value: text(c.company) },
        { label: 'Country', value: text(c.country_code) },
        { label: 'Joined', value: dateOnly(c.created_at) },
        { label: 'Last sign-in', value: present(c.last_login_at) ? ago(c.last_login_at) : '—' },
      ],
    }],
    lists: [
      {
        title: 'Servers',
        empty: 'No servers yet',
        items: services.slice(0, 5).map((s) => ({
          title: s.hostname || `Order #${s.id}`, sub: s.product_name, meta: humanize(s.status), href: `/staff/orders/${s.id}`,
        })),
      },
      {
        title: 'Invoices',
        empty: 'No invoices yet',
        items: invoices.slice(0, 5).map((i) => ({
          title: i.invoice_number || `Invoice #${i.id}`, sub: cash(i.total, i.currency), meta: humanize(i.status), href: invoiceHref(me, i.id) || undefined,
        })),
      },
      {
        title: 'Tickets',
        empty: 'No tickets yet',
        items: tickets.slice(0, 5).map((t) => ({
          title: t.subject || `Ticket #${t.conversation_number ?? t.id}`, sub: t.department ? humanize(t.department) : '', meta: humanize(t.status), href: link(can(me, 'tier1'), `/staff/inbox/${t.id}`),
        })),
      },
    ],
    links: [],
  };
}

/** An order, from `staff/orders/{id}`. */
export function orderCard(data, ctx = {}) {
  const o = data?.order || {};
  const customer = data?.customer || o.customer;
  const server = data?.server;
  const me = ctx.me;
  const invoices = records(data?.invoices);
  const cycle = o.billing_cycle ? humanize(o.billing_cycle) : '';
  const late = present(o.next_due_date) && toDate(o.next_due_date)?.getTime() < Date.now() && o.status === 'active';
  return {
    title: o.hostname || `Order #${o.id ?? ''}`.trim(),
    subtitle: [o.product_name, who(customer, o.customer_email)].filter((v) => v && v !== '—').join(' · '),
    badges: [o.status ? { status: o.status } : null, o.platform_status && o.platform_status !== o.status ? { status: o.platform_status } : null].filter(Boolean),
    stats: [
      { label: 'Price', value: `${cash(o.amount, o.currency)}${cycle ? ` ${cycle.toLowerCase()}` : ''}` },
      { label: 'Next due', value: present(o.next_due_date) ? dateOnly(o.next_due_date) : '—', tone: late ? 'danger' : undefined },
      { label: 'Placed', value: ago(o.created_at) },
    ],
    sections: [
      {
        title: 'Order',
        items: [
          { label: 'Order ID', value: text(o.id), mono: true, copy: true },
          { label: 'Product', value: text(o.product_name) },
          { label: 'Billing cycle', value: cycle },
          { label: 'Placed', value: when(o.created_at) },
          { label: 'Set up', value: present(o.provisioned_at) ? when(o.provisioned_at) : '—' },
          present(o.suspension_reason) ? { label: 'Suspended because', value: text(o.suspension_reason) } : null,
        ].filter(Boolean),
      },
      {
        title: 'Customer',
        items: [
          { label: 'Name', value: who(customer, o.customer_email) },
          { label: 'Email', value: text(customer?.email || o.customer_email), copy: true },
        ],
      },
    ],
    lists: [
      {
        title: 'Server',
        empty: 'No server yet',
        items: server ? [{ title: server.name || server.uuid, sub: [server.node_name, server.address].filter(Boolean).join(' · '), meta: humanize(server.status), href: link(can(me, 'tier2'), `/staff/servers/${server.uuid}`) }] : [],
      },
      {
        title: 'Invoices',
        empty: 'No invoices yet',
        items: invoices.slice(0, 5).map((i) => ({
          title: i.invoice_number || `Invoice #${i.id}`, sub: cash(i.total, i.currency), meta: humanize(i.status), href: link(readsInvoices(me), `/staff/invoices/${i.id}`),
        })),
      },
    ],
    links: customer?.id != null ? [{ label: 'Open customer', href: `/staff/customers/${customer.id}` }] : [],
  };
}

/** An invoice, from `staff/invoices/{id}`. */
export function invoiceCard(data) {
  const i = data?.invoice || {};
  const customer = data?.customer || i.customer;
  const items = records(data?.items);
  const payments = records(data?.transactions);
  const open = i.status === 'unpaid' || i.status === 'overdue';
  const lateDue = open && present(i.due_date) && toDate(i.due_date)?.getTime() < Date.now();
  return {
    title: i.invoice_number || `Invoice #${i.id ?? ''}`.trim(),
    subtitle: who(customer, i.customer_email),
    badges: [i.status ? { status: i.status } : null].filter(Boolean),
    stats: [
      { label: 'Total', value: cash(i.total, i.currency) },
      { label: 'Paid', value: cash(i.amount_paid, i.currency) },
      { label: 'Remaining', value: cash(i.amount_remaining, i.currency), tone: open ? (lateDue ? 'danger' : 'warn') : undefined },
      { label: 'Due', value: present(i.due_date) ? dateOnly(i.due_date) : '—', tone: lateDue ? 'danger' : undefined },
    ],
    sections: [
      {
        title: 'Invoice',
        items: [
          { label: 'Number', value: text(i.invoice_number), mono: true, copy: true },
          { label: 'Issued', value: dateOnly(i.created_at) },
          { label: 'Paid on', value: present(i.paid_at) ? when(i.paid_at) : '—' },
          { label: 'Subtotal', value: cash(i.subtotal, i.currency) },
          Number(i.tax) > 0 ? { label: 'Tax', value: cash(i.tax, i.currency) } : null,
        ].filter(Boolean),
      },
      {
        title: 'Customer',
        items: [
          { label: 'Name', value: who(customer, i.customer_email) },
          { label: 'Email', value: text(customer?.email || i.customer_email), copy: true },
        ],
      },
    ],
    lists: [
      {
        title: 'Lines',
        empty: 'No lines',
        items: items.slice(0, 8).map((it) => ({
          title: it.description || 'Line', sub: `${num(it.quantity)} × ${cash(it.unit_price, i.currency)}`, meta: cash(it.total, i.currency),
        })),
      },
      {
        title: 'Payments',
        empty: 'No payments yet',
        items: payments.slice(0, 5).map((t) => ({
          title: humanize(t.transaction_type) || 'Payment', sub: [t.gateway ? humanize(t.gateway) : '', ago(t.created_at)].filter(Boolean).join(' · '), meta: cash(t.amount, t.currency || i.currency),
        })),
      },
    ],
    links: customer?.id != null ? [{ label: 'Open customer', href: `/staff/customers/${customer.id}` }] : [],
  };
}

/** The orders that have ended: nothing is left to suspend or delete. */
const ENDED = ['terminated', 'pending_termination'];

/**
 * What the drawer's footer may offer on a server: Suspend or Unsuspend for
 * support and above while the order is active or suspended, and Delete server
 * for admins while it has not ended. A role below those is offered nothing.
 */
export function serverActions(s, me) {
  const id = s?.org_service_id;
  if (id == null || !can(me, 'support')) return [];
  const status = String(s.org_service_status || '').toLowerCase();
  const order = { id, name: s.name || s.hostname || 'this server', hostname: s.hostname || s.name || undefined };
  return [
    status === 'active' && { kind: 'suspend', label: 'Suspend…', order },
    status === 'suspended' && { kind: 'unsuspend', label: 'Unsuspend…', order },
    can(me, 'admin') && status && !ENDED.includes(status) && { kind: 'terminate', label: 'Delete server…', order },
  ].filter(Boolean);
}

/** A server, from `staff/servers/{uuid}`. */
export function serverCard(data, ctx = {}) {
  const s = data || {};
  const infra = s.infrastructure || {};
  const mb = (v) => (Number(v) > 0 ? bytes(Number(v) * 1024 * 1024) : '—');
  const customer = present(s.customer_name) ? s.customer_name : s.customer_email;
  return {
    title: s.name || s.hostname || 'Server',
    subtitle: [s.customer_name || s.customer_email, s.node_name].filter(Boolean).join(' · '),
    badges: [s.status ? { status: s.status } : null, s.org_service_status && s.org_service_status !== s.status ? { status: s.org_service_status } : null].filter(Boolean),
    stats: [
      { label: 'Memory', value: mb(s.memory_mb ?? infra.memory_mb) },
      { label: 'Disk', value: mb(s.disk_mb ?? infra.disk_mb) },
      { label: 'CPU', value: Number(s.cpu_limit ?? infra.cpu_percent) > 0 ? `${num(s.cpu_limit ?? infra.cpu_percent)}%` : '—' },
    ],
    sections: [
      {
        title: 'Server',
        items: [
          { label: 'UUID', value: text(s.uuid), mono: true, copy: true },
          { label: 'Join address', value: text(s.join_address), copy: true },
          { label: 'Address', value: text(infra.address), mono: true, copy: true },
          { label: 'Node', value: text(s.node_name || infra.node_name) },
          { label: 'Location', value: text(infra.location) },
          { label: 'Software', value: text(infra.template_name) },
          { label: 'Created', value: dateOnly(s.created_at) },
        ],
      },
      {
        title: 'Owner',
        items: [
          { label: 'Name', value: text(customer) },
          { label: 'Email', value: text(s.customer_email), copy: true },
        ],
      },
    ],
    lists: s.last_error ? [{ title: 'Last error', items: [{ title: String(s.last_error), sub: ago(s.last_error_at) }] }] : [],
    links: s.customer_id != null && can(ctx.me, 'readonly') ? [{ label: 'Open customer', href: `/staff/customers/${s.customer_id}` }] : [],
    actions: serverActions(s, ctx.me),
  };
}

/** A ticket, from `chat/staff/conversations/{id}`. */
export function ticketCard(data, ctx = {}) {
  const t = data || {};
  const late = Boolean(t.sla_breached_first_response) && !t.first_response_at;
  return {
    title: t.subject || `Ticket #${t.conversation_number ?? t.id ?? ''}`.trim(),
    subtitle: [present(t.conversation_number) ? `#${t.conversation_number}` : '', t.user_name || t.user_email].filter(Boolean).join(' · '),
    badges: [
      t.status ? { status: t.status } : null,
      t.priority ? { status: t.priority } : null,
      present(t.escalated_tier) ? { label: `Tier ${t.escalated_tier}` } : null,
    ].filter(Boolean),
    stats: [
      { label: 'Waiting', value: present(t.waiting_seconds) && Number(t.waiting_seconds) > 0 ? duration(t.waiting_seconds) : '—', tone: late ? 'danger' : undefined },
      { label: 'Channel', value: humanize(t.channel) || '—' },
      { label: 'Assigned to', value: t.assigned_agent_name || 'Nobody' },
    ],
    sections: [{
      title: 'Ticket',
      items: [
        { label: 'Number', value: present(t.conversation_number) ? `#${t.conversation_number}` : '', mono: true },
        { label: 'Department', value: t.department ? humanize(t.department) : '' },
        { label: 'Customer', value: text(t.user_name || t.user_email) },
        { label: 'Email', value: text(t.user_email || t.email_from), copy: true },
        { label: 'Opened', value: when(t.created_at) },
        { label: 'Last activity', value: present(t.updated_at) ? ago(t.updated_at) : '—' },
        { label: 'Labels', value: asList(t.tags).filter((x) => typeof x === 'string').join(', ') },
      ],
    }],
    lists: [{
      title: 'Latest message',
      empty: 'No messages yet',
      items: present(t.last_message_preview) ? [{ title: String(t.last_message_preview), sub: present(t.last_message_at) ? ago(t.last_message_at) : '' }] : [],
    }],
    links: t.customer_id != null && can(ctx.me, 'readonly') ? [{ label: 'Open customer', href: `/staff/customers/${t.customer_id}` }] : [],
  };
}

/** A coupon, from its row in `staff/coupons` (and its redemptions, when the route answers). */
export function couponCard(row, redemptions = []) {
  const c = row || {};
  const perf = c.performance || null;
  const percent = c.kind === 'percent';
  const value = percent ? `${num(c.value)}%` : cash(c.value, c.currency);
  const cap = present(c.max_redemptions) ? ` of ${num(c.max_redemptions)}` : '';
  return {
    title: c.code || 'Coupon',
    subtitle: text(c.description),
    badges: [c.status ? { status: c.status } : null, { label: percent ? 'Percent' : 'Fixed amount' }].filter(Boolean),
    stats: [
      { label: 'Discount', value },
      { label: 'Used', value: `${num(c.redemption_count ?? 0)}${cap}` },
      { label: 'Discounted', value: cash(c.total_discounted, c.currency || 'USD') },
      perf ? { label: `Net revenue, ${num(perf.window_days ?? 90)} days`, value: cash(perf.net_revenue, c.currency || 'USD') } : null,
    ].filter(Boolean),
    sections: [{
      title: 'Offer',
      items: [
        { label: 'Applies to', value: asList(c.product_names).length ? c.product_names.join(', ') : 'Every product' },
        present(c.campaign) ? { label: 'Campaign', value: c.campaign } : null,
        { label: 'First invoice only', value: c.first_invoice_only ? 'Yes' : 'No' },
        { label: 'Per customer', value: present(c.per_customer_limit) ? num(c.per_customer_limit) : 'No limit' },
        { label: 'Starts', value: present(c.starts_at) ? dateOnly(c.starts_at) : 'Right away' },
        { label: 'Ends', value: present(c.ends_at) ? dateOnly(c.ends_at) : 'Never' },
        perf ? { label: `Orders, ${num(perf.window_days ?? 90)} days`, value: num(perf.orders) } : null,
        perf ? { label: 'New customers', value: num(perf.new_customers) } : null,
        perf ? { label: 'Discount cost', value: cash(perf.discount_cost, c.currency || 'USD') } : null,
      ].filter(Boolean),
    }],
    lists: [{
      title: 'Latest redemptions',
      empty: 'Nobody has used it yet',
      items: records(redemptions).slice(0, 5).map((r) => ({
        title: r.customer ? customerName(r.customer) : (r.customer_email || '—'),
        sub: [r.invoice_number, ago(r.created_at)].filter(Boolean).join(' · '),
        meta: cash(r.amount, r.currency),
        href: present(r.customer_id) ? `/staff/customers/${r.customer_id}` : undefined,
      })),
    }],
    links: [],
  };
}

/** A refund request, from `staff/refund-requests/{id}`. */
export function refundCard(data) {
  const r = data || {};
  const e = r.eligibility || {};
  const flags = asList(e.flags);
  return {
    title: `Refund ${cash(r.amount, r.currency)}`,
    subtitle: [r.customer_name || r.customer_email, r.invoice_number].filter(Boolean).join(' · '),
    badges: [r.status ? { status: r.status } : null].filter(Boolean),
    stats: [
      { label: 'Amount', value: cash(r.amount, r.currency) },
      { label: 'Window', value: e.in_window === true ? 'Inside' : e.in_window === false ? 'Outside' : '—', tone: e.in_window === false ? 'warn' : undefined },
      { label: 'Since payment', value: present(e.hours_since_payment) ? `${compact(e.hours_since_payment)} h` : '—' },
    ],
    sections: [{
      title: 'Request',
      items: [
        { label: 'Reason', value: r.reason_code ? humanize(r.reason_code) : '' },
        { label: 'Customer wrote', value: text(r.reason_text) },
        { label: 'Invoice', value: text(r.invoice_number), mono: true },
        { label: 'Server', value: text(r.service_hostname) },
        { label: 'Paid with', value: e.paid_with_credit ? 'Credit' : (e.gateway ? humanize(e.gateway) : '') },
        { label: 'Asked', value: when(r.created_at) },
        present(r.decided_at) ? { label: 'Decided', value: when(r.decided_at) } : null,
        present(r.decision_note) ? { label: 'Decision note', value: text(r.decision_note) } : null,
      ].filter(Boolean),
    }],
    lists: flags.length ? [{ title: 'Checks', items: flags.map((f) => ({ title: humanize(f) })) }] : [],
    links: [
      present(r.invoice_id) ? { label: 'Open invoice', href: `/staff/invoices/${r.invoice_id}` } : null,
      present(r.customer_id) ? { label: 'Open customer', href: `/staff/customers/${r.customer_id}` } : null,
    ].filter(Boolean),
  };
}

// --- adapters --------------------------------------------------------------------------

const enc = encodeURIComponent;

/** The kinds a row may peek at, the least role for each (the route's own guard) and how each loads. */
const ADAPTERS = {
  customer: {
    label: 'Customer',
    role: 'readonly',
    load: async (id, ctx) => customerCard(await staffApi.get(`staff/customers/${enc(id)}`), ctx),
    href: (id) => `/staff/customers/${enc(id)}`,
  },
  order: {
    label: 'Order',
    role: 'readonly',
    load: async (id, ctx) => orderCard(await staffApi.get(`staff/orders/${enc(id)}`), ctx),
    href: (id) => `/staff/orders/${enc(id)}`,
  },
  invoice: {
    label: 'Invoice',
    role: 'support',
    load: async (id) => invoiceCard(await staffApi.get(`staff/invoices/${enc(id)}`)),
    href: (id) => `/staff/invoices/${enc(id)}`,
  },
  server: {
    label: 'Server',
    role: 'tier2',
    load: async (id, ctx) => serverCard(await staffApi.get(`staff/servers/${enc(id)}`), ctx),
    href: (id) => `/staff/servers/${enc(id)}`,
  },
  ticket: {
    label: 'Ticket',
    role: 'tier1',
    load: async (id, ctx) => ticketCard(await staffApi.get(`chat/staff/conversations/${enc(id)}`), ctx),
    href: (id) => `/staff/inbox/${enc(id)}`,
  },
  coupon: {
    label: 'Coupon',
    role: 'support',
    // There is no route for one coupon: the list row (or the list, when the table passed none) is the card.
    load: async (id, ctx) => {
      let row = ctx?.row;
      if (!row) {
        const list = await staffApi.get('staff/coupons');
        row = records(list?.coupons).find((c) => String(c.id) === String(id));
        if (!row) throw new Error('That coupon is gone');
      }
      let redemptions = [];
      try {
        redemptions = records((await staffApi.get(`staff/coupons/${enc(id)}/redemptions`))?.redemptions);
      } catch { /* the card is useful without them */ }
      return couponCard(row, redemptions);
    },
    href: () => '/staff/coupons',
  },
  refund: {
    label: 'Refund request',
    role: 'support',
    load: async (id) => refundCard(await staffApi.get(`staff/refund-requests/${enc(id)}`)),
    href: (id) => `/staff/refunds?q=${enc(id)}`,
  },
};

export const QUICK_KINDS = Object.keys(ADAPTERS);

/** The adapter for a kind, or null. */
export function quickAdapter(kind) {
  return Object.prototype.hasOwnProperty.call(ADAPTERS, kind) ? ADAPTERS[kind] : null;
}

/** Add or replace an adapter: the way a page with its own record kind joins, and how a test stubs one. */
export function registerQuickAdapter(kind, adapter) {
  ADAPTERS[kind] = adapter;
}

/** Whether `me` may peek at a kind: it has an adapter and the member's role reaches the route behind it. */
export function canQuickView(me, kind) {
  const adapter = quickAdapter(kind);
  return Boolean(adapter && me && can(me, adapter.role));
}

/** The card for a record. Rejects with the API's error, so the drawer can offer Retry. */
export function loadQuickCard(kind, id, ctx = {}) {
  const adapter = quickAdapter(kind);
  if (!adapter) return Promise.reject(new Error(`There is no quick view for ${kind}`));
  return Promise.resolve().then(() => adapter.load(id, ctx));
}

/** Where the full page for a record is: the caller's own `href` first, else the adapter's. */
export function quickHref(kind, id, card, href) {
  if (href) return href;
  const adapter = quickAdapter(kind);
  return adapter ? adapter.href(id, card) : '';
}

// --- the page's opener ------------------------------------------------------------------------

let opener = null;

/** `useQuickView` registers its `open` here while the page is mounted. Only one page is. */
export function setQuickOpener(fn) {
  opener = typeof fn === 'function' ? fn : null;
}

export function currentQuickOpener() {
  return opener;
}
