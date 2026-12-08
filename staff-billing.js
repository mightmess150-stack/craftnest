/**
 * What the billing, insight and activity pages decide without drawing
 * anything: where a figure links to, what a refund or a coupon form may say,
 * the sentence a coupon reads as, the period the insights routes are asked
 * for, the table a report exports and the "what changed" of an activity
 * entry. Pure functions, no DOM and no network, so node can test them
 * (`tests/js/staff-billing.test.mjs`) and the Minehost console can take the
 * same file.
 */
import { dayText, resolvePeriod, periodQuery, parseDay, isoDay } from './staff-period.js';
import { duration, humanize, money, num } from './staff-format.js';

/** The sentence a role below billing reads on the analytics pages instead of the API's 403. */
export const INSIGHTS_ROLES_NOTE = 'Analytics and reports open for billing, admin and owner. Ask one of them for the figure you need.';

// --- links ---------------------------------------------------------------------------------

/** `/staff/orders` plus a query: every key with a value, none with an empty one. */
export function listHref(path, query = {}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(query && typeof query === 'object' ? query : {})) {
    if (value != null && value !== '') qs.set(key, String(value));
  }
  const text = qs.toString();
  return text ? `${path}?${text}` : path;
}

/**
 * The link a report's `filter` (`{ path, query }`) stands for. Only a console
 * page is ever linked, so a malformed answer cannot send a member elsewhere.
 */
export function reportHref(filter) {
  const path = typeof filter?.path === 'string' ? filter.path : '';
  if (!/^\/staff\/[a-z0-9/_-]*$/i.test(path)) return '';
  return listHref(path, filter.query);
}

// --- the orders board ------------------------------------------------------------------------

/**
 * The orders list's `status_filter` word for each board column, so a column
 * title lists exactly what the column counts. The Provisioning column is
 * `building` because `provisioning` already means an order whose status is
 * provisioning, which the Provisioning tile and older links read.
 */
export const BOARD_STATUS = {
  pending_payment: 'pending_payment',
  provisioning: 'building',
  install_failed: 'install_failed',
  active_recent: 'active_recent',
  suspended: 'suspended',
  canceled_recent: 'canceled_recent',
};

/** A provisioning order older than this is late: the `orders_stuck` alert's own default, 30 minutes. */
export const LATE_PROVISION_SECONDS = 30 * 60;

export function boardListHref(key) {
  return BOARD_STATUS[key] ? listHref('/staff/orders', { status: BOARD_STATUS[key] }) : '/staff/orders';
}

/** Whether a card in the Provisioning column has waited past the threshold. */
export function boardLate(columnKey, item) {
  return columnKey === 'provisioning' && Number(item?.waiting_seconds) > LATE_PROVISION_SECONDS;
}

/** How many cards a column hides: its whole count less what it shows. */
export function boardMore(column) {
  const shown = Array.isArray(column?.items) ? column.items.length : 0;
  return Math.max(0, (Number(column?.count) || 0) - shown);
}

// --- refunds ------------------------------------------------------------------------------------

/** The reasons staff pick from; each fills the required reason with a sentence (the API wants 5 to 500 characters). */
export const REFUND_PRESETS = [
  { key: 'duplicate', label: 'Duplicate charge', text: 'Duplicate charge, refunding the second payment' },
  { key: 'goodwill', label: 'Goodwill', text: 'Goodwill refund' },
  { key: 'not_delivered', label: 'Service not delivered', text: 'The service was not delivered as paid for' },
  { key: 'customer_request', label: 'Customer request', text: 'Refunded at the customer\'s request' },
  { key: 'other', label: 'Other', text: '' },
];

export const REFUND_REASON_MIN = 5;
export const REFUND_REASON_MAX = 500;

/** What can still go back on an invoice: what it has been paid, which a partial refund lowers. Zero once refunded. */
export function refundBalance(invoice) {
  if (!invoice || String(invoice.status).toLowerCase() === 'refunded') return 0;
  const paid = Number(invoice.amount_paid);
  return Number.isFinite(paid) && paid > 0 ? Math.round(paid * 100) / 100 : 0;
}

