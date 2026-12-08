/**
 * The vocabularies the inbox and the ticket page share, and the one way a
 * ticket row reads on the desk, in the inbox and on a customer's Support tab:
 * subject → `#number · department · customer` → status → priority → waiting.
 *
 * The inbox's filters also say which tickets the ticket page lists beside the
 * thread: a row links with them in a `from` query, and `listRequest` turns the
 * same filters into the same API call on both pages.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { EMPTY, RowSub, RowTitle, StatusPill, ago, dateOnly, departmentName, toDate, when } from '../components/staff-ui.js';
import { dayKey } from './staff-compose.js';

const html = htm.bind(h);

/**
 * The seven views of the inbox, each a status or an owner of tickets. `tier`
 * is the lowest support tier that has the view; Tier 1 reads the queue and its
 * own tickets, so the escalations above it have no view there.
 */
export const VIEWS = [
  { value: 'queue', label: 'Queue', hint: 'Unclaimed and waiting for a reply' },
  { value: 'mine', label: 'Mine', hint: 'Open on my name' },
  { value: 'open', label: 'All open', hint: 'Every ticket that is not closed' },
  { value: 'waiting', label: 'Waiting on the customer', hint: 'We replied and are waiting for the customer', status: 'awaiting_customer' },
  { value: 'hold', label: 'On hold', hint: 'Parked until someone else answers', status: 'on_hold' },
  { value: 'escalated', label: 'Escalated', hint: 'Passed up to a higher tier', tier: 2 },
  { value: 'closed', label: 'Closed', hint: 'Resolved tickets', status: 'closed' },
];

/** Every inbox filter with its empty value; `page` goes back to 1 when another changes. */
export const INBOX_FILTERS = { view: 'queue', status: '', priority: '', department: '', q: '', late: false, escalated: false, assigned_to: '', page: 1 };

/** The inbox's page size, which the ticket page's list pane shares so a ticket is on the page it came from. */
export const INBOX_PAGE = 25;

/**
 * The view a set of filters is on. Older links said `view=all` and let the
 * status or the escalation name the bucket; they land on the view that is
 * the same list now.
 */
export function viewOf(filters) {
  const raw = String(filters?.view || 'queue');
  if (VIEWS.some((v) => v.value === raw)) return raw;
  if (raw === 'all') {
    if (filters.escalated) return 'escalated';
    if (filters.status === 'closed') return 'closed';
    if (filters.status === 'on_hold') return 'hold';
    if (filters.status === 'awaiting_customer') return 'waiting';
    return 'open';
  }
  return 'queue';
}

/**
 * The patch that rewrites an older link into the view it means: `view=all`
 * with a status the view itself carries drops that status, so the list does
 * not show it twice, once as the view and once as a chip. Null when the
 * address is already as it should be.
 */
export function migrateFilters(filters) {
  if (!filters || String(filters.view) !== 'all') return null;
  const view = viewOf(filters);
  const own = VIEWS.find((v) => v.value === view)?.status;
  const patch = { view };
  if (own && filters.status === own) patch.status = '';
  if (view === 'escalated' && filters.escalated) patch.escalated = false;
  return patch;
}

/**
 * What the filters ask of the API: `{ path, queue, narrow(rows) }`. The queue
 * endpoint knows a department and nothing else, so a plain queue goes there
 * and every other list goes to the conversations endpoint, which takes the
 * department and the past-target marker (`late`) itself and cuts the page
 * after them. `narrow` is what the endpoint cannot say: the queue view's own
 * rule, tickets with nobody on them that wait for staff, when another filter
 * has moved the list to the conversations endpoint.
 */
