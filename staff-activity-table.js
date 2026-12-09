/**
 * The audit log as a table, used by the Activity page and by the Activity
 * tabs on a customer, an order and a server. Each row says who did what to
 * which record, when, and what it changed when the entry says so ("Status:
 * pending to completed"). Clicking a row goes to the record it is about; on
 * the Activity page (`peek`) a row about a customer, an order, an invoice or
 * a server peeks at it in a drawer first. The chevron at the end opens the
 * entry's details in a drawer instead, without leaving the list.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { can, useMe } from '../lib/staff-view.js';
import { changeSummary, changesOf, detailText, isChange } from '../lib/staff-billing.js';
import { Avatar, Button, DataTable, Drawer, Facts, IconButton, Link, LoadError, RowSub, StatusPill, ago, humanize, useLoad, useQuickView, when, inSentence } from './staff-ui.js';

const html = htm.bind(h);

const PAGE = 50;

/**
 * Where a row leads, by the record it names. Some records have a page of
 * their own; others live on a list page, which is still the right place to
 * land. A container entry names its server in the details rather than by id.
 */
const page = (path) => (id) => (id ? `${path}/${id}` : null);
const RESOURCE_HREF = {
  customer: page('/staff/customers'),
  org_service: page('/staff/orders'),
  service: page('/staff/orders'),
  invoice: page('/staff/invoices'),
  org_invoice: page('/staff/invoices'),
  member: () => '/staff/team',
  coupon: () => '/staff/coupons',
  ticket: page('/staff/inbox'),
  conversation: page('/staff/inbox'),
  notice: () => '/staff/notices',
  org_refund_request: () => '/staff/refunds',
  refund_request: () => '/staff/refunds',
  settings: () => '/staff/settings',
  org: () => '/staff/settings',
  organization: () => '/staff/settings',
  api_key: () => '/staff/settings?tab=developers',
  listing: () => '/staff/community?tab=listings',
  // Moderation's tabs: reports (threads are acted on from their reports),
  // members, guides (the queue and its reports), moderators, listings,
  // images (found by the token the entry carries; a removal carries a reason).
  forum_thread: () => '/staff/community?tab=reports',
  forum_report: () => '/staff/community?tab=reports',
  forum_profile: () => '/staff/community?tab=members',
  kb_article: () => '/staff/community?tab=guides',
  kb_comment: () => '/staff/community?tab=guides',
  kb_report: () => '/staff/community?tab=guides',
  community_media: (id, d) => `/staff/community?tab=images${d && 'reason' in d ? '&status=removed' : ''}${d?.token ? `&q=${encodeURIComponent(d.token)}` : ''}`,
  // Chat: a message opens in the Chat page's drawer; a filter word's entry
  // carries the word, and lands on the Filter tab rather than Settings.
  chat_message: (id) => (id ? `/staff/chat?message=${id}` : null),
  chat_ban: () => '/staff/chat?tab=restrictions',
  chat_settings: (id, details) => (details?.term ? '/staff/chat?tab=filter' : '/staff/chat?tab=settings'),
  container: (id, details) => (details?.server_uuid ? `/staff/servers/${details.server_uuid}` : '/staff/servers'),
};

// Records whose page a lower role cannot open: the API answers 403 below Tier 3.
const RESOURCE_MIN = { invoice: 'support', org_invoice: 'support', org_refund_request: 'support', refund_request: 'support' };

/** The page an audit entry is about, or `null` when it has none or when `me`, given, cannot open it. */
export function activityHref(row, me) {
  if (!row) return null;
  const to = RESOURCE_HREF[row.resource_type];
  if (!to) return null;
  const min = RESOURCE_MIN[row.resource_type];
  if (min && me !== undefined && !can(me, min)) return null;
  return to(row.resource_id, row.details && typeof row.details === 'object' ? row.details : {}) || null;
}

