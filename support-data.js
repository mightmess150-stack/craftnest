/**
 * Support ticket data + formatting shared by the hub, inbox, composer and thread.
 *
 * The panel talks to the platform chat API (`/api/v1/chat`), where a ticket is
 * a conversation and a reply is a message.
 */
import { useEffect, useState } from '../vendor/hooks.mjs';
import { api } from '../api.js';
import { AUTH_EVENT, isLoggedIn } from '../auth.js';
import { toDate } from './format.js';
import { isolateLtr, useT } from './i18n.js';
import { allowedPriorityValues, isPriorityTier, tierTargets } from './priority-support.js';
import { isManagedTicket, shapeManagedServers } from './server-addons.js';

const t = useT('support');

// Labels resolve when read, not when the module loads: the locale files are
// fetched after the first imports, and a language switch re-renders in place.
function labelled(row, labelKey, hintKey) {
  return Object.defineProperties(row, {
    label: { enumerable: true, get: () => t(labelKey) },
    ...(hintKey ? { hint: { enumerable: true, get: () => t(hintKey) } } : {}),
  });
}

export const PRIORITIES = [
  labelled({ value: 'low' }, 'data.priorityLow', 'data.priorityLowHint'),
  labelled({ value: 'medium' }, 'data.priorityNormal', 'data.priorityNormalHint'),
  labelled({ value: 'high' }, 'data.priorityHigh', 'data.priorityHighHint'),
  labelled({ value: 'critical' }, 'data.priorityCritical', 'data.priorityCriticalHint'),
];

const STATUS_LABEL_KEYS = {
  open: 'data.statusOpen',
  awaiting_customer: 'data.statusAwaitingYou',
  awaiting_agent: 'data.statusAwaitingStaff',
  in_progress: 'data.statusInProgress',
  on_hold: 'data.statusOnHold',
  closed: 'data.statusClosed',
};

export const STATUS_FILTERS = [
  ...Object.entries(STATUS_LABEL_KEYS).map(([value, key]) => labelled({ value }, key)),
  labelled({ value: '' }, 'data.statusAll'),
];

const STATUS_TONES = {
  open: 'open',
  awaiting_customer: 'you',
  awaiting_agent: 'staff',
  in_progress: 'staff',
  on_hold: 'hold',
  closed: 'closed',
};

export function statusKey(status) {
  return String(status || '').toLowerCase();
}

export function statusLabel(status) {
  const key = STATUS_LABEL_KEYS[statusKey(status)];
  return key ? t(key) : (status || '—');
}

export function statusTone(status) {
  return STATUS_TONES[statusKey(status)] || 'open';
}

export function isClosed(conv) {
  return statusKey(conv?.status) === 'closed';
}

/** A ticket the customer has to answer before staff can carry on. */
export function needsYou(conv) {
  return statusKey(conv?.status) === 'awaiting_customer' || Number(conv?.unread_count) > 0;
}

export function priorityLabel(priority) {
  const p = String(priority || '').toLowerCase();
  return PRIORITIES.find((x) => x.value === p)?.label || priority || '—';
}

export function priorityTone(priority) {
  const p = String(priority || '').toLowerCase();
  if (p === 'critical') return 'critical';
  if (p === 'high') return 'high';
  if (p === 'low') return 'low';
  return 'normal';
}

export function channelLabel(channel) {
  const c = String(channel || 'chat').toLowerCase();
  if (c === 'email') return t('data.channelEmail');
  if (c === 'mixed') return t('data.channelEmailChat');
  return t('data.channelChat');
}

export function isEmailChannel(channel) {
  const c = String(channel || '').toLowerCase();
  return c === 'email' || c === 'mixed';
}

export function unreadCount(conv) {
  return Math.max(0, Number(conv?.unread_count) || 0);
}

export function ticketTitle(conv) {
  if (!conv) return t('data.ticket');
  return conv.subject || t('data.ticketNumber', { number: conv.conversation_number || conv.id });
}

export function ticketNumber(conv) {
  return `#${conv?.conversation_number || conv?.id || '—'}`;
}

export function asList(data, key) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data[key])) return data[key];
  if (data && Array.isArray(data.items)) return data.items;
  return [];
}

// ── Time ────────────────────────────────────────────────────────────────────
//
// Everything here parses through the shared toDate, which reads an offset-less
// API timestamp as UTC. Doing it any other way is how a ticket opened a minute
// ago reported three hours of silence and a first reply already running late.

export function relativeTime(iso) {
  const d = toDate(iso);
  if (!d) return '';
  const sec = Math.round((Date.now() - d.getTime()) / 1000);
  if (sec < 60) return t('data.justNow');
  const min = Math.round(sec / 60);
  if (min < 60) return t('data.minutesAgo', { count: min });
  const hr = Math.round(min / 60);
  if (hr < 48) return t('data.hoursAgo', { count: hr });
  const day = Math.round(hr / 24);
  if (day < 14) return t('data.daysAgo', { count: day });
  return d.toLocaleDateString();
}