/** "12.50 USD": the live line of the refund dialog. */
export function refundLine(amount, currency) {
  const n = Number(amount);
  return `${Number.isFinite(n) ? n.toFixed(2) : '0.00'} ${String(currency || 'USD').toUpperCase()}`;
}

/** The preset whose text the reason holds, or null. */
export function presetOf(reason) {
  const text = String(reason || '').trim();
  return REFUND_PRESETS.find((p) => p.text && p.text === text) || null;
}

/**
 * The refund dialog's checks. `mode` is `all` or `amount`; the amount is held
 * to the balance and to two places, the reason to what the API takes. Returns
 * `{ amount, errors }`: `amount` is a number only when it can be sent.
 */
export function checkRefund({ mode, amountText, balance, reason, currency }) {
  const errors = {};
  let amount = null;
  const left = Number(balance) || 0;
  if (mode === 'all') amount = left;
  else {
    const raw = String(amountText ?? '').trim();
    const value = Number(raw);
    if (!raw || !Number.isFinite(value) || value <= 0) errors.amount = 'Enter the amount to refund';
    else if (!/^\d+(\.\d{1,2})?$/.test(raw)) errors.amount = 'Use at most two decimal places';
    else if (value > left + 0.005) errors.amount = `More than the ${refundLine(left, currency)} left to refund`;
    else amount = Math.round(value * 100) / 100;
  }
  if (!(left > 0)) errors.amount = 'Nothing is left to refund on this invoice';
  const text = String(reason ?? '').trim();
  if (text.length < REFUND_REASON_MIN) errors.reason = `Write at least ${REFUND_REASON_MIN} characters; it is kept on the refund`;
  else if (text.length > REFUND_REASON_MAX) errors.reason = `Keep it to ${REFUND_REASON_MAX} characters`;
  return { amount: errors.amount ? null : amount, errors };
}

/** Whether a payment on the invoice went through a gateway that can send the money back. */
export function gatewayPayment(transactions) {
  const NOT_BACK = new Set(['credit', 'wallet', 'manual', 'bank_transfer']);
  return (Array.isArray(transactions) ? transactions : []).find((t) => t
    && t.transaction_type === 'payment' && t.gateway_reference && !NOT_BACK.has(String(t.gateway || '').toLowerCase())) || null;
}

/** Customer money the refund drawer shows beside a request: the hub's figures and the earlier requests, as a quick-view card. */
export function refundContextCard({ hub, earlier = [], related = null, currency = 'USD', requestId } = {}) {
  const c = hub?.customer || {};
  const code = c.credit_currency || c.currency || currency || 'USD';
  const disputes = Number(c.open_disputes) || 0;
  const others = (Array.isArray(earlier) ? earlier : []).filter((r) => r && String(r.id) !== String(requestId));
  const matches = Array.isArray(related?.matches) ? related.matches : [];
  return {
    stats: [
      { label: 'Lifetime paid', value: c.lifetime_paid != null ? money(c.lifetime_paid, code) : '—' },
      { label: 'Refunded', value: c.lifetime_refunded != null ? money(c.lifetime_refunded, code) : '—', tone: Number(c.lifetime_refunded) > 0 ? 'warn' : undefined },
      { label: 'Open disputes', value: num(disputes), tone: disputes > 0 ? 'danger' : undefined },
      { label: 'Earlier requests', value: num(others.length), tone: others.length > 1 ? 'warn' : undefined },
    ],
    lists: [
      {
        title: 'Earlier refund requests',
        empty: 'No earlier requests',
        items: others.slice(0, 4).map((r) => ({
          title: `${money(r.amount, r.currency)} on ${r.invoice_number || `invoice #${r.invoice_id}`}`,
          sub: humanize(r.status),
          meta: r.created_at ? dayText(String(r.created_at).slice(0, 10)) : '',
        })),
      },
      ...(matches.length ? [{
        title: 'Accounts that look related',
        items: matches.slice(0, 3).map((m) => ({
          title: m.name || m.email,
          sub: (m.signals || []).map((s) => humanize(s.kind)).join(', '),
          meta: humanize(m.status),
          href: m.id != null ? `/staff/customers/${m.id}` : undefined,
        })),
      }] : []),
    ],
  };
}

