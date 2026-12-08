/**
 * Support analytics: how fast the team answers, how well, and where it is stuck.
 *
 * The page reads `chat/staff/analytics` for a period and the period before
 * it (the picker's compare mode). "Right now" is the queue as the inbox
 * shows it, each tile a link into that view; under it six figures for the
 * period with how each moved, then the charts (conversations by day, opened
 * against closed, how fast the first reply came, how old the backlog is,
 * ratings, channels, the busiest hours) and two tables (agents and
 * departments) that sort in the browser. Tier 3 support and every role above
 * it open it; below that the page says so and asks the API nothing.
 *
 * The route reads at most 366 days. A longer range, or All time, is held to
 * the last 366 days ending where the range ends, and the page says so.
 */
import { h } from '../vendor/preact.mjs';
import { useRef } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { can, useMe } from '../lib/staff-view.js';
import { isoDay, parseDay } from '../lib/staff-period.js';
import { ANALYTICS_ROLES_NOTE } from '../lib/staff-tickets.js';
import { SkeletonRows } from '../components/skeleton.js';
import {
  Avatar,
  BarList,
  Callout,
  DataTable,
  Heatmap,
  LoadError,
  Meter,
  Panel,
  PeriodPicker,
  RowTitle,
  StaffGate,
  StaffPage,
  StaffSection,
  StaffWait,
  Stat,
  StatStrip,
  TrendChart,
  ago,
  compact,
  departmentName,
  duration,
  num,
  periodDefaults,
  rangeText,
  resolvePeriod,
  toDate,
  useDepartments,
  usePoll,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const POLL_MS = 60000;
const MAX_DAYS = 366;
const DAY_MS = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The query the route takes for a period, and whether the range had to be shortened to fit it. */
export function analyticsQuery(filters, now = new Date()) {
  const r = resolvePeriod(filters, now);
  let { from, to } = r;
  let held = false;
  if (!from || (r.days || 0) > MAX_DAYS) {
    held = true;
    const end = parseDay(to);
    from = isoDay(new Date(end.getTime() - (MAX_DAYS - 1) * DAY_MS));
  }
  // A custom comparison belongs to the range it was picked for; a held range compares with the span before it.
  const mode = held && r.compareMode === 'custom' ? 'previous' : r.compareMode;
  const params = new URLSearchParams({ from, to, compare: mode });
  if (mode === 'custom' && r.compare) {
    params.set('compare_from', r.compare.from);
    params.set('compare_to', r.compare.to);
  }
  return { query: params.toString(), held, from, to, compare: mode === 'custom' ? r.compare : null, resolved: r };
}

/** "21 Sep", "Week of 21 Sep", "Sep 2026": an x of the chart as the bucket names it. */
function xLabel(bucket) {
  return (x) => {
    const d = parseDay(String(x));
    if (!d) return String(x ?? '');
    const day = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
    if (bucket === 'month') return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    return bucket === 'week' ? `Week of ${day}` : day;
  };
}

/** The first day of the week or month a day falls in. */
function bucketStart(day, bucket) {
  const d = parseDay(day);
  if (!d) return day;
  if (bucket === 'month') return isoDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)));
  return isoDay(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS));
}

/** The route answers a row per day; a long range is summed into weeks or months so the chart stays readable. */
export function rollUp(rows, bucket) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object');
  const keyed = bucket === 'week' || bucket === 'month';
  const groups = new Map();
  for (const r of list) {
    const x = keyed ? bucketStart(r.day, bucket) : String(r.day);
    const g = groups.get(x) || { x, chat: 0, email: 0, closed: 0 };
    g.chat += Number(r.chat) || 0;
    g.email += Number(r.email) || 0;
    g.closed += Number(r.closed) || 0;
    groups.set(x, g);
  }
  return [...groups.values()].map((g) => ({ ...g, opened: g.chat + g.email }));
}