// The log's resource types in the console's words.
const RESOURCE_WORD = {
  customer: 'Customer', org_service: 'Order', service: 'Order', invoice: 'Invoice', org_invoice: 'Invoice', member: 'Team member',
  coupon: 'Coupon', ticket: 'Ticket', conversation: 'Ticket', notice: 'Notice', org_refund_request: 'Refund', refund_request: 'Refund',
  settings: 'Settings', org: 'Brand settings', organization: 'Brand', org_gateway_config: 'Payment gateway', api_key: 'API key',
  listing: 'Listing', forum_thread: 'Thread', forum_report: 'Report',
  forum_profile: 'Forum member', kb_article: 'Guide', kb_comment: 'Guide comment', kb_report: 'Guide report', container: 'Server',
  community_media: 'Image', chat_message: 'Chat message', chat_ban: 'Chat block', chat_settings: 'Chat settings',
};

/** "Customer #21", "server a1b2c3d4", "Settings": the record a row is about, as a phrase. */
export function recordLabel(row) {
  if (!row) return '—';
  if (row.resource_type === 'container' && row.details?.server_uuid) return `Server ${String(row.details.server_uuid).slice(0, 8)}`;
  const word = RESOURCE_WORD[row.resource_type] || humanize(row.resource_type) || '—';
  // The brand and its settings are one record each; their ids say nothing to a reader.
  return row.resource_id && !/^(settings|org|organization)$/.test(row.resource_type) ? `${word} #${row.resource_id}` : word;
}

/** "customer · support session": the log's verb in the console's words (staff acting as a customer is a support session, never impersonation). */
export function actionLabel(action) {
  return String(action || '').replace(/impersonat(?:ed|ion|e)/g, 'support session').replace(/\./g, ' · ').replace(/_/g, ' ');
}

export function actionTone(action) {
  const a = String(action || '');
  if (/(delete|terminat|ban|remov|revoke|reinstall|kill|close)/.test(a)) return 'danger';
  if (/(suspend|cancel|refund|mute|deduct|power|reset)/.test(a)) return 'warn';
  if (/(created|added|paid|approved|invited|unsuspend|reactivat|credit)/.test(a)) return 'accent';
  return 'muted';
}

// The tone table is keyed by status words; an action's tone (`actionTone`)
// reaches the pill through a status that carries the same color.
const TONE_WORD = { danger: 'failed', warn: 'pending', accent: 'active', muted: 'closed' };

/** The action as words; an entry without one still gets a word, not an empty dot. */
export function actionWords(action) {
  return humanize(actionLabel(action)) || 'Unknown action';
}

export function ActionPill({ action, size = 'sm' }) {
  return html`<${StatusPill} status=${TONE_WORD[actionTone(action)] || 'closed'} label=${actionWords(action)} size=${size} title=${action || undefined} />`;
}

const ACTOR_TONE = { customer: 'accent', system: 'muted', staff: 'warn' };

/**
 * The record a row can be peeked at as: `{ kind, id }` for a customer, an
 * order, an invoice or a server (its uuid is in the entry's details), else
 * null. Whether the member's role may read that kind is the quick view's own
 * check.
 */
export function activityQuick(row) {
  if (!row) return null;
  const id = row.resource_id;
  switch (row.resource_type) {
    case 'customer': return id ? { kind: 'customer', id } : null;
    case 'org_service': case 'service': return id ? { kind: 'order', id } : null;
    case 'invoice': case 'org_invoice': return id ? { kind: 'invoice', id } : null;
    case 'container': return row.details?.server_uuid ? { kind: 'server', id: row.details.server_uuid } : null;
    default: return null;
  }
}

/**
 * The name in the Who column, kept to what the column can hold. The kit caps
 * `who__name` at 22rem, and six columns at 1440 have about 20rem for it; a
 * 70-character actor name still made the table scroll by the difference.
 * Thirty-six code points is longer than any real name and, in wide glyphs,
 * still inside the column, so the ellipsis is drawn here and the full name
 * stays in the block's title and in the drawer.
 */
const WHO_CHARS = 36;
function whoName(name) {
  const chars = Array.from(String(name));
  return chars.length > WHO_CHARS ? `${chars.slice(0, WHO_CHARS - 1).join('').trimEnd()}…` : name;
}

/** The entry's details as label/value pairs; `reason: null` is left out, not shown, and a change of a field is told as a change. */
function detailEntries(details) {
  if (!details || typeof details !== 'object') return [];
  const changed = new Set(changesOf(details).map((c) => c.field));
  return Object.entries(details).filter(([k, v]) => v !== null && v !== undefined && v !== '' && !(changed.has(k) && isChange(v)));
}