export function formatDateTime(iso) {
  const d = toDate(iso);
  return d ? d.toLocaleString() : '';
}

export function formatDate(iso) {
  const d = toDate(iso);
  return d ? d.toLocaleDateString() : '';
}

export function formatClock(iso) {
  const d = toDate(iso);
  return d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}

/** Today, Yesterday or a date: the separator between days in a thread. */
export function dayLabel(iso) {
  const d = toDate(iso);
  if (!d) return '';
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(d)) / 86400000);
  if (days === 0) return t('data.today');
  if (days === 1) return t('data.yesterday');
  if (days < 7) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

export function dayKey(iso) {
  const d = toDate(iso);
  return d ? `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` : '';
}

/** Minutes as something a human would say out loud. */
export function formatMinutes(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return '';
  if (m < 60) return t('data.min', { count: Math.round(m) });
  const hours = m / 60;
  if (hours < 48) {
    const h = Math.round(hours * 10) / 10;
    const n = h % 1 === 0 ? h : h.toFixed(1);
    return Number(n) === 1 ? t('data.hourOne', { count: n }) : t('data.hours', { count: n });
  }
  return t('data.days', { count: Math.round(hours / 24) });
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return isolateLtr(`${n} B`);
  if (n < 1024 * 1024) return isolateLtr(`${Math.round(n / 1024)} KB`);
  return isolateLtr(`${Math.round((n / (1024 * 1024)) * 10) / 10} MB`);
}

/**
 * What to say about the first reply: when it landed, or how long the target
 * has left. Returns null when there is nothing meaningful to promise.
 */
export function firstResponseState(conv) {
  if (!conv) return null;
  if (conv.first_response_at) {
    const when = relativeTime(conv.first_response_at);
    return { tone: 'ok', short: when, label: t('data.firstReplyWhen', { when }) };
  }
  if (isClosed(conv)) return null;
  const due = toDate(conv.sla_first_response_due_at);
  if (!due) return null;
  const mins = Math.round((due.getTime() - Date.now()) / 60000);
  if (mins < 0 || conv.sla_breached_first_response) {
    return { tone: 'late', short: t('data.runningLate'), label: t('data.firstReplyIsRunningLate') };
  }
  const left = formatMinutes(mins) || t('data.aMoment');
  return { tone: 'due', short: t('data.dueIn', { time: left }), label: t('data.firstReplyDueIn', { time: left }) };
}

/**
 * A department's name in the visitor's language.
 *
 * Departments come from the API, which stores one English name and blurb
 * per row. The seeded four (billing, technical, sales, general) are on every
 * storefront, so their copy lives in the locale files under
 * `data.departments.<slug>`; a department an operator adds later has no
 * entry and keeps what the API sent.
 */
export function departmentName(department) {
  if (!department) return '';
  const slug = String(department.slug || '');
  const fallback = department.name || slug;
  return slug ? t(`data.departments.${slug}.name`, { defaultValue: fallback }) : fallback;
}

export function departmentDescription(department) {
  if (!department) return '';
  const slug = String(department.slug || '');
  const fallback = department.description || '';
  return slug ? t(`data.departments.${slug}.description`, { defaultValue: fallback }) : fallback;
}

/** Department display name when the catalog knows it, else the slug. */
export function departmentLabel(slug, departments = []) {
  if (!slug) return '';
  const found = departments.find((d) => d.slug === slug);
  return found ? departmentName(found) : departmentName({ slug, name: slug });
}

export function isImageAttachment(attachment) {
  return String(attachment?.mime_type || '').startsWith('image/');
}

// ── API ─────────────────────────────────────────────────────────────────────

//: Absent access means open. An older API, or a failed read, must never be the
//: reason somebody is told they cannot ask for help.
const OPEN_ACCESS = {
  can_open_tickets: true,
  routes: { technical: true, billing: true, sales: true },
  policy_enabled: false,
  message: null,
};

const DEFAULT_META = {
  departments: [],
  priorities: PRIORITIES.map((p) => p.value),
  attachments: { max_size_mb: 25, max_files: 5, allowed_mime_types: [] },
  access: OPEN_ACCESS,
};

function normalizeAccess(access) {
  if (!access || typeof access !== 'object') return OPEN_ACCESS;
  const routes = { ...OPEN_ACCESS.routes, ...(access.routes || {}) };
  return {
    can_open_tickets: access.can_open_tickets !== false && Object.values(routes).some(Boolean),
    routes,
    policy_enabled: Boolean(access.policy_enabled),
    message: access.message || null,
  };
}

/** Whether this account may open any ticket at all. */
export function canOpenTickets(meta) {
  return meta?.access?.can_open_tickets !== false;
}