const pct = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Math.round(Number(v) * 10) / 10}%`);
const stars = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Math.round(Number(v) * 10) / 10} of 5`);
const minutes = (m) => {
  const n = Number(m);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return n >= 60 && n % 60 === 0 ? `${n / 60} h` : `${Math.round(n)} min`;
};
const secs = (s) => (s == null || !Number.isFinite(Number(s)) ? '—' : duration(s) || '—');

function shareOf(count, total) {
  const n = Number(count);
  return total > 0 && Number.isFinite(n) ? `${Math.round((n / total) * 100)}%` : undefined;
}

export function StaffSupportAnalyticsPage() {
  const me = useMe();
  const reads = Boolean(me) && can(me, 'support');
  const departments = useDepartments();
  const defaults = useRef(periodDefaults()).current;
  const { filters, update } = useUrlFilters(defaults);
  const asked = analyticsQuery(filters);
  const key = asked.query;
  const poll = usePoll(async () => ({ key, body: await staffApi.get(`chat/staff/analytics?${key}`) }), { interval: POLL_MS, enabled: reads, key: `analytics:${key}` });

  // A new period keeps the last one on screen until its answer lands, then the figures change in place.
  const d = poll.data ? poll.data.body : null;
  const before = d?.previous || null;
  const loading = reads && !d && !poll.error;
  const bucket = d?.period?.bucket || asked.resolved.bucket;
  const days = rollUp(d?.by_day, bucket);

  // A person who is not allowed gets the sentence, and the page asks the API nothing.
  if (me && !reads) {
    return html`
      <${StaffPage} icon="bar-chart" title="Support analytics" subtitle="How the team is doing" back=${{ href: '/staff/inbox', label: 'Inbox' }}>
        <${Callout} tone="info" icon="lock" compact>${ANALYTICS_ROLES_NOTE}<//>
      <//>
    `;
  }

  const now = d?.right_now || {};
  const tiles = [
    html`<${Stat} key="waiting" icon="clock" tone="warn" label="Waiting" value=${now.waiting} loading=${loading} quiet=${d != null && !now.waiting}
      sub=${now.oldest_waiting_seconds != null && now.waiting ? `Oldest ${secs(now.oldest_waiting_seconds)}` : 'Unassigned, no reply yet'} href="/staff/inbox" />`,
    html`<${Stat} key="open" icon="activity" tone="info" label="Open" value=${now.open} loading=${loading}
      sub="Still being worked" href="/staff/inbox?view=open" />`,
    html`<${Stat} key="hold" icon="pause" tone="muted" label="On hold" value=${now.on_hold} loading=${loading} quiet=${d != null && !now.on_hold}
      sub="Parked for someone else" href="/staff/inbox?view=hold" />`,
    html`<${Stat} key="late" icon="alert-triangle" tone="danger" label="Past SLA" value=${now.past_sla} loading=${loading} quiet=${d != null && !now.past_sla}
      sub=${now.past_sla ? 'Reply or resolution late' : 'Every target is met'} href="/staff/inbox?view=open&late=1" />`,
    html`<${Stat} key="escalated" icon="arrow-up" tone="warn" label="Escalated" value=${now.escalated_waiting} loading=${loading} quiet=${d != null && !now.escalated_waiting}
      sub="Passed up, unclaimed" href="/staff/inbox?view=escalated" />`,
    html`<${Stat} key="online" icon="users" tone="accent" label="Agents online" value=${now.agents_online} loading=${loading} quiet=${d != null && !now.agents_online}
      sub="On the console now" />`,
  ];

  const kpis = [
    html`<${Stat} key="opened" icon="inbox" tone="info" label="Opened" value=${d ? num(d.opened) : undefined} loading=${loading}
      delta=${before ? { current: d?.opened, previous: before.opened } : undefined} sub="Opened in the period" />`,
    html`<${Stat} key="closed" icon="check-circle" tone="accent" label="Closed" value=${d ? num(d.closed) : undefined} loading=${loading}
      delta=${before ? { current: d?.closed, previous: before.closed } : undefined} sub="Whenever they opened" />`,
    html`<${Stat} key="first" icon="timer" tone="muted" label="First reply" value=${d ? secs(d.first_reply?.median) : undefined} loading=${loading}
      delta=${before ? { current: d?.first_reply?.median, previous: before.first_reply?.median, invert: true } : undefined}
      sub=${d ? `Median · 90% within ${secs(d.first_reply?.p90)}` : ''} />`,
    html`<${Stat} key="resolution" icon="clock" tone="muted" label="Resolution" value=${d ? secs(d.resolution?.median) : undefined} loading=${loading}
      delta=${before ? { current: d?.resolution?.median, previous: before.resolution?.median, invert: true } : undefined}
      sub=${d ? `Median · 90% within ${secs(d.resolution?.p90)}` : ''} />`,
    html`<${Stat} key="ontime" icon="check" tone="accent" label="Replied on time" value=${d ? pct(d.first_reply?.on_time_pct) : undefined} loading=${loading}
      delta=${before ? { current: d?.first_reply?.on_time_pct, previous: before.first_reply?.on_time_pct } : undefined} sub="Reply targets kept" />`,
    html`<${Stat} key="rating" icon="star" tone="warn" label="Rating" value=${d ? stars(d.csat?.average) : undefined} loading=${loading}
      delta=${before ? { current: d?.csat?.average, previous: before.csat?.average } : undefined}
      sub=${d ? `${num(d.csat?.count ?? 0)} rating${Number(d.csat?.count) === 1 ? '' : 's'}` : ''} />`,
  ];

  const totalChat = days.reduce((n, r) => n + r.chat, 0);
  const totalEmail = days.reduce((n, r) => n + r.email, 0);
  const replyTotal = (d?.first_reply_buckets || []).reduce((n, b) => n + (Number(b.count) || 0), 0);
  const backlogTotal = (d?.backlog_by_age || []).reduce((n, b) => n + (Number(b.count) || 0), 0);
  const ratingTotal = (d?.csat?.distribution || []).reduce((n, b) => n + (Number(b.count) || 0), 0);
  const label = xLabel(bucket);
  const unit = bucket === 'month' ? 'month' : bucket === 'week' ? 'week' : 'day';
  const periodText = rangeText(asked.from, asked.to);
  const comparedText = asked.compare ? ` against ${rangeText(asked.compare.from, asked.compare.to)}` : d?.compare ? ` against ${rangeText(d.compare.from, d.compare.to)}` : '';

  return html`
    <${StaffPage} icon="bar-chart" title="Support analytics" subtitle="How fast the team answers, how well, and where it is stuck"
      back=${{ href: '/staff/inbox', label: 'Inbox' }}
      onRefresh=${() => poll.reload()} updatedAt=${poll.updatedAt}
      actions=${html`<${PeriodPicker} value=${filters} onChange=${(patch) => update(patch)} allowCompare ariaLabel="Period" />`}
    >
      ${poll.error && html`<${LoadError} message=${poll.error} onRetry=${poll.reload} />`}
      ${asked.held && html`<${Callout} tone="warn" compact>This page reads at most ${MAX_DAYS} days, so it shows ${rangeText(asked.from, asked.to)}.<//>`}
      ${d?.truncated && html`<${Callout} tone="warn" compact title="A very busy period">More than 20,000 tickets fall in this period, so the times and ratings read the newest 20,000. The counts are exact.<//>`}

      <${StaffGate} ready=${reads && !poll.loading} wait=${html`<${StaffWait} tiles=${6} rows=${5} height="3rem" toolbar=${false} />`}>
      <${StaffSection} icon="activity" title="Right now" description="The queue as the inbox shows it. Each tile opens its view." />
      <${StatStrip} cols=${6}>${tiles}<//>

      <${StaffSection} icon="bar-chart" title="This period" description=${`${periodText}${comparedText}`} />
      <${StatStrip} cols=${6}>${kpis}<//>

      ${!d && !poll.error && html`<${Panel}><${SkeletonRows} rows=${6} height="2.5rem" panel=${false} /><//>`}
      ${d && html`
        <div class="mcsh-staff-grid mcsh-staff-grid--pair mcsh-staff-analytics-grid">
          <${Panel} icon="bar-chart" title=${`Conversations by ${unit}`} subtitle="Chat and email, opened in the period">
            <${TrendChart} type="bar" series=${[{ key: 'chat', label: 'Chat' }, { key: 'email', label: 'Email' }]} data=${days.map((r) => ({ x: r.x, chat: r.chat, email: r.email }))}
              xFormat=${label} format=${compact} ariaLabel="Conversations opened, chat and email" empty="No conversations opened in this period" />
          <//>
          <${Panel} icon="line-chart" title="Opened and closed" subtitle=${`Closed counts what was closed in each ${unit}, whenever it opened`}>
            <${TrendChart} type="line" series=${[{ key: 'opened', label: 'Opened' }, { key: 'closed', label: 'Closed', dashed: true }]} data=${days.map((r) => ({ x: r.x, opened: r.opened, closed: r.closed }))}
              xFormat=${label} format=${compact} ariaLabel="Conversations opened and closed" empty="Nothing opened or closed in this period" />
          <//>
          <${Panel} icon="timer" title="Time to the first reply" subtitle="Tickets opened in the period, by how long the first reply took">
            <${BarList} items=${(d.first_reply_buckets || []).map((b) => ({ label: b.label, value: b.count, sub: shareOf(b.count, replyTotal) }))} empty="No ticket was answered in this period" />
          <//>
          <${Panel} icon="clock" title="Backlog by age" subtitle="Tickets still open, by how long ago they opened">
            <${BarList} items=${(d.backlog_by_age || []).map((b) => ({ label: b.label, value: b.count, sub: shareOf(b.count, backlogTotal) }))} empty="Nothing is open" />
          <//>
          <${Panel} icon="star" title="Ratings" subtitle="Customers' ratings of tickets closed in the period">
            <${BarList} items=${(d.csat?.distribution || []).map((b) => ({ label: `${b.score} ${Number(b.score) === 1 ? 'star' : 'stars'}`, value: b.count, sub: shareOf(b.count, ratingTotal) }))} empty="No ticket was rated in this period" />
          <//>
          <${Panel} icon="message-square" title="Channels" subtitle="Where the tickets opened in the period came from">
            <${BarList} items=${[{ label: 'Chat', value: totalChat, sub: shareOf(totalChat, totalChat + totalEmail) }, { label: 'Email', value: totalEmail, sub: shareOf(totalEmail, totalChat + totalEmail) }]} empty="No ticket was opened in this period" />
          <//>
        </div>

        <${Panel} icon="calendar" title="Busiest hours" subtitle="Conversations opened, by weekday and hour in the brand's time">
          <${Heatmap} data=${d.heatmap} empty="No conversations opened in this period" />
        <//>

        <${Panel} icon="users" title="Agents" subtitle="What each person did in the period; holding is what they have open now" flush>
          <${DataTable}
            compact
            rows=${d.by_agent || []}
            rowKey=${(a) => a.user_id ?? a.member_id ?? a.name}
            rowHref=${(a) => (a.user_id != null ? `/staff/inbox?view=open&assigned_to=${a.user_id}` : undefined)}
            emptyIcon="users" emptyTitle="No agent worked a ticket" emptyBody="Agents appear once they close a ticket, hold one or reply in this period."
            columns=${[
              { key: 'name', label: 'Agent', fill: true, sortable: true, sortValue: (a) => String(a.name || '').toLowerCase(),
                render: (a) => html`<span class="mcsh-staff-who mcsh-staff-who--static"><${Avatar} text=${a.name} size=${26} tone="muted" /><${RowTitle}>${a.name || '—'}<//></span>` },
              { key: 'closed', label: 'Closed', align: 'num', shrink: true, sortable: true, sortValue: (a) => Number(a.closed) || 0, render: (a) => num(a.closed ?? 0) },
              { key: 'holding', label: 'Holding', shrink: true, sortable: true, sortValue: (a) => Number(a.holding) || 0,
                render: (a) => (a.claim_limit != null
                  ? html`<span class="mcsh-staff-analytics-hold"><${Meter} value=${Number(a.holding) || 0} max=${Number(a.claim_limit) || 1} label=${`${a.name} holds ${a.holding || 0} of ${a.claim_limit}`} /><span class="mcsh-staff-nowrap">${num(a.holding ?? 0)} of ${num(a.claim_limit)}</span></span>`
                  : html`<span>${num(a.holding ?? 0)}</span>`) },
              { key: 'first', label: 'First reply', align: 'num', shrink: true, sortable: true, sortValue: (a) => (a.first_reply_median == null ? Infinity : Number(a.first_reply_median)), render: (a) => secs(a.first_reply_median) },
              { key: 'resolution', label: 'Resolution', align: 'num', shrink: true, hideBelow: 'lg', sortable: true, sortValue: (a) => (a.resolution_median == null ? Infinity : Number(a.resolution_median)), render: (a) => secs(a.resolution_median) },
              { key: 'rating', label: 'Rating', align: 'num', shrink: true, sortable: true, sortValue: (a) => (a.csat_average == null ? -1 : Number(a.csat_average)),
                render: (a) => (a.csat_average == null ? '—' : html`<span title=${`${a.csat_count || 0} ratings`}>${stars(a.csat_average)}</span>`) },
              { key: 'last', label: 'Last reply', shrink: true, hideBelow: 'lg', sortable: true, sortValue: (a) => (toDate(a.last_reply_at)?.getTime() || 0),
                render: (a) => (a.last_reply_at ? html`<span title=${when(a.last_reply_at)}>${ago(a.last_reply_at)}</span>` : html`<span class="mcsh-quiet">No reply yet</span>`) },
            ]}
          />
        <//>

        <${Panel} icon="inbox" title="Departments" subtitle="Tickets opened in the period, against each department's reply target" flush>
          <${DataTable}
            compact
            rows=${d.by_department || []}
            rowKey=${(r) => r.department}
            rowHref=${(r) => `/staff/inbox?view=open&department=${encodeURIComponent(r.department)}`}
            emptyIcon="inbox" emptyTitle="No ticket was opened" emptyBody="Departments appear once a ticket opens in the period."
            columns=${[
              { key: 'department', label: 'Department', fill: true, sortable: true, sortValue: (r) => departmentName(r.department, departments).toLowerCase(),
                render: (r) => html`<${RowTitle}>${departmentName(r.department, departments) || '—'}<//>` },
              { key: 'opened', label: 'Opened', align: 'num', shrink: true, sortable: true, sortValue: (r) => Number(r.opened) || 0, render: (r) => num(r.opened ?? 0) },
              { key: 'first', label: 'First reply', align: 'num', shrink: true, sortable: true, sortValue: (r) => (r.first_reply_median == null ? Infinity : Number(r.first_reply_median)), render: (r) => secs(r.first_reply_median) },
              { key: 'target', label: 'Target', align: 'num', shrink: true, hideBelow: 'md', sortable: true, sortValue: (r) => Number(r.target_minutes) || 0, render: (r) => minutes(r.target_minutes) },
              { key: 'ontime', label: 'On time', align: 'num', shrink: true, sortable: true, sortValue: (r) => (r.on_time_pct == null ? -1 : Number(r.on_time_pct)), render: (r) => pct(r.on_time_pct) },
              { key: 'rating', label: 'Rating', align: 'num', shrink: true, sortable: true, sortValue: (r) => (r.csat_average == null ? -1 : Number(r.csat_average)), render: (r) => stars(r.csat_average) },
            ]}
          />
        <//>
      `}
      <//>
    <//>
  `;
}