export function listRequest(filters, { audience = 'all', page, limit = INBOX_PAGE } = {}) {
  const view = viewOf(filters);
  const late = Boolean(filters.late);
  const params = new URLSearchParams({ page: String(page ?? Math.max(1, Number(filters.page) || 1)), limit: String(limit) });
  const department = filters.department || '';
  const plain = view === 'queue' && !filters.status && !filters.priority && !filters.q && !filters.escalated && !filters.assigned_to && !late;
  const withAudience = (path) => (audience && audience !== 'all' ? `${path}${path.includes('?') ? '&' : '?'}audience=${encodeURIComponent(audience)}` : path);
  let path;
  if (plain) {
    if (department) params.set('department', department);
    path = withAudience(`chat/staff/queue?${params}`);
  } else {
    const own = VIEWS.find((v) => v.value === view)?.status;
    if (view === 'mine') params.set('assigned_to_me', 'true');
    if (view === 'escalated' || filters.escalated) params.set('escalated', 'true');
    params.set('status', filters.status || own || 'open');
    if (filters.priority) params.set('priority', filters.priority);
    if (filters.q) params.set('q', filters.q);
    if (filters.assigned_to) params.set('assigned_to', String(filters.assigned_to));
    if (department) params.set('department', department);
    if (late) params.set('late', '1');
    path = withAudience(`chat/staff/conversations?${params}`);
  }
  const waitsForUs = new Set(['open', 'awaiting_agent']);
  const unclaimed = !plain && view === 'queue';
  const narrow = (rows) => (Array.isArray(rows) ? rows : []).filter((t) => !unclaimed || (!t.assigned_agent_id && waitsForUs.has(String(t.status))));
  return { path, queue: plain, narrow };
}

/** The view and the filters that differ from their defaults, as a query string: what a ticket link carries in `from`. */
export function fromQuery(filters) {
  const out = new URLSearchParams({ view: viewOf(filters) });
  for (const [key, fallback] of Object.entries(INBOX_FILTERS)) {
    if (key === 'view') continue;
    const value = filters?.[key];
    if (value === fallback || value === '' || value == null || value === false) continue;
    out.set(key, typeof value === 'boolean' ? '1' : String(value));
  }
  return out.toString();
}

/** The filters a `from` query holds, over the defaults: the inverse of `fromQuery`. */
export function parseFrom(text) {
  const query = new URLSearchParams(String(text || ''));
  const out = { ...INBOX_FILTERS };
  for (const [key, fallback] of Object.entries(INBOX_FILTERS)) {
    const raw = query.get(key);
    if (raw == null) continue;
    if (typeof fallback === 'number') { const n = Number(raw); out[key] = Number.isFinite(n) && n >= 1 ? n : fallback; }
    else if (typeof fallback === 'boolean') out[key] = raw === '1' || raw === 'true';
    else out[key] = String(raw).slice(0, 200);
  }
  return out;
}

/** The ticket's page, carrying the list it was opened from. */
export function ticketHref(ticket, filters) {
  const id = ticket && typeof ticket === 'object' ? ticket.id : ticket;
  const from = filters ? fromQuery(filters) : '';
  return `/staff/inbox/${id}${from ? `?from=${encodeURIComponent(from)}` : ''}`;
}

/** The inbox as the ticket page's "back" leads: the same filters, and the page they were on. */
export function inboxHref(filters) {
  const query = filters ? new URLSearchParams(fromQuery(filters)) : new URLSearchParams();
  const text = query.toString();
  return `/staff/inbox${text ? `?${text}` : ''}`;
}

/** The view's name in a breadcrumb: "Queue", "Waiting on the customer". */
export function viewLabel(filters) {
  return VIEWS.find((v) => v.value === viewOf(filters))?.label || 'Queue';
}

// The labels are the words the kit's StatusPill prints for the same values
// (`humanize`), so a pick and a pill never name one state two ways.
export const STATUSES = [
  { value: '', label: 'Any status' },
  { value: 'open', label: 'Open' },
  { value: 'awaiting_agent', label: 'Awaiting agent' },
  { value: 'awaiting_customer', label: 'Awaiting customer' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'on_hold', label: 'On hold' },
  { value: 'closed', label: 'Closed' },
];

export const PRIORITIES = [
  { value: '', label: 'Any priority' },
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
];

