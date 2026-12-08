/**
 * What the ticket composer and the thread remember, fill in and read.
 *
 * Drafts: a half-written reply survives a reload, a wrong click on the back
 * button and a detour to the customer's page. One draft per ticket and per
 * mode (a reply and a note are kept apart), in localStorage, gone the moment
 * the text is sent.
 *
 * Placeholders: a canned response can say `Hi {{first_name}},` and land as
 * `Hi Sam,`. The names are filled from the ticket on screen when the response
 * is inserted. One that cannot be filled is left as written, where staff can
 * see it, instead of being blanked: a `{{server}}` with no server is
 * something to notice.
 *
 * Canned replies: which ones a `/shortcut` offers, and the sentence the chip
 * above the send button says when one of them also sets the ticket's status,
 * priority or tags.
 *
 * Its one import, `staff-format.js`, has none of its own, so the page tests
 * run both in plain node.
 */

import { toDate } from './staff-format.js';

const DRAFT_PREFIX = 'mcsh-staff-draft:';

export const PLACEHOLDERS = [
  { key: 'first_name', label: "The customer's first name, or the part of their email before the @ when no name is on file" },
  { key: 'name', label: "The customer's full name, falling back the same way" },
  { key: 'email', label: "The customer's email address" },
  { key: 'agent_name', label: 'Your name as it appears on the team page' },
  { key: 'agent_first_name', label: 'Your first name' },
  { key: 'ticket', label: 'The ticket number, such as 1042' },
  { key: 'subject', label: "The ticket's subject line" },
  { key: 'server', label: "The hostname of the server the ticket is about, or of the customer's only server" },
];

const PLACEHOLDER_RE = /\{\{\s*([a-z_]+)\s*\}\}/gi;

function firstWord(value) {
  const s = String(value || '').trim();
  return s ? s.split(/\s+/)[0] : '';
}

/** Build the values for a ticket: `{ first_name, name, email, agent_name, … }`. */
export function placeholderValues({ ticket, customer, me, services } = {}) {
  const email = customer?.email || ticket?.user_email || ticket?.email_from || '';
  const fullName = [customer?.first_name, customer?.last_name].filter(Boolean).join(' ').trim()
    || (ticket?.user_name && !ticket.user_name.includes('@') ? ticket.user_name : '')
    || '';
  const local = email.includes('@') ? email.split('@')[0] : email;
  const agentName = me?.name || me?.user?.name || '';
  const about = ticket?.service_id ? (services || []).find((s) => Number(s.id) === Number(ticket.service_id)) : null;
  const live = (services || []).filter((s) => !['terminated', 'pending_termination', 'cancelled'].includes(String(s.status)));
  const server = about?.hostname || about?.product_name || (live.length === 1 ? live[0].hostname || live[0].product_name : '') || '';
  return {
    first_name: firstWord(fullName) || local,
    name: fullName || local,
    email,
    agent_name: agentName,
    agent_first_name: firstWord(agentName),
    ticket: ticket?.conversation_number != null ? String(ticket.conversation_number) : ticket?.id != null ? String(ticket.id) : '',
    subject: ticket?.subject ? String(ticket.subject) : '',
    server,
  };
}

/** Replace every `{{key}}` that has a value; leave the rest as written. */
export function fillPlaceholders(text, values) {
  return String(text || '').replace(PLACEHOLDER_RE, (whole, key) => {
    const value = values?.[String(key).toLowerCase()];
    return value ? String(value) : whole;
  });
}

/** The `{{keys}}` in a text that `fillPlaceholders` would leave standing. */
export function unfilledPlaceholders(text, values) {
  const out = [];
  for (const m of String(text || '').matchAll(PLACEHOLDER_RE)) {
    const key = String(m[1]).toLowerCase();
    if (!values?.[key] && !out.includes(key)) out.push(key);
  }
  return out;
}

// --- drafts ------------------------------------------------------------------------------

const MODES = ['reply', 'note'];