// --- coupons ------------------------------------------------------------------------------------

export const COUPON_CODE_PATTERN = /^[A-Za-z0-9_-]+$/;

/** The id of each editor field, in the order a member decides them: the first bad one takes focus. */
export const COUPON_FIELD_IDS = { code: 'cp-code', value: 'cp-value', currency: 'cp-currency', max: 'cp-max', start: 'cp-start', end: 'cp-end', per: 'cp-per' };

/** The longest campaign name a coupon takes. */
export const COUPON_CAMPAIGN_MAX = 80;

const dayInput = (value) => (value ? String(value).slice(0, 10) : '');

export function newCouponForm(currency = 'USD') {
  return { code: '', description: '', campaign: '', kind: 'percent', value: '', currency, applies_to: [], first_invoice_only: true, max_redemptions: '', per_customer_limit: '1', starts_at: '', ends_at: '' };
}

/** The editor's form for a coupon the list answered. */
export function couponForm(coupon) {
  return {
    code: coupon.code,
    description: coupon.description || '',
    campaign: coupon.campaign || '',
    kind: coupon.kind,
    value: Number.isFinite(Number(coupon.value)) ? String(Number(coupon.value)) : '',
    currency: coupon.currency || 'USD',
    applies_to: Array.isArray(coupon.applies_to) ? [...coupon.applies_to] : [],
    first_invoice_only: coupon.first_invoice_only !== false,
    max_redemptions: coupon.max_redemptions ? String(coupon.max_redemptions) : '',
    per_customer_limit: String(coupon.per_customer_limit ?? 1),
    starts_at: dayInput(coupon.starts_at),
    ends_at: dayInput(coupon.ends_at),
  };
}

/** What a coupon takes off, as text: "20%" or "$5.00". */
export function discountText(c) {
  if (c?.kind === 'percent') return Number.isFinite(Number(c.value)) ? `${Number(c.value)}%` : '—';
  return money(c?.value, c?.currency || 'USD');
}

const whole = (text) => /^\d+$/.test(String(text ?? '').trim());

/**
 * What the API would refuse, said before it is asked. The keys are in the
 * order of `COUPON_FIELD_IDS`, so the first one is the field to focus.
 * `editing` locks the code, kind and currency, which are never checked then.
 */
export function couponErrors(form, { editing = false } = {}) {
  const errors = {};
  const code = String(form.code ?? '').trim();
  if (!editing) {
    if (code.length < 2) errors.code = 'Use at least 2 characters';
    else if (code.length > 40) errors.code = 'Use at most 40 characters';
    else if (!COUPON_CODE_PATTERN.test(code)) errors.code = 'Use letters, digits, dashes or underscores';
  }
  const value = Number(form.value);
  if (String(form.value ?? '').trim() === '' || !Number.isFinite(value) || value <= 0) {
    errors.value = form.kind === 'percent' ? 'Enter a percentage above 0' : 'Enter an amount above 0';
  } else if (form.kind === 'percent' && value > 100) errors.value = 'A percentage cannot exceed 100';
  if (!editing && form.kind === 'fixed' && !/^[A-Za-z]{3}$/.test(String(form.currency ?? '').trim())) errors.currency = 'Use a three letter currency code';
  const max = String(form.max_redemptions ?? '').trim();
  if (max && (!whole(max) || Number(max) < 1 || Number(max) > 2147483647)) errors.max = 'Use a whole number from 1, or leave it blank';
  if (form.starts_at && form.ends_at && form.ends_at < form.starts_at) errors.end = 'Ends before it starts';
  const per = String(form.per_customer_limit ?? '').trim();
  if (per && (!whole(per) || Number(per) > 100)) errors.per = 'Use a whole number from 0 to 100';
  return errors;
}