/**
 * What the inbox, a ticket and the canned responses say to the read-only
 * role instead of the API's 403: every `chat/staff` route, reads included,
 * needs `get_org_support_context` (owner, admin, support or billing).
 */
export const TICKETS_ROLES_NOTE = 'Tickets open for the three support tiers, billing, admin and owner. The read-only role sees customers and orders, but not tickets.';

/** What the analytics page says to a role below Tier 3 instead of the API's 403 (`chat/staff/analytics` needs `get_org_support_context`). */
export const ANALYTICS_ROLES_NOTE = 'Support analytics open for Tier 3 support, billing, admin and owner. Tier 1 and Tier 2 support work the queue, and the read-only role does not see tickets.';

/**
 * When staff first wrote to the customer: the API's stamp, else the first
 * outbound message in the thread (a note is internal and does not count).
 */
export function firstReplyAt(ticket, messages = []) {
  if (ticket?.first_response_at) return ticket.first_response_at;
  const first = (Array.isArray(messages) ? messages : [])
    .find((m) => m && !m.is_internal && !['customer', 'user', 'system'].includes(String(m.sender_type || '')));
  return first?.created_at || null;
}

/**
 * The statuses in which the next move is staff's, as the API's
 * `ticket_sla.WAITING_ON_US`: a ticket waiting on its customer or on hold has
 * no deadline running, and is never late.
 */
const WAITING_ON_US = new Set(['open', 'awaiting_agent', 'in_progress']);

export function waitingOnUs(ticket) {
  return WAITING_ON_US.has(String(ticket?.status || ''));
}

/** Seconds until (negative: since) the first-reply deadline, or null when none is running. */
export function firstReplyDueIn(ticket, now = Date.now()) {
  if (!ticket || ticket.first_response_at || !ticket.sla_first_response_due_at || !waitingOnUs(ticket)) return null;
  const due = toDate(ticket.sla_first_response_due_at)?.getTime();
  if (due == null) return null;
  return Math.round((due - now) / 1000);
}

/** Waiting on us past its resolution target. */
export function resolutionLate(ticket, now = Date.now()) {
  if (!ticket?.sla_resolution_due_at || !waitingOnUs(ticket)) return false;
  return (toDate(ticket.sla_resolution_due_at)?.getTime() ?? Infinity) < now;
}

// --- the ticket row --------------------------------------------------------------

/** "#1842": the ticket's number as the console writes it. */
export function ticketNumber(t) {
  return `#${t?.conversation_number || t?.id}`;
}

/** The subject, or the number when a ticket has none. */
export function ticketTitle(t) {
  return t?.subject || `Ticket ${ticketNumber(t)}`;
}

/** Who wrote in, as one word: the customer's name, else their email, else the sender. */
export function ticketCustomer(t) {
  return t?.user_name || t?.user_email || t?.email_from || '';
}

/**
 * Waiting on us past its first-reply or resolution target, which turns the
 * waiting cell red. The `sla_breached_*` flags stay set after staff answer,
 * so they say a target was missed once, not that the ticket is late now.
 */
export function ticketLate(t) {
  return (firstReplyDueIn(t) ?? 1) < 0 || resolutionLate(t);
}

/** The clock time of a deadline today, or its day: "15:40", "22 Sep". */
function dueClock(at, now = new Date()) {
  const d = toDate(at);
  if (!d) return '';
  if (dayKey(d) === dayKey(now)) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return dateOnly(d).replace(/\s\d{4}$/, '');
}

/**
 * Where a ticket stands against its targets: `{ kind, text, at }`.
 *   breached  waiting on us and past a target
 *   due       a target is running; `text` is "Due 15:40" (a day, when it is not today)
 *   missed    answered or closed, but a target was missed once (the API's sticky flags)
 *   none      nothing is running
 */