/** What is stored for a ticket: the text of each mode and the mode that was last written in. */
function readStored(ticketId) {
  try {
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${ticketId}`);
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (!draft || typeof draft !== 'object') return null;
    const texts = { reply: '', note: '' };
    if (draft.texts && typeof draft.texts === 'object') {
      for (const mode of MODES) if (typeof draft.texts[mode] === 'string') texts[mode] = draft.texts[mode];
    } else if (typeof draft.body === 'string') {
      texts[draft.mode === 'note' ? 'note' : 'reply'] = draft.body;
    }
    if (!MODES.some((mode) => texts[mode].trim())) return null;
    const mode = draft.mode === 'note' ? 'note' : 'reply';
    return { mode: texts[mode].trim() ? mode : MODES.find((m) => texts[m].trim()), texts, at: Number(draft.at) || 0 };
  } catch {
    return null;
  }
}

/** The draft last written on a ticket: `{ body, mode, at }`, or null when there is none. */
export function loadDraft(ticketId) {
  const stored = readStored(ticketId);
  return stored ? { body: stored.texts[stored.mode], mode: stored.mode, at: stored.at } : null;
}

/** Both drafts of a ticket: `{ reply, note, mode }`, empty strings for what was never written. */
export function loadDrafts(ticketId) {
  const stored = readStored(ticketId);
  return stored ? { reply: stored.texts.reply, note: stored.texts.note, mode: stored.mode } : { reply: '', note: '', mode: 'reply' };
}

/** Keep `body` as the draft of `mode`; the other mode's draft stays. A blank text drops that mode's draft. */
export function saveDraft(ticketId, { body, mode }) {
  const which = mode === 'note' ? 'note' : 'reply';
  try {
    const stored = readStored(ticketId);
    const texts = { reply: stored?.texts.reply || '', note: stored?.texts.note || '', [which]: String(body || '') };
    if (!MODES.some((m) => texts[m].trim())) {
      localStorage.removeItem(`${DRAFT_PREFIX}${ticketId}`);
      return;
    }
    const active = texts[which].trim() ? which : MODES.find((m) => texts[m].trim());
    localStorage.setItem(`${DRAFT_PREFIX}${ticketId}`, JSON.stringify({ body: texts[active], mode: active, texts, at: Date.now() }));
  } catch {
    /* private mode: the draft lives only in the box */
  }
}

/** Forget a ticket's drafts: both modes, or only `mode` after what it held was sent. */
export function clearDraft(ticketId, mode) {
  try {
    if (!mode) {
      localStorage.removeItem(`${DRAFT_PREFIX}${ticketId}`);
      return;
    }
    const stored = readStored(ticketId);
    if (stored) saveDraft(ticketId, { body: '', mode });
  } catch {
    /* ignore */
  }
}

/** Every ticket with a saved draft, for the inbox to mark. */
export function draftTicketIds() {
  const ids = new Set();
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(DRAFT_PREFIX)) {
        const id = Number(key.slice(DRAFT_PREFIX.length));
        if (Number.isFinite(id)) ids.add(id);
      }
    }
  } catch {
    /* ignore */
  }
  return ids;
}

/** A fresh id for one send, so a double click or a retry after a lost answer posts once. */
export function newRequestId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    /* an insecure context has no randomUUID */
  }
  const hex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`;
}

// --- the /shortcut list --------------------------------------------------------------------

/**
 * The `/shortcut` being typed at the caret: a slash at the start of a word and the letters after it.
 * `{ query, start, end }` (the slice to replace), or null when the caret is not in one.
 */
export function shortcutAt(text, caret) {
  const value = String(text || '');
  const end = Math.max(0, Math.min(value.length, Number.isFinite(caret) ? caret : value.length));
  const m = /(?:^|[\s(])\/([a-z0-9_-]*)$/i.exec(value.slice(0, end));
  if (!m) return null;
  const start = end - m[1].length - 1;
  return { query: m[1].toLowerCase(), start, end };
}

/**
 * The canned replies a typed query offers, the ticket's department first.
 * A shortcut that starts with the query always matches; once the query is
 * longer than one letter a title that contains it does too. An empty query
 * offers every reply.
 */
export function matchCanned(rows, query, department = '', limit = 8) {
  const q = String(query || '').toLowerCase();
  const list = (Array.isArray(rows) ? rows : []).filter((c) => c && typeof c === 'object');
  const hits = list.filter((c) => {
    const shortcut = String(c.shortcut || '').toLowerCase();
    const title = String(c.title || '').toLowerCase();
    return !q || shortcut.startsWith(q) || (q.length > 1 && title.includes(q));
  });
  const here = (c) => (department && String(c.department || '') === department ? 0 : c.department ? 2 : 1);
  return hits
    .map((c, i) => ({ c, i }))
    .sort((a, b) => here(a.c) - here(b.c) || a.i - b.i)
    .map((x) => x.c)
    .slice(0, limit);
}

/** The text that replaces the typed `/shortcut`: `text` goes where the slice was, after one blank line when the box already holds a reply. */
export function insertCannedText(body, slice, text) {
  const value = String(body || '');
  if (!slice) return value.trim() ? `${value.trimEnd()}\n\n${text}` : text;
  const before = value.slice(0, slice.start);
  const after = value.slice(slice.end);
  return `${before}${text}${after}`;
}

// --- what a canned reply also does ------------------------------------------------------------

/** What `actions` on a canned reply may hold, as the API stores it. */
export const CANNED_STATUSES = [
  { value: 'awaiting_customer', label: 'Awaiting customer' },
  { value: 'on_hold', label: 'On hold' },
  { value: 'closed', label: 'Closed' },
];

export const CANNED_PRIORITIES = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'critical', label: 'Critical' },
];

