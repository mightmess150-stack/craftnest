/**
 * What the palette can do besides open a page or a record.
 *
 * Search prefixes narrow what a typed query looks for (`ticket:1842`,
 * `inv:MCS-10471`, `server:survival`, `email:ada@`, `ip:203.0.113.9`), and a
 * leading `>` lists commands only. A scope's `list` is where Enter goes when
 * nothing matched and its `hint` says what to type. A command is an action the
 * console already has a consumer for: it either opens a page (`href`) or does
 * something (`run`), and a role that cannot use it is not offered it.
 *
 * Everything here is data and small functions, so the palette stays a view.
 */
import { staffApi } from '../staff-api.js';
import { navigate } from '../router.js';
import { showToast } from '../components/toast.js';
import { describe } from '../components/staff-ui.js';
import { can, withAudience } from './staff-view.js';
import { getDensity, setDensity } from './staff-prefs.js';
import { ticketNumber } from './staff-tickets.js';

/**
 * The search prefixes, in the order the hint line lists them. `kinds` are the
 * result kinds the palette keeps under that prefix; `min` is the least role
 * that may open what the prefix finds.
 */
export const SCOPES = [
  { prefix: 'ticket:', label: 'tickets', kinds: ['ticket'], min: 'tier1', ref: 'ticket', list: '/staff/inbox?q=', hint: 'a ticket number or subject' },
  { prefix: 'inv:', label: 'invoices', kinds: ['invoice'], min: 'support', ref: 'invoice', list: '/staff/invoices?q=', hint: 'an invoice number' },
  { prefix: 'server:', label: 'servers', kinds: ['server', 'order'], min: null, ref: 'server', list: '/staff/servers?status=all&q=', hint: 'a hostname or a server UUID' },
  { prefix: 'email:', label: 'customers by email', kinds: ['customer'], min: null, ref: null, list: '/staff/customers?q=', hint: 'an email address or part of one' },
  { prefix: 'ip:', label: 'customers by sign-up IP', kinds: ['customer'], min: null, ref: null, list: '/staff/customers?q=', hint: 'a full IP address', ip: true },
];

/** The character that lists commands only. */
export const COMMAND_PREFIX = '>';

/** The prefixes `me` may use. */
export function scopesFor(me) {
  return SCOPES.filter((s) => !s.min || can(me, s.min));
}

/**
 * Split what was typed into its scope and the term to look for:
 * `{ scope, term, commands }`. `scope` is one of `SCOPES` (or null), `term`
 * is the text after the prefix, and `commands` is true after a leading `>`.
 * A prefix `me` may not use is left in the term, so the query searches
 * everywhere for it as typed.
 */
export function parseScope(raw, me) {
  const text = String(raw || '').replace(/^\s+/, '');
  if (text.startsWith(COMMAND_PREFIX)) return { scope: null, term: text.slice(1).trim(), commands: true };
  const lower = text.toLowerCase();
  const scope = scopesFor(me).find((s) => lower.startsWith(s.prefix));
  if (!scope) return { scope: null, term: text.trim(), commands: false };
  return { scope, term: text.slice(scope.prefix.length).trim(), commands: false };
}

/** An IPv4 or IPv6 address in the shape the customer directory matches exactly. */
export function looksLikeIp(text) {
  const t = String(text || '').trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(t)) return t.split('.').every((n) => Number(n) <= 255);
  return /^[0-9a-f:]+$/i.test(t) && t.includes(':') && t.length >= 3 && t.length <= 45;
}

/** Claim the ticket at the front of the queue and open it; the one routine the desk's button and the palette share. */
export async function takeNextTicket({ audience } = {}) {
  try {
    const next = await staffApi.post(withAudience('chat/staff/queue/take-next', audience));
    if (!next?.id) {
      showToast('Nobody is waiting in the queue');
      return null;
    }
    showToast(`Ticket ${ticketNumber(next)} taken`);
    navigate(`/staff/inbox/${next.id}`);
    return next;
  } catch (err) {
    showToast(`Could not take the next ticket · ${describe(err)}`, 'error');
    return null;
  }
}

/**
 * Every command, role-gated. A command has an `href` (the page it opens) or a
 * `run({ audience })`. `?new=1` is how a list page is told to open its create
 * dialog; the page reads it. The ones that open a page come first: with
 * nothing typed the palette highlights the first item, and Enter must not
 * claim a ticket the person did not ask for.
 */
const COMMANDS = [
  { id: 'live', label: 'Open the live view', icon: 'activity', min: 'tier1', href: '/staff/live', keywords: 'visitors now map traffic online realtime' },
  { id: 'alerts', label: 'Open alerts', icon: 'bell', href: '/staff/alerts', keywords: 'bell notifications rules fired' },
  { id: 'refunds', label: 'Open the refunds waiting', icon: 'coins', min: 'support', href: '/staff/refunds', keywords: 'refund requests approve decline money-back pending' },
  { id: 'overdue', label: 'Open overdue invoices', icon: 'receipt', min: 'support', href: '/staff/invoices?status=overdue', keywords: 'unpaid late past-due billing chase' },
  { id: 'servers', label: 'Open servers needing attention', icon: 'server', min: 'tier2', href: '/staff/servers?status=attention', keywords: 'failed install stuck problems check broken' },
  { id: 'notice', label: 'New notice', icon: 'megaphone', min: 'support', href: '/staff/notices?new=1', keywords: 'announcement incident maintenance banner write publish create' },
  { id: 'coupon', label: 'New coupon', icon: 'percent', min: 'billing', href: '/staff/coupons?new=1', keywords: 'discount code promo voucher create' },
  { id: 'take-next', label: 'Take the next ticket', icon: 'user-check', min: 'tier1', keywords: 'claim queue waiting next ticket pick-up start', run: (ctx) => takeNextTicket(ctx) },
];

/** The density command offers the other density; it is one command with the word that fits now. */
function densityCommand(current) {
  const next = current === 'compact' ? 'comfortable' : 'compact';
  return {
    id: 'density',
    label: next === 'compact' ? 'Compact density' : 'Comfortable density',
    icon: 'sliders',
    keywords: 'density tables rows tight spacious padding compact comfortable',
    run: () => {
      setDensity(next);
      showToast(`Table density set to ${next}`);
    },
  };
}

/** The commands `me` may use, in the order the palette lists them. Nothing until the member is known. */
export function commandsFor(me, density = getDensity()) {
  if (!me) return [];
  return [...COMMANDS, densityCommand(density)].filter((c) => !c.min || can(me, c.min));
}
