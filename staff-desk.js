/**
 * The desk's parts (`pages/staff-home.js` composes them): the tiles that say
 * what needs a person, the figures with their comparison, the one feed of
 * what happened and the latest alerts. The arithmetic is `lib/staff-desk.js`.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import {
  Button, DataTable, LoadError, Panel, RowSub, RowTitle, Stat, StatStrip, StatusPill, ago, cx, humanize, iconNode, when,
} from './staff-ui.js';
import { SEVERITY_STATUS } from '../lib/staff-desk.js';

const html = htm.bind(h);

/**
 * "Needs attention": a tile per queue, the ones with something to do first and
 * loud, the rest quiet. Until the member's role is known only the two tiles
 * every role has are drawn, as the shape of a figure.
 */
export function AttentionStrip({ tiles }) {
  return html`
    <${StatStrip} class="mcsh-staff-desk__attention">
      ${tiles.map((t) => html`
        <${Stat}
          key=${t.key}
          icon=${t.icon}
          label=${t.label}
          value=${t.value}
          sub=${t.sub}
          href=${t.href}
          tone=${t.tone}
          quiet=${!t.loud}
          loading=${t.value === undefined}
        />
      `)}
    <//>
  `;
}

/** The six figures for the period, each set against the one before it and drawn as a line under the number. */
export function FiguresStrip({ tiles, loading = false }) {
  return html`
    <${StatStrip} class="mcsh-staff-desk__figures">
      ${tiles.map((t) => html`
        <${Stat}
          key=${t.key}
          icon=${t.icon}
          label=${t.label}
          value=${t.value}
          sub=${t.sub}
          href=${t.href}
          delta=${t.delta}
          spark=${t.spark}
          tone="accent"
          loading=${loading}
        />
      `)}
    <//>
  `;
}

/** The icon of a feed or alert row, in the tone of what it is about. */
function FeedIcon({ icon, tone }) {
  return html`<span class=${cx('mcsh-staff-feed__icon', `is-${tone || 'muted'}`)}>${iconNode(icon, 14)}</span>`;
}

/**
 * Orders, staff actions, notices and fired alerts as one list, newest first.
 * `failures` is `[{ source, message, retry }]`: a source that did not load
 * says so in a row of its own and the rest of the feed still draws.
 */
export function LatestFeed({ items, failures = [], loading = false, footer }) {
  return html`
    <${Panel} icon="history" title="Latest across the brand" subtitle="Orders, staff actions, notices and alerts, newest first" flush footer=${footer}>
      ${failures.map((f) => html`<${LoadError} key=${f.source} message=${`Could not load ${f.source} · ${f.message}`} onRetry=${f.retry} />`)}
      <${DataTable}
        stack=${false}
        keyboard=${false}
        loading=${loading}
        rows=${items}
        rowKey=${(r) => r.key}
        rowHref=${(r) => r.href}
        emptyIcon="history"
        emptyTitle="Nothing has happened yet"
        emptyBody="Orders, staff actions, notices and alerts land here as they happen."
        columns=${[
          {
            key: 'what',
            label: 'What happened',
            fill: true,
            render: (r) => html`
              <div class="mcsh-staff-feed">
                <${FeedIcon} icon=${r.icon} tone=${r.tone} />
                <div class="mcsh-staff-cell">
                  <${RowTitle} class="mcsh-staff-preview">${r.title}<//>
                  ${r.sub && html`<${RowSub} class="mcsh-staff-preview">${r.sub}<//>`}
                </div>
              </div>`,
          },
          { key: 'at', label: 'When', align: 'right', shrink: true, render: (r) => html`<span title=${when(r.at)}>${ago(r.at)}</span>` },
        ]}
      />
    <//>
  `;
}

/** The newest fired alerts, an unread one in bold; billing and up are offered the way to set one up. */
export function LatestAlerts({ items, loading = false, canSetUp = false }) {
  return html`
    <${Panel}
      icon="bell"
      title="Latest alerts"
      subtitle="What the alert rules caught"
      flush
      action=${html`<${Button} href="/staff/alerts" size="sm" variant="ghost" iconRight="arrow-right">Open alerts<//>`}
    >
      <${DataTable}
        stack=${false}
        keyboard=${false}
        loading=${loading}
        rows=${items}
        rowHref=${(a) => a.href || '/staff/alerts'}
        rowClass=${(a) => (a.read ? '' : 'is-unread')}
        emptyIcon="bell"
        emptyTitle="No alerts have fired"
        emptyBody=${canSetUp ? 'An alert rule tells you when a queue or a figure crosses a line you set.' : 'Billing, admin and owner members set up the alert rules.'}
        emptyAction=${canSetUp && html`<${Button} href="/staff/alerts?tab=rules" size="sm" icon="plus">Set up an alert<//>`}
        columns=${[
          {
            key: 'alert',
            label: 'Alert',
            fill: true,
            render: (a) => html`
              <div class="mcsh-staff-cell">
                <${RowTitle} class=${cx('mcsh-staff-preview', !a.read && 'mcsh-staff-desk__unread')}>${a.title}<//>
                <${RowSub} class="mcsh-staff-preview">${a.rule_name || 'A rule that was deleted'}<//>
              </div>`,
          },
          { key: 'severity', label: 'Severity', shrink: true, hideBelow: 'md', render: (a) => html`<${StatusPill} status=${SEVERITY_STATUS[a.severity] || 'info'} label=${humanize(a.severity || 'info')} size="sm" />` },
          { key: 'at', label: 'When', align: 'right', shrink: true, render: (a) => html`<span title=${when(a.created_at)}>${ago(a.created_at)}</span>` },
        ]}
      />
    <//>
  `;
}