/** "Minecraft CX8 and CX12": later names drop the words the first one starts with. */
export function joinNames(names) {
  const list = (Array.isArray(names) ? names : []).map((n) => String(n ?? '').trim()).filter(Boolean);
  if (list.length < 2) return list[0] || '';
  const words = list.map((n) => n.split(/\s+/));
  let shared = 0;
  while (words.every((w) => w.length > shared + 1 && w[shared] === words[0][shared])) shared += 1;
  const shown = list.map((n, i) => (i === 0 || !shared ? n : words[i].slice(shared).join(' ')));
  const head = shown.slice(0, 4);
  const more = shown.length - head.length;
  const last = more > 0 ? `${more} more` : head.pop();
  return `${head.join(', ')} and ${last}`;
}

/** The coupon as one sentence, read off the form as it stands: "20% off the first invoice, for Minecraft CX8 and CX12, 200 uses, until 30 Sep 2026". */
export function couponSummary(form, products = []) {
  const value = Number(form.value);
  const known = String(form.value ?? '').trim() !== '' && Number.isFinite(value) && value > 0;
  const off = form.kind === 'percent'
    ? (known ? `${num(Math.min(value, 100))}% off` : 'A percentage off')
    : (known ? `${money(value, String(form.currency || 'USD').toUpperCase())} off` : 'An amount off');
  // The checkout takes a code off the first invoice of a new order; `first_invoice_only` is stored and never read, so the sentence does not vary with it.
  const parts = [`${off} the first invoice`];
  const picked = (Array.isArray(form.applies_to) ? form.applies_to : []).map((id) => (products || []).find((p) => p.id === id)?.name).filter(Boolean);
  parts.push(picked.length ? `for ${joinNames(picked)}` : 'for every product');
  const max = Number(form.max_redemptions);
  if (whole(form.max_redemptions) && max >= 1) parts.push(`${num(max)} ${max === 1 ? 'use' : 'uses'}`);
  const per = String(form.per_customer_limit ?? '').trim();
  if (whole(per) && Number(per) !== 1) parts.push(Number(per) === 0 ? 'any number of uses per customer' : `${num(Number(per))} uses per customer`);
  if (form.starts_at && parseDay(form.starts_at)) parts.push(`from ${dayText(form.starts_at)}`);
  if (form.ends_at && parseDay(form.ends_at)) parts.push(`until ${dayText(form.ends_at)}`);
  return parts.join(', ');
}

/** The body of a new coupon, as `POST staff/coupons` takes it. */
export function couponPayload(form) {
  return {
    code: String(form.code).trim().toUpperCase(),
    description: String(form.description).trim() || null,
    campaign: String(form.campaign ?? '').trim() || null,
    kind: form.kind,
    value: String(Number(form.value)),
    currency: form.kind === 'fixed' ? String(form.currency).trim().toUpperCase() : null,
    applies_to: form.applies_to.length ? form.applies_to : null,
    first_invoice_only: form.first_invoice_only !== false,
    max_redemptions: String(form.max_redemptions).trim() ? Number(form.max_redemptions) : null,
    per_customer_limit: Number(form.per_customer_limit) || 0,
    starts_at: form.starts_at ? `${form.starts_at}T00:00:00Z` : null,
    ends_at: form.ends_at ? `${form.ends_at}T23:59:59Z` : null,
    status: 'active',
  };
}

