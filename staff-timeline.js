/**
 * A customer's timeline: staff actions, sign-ins, invoices, payments and
 * tickets on one line, newest first. The Activity tab on the customer hub.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { actionTone, actionWords } from './staff-activity-table.js';
import { SkeletonRows } from './skeleton.js';
import { useUrlFilters } from '../lib/staff-view.js';
import { Button, EmptyState, Inline, LoadError, Panel, Segmented, Toolbar, ago, humanize, money, useLoad, when } from './staff-ui.js';

const html = htm.bind(h);

const KINDS = [
  { value: 'all', label: 'Everything' },
  { value: 'audit', label: 'Staff actions' },
  { value: 'money', label: 'Money' },
  { value: 'ticket', label: 'Tickets' },
  { value: 'login', label: 'Sign-ins' },
];

/** The kind filter lives in the address beside the hub's `tab`, like every list filter. */
const FILTERS = { kind: 'all' };

/** What the empty state says when a kind filter, not the customer, is the reason. */
const NONE_OF_KIND = {
  audit: 'No staff actions yet',
  money: 'No invoices, payments or refunds yet',
  ticket: 'No tickets yet',
  login: 'No sign-ins yet',
};

const ICON = { audit: 'shield', login: 'log-in', invoice: 'receipt', payment: 'banknote', refund: 'coins', credit_add: 'wallet', credit_deduct: 'wallet', ticket: 'inbox' };

