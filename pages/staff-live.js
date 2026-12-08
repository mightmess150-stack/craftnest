/**
 * Live: the visitors with the site open, counted until 5 minutes after their last tab closes.
 *
 * One request, `GET staff/live`, every five seconds (the poll rests while the
 * tab is hidden). The page reads top to bottom as the question a shift lead
 * asks: how many are here and how is the day going (tiles), where are they
 * and how far along (the map and its stage strip), what are they looking at
 * and where did they come from (the ranked lists), what sold and which
 * servers are busy, and the table of every visitor, which is also the
 * accessible equivalent of the map.
 *
 * Nothing here ticks the whole page: "Updated Ns ago" and each visitor's
 * "On site" clock are small parts with a clock of their own, so a second
 * passing re-renders a handful of words and never the map.
 */
import { h } from '../vendor/preact.mjs';
import { useMemo, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { can, fetchMe, useMe } from '../lib/staff-view.js';
import { LiveMap, STAGES, STAGE_LABEL, placeable } from '../components/staff-live-map.js';
import { ChannelPill } from '../components/staff-attribution.js';
import { channelLabel, liveChannels } from '../lib/staff-acquisition.js';
import {
  BarList,
  Callout,
  DataTable,
  LiveIndicator,
  LoadError,
  Panel,
  RowSub,
  RowTitle,
  StaffGate,
  StaffPage,
  StaffWait,
  Stat,
  StatStrip,
  StatusPill,
  ago,
  money,
  num,
  toDate,
  useLoad,
  usePoll,
  useNow,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const POLL_MS = 5000;
const TABLE_ROWS = 10;
const EMPTY_MAP = 'Nobody has your site open right now. Visitors show here within seconds of arriving.';

/** The stage as a `StatusPill` takes it: the status carries the tone, the label the word. */
const STAGE_PILL = {
  browsing: { status: 'info', label: STAGE_LABEL.browsing },
  cart: { status: 'pending', label: STAGE_LABEL.cart },
  checkout: { status: 'active', label: STAGE_LABEL.checkout },
  purchased: { status: 'closed', label: STAGE_LABEL.purchased },
};

const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const count = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

/** "45s", "3m 12s", "1h 4m": a stay on the site, to the second while it is short. */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const hrs = Math.floor(m / 60);
  return hrs < 48 ? `${hrs}h ${String(m % 60).padStart(2, '0')}m` : `${Math.floor(hrs / 24)}d`;
}

/** "Updated 4s ago", counting each second; the exact time is its tooltip. */
function UpdatedAgo({ at }) {
  const now = useNow(1000);
  if (!at) return html`<span class="mcsh-staff-fresh is-slot" aria-hidden="true"></span>`;
  const s = Math.max(0, Math.floor((now - at.getTime()) / 1000));
  const text = s < 2 ? 'Updated just now' : s < 60 ? `Updated ${s}s ago` : `Updated ${ago(at, now)}`;
  return html`<span class="mcsh-staff-fresh" title=${when(at)} aria-live="off">${text}</span>`;
}

/**
 * How long a visitor has been on the site, counted from the server's own
 * clock at the time of the answer plus what has passed here since, so a
 * browser clock that is off does not show a stay in the future.
 */
function OnSite({ since, at, received }) {
  const now = useNow(1000);
  const start = toDate(since)?.getTime();
  const server = toDate(at)?.getTime();
  if (!Number.isFinite(start)) return html`<span class="mcsh-quiet">—</span>`;
  const base = Number.isFinite(server) ? server - start : Date.now() - start;
  const elapsed = base + (received ? now - received : 0);
  return html`<span class="mcsh-staff-nowrap" title=${`Arrived ${when(since)}`}>${clock(elapsed / 1000)}</span>`;
}

function Place({ visitor }) {
  const city = visitor.city || '';
  const country = visitor.country || '';
  const title = city || country || 'Unknown place';
  return html`
    <span class="mcsh-staff-cell">
      <${RowTitle}>${title}<//>
      ${city && country && html`<${RowSub}>${country}<//>`}
    </span>
  `;
}

function PageCell({ visitor }) {
  const pill = STAGE_PILL[visitor.stage] || STAGE_PILL.browsing;
  return html`
    <span class="mcsh-staff-cell">
      <${RowTitle} title=${visitor.page || '/'}><span class="mcsh-mono">${visitor.page || '/'}</span><//>
      <span><${StatusPill} status=${pill.status} label=${pill.label} size="sm" /></span>
    </span>
  `;
}

/** The stage strip under the map: the legend for the dots, and what each stage holds right now. */
function StageStrip({ stages, loading }) {
  return html`
    <ul class="mcsh-staff-stages" aria-label="Visitors by stage">
      ${STAGES.map((stage) => html`
        <li key=${stage} class=${`mcsh-staff-stages__item is-${stage}`}>
          <span class="mcsh-staff-stages__dot" aria-hidden="true"></span>
          <span class="mcsh-staff-stages__label">${STAGE_LABEL[stage]}</span>
          <strong class="mcsh-staff-stages__n">${loading ? '—' : num(count(stages?.[stage]))}</strong>
        </li>
      `)}
    </ul>
  `;
}

function Tiles({ data, loading, me }) {
  const stages = data?.stages || {};
  const closing = count(stages.cart) + count(stages.checkout);
  const latest = list(data?.recent_orders)[0];
  const orders = count(data?.orders_today);
  const players = data?.players_online;
  const showPlayers = players != null && players !== '' && Number.isFinite(Number(players));
  return html`
    <${StatStrip} cols=${showPlayers ? 5 : 4}>
      <${Stat} icon="users" tone="accent" label="Visitors now" value=${num(data?.visitors_now)} sub=${closing ? `${num(closing)} in cart or checkout` : 'None in cart or checkout'} loading=${loading} />
      <${Stat} icon="activity" label="Sessions today" value=${num(data?.sessions_today)} sub="Visits so far today" loading=${loading} />
      <${Stat} icon="package" label="Orders today" value=${num(orders)} sub=${latest ? `Latest ${ago(latest.created_at)}` : 'None yet today'} href="/staff/orders" loading=${loading} />
      <${Stat} icon="coins" label="Revenue today" value=${money(data?.revenue_today, data?.currency)} sub=${data?.currency ? `Paid in ${String(data.currency).toUpperCase()}` : 'Paid so far today'} loading=${loading} />
      ${showPlayers && html`<${Stat} icon="gamepad-2" label="Players online" value=${num(players)} sub="On customer servers" href=${can(me, 'tier2') ? '/staff/servers' : undefined} loading=${loading} />`}
    <//>
  `;
}

function RankedCard({ icon, title, subtitle, items, loading }) {
  return html`
    <${Panel} icon=${icon} title=${title} subtitle=${subtitle}>
      ${loading
        ? html`<div class="mcsh-skel mcsh-staff-live__skel" aria-hidden="true"></div>`
        : html`<${BarList} items=${items} empty="Nobody to count yet" />`}
    <//>
  `;
}

function OrdersCard({ orders, loading }) {
  return html`
    <${Panel} icon="package" title="Recent orders" subtitle="Paid for, newest first" flush=${true}>
      <${DataTable}
        compact
        loading=${loading}
        rows=${orders}
        rowKey=${(o) => o.id}
        rowHref=${(o) => (o.id != null ? `/staff/orders/${o.id}` : null)}
        emptyIcon="package"
        emptyTitle="No paid orders yet"
        emptyBody="Orders show here as customers pay."
        columns=${[
          { key: 'number', label: 'Order', fill: true, render: (o) => html`<span class="mcsh-staff-cell"><${RowTitle}>${o.number || `Order ${o.id ?? ''}`}<//><${RowSub}>${o.product || '—'}<//></span>` },
          { key: 'customer', label: 'Customer', hideBelow: 'md', render: (o) => html`<span class="mcsh-staff-live__clip" title=${o.customer || ''}>${o.customer || '—'}</span>` },
          { key: 'amount', label: 'Amount', align: 'num', render: (o) => money(o.amount, o.currency) },
          { key: 'at', label: 'Placed', align: 'num', class: 'mcsh-staff-nowrap', render: (o) => html`<span title=${when(o.created_at)}>${ago(o.created_at)}</span>` },
        ]}
      />
    <//>
  `;
}

function ServersCard({ servers }) {
  return html`
    <${Panel} icon="server" title="Busiest servers" subtitle="Most players connected" flush=${true}>
      <${DataTable}
        compact
        rows=${servers}
        rowKey=${(s) => s.uuid}
        rowHref=${(s) => (s.uuid ? `/staff/servers/${s.uuid}` : null)}
        columns=${[
          { key: 'name', label: 'Server', fill: true, render: (s) => html`<span class="mcsh-staff-cell"><${RowTitle}>${s.name || String(s.uuid || '').slice(0, 8)}<//>${s.node_name && html`<${RowSub} mono>${s.node_name}<//>`}</span>` },
          { key: 'players', label: 'Players', align: 'num', render: (s) => num(s.players) },
        ]}
      />
    <//>
  `;
}

function VisitorsTable({ visitors, data, received, offset, onPage, loading }) {
  const withSource = visitors.some((v) => v.source);
  const withChannel = visitors.some((v) => v.channel);
  const sorted = useMemo(
    () => visitors.map((v) => [toDate(v.since)?.getTime() || 0, v]).sort((a, b) => b[0] - a[0]).map(([, v]) => v),
    [visitors],
  );
  const rows = sorted.slice(offset, offset + TABLE_ROWS);
  return html`
    <${Panel} icon="users" title="Visitors" subtitle="Everyone on the map, newest arrivals first" flush=${true}>
      <${DataTable}
        stack=${true}
        loading=${loading}
        rows=${rows}
        rowKey=${(v) => v.id}
        pagination=${{ offset, limit: TABLE_ROWS, total: sorted.length, onPageChange: onPage }}
        emptyIcon="globe"
        emptyTitle="Nobody on the map"
        emptyBody="Visitors with a known place are listed here as they arrive."
        columns=${[
          { key: 'place', label: 'Location', fill: true, render: (v) => html`<${Place} visitor=${v} />` },
          { key: 'page', label: 'Page', render: (v) => html`<${PageCell} visitor=${v} />` },
          ...(withSource ? [{ key: 'source', label: 'Source', hideBelow: 'md', render: (v) => v.source || '—' }] : []),
          ...(withChannel ? [{ key: 'channel', label: 'Channel', hideBelow: 'md', render: (v) => html`<${ChannelPill} channel=${v.channel} />` }] : []),
          { key: 'since', label: 'On site', align: 'num', class: 'mcsh-staff-nowrap', render: (v) => html`<${OnSite} since=${v.since} at=${data?.at} received=${received} />` },
        ]}
      />
    <//>
  `;
}

export function StaffLivePage() {
  // useMe() misses a `me` that lands between its first render and its effect; fetchMe() joins the same request.
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  // A member the API could not name is left to the route's own answer.
  const allowed = me ? can(me, 'tier1') : !meLate.loading;
  const waiting = !me && meLate.loading;
  const poll = usePoll(() => staffApi.get('staff/live'), { interval: POLL_MS, enabled: allowed, key: 'live:now' });
  const [offset, setOffset] = useState(0);
  const data = poll.data;
  const loading = poll.loading && !data;
  const visitors = useMemo(() => list(data?.visitors), [data]);
  const total = count(data?.visitors_now) || visitors.length;
  const placed = placeable(visitors).length;
  const received = poll.updatedAt ? poll.updatedAt.getTime() : 0;
  const live = Boolean(data) && !poll.error;
  const quiet = Boolean(data) && count(data.visitors_now) === 0 && visitors.length === 0;
  // A server that predates channels sends none, and a card that said nobody came by any channel would be wrong.
  const hasChannels = !data || Array.isArray(data.channels);
  const pageOffset = offset >= visitors.length ? 0 : offset;

  if (!allowed && !waiting) {
    return html`
      <${StaffPage} icon="activity" title="Live" subtitle="Visitors with your site open">
        <${Callout} tone="info" icon="lock" compact>The Live page opens for Tier 1 support and higher.<//>
      <//>
    `;
  }

  return html`
    <${StaffPage}
      icon="activity"
      title="Live"
      subtitle="Visitors with your site open"
      badge=${html`<${LiveIndicator} live=${live} />`}
      actions=${html`<${UpdatedAgo} at=${poll.updatedAt} />`}
      onRefresh=${poll.reload}
    >
      ${poll.error && !data && html`<${LoadError} message=${poll.error} onRetry=${poll.reload} />`}
      ${poll.error && data && html`<${Callout} tone="warn" icon="alert-triangle" compact>Could not refresh the live view · ${poll.error}. The figures below are the last ones we got.<//>`}

      <${StaffGate} ready=${!waiting && !poll.loading} wait=${html`<${StaffWait} tiles=${4} rows=${5} height="3rem" toolbar=${false} />`}>
      <${Tiles} data=${data} loading=${loading || waiting} me=${me} />

      <${Panel} icon="globe" title="Right now"
        subtitle=${data ? `${num(total)} visitor${total === 1 ? '' : 's'} with your site open${placed < total && total > 0 ? ` · ${num(placed)} with a known place` : ''}` : 'Where visitors are and how far along they are'}
      >
        <${LiveMap} visitors=${visitors} total=${total} empty=${quiet ? EMPTY_MAP : ''} />
        <${StageStrip} stages=${data?.stages} loading=${loading} />
      <//>

      <div class=${hasChannels ? 'mcsh-staff-live__trio mcsh-staff-live__trio--four' : 'mcsh-staff-live__trio'}>
        <${RankedCard} icon="file-text" title="Top pages" subtitle="What visitors are on now" loading=${loading}
          items=${list(data?.top_pages).map((p) => ({ label: p.path || '/', value: count(p.visitors) }))} />
        <${RankedCard} icon="link" title="Sources" subtitle="Where they came from" loading=${loading}
          items=${list(data?.sources).map((s) => ({ label: s.source || 'Direct', value: count(s.visitors) }))} />
        ${hasChannels && html`
          <${RankedCard} icon="compass" title="Channels" subtitle="The kind of traffic they are" loading=${loading}
            items=${liveChannels(data).map((c) => ({ label: channelLabel(c.channel), value: count(c.visitors) }))} />
        `}
        <${RankedCard} icon="monitor" title="Devices" subtitle="What they use" loading=${loading}
          items=${list(data?.devices).map((d) => ({ label: d.device || 'Unknown', value: count(d.visitors) }))} />
      </div>

      <div class="mcsh-staff-grid mcsh-staff-grid--pair mcsh-staff-live__pair">
        <${OrdersCard} orders=${list(data?.recent_orders)} loading=${loading} />
        ${list(data?.busiest_servers).length > 0 && html`<${ServersCard} servers=${list(data.busiest_servers)} />`}
      </div>

      <${VisitorsTable} visitors=${visitors} data=${data} received=${received} offset=${pageOffset} onPage=${setOffset} loading=${loading} />
      <//>
    <//>
  `;
}