/** What changed on a coupon, as `PATCH staff/coupons/{id}` takes it; `{}` when nothing did. */
export function couponPatch(form, coupon) {
  const body = {};
  const value = Number(form.value);
  if ((String(form.description).trim() || null) !== (coupon.description || null)) body.description = String(form.description).trim() || '';
  if ((String(form.campaign ?? '').trim() || null) !== (coupon.campaign || null)) body.campaign = String(form.campaign ?? '').trim();
  if (value !== Number(coupon.value)) body.value = String(value);
  const was = Array.isArray(coupon.applies_to) ? coupon.applies_to : [];
  if (form.applies_to.length) {
    if (!was.length || [...form.applies_to].sort().join(',') !== [...was].sort().join(',')) body.applies_to = form.applies_to;
  } else if (was.length) body.clear_applies_to = true;
  const max = String(form.max_redemptions).trim();
  if (max) {
    if (Number(max) !== coupon.max_redemptions) body.max_redemptions = Number(max);
  } else if (coupon.max_redemptions) body.clear_max_redemptions = true;
  if ((Number(form.per_customer_limit) || 0) !== (coupon.per_customer_limit ?? 1)) body.per_customer_limit = Number(form.per_customer_limit) || 0;
  if (form.starts_at && form.starts_at !== dayInput(coupon.starts_at)) body.starts_at = `${form.starts_at}T00:00:00Z`;
  if (form.ends_at !== dayInput(coupon.ends_at)) {
    if (form.ends_at) body.ends_at = `${form.ends_at}T23:59:59Z`;
    else body.clear_ends_at = true;
  }
  return body;
}

/** Whether the form differs from the one the editor opened with. */
export function couponDirty(form, initial) {
  return JSON.stringify({ ...form, applies_to: [...form.applies_to].sort() }) !== JSON.stringify({ ...initial, applies_to: [...initial.applies_to].sort() });
}

/**
 * The 90-day figures of a list of coupons, one amount per currency (never
 * summed across them): `{ revenue: { USD: 12.5 }, cost: {...}, orders, newcomers }`.
 */
export function couponTotals(coupons) {
  const out = { revenue: {}, cost: {}, orders: 0, newcomers: 0 };
  for (const c of Array.isArray(coupons) ? coupons : []) {
    const p = c?.performance;
    if (!p) continue;
    out.orders += Number(p.orders) || 0;
    out.newcomers += Number(p.new_customers) || 0;
    const per = p.by_currency && typeof p.by_currency === 'object'
      ? Object.entries(p.by_currency)
      : [[String(p.currency || c.currency || 'USD').toUpperCase(), p]];
    for (const [code, cell] of per) {
      out.revenue[code] = (out.revenue[code] || 0) + (Number(cell?.net_revenue) || 0);
      out.cost[code] = (out.cost[code] || 0) + (Number(cell?.discount_cost) || 0);
    }
  }
  return out;
}

/** `{ USD: 12, EUR: 3 }` as "$12.00 + €3.00"; `—` for nothing. */
export function perCurrency(amounts) {
  const parts = Object.entries(amounts || {}).filter(([, v]) => Number(v) !== 0 || Object.keys(amounts).length === 1);
  return parts.length ? parts.map(([code, v]) => money(v, code)).join(' + ') : '—';
}

// --- the period an insights route is asked for -----------------------------------------------------

/** The longest period the insights routes answer. */
export const INSIGHT_MAX_DAYS = 366;

/**
 * A period value as the insights routes take it. All time has no days to
 * send and the routes stop at 366, so it asks for the last 366 and says so
 * (`capped`). Returns `{ query, capped, period }`; `query` is an object of
 * `from`, `to`, `compare` and, for custom dates, `compare_from` and `compare_to`.
 */
export function insightPeriod(value, now = new Date()) {
  const period = resolvePeriod(value, now);
  if (!period.all) return { query: periodQuery(value, now), capped: false, period };
  const to = parseDay(period.to);
  const from = isoDay(new Date(to.getTime() - (INSIGHT_MAX_DAYS - 1) * 86400000));
  return { query: { from, to: period.to, compare: 'none' }, capped: true, period: { ...period, from, days: INSIGHT_MAX_DAYS } };
}