export function slaOf(t, now = Date.now()) {
  if (!t) return { kind: 'none', text: '', at: null };
  if (ticketLate(t)) return { kind: 'breached', text: 'Breached', at: firstReplyDueIn(t, now) < 0 ? t.sla_first_response_due_at : t.sla_resolution_due_at };
  if (waitingOnUs(t)) {
    const first = !t.first_response_at && t.sla_first_response_due_at ? t.sla_first_response_due_at : null;
    const at = first || t.sla_resolution_due_at || null;
    if (at && toDate(at)) return { kind: 'due', text: `Due ${dueClock(at, new Date(now))}`, at };
  }
  if (t.sla_breached_first_response || t.sla_breached_resolution) return { kind: 'missed', text: 'Missed', at: null };
  return { kind: 'none', text: '', at: null };
}

/** The SLA column of a ticket table: a "Breached" pill, or when the next target falls due. */
export function ticketSlaColumn(props = {}) {
  return {
    key: 'sla',
    label: 'SLA',
    shrink: true,
    hideBelow: 'md',
    ...props,
    render: (t) => {
      const s = slaOf(t);
      if (s.kind === 'breached') return html`<${StatusPill} status="failed" label="Breached" title=${`Past its target since ${when(s.at)}`} />`;
      if (s.kind === 'due') return html`<span class="mcsh-staff-ticket-due" title=${`Due ${when(s.at)}`}>${s.text}</span>`;
      if (s.kind === 'missed') return html`<span class="mcsh-quiet" title="A target was missed before staff answered">Missed</span>`;
      return EMPTY;
    },
  };
}

/**
 * The line under the subject, the same on every page: `#number · department ·
 * customer`, then whatever the page adds (`extra`: free tier, channel, tags).
 */
export function ticketSub(t, departments = [], extra = []) {
  return [ticketNumber(t), departmentName(t.department || 'general', departments), ticketCustomer(t) || 'No customer attached', ...extra].filter(Boolean).join(' · ');
}

/**
 * The first column of a ticket table. `title(t)` decorates the subject (an
 * unread count, a draft mark), `body(t)` sits between subject and sub (the
 * last message), `extra(t)` adds to the sub line.
 */
export function ticketColumn({ departments = [], title = null, body = null, extra = null, href = null } = {}) {
  return {
    key: 'subject',
    label: 'Ticket',
    fill: true,
    render: (t) => html`
      <div class="mcsh-staff-cell">
        <${RowTitle} href=${href ? href(t) : undefined} class="mcsh-staff-preview" title=${t.subject || ''}>${title ? title(t) : ticketTitle(t)}<//>
        ${body ? body(t) : ''}
        <${RowSub}>${ticketSub(t, departments, extra ? extra(t) : [])}<//>
      </div>`,
  };
}

export function ticketStatusColumn(props = {}) {
  return { key: 'status', label: 'Status', shrink: true, ...props, render: (t) => (t.status ? html`<${StatusPill} status=${t.status} />` : EMPTY) };
}

/** Whether the customer held Priority Support when they opened the ticket. */
export function isPriorityTicket(t) {
  return String(t?.support_tier || '').toLowerCase() === 'priority';
}

/** A small mark after a subject in a dense row or list. Nothing for a standard ticket. */
export function TicketTierMark({ ticket }) {
  if (!isPriorityTicket(ticket)) return null;
  return html`<span class="mcsh-staff-tiermark" title="Priority Support customer">Priority</span>`;
}

/** The same fact as a pill, for a ticket's header, beside its status. */
export function TicketTierPill({ ticket, size }) {
  if (!isPriorityTicket(ticket)) return null;
  return html`<${StatusPill} status="premium" label="Priority" size=${size} title="Priority Support customer" />`;
}

/** Whether the ticket is about a server that has Server Management. */
export function isManagedTicket(t) {
  return t?.managed === true;
}

/** A small mark after a subject, beside the Priority mark. Nothing for any other ticket. */
export function TicketManagedMark({ ticket }) {
  if (!isManagedTicket(ticket)) return null;
  return html`<span class="mcsh-staff-tiermark mcsh-staff-tiermark--managed" title="This server has Server Management">Managed</span>`;
}

