/**
 * The desk's arithmetic: the greeting, the tiles that say what needs a
 * person, the figures with their comparison and the one feed of what happened.
 *
 * Pure functions over what the API answers, so they run in node
 * (`tests/js/staff-desk.test.mjs`) and the page stays a layout. The page
 * decides who may see what and passes it as `caps`; nothing here reads the
 * signed-in member.
 *
 * A source that has not answered yet is `undefined` and its tile shows the
 * shape of a figure; one that failed, or that the role may not read, is
 * `null` and its tile shows `—`.
 */
import { customerName, duration, humanize, money, num, toDate } from './staff-format.js';

// --- the greeting ----------------------------------------------------------------

/** morning from 5 to 12, afternoon to 18, else evening. */
export function partOfDay(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  return 'evening';
}

/** The member's first name, or '' when the account has only an email. */
export function firstName(me) {
  const word = String(me?.first_name || me?.name || '').trim().split(/\s+/)[0] || '';
  return word.includes('@') ? '' : word;
}

/** "Good morning, Ada"; "Good morning" until the member is known. */
export function greeting(me, now = new Date()) {
  const hello = `Good ${partOfDay(now)}`;
  const name = firstName(me);
  return name ? `${hello}, ${name}` : hello;
}

// --- what needs a person ---------------------------------------------------------

/** A tile's `sub` is one phrase this long at most. */
export const SUB_MAX = 28;

/** The oldest ticket has waited this long before its tile turns red. */
const LATE_WAIT_SECONDS = 3600;

const count = (n) => Math.max(0, Number(n) || 0);
/** A whole number, or `null` for what is missing or not a number. */
const asCount = (value) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : count(value));

const TONE_RANK = { danger: 0, warn: 1 };

/**
 * The tiles of "Needs attention", worst first: the ones with something to do
 * before the quiet ones, a red one before an amber one, and the page's own
 * order inside each. A tile a role cannot open is not in the list.
 *
 *   summary    `staff/ops-summary`
 *   stats      `chat/staff/stats` (tickets waiting, the longest wait)
 *   invoices   `staff/invoices/stats` (overdue)
 *   patterns   the open abuse patterns' count, a number
 *   caps       { tier1, tier2, support }
 *
 * Each tile is `{ key, icon, label, value, sub, href, tone, loud }`.
 */