/** True when some desks are open and others are not. */
export function hasLimitedAccess(meta) {
  const departments = meta?.departments || [];
  if (!departments.length) return false;
  return departments.some((d) => d.available === false) && departments.some((d) => d.available !== false);
}

/** The desks this account may actually write to. */
export function availableDepartments(meta) {
  return (meta?.departments || []).filter((d) => d.available !== false);
}

/** Why tickets are closed to this account, in the API's own words. */
export function accessMessage(meta) {
  return meta?.access?.message || null;
}

let metaCache = null;
let signedInAs = 0;

/** The meta a page read before, or null: a page seen before draws with it at once. */
export function peekSupportMeta() {
  return metaCache;
}

/** Departments, priorities, attachment limits and access. Cached per session. */
export async function fetchSupportMeta({ force = false } = {}) {
  if (metaCache && !force) return metaCache;
  const started = signedInAs;
  let read;
  try {
    const data = await api.get('chat/meta');
    read = {
      departments: asList(data?.departments, 'departments'),
      priorities: Array.isArray(data?.priorities) ? data.priorities : DEFAULT_META.priorities,
      attachments: { ...DEFAULT_META.attachments, ...(data?.attachments || {}) },
      access: normalizeAccess(data?.access),
    };
  } catch {
    // An older API or a blip should not stop anyone opening a ticket.
    read = DEFAULT_META;
  }
  if (started === signedInAs) metaCache = read;
  return read;
}

/** How long a support tier answer stays current: long enough for a visit, short enough that a new order shows. */
export const TIER_TTL_MS = 60_000;

let tierCache = null;
let tierAt = 0;
let tierRead = null;

function tierIsFresh(now = Date.now()) {
  return Boolean(tierCache) && now - tierAt < TIER_TTL_MS;
}

/** The support tier a page read in the last minute, or null. */
export function peekSupportTier() {
  return tierIsFresh() ? tierCache : null;
}

/** Forget the tier, so the next read asks again (after an order or a cancellation). */
export function resetSupportTier() {
  tierCache = null;
  tierAt = 0;
  tierRead = null;
}

/** Forget everything read for one customer: a sign in or a sign out starts a new session. */
export function resetSupportSession() {
  signedInAs += 1;
  metaCache = null;
  resetSupportTier();
  resetManagedServers();
}

/**
 * The signed-in customer's support tier: their tier, the priorities they may
 * pick, their Priority Support service and the offer. One read is shared by
 * every page that asks, and it is good for a minute. A failed read gives null,
 * which is not cached and means the tier is unknown: a page shows no offer and
 * leaves the customer's choices as they are.
 */
export function fetchSupportTier({ force = false } = {}) {
  if (force) resetSupportTier();
  if (tierIsFresh()) return Promise.resolve(tierCache);
  if (!tierRead) {
    const started = signedInAs;
    const read = api.get('chat/support-tier')
      .then((data) => {
        const tier = data && typeof data === 'object' ? data : null;
        if (started !== signedInAs) return null;
        if (tier) {
          tierCache = tier;
          tierAt = Date.now();
        }
        return tier;
      })
      .catch(() => null)
      .finally(() => { if (tierRead === read) tierRead = null; });
    tierRead = read;
  }
  return tierRead;
}

if (typeof window !== 'undefined') {
  // A rotated token is the same customer; any other sign in or out is not.
  window.addEventListener(AUTH_EVENT, (event) => {
    if (event?.detail?.type !== 'refresh') resetSupportSession();
  });
  window.addEventListener('storage', (event) => {
    if (event.storageArea === window.localStorage && event.key == null) resetSupportSession();
  });
}

/** `{ tier, ready }` for a page: the cached tier at once, the fresh one behind it. */
export function useSupportTier({ enabled = isLoggedIn() } = {}) {
  const [state, setState] = useState(() => ({ tier: peekSupportTier(), ready: Boolean(peekSupportTier()) }));
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    fetchSupportTier().then((tier) => { if (alive) setState({ tier, ready: true }); });
    return () => { alive = false; };
  }, [enabled]);
  return state;
}

let managedCache = null;
let managedRead = null;

export { isManagedTicket };

/** Forget the managed servers, so the next read asks again (after an order or a cancellation). */
export function resetManagedServers() {
  managedCache = null;
  managedRead = null;
}

/**
 * The servers that have Server Management, as `{ id, uuid, name, hostname }`.
 * One read is shared by every page that asks. A failed read gives an empty
 * list, so the ticket form simply has no template.
 */