/** The API links an event to the order, invoice or ticket it came from; name it. */
function linkNoun(href) {
  if (/\/staff\/inbox\//.test(href)) return 'ticket';
  if (/\/staff\/invoices\//.test(href)) return 'invoice';
  if (/\/staff\/orders\//.test(href)) return 'order';
  return 'record';
}

function inKind(event, kind) {
  if (kind === 'all') return true;
  if (kind === 'money') return ['invoice', 'payment', 'refund', 'credit_add', 'credit_deduct'].includes(event.kind);
  return event.kind === kind;
}

/**
 * The line's title, worded as the activity page words it: an audit action
 * through the same `actionWords` ("Service ordered"), any other event's title
 * as the API wrote it with its first letter raised.
 */
function headline(e) {
  if (e.kind === 'audit') return actionWords(e.title);
  const s = String(e.title || '').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Event';
}

function detailLine(e) {
  const d = e.detail;
  if (!d || typeof d !== 'object') return '';
  if (e.kind === 'invoice' || e.kind === 'payment') return `${money(d.total, d.currency)}${d.status ? ` · ${humanize(d.status)}` : ''}`;
  if (['refund', 'credit_add', 'credit_deduct'].includes(e.kind)) return `${money(d.amount, d.currency)}${d.gateway ? ` · ${d.gateway}` : ''}`;
  if (e.kind === 'login') return [d.ip, d.client].filter(Boolean).join(' · ');
  if (e.kind === 'ticket') return [d.department, d.priority].filter(Boolean).map(humanize).join(' · ');
  return Object.entries(d).filter(([, v]) => v != null && v !== '').slice(0, 4).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'object' ? JSON.stringify(v) : typeof v === 'boolean' ? (v ? 'yes' : 'no') : v}`).join(' · ');
}

/** One line of the timeline: what happened, who did it and when, and the record it came from. */
function TimelineItem({ event: e }) {
  return html`
    <li class=${`mcsh-staff-timeline__item is-${e.actor_type || 'system'}`}>
      <span class=${`mcsh-staff-timeline__dot mcsh-staff-timeline__dot--${e.kind === 'audit' ? actionTone(e.title) : e.kind === 'payment' ? 'accent' : e.kind === 'ticket' ? 'warn' : 'muted'}`}><${Icon} name=${ICON[e.kind] || 'circle'} size=${12} /></span>
      <div class="mcsh-staff-timeline__body">
        <div class="mcsh-staff-timeline__head">
          <strong>${headline(e)}</strong>
          <span class="mcsh-quiet mcsh-xs" title=${when(e.at)}>${e.actor ? `${e.actor} · ` : ''}${ago(e.at)}</span>
        </div>
        ${detailLine(e) && html`<span class="mcsh-quiet mcsh-xs">${detailLine(e)}</span>`}
        ${e.link && html`<${Inline}><${Button} size="sm" variant="quiet" href=${e.link} iconRight="chevron-right">Open the ${linkNoun(e.link)}<//><//>`}
      </div>
    </li>
  `;
}

/**
 * The newest few events, for the customer's Overview: the same lines as the
 * Activity tab, cut to `limit`, with a button that opens the tab. Tier 3
 * support and up read the route, so the page leaves this out below that.
 */
export function RecentActivity({ customerId, limit = 3, onAll }) {
  const feed = useLoad(() => staffApi.get(`staff/customers/${customerId}/activity?limit=10`), [customerId]);
  const events = (feed.data?.events || []).slice(0, limit);
  return html`
    <${Panel} icon="history" title="Recent activity" subtitle=${`The latest ${limit} things staff, the customer and billing did`} flush=${true}
      action=${onAll && html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" onClick=${onAll}>All activity<//>`}>
      ${feed.error && html`<${LoadError} message=${feed.error} onRetry=${feed.reload} />`}
      ${feed.loading && !feed.data && !feed.error && html`<${SkeletonRows} rows=${limit} height="2.75rem" panel=${false} />`}
      ${feed.data && events.length === 0 && html`<${EmptyState} compact icon="history" title="No activity yet" body="Sign-ins, invoices, tickets and staff actions land here as they happen." />`}
      ${events.length > 0 && html`
        <ol class="mcsh-staff-timeline">
          ${events.map((e, i) => html`<${TimelineItem} key=${`${e.kind}-${i}-${e.at}`} event=${e} />`)}
        </ol>
      `}
    <//>
  `;
}

export function CustomerTimeline({ customerId }) {
  const { filters, update, reset } = useUrlFilters(FILTERS);
  const kind = KINDS.some((k) => k.value === filters.kind) ? filters.kind : 'all';
  const feed = useLoad(() => staffApi.get(`staff/customers/${customerId}/activity`), [customerId]);
  const all = feed.data?.events || [];
  const events = all.filter((e) => inKind(e, kind));
  const counts = KINDS.reduce((acc, k) => ({ ...acc, [k.value]: all.filter((e) => inKind(e, k.value)).length }), {});
  const filtered = kind !== 'all' && all.length > 0;

  return html`
    <${Panel} icon="history" title="Activity" subtitle="What staff did, what the customer did, what billing and support recorded" flush=${true}>
      <${Toolbar} count=${feed.loading && all.length === 0 ? undefined : events.length} countLabel=${events.length === 1 ? 'event' : 'events'}>
        <${Segmented} ariaLabel="Kind" value=${kind} onChange=${(v) => update({ kind: v })} options=${KINDS.map((k) => ({ ...k, count: counts[k.value] }))} />
      <//>
      ${feed.error && html`<${LoadError} message=${feed.error} onRetry=${feed.reload} />`}
      ${feed.loading && all.length === 0 && !feed.error && html`<${SkeletonRows} rows=${4} height="2.75rem" panel=${false} />`}
      ${!feed.loading && !feed.error && events.length === 0 && html`
        <${EmptyState}
          icon="history"
          title=${filtered ? NONE_OF_KIND[kind] : 'No activity yet'}
          body=${filtered ? `${all.length} other ${all.length === 1 ? 'event is' : 'events are'} hidden by the kind filter.` : 'Sign-ins, invoices, tickets and staff actions land here as they happen.'}
          action=${filtered ? html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filter<//>` : null}
        />`}
      ${events.length > 0 && html`
        <ol class="mcsh-staff-timeline">
          ${events.map((e, i) => html`<${TimelineItem} key=${`${e.kind}-${i}-${e.at}`} event=${e} />`)}
        </ol>
      `}
    <//>
  `;
}