/** `from=…&to=…` for a query object, in its own order. */
export function queryString(query) {
  return Object.entries(query || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

/** The period keys of a `useUrlFilters` value, as a query for a link to another page that takes them. */
export function periodLinkQuery(filters) {
  const out = {};
  for (const key of ['range', 'from', 'to', 'compare', 'cfrom', 'cto']) if (filters?.[key]) out[key] = filters[key];
  return out;
}

// --- the insight figures ------------------------------------------------------------------------------

const asNumber = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * The six figures at the top of Analytics, each `{ key, label, value, previous, invert, kind, spark }`.
 * They come from `totals` and `previous_totals`; an older answer without
 * them falls back to the series totals it always had.
 */
export function insightFigures(data) {
  const t = data?.totals || null;
  const before = data?.previous_totals || null;
  const rev = data?.revenue || {};
  const payments = asNumber(t?.payments ?? rev.total_payments);
  const refunds = asNumber(t?.refunds ?? (rev.total_refunds != null ? Math.abs(Number(rev.total_refunds)) : null));
  const net = asNumber(t?.net ?? rev.net);
  const daily = (key) => (Array.isArray(rev[key]) ? rev[key].map((v) => Number(v) || 0) : []);
  const payDaily = daily('payments');
  const refundDaily = daily('refunds').map((v) => Math.abs(v));
  return [
    { key: 'net', label: 'Net revenue', kind: 'money', value: net, previous: asNumber(before?.net), spark: payDaily.map((v, i) => v - (refundDaily[i] || 0)) },
    { key: 'payments', label: 'Payments', kind: 'money', value: payments, previous: asNumber(before?.payments), spark: payDaily },
    { key: 'refunds', label: 'Refunds', kind: 'money', invert: true, value: refunds, previous: asNumber(before?.refunds), spark: refundDaily },
    { key: 'new_customers', label: 'New customers', kind: 'count', value: asNumber(t?.new_customers ?? data?.customers?.total_new), previous: asNumber(before?.new_customers), spark: data?.customers?.new || [] },
    { key: 'orders_placed', label: 'Orders placed', kind: 'count', value: asNumber(t?.orders_placed ?? data?.orders?.total), previous: asNumber(before?.orders_placed), spark: data?.orders?.placed || [] },
    {
      key: 'median_first_reply',
      label: 'Median first reply',
      kind: 'duration',
      invert: true,
      value: asNumber(t?.median_first_reply_seconds ?? data?.support?.first_response_median_seconds),
      previous: asNumber(before?.median_first_reply_seconds),
      spark: [],
    },
  ];
}

/** Where each figure leads, for the period given as `created_after` and `created_before` days. */
export function figureHref(key, period) {
  const dates = { created_after: period?.from || '', created_before: period?.to || '' };
  switch (key) {
    case 'net': return listHref('/staff/payments', dates);
    case 'payments': return listHref('/staff/payments', { type: 'payment', ...dates });
    case 'refunds': return listHref('/staff/payments', { type: 'refund', ...dates });
    case 'new_customers': return listHref('/staff/customers', dates);
    case 'orders_placed': return listHref('/staff/orders', dates);
    case 'median_first_reply': return listHref('/staff/inbox', dates);
    default: return '';
  }
}

// --- the report builder ---------------------------------------------------------------------------------

export const CHART_KINDS = [
  { key: 'line', label: 'Line', time: true, category: false },
  { key: 'bar', label: 'Bars', time: true, category: true },
  { key: 'list', label: 'Ranked bars', time: false, category: true },
  { key: 'table', label: 'Table only', time: true, category: true },
];

/** The charts that suit a split by time (`time`) or by a category. */
export function chartsFor(isTime) {
  return CHART_KINDS.filter((c) => (isTime ? c.time : c.category));
}

/** The dimension a metric takes: the one asked for when valid, else the first it does take. */
export function validDimension(registry, metric, dimension) {
  const found = (registry?.metrics || []).find((m) => m.key === metric);
  const keys = found?.dimensions || [];
  return keys.includes(dimension) ? dimension : (keys[0] || dimension);
}

/** The chart a split can draw: the one asked for when it suits, else the first that does. */
export function validChart(isTime, chart) {
  const list = chartsFor(isTime);
  return list.some((c) => c.key === chart) ? chart : list[0].key;
}

/**
 * The change from `previous` to `value`: `{ delta, pct, tone }`. A rise is
 * good unless `invert` says it is the bad one. No previous, or a previous of
 * 0, has no percent.
 */
export function changeOf(value, previous, { invert = false } = {}) {
  const a = asNumber(value);
  const b = asNumber(previous);
  if (a == null || b == null) return { delta: null, pct: null, tone: 'none' };
  const delta = a - b;
  const pct = b === 0 ? null : (delta / Math.abs(b)) * 100;
  const tone = delta === 0 ? 'flat' : (delta > 0) !== Boolean(invert) ? 'good' : 'bad';
  return { delta, pct, tone };
}

/** "+12%" or "−3.4%"; `—` when there is nothing to compare, "new" against 0. */
export function changeText(value, previous) {
  const a = asNumber(value);
  const b = asNumber(previous);
  if (a == null || b == null) return '—';
  if (b === 0) return a === 0 ? '0%' : 'new';
  const pct = ((a - b) / Math.abs(b)) * 100;
  if (Math.abs(pct) < 0.05) return '0%';
  const body = Math.abs(pct) >= 10 ? String(Math.round(Math.abs(pct))) : Math.abs(pct).toFixed(1).replace(/\.0$/, '');
  return `${pct > 0 ? '+' : '−'}${body}%`;
}

/** A report figure in the metric's own format. */
export function reportValue(value, format, currency) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '—';
  if (format === 'money') return money(value, currency || 'USD');
  if (format === 'duration') return duration(value) || '—';
  // Integer basis points: 342 is 3.42%.
  if (format === 'percent') return `${num(Number(value) / 100, { decimals: 2 })}%`;
  return num(value);
}

/** A CSV cell. Text a person chose (a plan, a coupon code) is kept from opening as a formula in a spreadsheet; the figures are ours and stay numbers. */
const csvCell = (value, { text = false } = {}) => {
  let out = value == null ? '' : String(value);
  if (text && /^[=+\-@\t\r]/.test(out)) out = `'${out}`;
  return /[",\n\r]/.test(out) ? `"${out.replace(/"/g, '""')}"` : out;
};

/** The report as CSV text: a row per line of the table, with its total, and a column for the comparison when there is one. */
export function reportCsv(answer) {
  const rows = Array.isArray(answer?.rows) ? answer.rows : [];
  const compared = answer?.previous_total != null || rows.some((r) => r?.previous != null);
  const format = answer?.metric?.format;
  const code = answer?.currency || 'USD';
  // A percent arrives as integer basis points and is written as the percent a person reads: 342 is 3.42.
  const plain = (v) => (v == null || v === '' ? '' : format === 'percent' && Number.isFinite(Number(v)) ? (Number(v) / 100).toFixed(2) : String(v));
  const head = [answer?.dimension?.label || 'Group', format === 'percent' ? `${answer?.metric?.label || 'Value'} (%)` : answer?.metric?.label || 'Value', ...(compared ? ['Previous', 'Change'] : []), ...(format === 'money' ? ['Currency'] : [])];
  const line = (label, value, previous) => [
    csvCell(label, { text: true }), csvCell(plain(value)),
    ...(compared ? [csvCell(plain(previous)), csvCell(changeText(value, previous))] : []),
    ...(format === 'money' ? [csvCell(code)] : []),
  ];
  const body = rows.map((r) => line(r.label, r.value, r.previous));
  body.push(line('Total', answer?.total, answer?.previous_total));
  return `${[head.map((h) => csvCell(h, { text: true })), ...body].map((cells) => cells.join(',')).join('\n')}\n`;
}

/** The query a saved report keeps: the builder's words, the period's, and `days` so a mailed copy rolls forward by the same length. */
export function reportQuery(filters) {
  const query = {};
  for (const key of ['metric', 'dimension', 'chart', 'limit', 'range', 'from', 'to', 'compare', 'cfrom', 'cto']) {
    const v = filters?.[key];
    if (v == null || v === '') continue;
    query[key] = key === 'limit' ? Number(v) || 10 : String(v);
  }
  const period = resolvePeriod(filters || {});
  if (period.days) query.days = period.days;
  return query;
}

/** The filters a saved report puts back (its `days` is only for the mailed copy). */
export function reportFilters(query) {
  const out = {};
  for (const [key, value] of Object.entries(query && typeof query === 'object' ? query : {})) if (key !== 'days') out[key] = value;
  return out;
}

export const SCHEDULES = [
  { value: '', label: 'Off' },
  { value: 'daily', label: 'Daily at 07:00' },
  { value: 'weekly', label: 'Weekly on Monday at 07:00' },
];

/** "Weekly, Monday 07:00": a saved report's schedule in a phrase; empty when it is not mailed. */
export function scheduleWords(schedule) {
  return schedule === 'daily' ? 'Daily, 07:00' : schedule === 'weekly' ? 'Weekly, Monday 07:00' : '';
}

export const RECIPIENTS_MAX = 20;
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** The addresses in a box that takes commas, semicolons, spaces or lines: `{ list, bad }`, lower case, no repeats. */
export function parseRecipients(text) {
  const list = [];
  const bad = [];
  for (const raw of String(text ?? '').split(/[\s,;]+/)) {
    const item = raw.trim();
    if (!item) continue;
    if (!EMAIL.test(item)) bad.push(item);
    else if (!list.includes(item.toLowerCase())) list.push(item.toLowerCase());
  }
  return { list, bad };
}

/** What is wrong with a saved report's form, by field. */
export function checkSavedReport({ name, schedule, recipients }) {
  const errors = {};
  if (!String(name ?? '').trim()) errors.name = 'Give the report a name';
  if (schedule) {
    const { list, bad } = parseRecipients(recipients);
    if (bad.length) errors.recipients = `${bad[0].slice(0, 60)} is not a valid email address`;
    else if (!list.length) errors.recipients = 'Add the address that gets the report';
    else if (list.length > RECIPIENTS_MAX) errors.recipients = `Add at most ${RECIPIENTS_MAX} addresses`;
  }
  return errors;
}

// --- activity ---------------------------------------------------------------------------------------------

/** One value of an entry's details, short enough for a line. */
export function detailText(value) {
  if (value == null || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  // A decimal the database padded to four places ("20.0000") reads as the number it is.
  const padded = typeof value === 'string' && /^-?\d+\.\d{3,}$/.test(value) && Number.isFinite(Number(value));
  const text = typeof value === 'object' ? JSON.stringify(value) : padded ? String(Number(value)) : String(value);
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/**
 * What an entry changed: every detail shaped `{ from, to }` as `{ field,
 * from, to }`. An entry that is itself `{ from, to }` reads as one change
 * with no field name.
 */
export function changesOf(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return [];
  if (isChange(details)) return [{ field: '', from: details.from, to: details.to }];
  return Object.entries(details).filter(([, v]) => isChange(v)).map(([field, v]) => ({ field, from: v.from, to: v.to }));
}

/** A detail shaped `{ from, to }`; a side that is missing reads as `—`. */
export function isChange(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && ('from' in value || 'to' in value);
}

/** "Status: pending to completed · Value: 20 to 25"; empty when nothing changed. */
export function changeSummary(details) {
  return changesOf(details)
    .map((c) => `${c.field ? `${humanize(c.field)}: ` : ''}${detailText(c.from)} to ${detailText(c.to)}`)
    .join(' · ');
}

/** The `since` and `until` days (`YYYY-MM-DD`) an activity period asks for; All time asks for neither. */
export function activitySpan(value, now = new Date()) {
  const period = resolvePeriod(value, now);
  return period.all ? { since: '', until: '' } : { since: period.from, until: period.to };
}