export function fetchManagedServers() {
  if (managedCache) return Promise.resolve(managedCache);
  if (!managedRead) {
    const started = signedInAs;
    const read = api.get('chat/managed-servers')
      .then((data) => {
        const servers = shapeManagedServers(data);
        if (started !== signedInAs) return [];
        managedCache = servers;
        return servers;
      })
      .catch(() => [])
      .finally(() => { if (managedRead === read) managedRead = null; });
    managedRead = read;
  }
  return managedRead;
}

/** `{ servers, ready }` for a page: the cached list at once, the fresh one behind it. */
export function useManagedServers({ enabled = isLoggedIn() } = {}) {
  const [state, setState] = useState(() => ({ servers: managedCache || [], ready: Boolean(managedCache) }));
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    fetchManagedServers().then((servers) => { if (alive) setState({ servers, ready: true }); });
    return () => { alive = false; };
  }, [enabled]);
  return state;
}

/**
 * The priorities a customer may pick, from `PRIORITIES`, in order. When the
 * tier is unknown, the one already `selected` stays in the list, so a failed
 * read does not change what the form shows.
 */
export function priorityChoices(tier, selected) {
  const allowed = new Set(allowedPriorityValues(tier));
  if (!tier && selected) allowed.add(String(selected).toLowerCase());
  return PRIORITIES.filter((p) => allowed.has(p.value));
}

/**
 * The first reply target a ticket was promised: its own due date when it has
 * one (that is what the API held it to), else the tier's current target.
 */
export function promisedMinutes(conv, tier) {
  const due = toDate(conv?.sla_first_response_due_at);
  const opened = toDate(conv?.created_at);
  if (due && opened && due > opened) return Math.round((due.getTime() - opened.getTime()) / 60000);
  const targets = tierTargets(tier);
  return isPriorityTier({ tier: conv?.support_tier }) ? targets.priority : targets.current;
}

/** Whether a ticket was opened under Priority Support. */
export function isPriorityTicket(conv) {
  return String(conv?.support_tier || '').toLowerCase() === 'priority';
}

export async function fetchTickets({ status = 'open', priority = '', q = '', page = 1, limit = 20 } = {}) {
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (priority) params.set('priority', priority);
  if (q && q.trim()) params.set('q', q.trim());
  params.set('page', String(page));
  params.set('limit', String(limit));
  return asList(await api.get(`chat/conversations?${params.toString()}`), 'conversations');
}

/** The open tickets the dashboard and the support hub both list, one cache key for the two (`lib/panel-resource.js`). */
export const OPEN_TICKETS = {
  key: 'support:tickets:open',
  load: () => fetchTickets({ status: 'open', limit: 20 }),
};

export async function fetchTicket(id) {
  return api.get(`chat/conversations/${id}`);
}

export async function fetchMessages(id, { beforeId, afterId, limit = 50 } = {}) {
  const params = new URLSearchParams();
  if (afterId) params.set('after_id', String(afterId));
  if (beforeId) params.set('before_id', String(beforeId));
  params.set('limit', String(limit));
  return asList(await api.get(`chat/conversations/${id}/messages?${params.toString()}`), 'messages');
}

export async function createTicket({
  subject,
  body,
  priority = 'medium',
  department = '',
  serviceId = null,
  client_request_id,
}) {
  const payload = {
    subject: subject?.trim() || t('data.supportRequest'),
    body: body.trim(),
    priority: priority || 'medium',
  };
  if (department) payload.department = department;
  if (serviceId) payload.service_id = Number(serviceId);
  if (client_request_id) payload.client_request_id = client_request_id;
  return api.post('chat/conversations', payload);
}

export async function sendReply(id, body, client_request_id) {
  const payload = { body };
  if (client_request_id) payload.client_request_id = client_request_id;
  return api.post(`chat/conversations/${id}/messages`, payload);
}

export async function uploadAttachment(id, file) {
  const form = new FormData();
  form.append('file', file);
  return api.upload(`chat/conversations/${id}/attachments`, form);
}

export async function markTicketRead(id, upToMessageId) {
  if (!id || !upToMessageId) return null;
  return api.post(`chat/conversations/${id}/read`, { up_to_message_id: upToMessageId });
}

export async function closeTicket(id) {
  return api.post(`chat/conversations/${id}/close`, {});
}

export async function reopenTicket(id) {
  return api.post(`chat/conversations/${id}/reopen`, {});
}

export async function rateTicket(id, score, comment) {
  return api.post(`chat/conversations/${id}/csat`, {
    score: Number(score),
    comment: comment?.trim() ? comment.trim() : null,
  });
}

export function attachmentUrl(conversationId, attachmentId, { thumbnail = false } = {}) {
  const suffix = thumbnail ? '/thumbnail' : '';
  return `chat/conversations/${conversationId}/attachments/${attachmentId}${suffix}`;
}

export async function downloadAttachmentBlob(conversationId, attachment, { thumbnail = false } = {}) {
  return api.getBlob(attachmentUrl(conversationId, attachment.id, { thumbnail }));
}