const STATUS_WORD = { awaiting_customer: 'awaiting customer', on_hold: 'on hold', closed: 'closed' };

/** `actions` as the page uses it: only the keys that do something, tags as a clean list; null for a plain reply. */
export function cleanActions(actions) {
  if (!actions || typeof actions !== 'object') return null;
  const out = {};
  if (STATUS_WORD[actions.status]) out.status = actions.status;
  if (CANNED_PRIORITIES.some((p) => p.value === actions.priority)) out.priority = actions.priority;
  const tags = (Array.isArray(actions.add_tags) ? actions.add_tags : []).map((t) => String(t || '').trim().toLowerCase()).filter(Boolean);
  const unique = tags.filter((t, i) => tags.indexOf(t) === i);
  if (unique.length) out.add_tags = unique;
  return Object.keys(out).length ? out : null;
}

/**
 * The parts of the sentence a chip or a card badge says: `[{ kind, text }]`.
 * `closing` is "Close after sending" ticked, which sends the reply with a
 * close and so leaves a status of the reply's own unused.
 */
export function actionParts(actions, { closing = false } = {}) {
  const a = cleanActions(actions);
  if (!a) return [];
  const parts = [];
  if (a.status && !(closing && a.status !== 'closed')) parts.push({ kind: 'status', text: `status to ${STATUS_WORD[a.status]}` });
  if (a.priority) parts.push({ kind: 'priority', text: `priority to ${a.priority}` });
  if (a.add_tags) parts.push({ kind: 'tags', text: `tags ${a.add_tags.join(', ')}` });
  return parts;
}

/** "Sending also sets status to on hold · tags billing", or an empty string when there is nothing to say. */
export function actionChipText(actions, options) {
  const parts = actionParts(actions, options);
  return parts.length ? `Sending also sets ${parts.map((p) => p.text).join(' · ')}` : '';
}

/** The short badges of a library card: "Sets on hold", "Priority high", "+tag billing". */
export function actionBadges(actions) {
  const a = cleanActions(actions);
  if (!a) return [];
  const out = [];
  if (a.status) out.push(a.status === 'closed' ? 'Closes the ticket' : `Sets ${STATUS_WORD[a.status]}`);
  if (a.priority) out.push(`Priority ${a.priority}`);
  for (const tag of a.add_tags || []) out.push(`+tag ${tag}`);
  return out;
}

// --- the thread -------------------------------------------------------------------------------

/**
 * A message's text as parts that are safe to draw: `{ text }` or `{ href, text }`.
 * Only http and https addresses become links; nothing here is ever read as markup,
 * so the page draws each part as text and the anchor's own attributes.
 */
export function linkParts(body) {
  const text = String(body ?? '');
  const parts = [];
  const re = /\bhttps?:\/\/[^\s<>"]+/gi;
  let last = 0;
  for (const m of text.matchAll(re)) {
    let url = m[0];
    // Trailing punctuation belongs to the sentence, and so does a ) with no ( in the address.
    while (/[.,;:!?'\]]$/.test(url) || (url.endsWith(')') && !url.includes('('))) url = url.slice(0, -1);
    if (!/^https?:\/\/[^/\s]+\.[^/\s]+/i.test(url) && !/^https?:\/\/(localhost|\d{1,3}(\.\d{1,3}){3})\b/i.test(url)) continue;
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    parts.push({ href: url, text: url });
    last = m.index + url.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts.length ? parts : [{ text }];
}

const pad = (n) => String(n).padStart(2, '0');

/** `YYYY-MM-DD` of a date in the browser's own zone: what two messages share when they are on one day. */
export function dayKey(date) {
  const d = toDate(date);
  if (!d) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Today", "Yesterday", else "21 Sep 2026". */
export function dayLabel(date, now = new Date()) {
  const d = toDate(date);
  if (!d) return '—';
  const key = dayKey(d);
  if (key === dayKey(now)) return 'Today';
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (key === dayKey(before)) return 'Yesterday';
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Messages in order with a day marker before the first of each day: `[{ day, label, message }]`, `day` only on the first. */
export function withDays(messages, now = new Date()) {
  let last = '';
  return (Array.isArray(messages) ? messages : []).map((message) => {
    const key = dayKey(message?.created_at);
    const first = key !== '' && key !== last;
    if (key) last = key;
    return { message, label: first ? dayLabel(message.created_at, now) : '' };
  });
}