/** The same fact as a pill, for a ticket's header, beside status and priority. */
export function TicketManagedPill({ ticket, size }) {
  if (!isManagedTicket(ticket)) return null;
  return html`<${StatusPill} status="linked" label="Managed" size=${size} title="This server has Server Management" />`;
}

export function ticketPriorityColumn(props = {}) {
  return { key: 'priority', label: 'Priority', shrink: true, ...props, render: (t) => (t.priority ? html`<${StatusPill} status=${t.priority} />` : EMPTY) };
}

/**
 * How long the customer has waited: `ago` of the last message with the exact
 * time as the tooltip, red past a target; `below(t)` adds a marker under it
 * (the inbox's first-reply deadline).
 */
export function ticketWaitingColumn({ below = null } = {}) {
  return {
    key: 'waiting',
    label: 'Waiting',
    align: 'right',
    shrink: true,
    render: (t) => {
      const at = t.last_message_at || t.created_at;
      const main = html`<span class=${ticketLate(t) ? 'mcsh-staff-late' : ''} title=${when(at)}>${ago(at)}</span>`;
      const more = below ? below(t) : null;
      return more ? html`<div class="mcsh-staff-cell mcsh-staff-cell--right">${main}${more}</div>` : main;
    },
  };
}


// --- the customer's services, as a ticket reads them ------------------------------------

/** The word for a product type in a sentence, singular and plural. */
const SERVICE_KIND = {
  game: ['game server', 'game servers'],
  minecraft: ['Minecraft server', 'Minecraft servers'],
  container: ['game server', 'game servers'],
  vps: ['VPS', 'VPSes'],
  ip: ['IP address', 'IP addresses'],
  ip_address: ['IP address', 'IP addresses'],
  mail: ['mail service', 'mail services'],
  domain: ['domain', 'domains'],
  platform_linked: ['service', 'services'],
};

/** Gone or going: a ticket's summary counts what the customer still has. */
const ENDED = new Set(['terminated', 'pending_termination', 'cancelled', 'canceled']);

/**
 * `services` from the customer hub, summed up the way a ticket needs them:
 * how many, of what kind, on which plans, and whether any of it is paid.
 * `{ total, paid, groups: [{ type, label, count, plans: [{ name, count }] }] }`
 */
export function summarizeServices(services = []) {
  const live = services.filter((s) => !ENDED.has(String(s.status || '')));
  const groups = new Map();
  for (const s of live) {
    const type = String(s.product_type || 'service').toLowerCase();
    const group = groups.get(type) || { type, count: 0, plans: new Map() };
    group.count += 1;
    const plan = s.is_free ? 'Free' : (s.product_name || 'Unnamed plan');
    group.plans.set(plan, (group.plans.get(plan) || 0) + 1);
    groups.set(type, group);
  }
  return {
    total: live.length,
    paid: live.some((s) => !s.is_free),
    groups: [...groups.values()]
      .sort((a, b) => b.count - a.count)
      .map((g) => {
        const [one, many] = SERVICE_KIND[g.type] || [g.type.replace(/_/g, ' '), `${g.type.replace(/_/g, ' ')}s`];
        return {
          type: g.type,
          label: g.count === 1 ? one : many,
          count: g.count,
          plans: [...g.plans.entries()].map(([name, count]) => ({ name, count })),
        };
      }),
  };
}

/** "3 services: 2 game servers (Diamond 8 GB, Free), 1 VPS (VPS-2)". */
export function servicesLine(summary) {
  if (!summary.total) return 'No services on the account';
  const parts = summary.groups.map((g) => `${g.count} ${g.label} (${g.plans.map((p) => (p.count > 1 ? `${p.name} ×${p.count}` : p.name)).join(', ')})`);
  return `${summary.total} service${summary.total === 1 ? '' : 's'}: ${parts.join(', ')}`;
}