const asText = (v) => (typeof v === 'object' ? JSON.stringify(v) : String(v));

/** The first few details on one line. */
function detailPreview(details) {
  return detailEntries(details)
    .slice(0, 3)
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${asText(v)}`)
    .join(' · ');
}

/** One entry in full: every detail, where it came from and the record it is about. */
function ActivityDrawer({ row, me, onClose }) {
  const href = activityHref(row, me);
  // As a record's meta reads everywhere: the ID, who, when, then the entry's own facts.
  const items = [
    { label: 'Entry', value: `#${row.id}`, mono: true },
    { label: 'Who', value: html`${row.actor_name || humanize(row.actor_type) || '—'}${row.actor_name && row.actor_type ? html` <span class="mcsh-quiet">· ${humanize(row.actor_type)}</span>` : ''}` },
    { label: 'When', value: when(row.at), title: row.at },
    { label: 'Record', value: href ? html`<${Link} href=${href} class="mcsh-staff-link">${recordLabel(row)}<//>` : recordLabel(row) },
    ...changesOf(row.details).map((c) => ({ label: c.field ? `Changed: ${humanize(c.field).toLowerCase()}` : 'Changed', value: `${detailText(c.from)} to ${detailText(c.to)}` })),
    ...detailEntries(row.details).map(([k, v]) => ({ label: humanize(k), value: typeof v === 'object' ? html`<code class="mcsh-staff-code">${JSON.stringify(v)}</code>` : String(v), mono: /uuid|id$|hash|token/i.test(k) })),
    row.ip_address ? { label: 'From', value: row.ip_address, mono: true, copy: true } : null,
  ];
  return html`
    <${Drawer} title=${actionWords(row.action)} subtitle=${`${row.actor_name || humanize(row.actor_type)} · ${ago(row.at)}`} icon="history" onClose=${onClose}
      footer=${html`
        <${Button} onClick=${onClose}>Close<//>
        ${href && html`<${Button} variant="accent" icon="arrow-right" href=${href}>Open ${inSentence(recordLabel(row))}<//>`}
      `}
    >
      <${Facts} layout="rows" cols=${1} items=${items} />
    <//>
  `;
}

/**
 * `params` are the query the log is narrowed by (actor, action, record,
 * window, search). The page keeps `offset` in the address and passes it with
 * `onOffset`; a tab that embeds the table leaves both out and pages on its
 * own. `emptyTitle` / `emptyBody` / `emptyAction` say why the list is empty;
 * `emptyText` is the older one-line form. A page's Refresh bumps `refresh`;
 * `onLoading(bool)` tells it while rows already shown are being replaced and
 * `onLoaded(date)` when rows arrived. `peek` lets a row about a customer, an
 * order, an invoice or a server open that record's quick view first; leave
 * it off in a tab that sits on a page with a quick view of its own.
 */
export function ActivityTable(props) {
  return props.peek ? html`<${PeekingTable} ...${props} />` : html`<${ActivityRows} ...${props} />`;
}

function PeekingTable(props) {
  // A drawer action changes the log, so the table asks again.
  const [changed, setChanged] = useState(0);
  const { open, node } = useQuickView({ onChanged: () => setChanged((n) => n + 1) });
  return html`<${ActivityRows} ...${props} refresh=${(props.refresh || 0) + changed} open=${open} node=${node} />`;
}