export function attentionTiles({ summary, stats, invoices, patterns, caps = {} } = {}) {
  const s = summary === undefined ? undefined : summary || {};
  // A source still loading is `undefined`; one that answered without the key, or failed, is `null`.
  const from = (source, key) => (source === undefined ? undefined : asCount(source?.[key]));
  const tiles = [];
  const add = (tile) => {
    const loud = Number(tile.value) > 0;
    // A read that failed has no count to be quiet about.
    tiles.push({ ...tile, loud, sub: tile.value === null ? 'Could not load' : tile.sub, tone: loud ? tile.tone : undefined });
  };

  if (caps.tier1) {
    const waiting = from(stats, 'total_waiting');
    const oldest = stats?.oldest_waiting_seconds;
    add({
      key: 'waiting', icon: 'inbox', label: 'Tickets waiting', value: waiting, href: '/staff/inbox',
      tone: Number(oldest) > LATE_WAIT_SECONDS ? 'danger' : 'warn',
      sub: waiting > 0 ? (oldest != null ? `Oldest ${duration(oldest)}` : 'Waiting for a reply') : 'Nobody is waiting',
    });
    const late = stats === undefined && s === undefined ? undefined : asCount(stats?.sla_breached ?? s?.sla_breached);
    add({
      key: 'late', icon: 'alert-triangle', label: 'Past SLA', value: late, href: '/staff/inbox?view=open&late=1', tone: 'danger',
      sub: late > 0 ? 'First reply overdue' : 'Every ticket on time',
    });
  }
  if (caps.support) {
    const refunds = from(s, 'pending_refunds');
    add({ key: 'refunds', icon: 'coins', label: 'Refunds waiting', value: refunds, href: '/staff/refunds', tone: 'warn', sub: refunds > 0 ? 'Approve or decline' : 'None to decide' });
    const overdue = from(invoices, 'overdue');
    const failing = count(s?.dunning_failing);
    add({
      key: 'overdue', icon: 'receipt', label: 'Overdue invoices', value: overdue, href: '/staff/invoices?status=overdue', tone: failing > 0 ? 'danger' : 'warn',
      sub: overdue > 0 ? (failing > 0 ? `${failing} failed every retry` : 'Unpaid past the due date') : 'Nothing past due',
    });
  }
  const stuck = from(s, 'pending_services');
  add({ key: 'stuck', icon: 'package', label: 'Stuck orders', value: stuck, href: '/staff/orders?status=stuck', tone: 'warn', sub: stuck > 0 ? 'Paid, not built yet' : 'Every order is built' });
  if (caps.tier2) {
    const servers = from(s, 'servers_attention');
    add({ key: 'servers', icon: 'server', label: 'Servers to check', value: servers, href: '/staff/servers?status=attention', tone: 'danger', sub: servers > 0 ? 'Failed or slow installs' : 'All servers look fine' });
  }
  if (caps.support) {
    const abuse = patterns === undefined ? undefined : asCount(patterns);
    add({ key: 'abuse', icon: 'shield-alert', label: 'Abuse patterns', value: abuse, href: '/staff/abuse', tone: 'warn', sub: abuse > 0 ? 'Waiting for a decision' : 'Nothing to review' });
  }
  const community = from(s, 'community_open');
  const chat = caps.tier1 ? count(s?.chat_reports_open) : 0;
  add({
    key: 'community', icon: 'flag', label: 'Community reports', value: community, href: '/staff/community', tone: 'warn',
    sub: chat > 0 ? `${chat} more in chat` : community > 0 ? 'Forum and guides' : 'No reports open',
  });

  // Stable: Array.prototype.sort keeps the page's order between equal ranks.
  const rank = (t) => (t.loud ? (TONE_RANK[t.tone] ?? 2) : 3);
  return tiles.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map(({ t }) => t);
}