function ActivityRows({
  params = {}, emptyText = 'No entries yet', emptyTitle, emptyBody, emptyAction, showResource = true,
  pageSize = PAGE, paged = true, offset: offsetProp, onOffset, refresh = 0, onLoading, onLoaded, open: peek, node,
}) {
  const [offsetState, setOffsetState] = useState(0);
  const offset = offsetProp ?? offsetState;
  const setOffset = onOffset || setOffsetState;
  const [open, setOpen] = useState(null);
  const me = useMe();
  const toggle = (r) => setOpen(open?.id === r.id ? null : r);
  const key = JSON.stringify(params);
  // A new query starts on its first page when the table pages on its own.
  useEffect(() => { if (offsetProp == null) setOffsetState(0); }, [key]);
  const list = useLoad(() => {
    const qs = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') qs.set(k, String(v));
    return staffApi.get(`staff/activity?${qs}`);
  }, [key, offset, refresh]);
  const rows = Array.isArray(list.data) ? list.data : [];
  useEffect(() => { onLoading?.(list.loading && Boolean(list.data)); }, [list.loading]);
  useEffect(() => { if (list.data) onLoaded?.(new Date()); }, [list.data]);

  // A row peeks at the record it names when the member's role may read it; any other row keeps its link, or opens its details.
  const peekRow = peek ? (kind, id, opts) => {
    const target = activityQuick(opts?.row);
    if (!target) return false;
    return peek(target.kind, target.id, { href: opts?.href || activityHref(opts.row, me) || undefined });
  } : null;

  return html`
    <div>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        emptyTitle=${emptyTitle || emptyText}
        emptyBody=${emptyBody}
        emptyAction=${emptyAction}
        emptyIcon="history"
        rowHref=${(r) => activityHref(r, me)}
        onRow=${toggle}
        stack=${true}
        quickView=${peekRow ? { kind: 'activity', open: peekRow } : undefined}
        rowClass=${(r) => `${open?.id === r.id ? 'is-selected' : ''}${activityHref(r, me) ? ' mcsh-staff-row--link' : ''}`}
        pagination=${paged ? { offset, limit: pageSize, count: rows.length, onPageChange: setOffset } : undefined}
        columns=${[
          // The entry first (what was done, to which record), then who did
          // it, the detail preview, and the time last, as every list orders
          // its columns; the drawer has the full timestamp.
          { key: 'action', label: 'Did', class: 'mcsh-staff-nowrap', render: (r) => {
            const changed = changeSummary(r.details);
            return html`<${ActionPill} action=${r.action} />${changed && html`<${RowSub} class="mcsh-staff-change">${changed}<//>`}`;
          } },
          ...(showResource ? [{ key: 'resource', label: 'To', hideBelow: 'md', class: 'mcsh-staff-nowrap', render: (r) => {
            const href = activityHref(r, me);
            return href ? html`<${Link} href=${href} class="mcsh-staff-link">${recordLabel(r)}<//>` : html`<span class="mcsh-quiet">${recordLabel(r)}</span>`;
          } }] : []),
          // The kit's who block, as every other list draws it: who__name's
          // fixed 22rem cap bounds the column in the table's sizing pass,
          // where RowTitle's `min(22rem, 100%)` counts as no cap at all.
          { key: 'actor', label: 'Who', render: (r) => {
            const name = r.actor_name || humanize(r.actor_type) || '—';
            return html`
            <span class="mcsh-staff-who mcsh-staff-who--static" title=${r.actor_name && r.actor_type ? `${r.actor_name} · ${humanize(r.actor_type)}` : name}>
              <${Avatar} text=${r.actor_name || r.actor_type} size=${24} tone=${ACTOR_TONE[r.actor_type] || 'muted'} />
              <span class="mcsh-staff-who__text"><span class="mcsh-staff-who__name">${whoName(name)}</span>${r.actor_name && r.actor_type && html`<span class="mcsh-staff-who__mail">${humanize(r.actor_type)}</span>`}</span>
            </span>`;
          } },
          { key: 'detail', label: 'Details', hideBelow: 'lg', fill: true, render: (r) => {
            const preview = detailPreview(r.details);
            return html`<span class="mcsh-quiet mcsh-xs mcsh-staff-preview" title=${preview || undefined}>${preview}${r.ip_address ? html`${preview ? ' · ' : ''}<code class="mcsh-staff-code" title="From this address">${r.ip_address}</code>` : ''}</span>`;
          } },
          { key: 'at', label: 'When', class: 'mcsh-staff-nowrap', render: (r) => html`<span title=${when(r.at)}>${ago(r.at)}</span>` },
          { key: 'more', label: '', interactive: true, shrink: true, render: (r) => html`
            <${IconButton} icon="chevron-right" label=${`Details of ${inSentence(actionWords(r.action))}`} class="mcsh-staff-row__toggle" aria-expanded=${open?.id === r.id ? 'true' : 'false'} onClick=${(e) => { e.stopPropagation(); toggle(r); }} />` },
        ]}
      />
      ${open && html`<${ActivityDrawer} row=${open} me=${me} onClose=${() => setOpen(null)} />`}
      ${node}
    </div>
  `;
}