/** Whether anything on the desk is past its target, for the one callout. Worst first. */
export function lateItems({ summary, stuck, caps = {}, stuckAfter = 3600 }) {
  const s = summary || {};
  const plural = (n, one, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`;
  const stuckLong = (Array.isArray(stuck) ? stuck : []).filter((o) => Number(o.waiting_seconds) > stuckAfter).length;
  return [
    s.sla_breached && caps.tier1 ? { text: `${plural(s.sla_breached, 'ticket')} past the first-reply target`, href: '/staff/inbox?view=open&late=1', label: 'Open late tickets', tone: 'danger' } : null,
    s.servers_attention && caps.tier2 ? { text: `${plural(s.servers_attention, 'server')} ${Number(s.servers_attention) === 1 ? 'needs' : 'need'} attention`, href: '/staff/servers?status=attention', label: 'See servers', tone: 'danger' } : null,
    stuckLong ? { text: `${plural(stuckLong, 'order')} stuck for over an hour`, href: '/staff/orders?status=stuck', label: 'See stuck orders', tone: 'warn' } : null,
    s.dunning_failing && caps.support ? { text: `${plural(s.dunning_failing, 'invoice')} where every payment retry failed`, href: '/staff/invoices?status=due', label: 'See invoices', tone: 'warn' } : null,
  ].filter(Boolean);
}

// --- the figures -----------------------------------------------------------------

/** The periods the desk offers, as the picker's presets (`lib/staff-period.js`) name them. */
export const FIGURE_RANGES = [
  { value: 'today', label: 'Today' },
  { value: 'last_7', label: '7 days' },
  { value: 'last_30', label: '30 days' },
];

/** What each period is set against, for the section's line and the subtitle. */
export const FIGURE_AGAINST = { today: 'yesterday', last_7: 'the 7 days before', last_30: 'the 30 days before' };

export function figureRange(value) {
  return FIGURE_RANGES.some((r) => r.value === value) ? value : 'today';
}

const numbers = (xs) => (Array.isArray(xs) ? xs.map((v) => Number(v) || 0) : null);
const magnitude = (xs) => (xs ? xs.map(Math.abs) : null);

/**
 * The daily figures for each tile's sparkline, from a `staff/insights`
 * answer: net revenue (payments less refunds), payments, refunds, new
 * customers, orders placed. First reply has no daily series.
 */
export function sparkSeries(insights) {
  const payments = numbers(insights?.revenue?.payments);
  const refunds = magnitude(numbers(insights?.revenue?.refunds));
  return {
    net: payments && refunds && payments.length === refunds.length ? payments.map((v, i) => v - refunds[i]) : payments,
    payments,
    refunds,
    new_customers: numbers(insights?.customers?.new),
    orders: numbers(insights?.orders?.placed),
  };
}

/**
 * The six figures, from `staff/insights` for the period (`main`, with its
 * `totals` and `previous_totals`) and a longer answer for the sparklines
 * (`series`, the same route over 7 days when the period is a day).
 * `{ key, icon, label, value, delta, spark, sub, href }` each.
 */
export function figureTiles({ main, series, range = 'today' } = {}) {
  const t = main?.totals;
  const p = main?.previous_totals || null;
  const href = `/staff/insights?range=${encodeURIComponent(range)}&compare=previous`;
  const sparks = sparkSeries(series || main);
  const currency = t?.currency || 'USD';
  const others = Object.keys(t?.by_currency || {}).filter((code) => code !== currency);
  const moneySub = others.length ? `Also in ${others.join(', ')}` : undefined;
  const tile = (key, icon, label, value, extra = {}) => ({
    key, icon, label, value, href, sub: undefined, delta: undefined, spark: undefined, ...extra,
  });
  const change = (field, invert = false) => (p && t && p[field] != null && t[field] != null ? { current: t[field], previous: p[field], invert } : undefined);
  const asMoney = (field) => (t?.[field] == null ? null : money(t[field], currency));
  const asCount = (field) => (t?.[field] == null ? null : num(t[field]));
  return [
    tile('net', 'banknote', 'Net revenue', asMoney('net'), { delta: change('net'), spark: sparks.net, sub: moneySub }),
    tile('payments', 'credit-card', 'Payments', asMoney('payments'), { delta: change('payments'), spark: sparks.payments, sub: moneySub }),
    tile('refunds', 'coins', 'Refunds', asMoney('refunds'), { delta: change('refunds', true), spark: sparks.refunds, sub: moneySub }),
    tile('customers', 'user-plus', 'New customers', asCount('new_customers'), { delta: change('new_customers'), spark: sparks.new_customers }),
    tile('orders', 'package', 'Orders placed', asCount('orders_placed'), { delta: change('orders_placed'), spark: sparks.orders }),
    tile('reply', 'timer', 'First reply', t?.median_first_reply_seconds == null ? null : duration(t.median_first_reply_seconds), { delta: change('median_first_reply_seconds', true), sub: 'Median time to answer' }),
  ];
}

// --- the feed --------------------------------------------------------------------

/** A log action's tail, as the verb that follows the actor's name. */
const VERB_BY_TAIL = {
  created: 'created', updated: 'updated', deleted: 'deleted', removed: 'removed', suspended: 'suspended', unsuspended: 'unsuspended',
  cancelled: 'canceled', canceled: 'canceled', terminated: 'ended', assigned: 'assigned', closed: 'closed', reopened: 'reopened',
  invited: 'invited', decided: 'decided', paused: 'paused', resumed: 'resumed', published: 'published', edited: 'edited',
  replied: 'replied on', escalated: 'escalated', reinstalled: 'reinstalled', restarted: 'restarted', approved: 'approved', declined: 'declined',
};
const VERB_BY_ACTION = {
  'customer.impersonated': 'opened a support session on',
  'customer.credit_added': 'added credit to',
  'customer.credit_deducted': 'took credit from',
  'server.power': 'sent a power command to',
  'invoice.marked_paid': 'marked paid',
  'invoice.created': 'created',
  'service.ordered': 'ordered',
};

/** "opened a support session on", "marked paid"; '' for an action with no verb of ours. */
export function verbFor(action, actorType = 'staff') {
  const key = String(action || '');
  if (VERB_BY_ACTION[key]) return VERB_BY_ACTION[key];
  const tail = key.split('.').pop();
  if (tail === 'paid') return actorType === 'staff' ? 'marked paid' : 'paid';
  return VERB_BY_TAIL[tail] || '';
}

/** What the feed's icon takes from an alert's severity. */
const SEVERITY_TONE = { critical: 'danger', warning: 'warn', info: 'muted' };

/** An alert's severity as a status the kit's pill knows (`critical` is red, `high` amber, `info` blue). */
export const SEVERITY_STATUS = { critical: 'critical', warning: 'high', info: 'info' };

/** The notice kinds in the console's words. */
const KIND_WORD = { info: 'Information', maintenance: 'Maintenance', incident: 'Incident' };

/**
 * The newest things across the brand as one list. Each source is an array, or
 * `null` when it was not read (the role cannot, or it failed): the others
 * still draw.
 *
 *   orders     `staff/orders`
 *   activity   `staff/activity` (the whole log for an admin, else the member's own)
 *   notices    `staff/notices`
 *   alerts     `staff/notifications` items
 *
 * `helpers` are the console's words for a log row: `recordLabel(row)`,
 * `activityHref(row)`, `actionWords(action)`, `detail(row)`.
 * `{ key, at, icon, tone, title, sub, href }` each, newest first.
 */
export function feedItems({ orders, activity, notices, alerts, limit = 12 } = {}, helpers = {}) {
  const items = [];
  const when = (value) => toDate(value)?.getTime() ?? 0;

  for (const o of Array.isArray(orders) ? orders : []) {
    const buyer = customerName(o.customer) !== '—' ? customerName(o.customer) : (o.customer_email || 'A customer');
    items.push({
      key: `order-${o.id}`, at: o.created_at, icon: 'package', tone: o.status === 'failed' ? 'danger' : 'accent',
      title: `${buyer} ordered ${o.hostname || `order #${o.id}`}`,
      sub: [o.product_name, `Order #${o.id}`, o.status && o.status !== 'active' ? humanize(o.status) : ''].filter(Boolean).join(' · '),
      href: `/staff/orders/${o.id}`,
    });
  }

  for (const r of Array.isArray(activity) ? activity : []) {
    // An order is already in the feed from the orders list.
    if (r.action === 'service.ordered') continue;
    const who = r.actor_name || humanize(r.actor_type) || 'Someone';
    const verb = verbFor(r.action, r.actor_type);
    const record = helpers.recordLabel ? helpers.recordLabel(r) : humanize(r.resource_type);
    const words = helpers.actionWords ? helpers.actionWords(r.action) : humanize(r.action);
    items.push({
      key: `log-${r.id}`, at: r.at, icon: 'history', tone: r.actor_type === 'system' ? 'muted' : 'warn',
      title: verb ? `${who} ${verb} ${record}` : `${who} · ${words}`,
      sub: verb ? (helpers.detail ? helpers.detail(r) : '') : record,
      href: helpers.activityHref ? helpers.activityHref(r) : null,
    });
  }

  for (const n of Array.isArray(notices) ? notices : []) {
    const state = n.status === 'live' ? 'is live' : n.status === 'resolved' ? 'was resolved' : 'is a draft';
    items.push({
      key: `notice-${n.id}`, at: n.updated_at || n.created_at, icon: 'megaphone', tone: n.kind === 'incident' ? 'danger' : n.kind === 'maintenance' ? 'warn' : 'accent',
      title: `${KIND_WORD[n.kind] || 'A'} notice ${state}`, sub: n.title || '', href: '/staff/notices',
    });
  }

  for (const a of Array.isArray(alerts) ? alerts : []) {
    items.push({
      key: `alert-${a.id}`, at: a.created_at, icon: 'bell', tone: SEVERITY_TONE[a.severity] || 'accent',
      title: a.title || 'An alert fired', sub: a.rule_name || '', href: a.href || '/staff/alerts',
    });
  }

  return items.sort((a, b) => when(b.at) - when(a.at)).slice(0, limit);
}
