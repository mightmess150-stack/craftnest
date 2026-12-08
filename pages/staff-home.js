/**
 * Home: the desk.
 *
 * A shift starts here. It says who is greeted and what every queue holds
 * before anything else: a tile for each thing that needs a person, the ones
 * with work in them first and loud, the rest quiet. Under them the two ticket
 * lists side by side (the queue, which follows the inbox live, and the
 * member's own tickets), then, for billing and up, the brand's figures for
 * today or a longer period against the one before. The stuck orders, the
 * newest orders and any abuse patterns to review follow, and the last band is
 * one feed of what happened across the brand, the latest alerts and the keys.
 * Worst first, every row opens the record (a peek where the kit has one), and
 * everything follows the audience switch in the sidebar.
 *
 * What a role cannot open is not drawn: the figures are for billing and up,
 * the invoice and refund tiles for Tier 3 and up, the ticket lists for the
 * tiers that answer tickets.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { KeyboardHints } from '../components/staff-guide.js';
import { AttentionStrip, FiguresStrip, LatestAlerts, LatestFeed } from '../components/staff-desk.js';
import { actionWords, activityHref, recordLabel } from '../components/staff-activity-table.js';
import { can, useAudience, useMe, withAudience } from '../lib/staff-view.js';
import { TICKETS_ROLES_NOTE, ticketColumn, ticketPriorityColumn, ticketStatusColumn, ticketWaitingColumn } from '../lib/staff-tickets.js';
import { takeNextTicket } from '../lib/staff-commands.js';
import { changeSummary, detailText } from '../lib/staff-billing.js';
import { readSummary, summaryKey } from '../lib/staff-summary.js';
import {
  FIGURE_AGAINST, FIGURE_RANGES, attentionTiles, feedItems, figureRange, figureTiles, greeting, lateItems,
} from '../lib/staff-desk.js';
import {
  Button,
  Callout,
  DataTable,
  EMPTY,
  LiveIndicator,
  LoadError,
  Panel,
  RowSub,
  RowTitle,
  Segmented,
  StaffGate,
  StaffPage,
  StaffSection,
  StaffWait,
  StatusPill,
  ago,
  customerName,
  describe,
  duration,
  humanize,
  num,
  periodQuery,
  resolvePeriod,
  ruleEnded,
  useDepartments,
  useInboxStream,
  useLoad,
  usePoll,
  useQuickView,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';
import { orderColumns } from '../lib/staff-columns.js';

const html = htm.bind(h);

/** How often the desk's own reads run while the tab is visible. */
const DESK_POLL_MS = 60000;
/** The gate's own cap: past it the page is on screen whatever has answered, and the lower panels start to read. */
const SHOWN_AFTER_MS = 2500;
/** The ticket lists poll this often while the inbox socket is down, and as a slow safety net while it is up. */
const PULSE_POLL_MS = 8000;
const PULSE_SAFETY_MS = 60000;
/** An order is stuck for real once it has waited this long. */
const STUCK_AFTER_SECONDS = 3600;
/** How many abuse patterns the desk lists; the rest are on the Abuse page. */
const REVIEW_ROWS = 5;
const SUBTITLE = {
  all: 'Queues now across every customer',
  paid: 'Queues now for paying customers',
  free: 'Queues now for free-tier customers',
};
const RANGE_WORD = { today: 'today', last_7: 'for 7 days', last_30: 'for 30 days' };

/** "3 tickets", "1 order": a count with its noun. */
function count(n, noun, plural = `${noun}s`) {
  const v = Number(n) || 0;
  return `${v} ${v === 1 ? noun : plural}`;
}

/** One read, kept with its failure so a feed can name the source that did not answer. */
const settle = (promise) => promise.then((data) => ({ data }), (err) => ({ error: describe(err) }));

/**
 * What a settled read holds: its data; `null` when it failed or was not asked
 * (the role cannot read it); `undefined` until the first round has landed.
 */
const dataOf = (group, key) => (group ? group[key]?.data ?? null : undefined);

/** What a panel says in place of its table when its read failed, so a failure never reads as "nothing here". */
function readFailure(group, key, noun, retry) {
  const message = group?.[key]?.error;
  return message ? html`<${LoadError} message=${`Could not load ${noun} · ${message}`} onRetry=${retry} />` : null;
}

/** The "See all →" link in a desk panel's footer. */
function SeeAll({ href }) {
  return html`<${Button} href=${href} size="sm" variant="ghost" iconRight="arrow-right">See all<//>`;
}

/**
 * The ticket row the inbox and the customer's Support tab use, narrowed to
 * what a half-width panel can hold. Every ticket in the queue is waiting for
 * a first reply, so its status says nothing the panel's title does not; the
 * member's own tickets differ in status and say nothing more in priority.
 */
function queueColumns(departments) {
  return [ticketColumn({ departments }), ticketPriorityColumn(), ticketWaitingColumn()];
}

function mineColumns(departments) {
  return [ticketColumn({ departments }), ticketStatusColumn(), ticketWaitingColumn()];
}

/**
 * What a log row says on one line: what it changed ("Status: pending to
 * completed") when it changed something, else its first two details.
 * `reason: null` is left out, and so is the uuid the record's name already carries.
 */
function detailLine(row) {
  const details = row?.details;
  if (!details || typeof details !== 'object') return '';
  const changed = changeSummary(details);
  if (changed) return changed;
  return Object.entries(details)
    .filter(([k, v]) => v != null && v !== '' && k !== 'server_uuid')
    .slice(0, 2)
    .map(([k, v]) => `${humanize(k)}: ${detailText(v)}`)
    .join(' · ');
}

const PATTERN_KIND = { email_domain: 'Email domain', signup_network: 'Sign-up network', order_network: 'Free-order network', server_name: 'Server name' };
const patternName = (p) => p?.value || `Pattern #${p?.id}`;

/** A block the pattern itself set (a 24-hour automatic block) that has not lifted yet. */
const autoBlocked = (p) => p?.status === 'blocked' && p.rule?.source === 'pattern' && Boolean(p.rule.expires_at) && !ruleEnded(p.rule);

/**
 * The abuse patterns staff should look at: the open ones, values many new
 * accounts shared within an hour, and the ones blocked automatically whose
 * block has not lifted yet (the usual bot wave on a throwaway domain), each
 * with its status and when an automatic block lifts. Drawn only while there
 * is one; each row opens the accounts behind it, and the Abuse page blocks or
 * dismisses.
 */
function PatternsToReview({ open, blocked }) {
  // The open ones are read with the tiles; the blocked ones follow once the page is shown and join the list then.
  const openRows = open?.patterns || [];
  const auto = (blocked?.patterns || []).filter(autoBlocked);
  const total = Number(open?.counts?.open ?? open?.total ?? openRows.length);
  if (!total && !auto.length) return null;
  const rows = [...auto, ...openRows].slice(0, REVIEW_ROWS);
  const subtitle = [
    total && `${count(total, 'pattern')} open`,
    auto.length && `${auto.length} blocked automatically`,
  ].filter(Boolean).join(' · ');
  return html`
    <${Panel} icon="shield-alert" title="Patterns to review" tone="warn" flush
      subtitle=${`${subtitle} · block or dismiss on Abuse`}
      footer=${html`<${SeeAll} href="/staff/abuse" />`}>
      <${DataTable} stack=${true}
        keyboard=${false}
        rows=${rows}
        rowHref=${(p) => `/staff/customers?pattern_id=${p.id}`}
        columns=${[
          { key: 'value', label: 'Shared value', fill: true, render: (p) => html`
            <${RowTitle} class="mcsh-staff-preview">${patternName(p)}<//>
            <${RowSub}>${PATTERN_KIND[p.kind] || humanize(p.kind)}<//>` },
          { key: 'status', label: 'Status', shrink: true, render: (p) => html`
            <div class="mcsh-staff-cell">
              <${StatusPill} status=${p.status} />
              ${autoBlocked(p) && html`<span class="mcsh-quiet mcsh-xs" title=${`Lifts ${when(p.rule.expires_at)}`}>lifts ${ago(p.rule.expires_at)}</span>`}
            </div>` },
          { key: 'window_count', label: 'Last hour', align: 'num', shrink: true, title: 'Accounts in the last hour that share the value', render: (p) => num(p.window_count || 0) },
          { key: 'last_seen_at', label: 'Last seen', align: 'right', shrink: true, render: (p) => html`<span title=${when(p.last_seen_at)}>${ago(p.last_seen_at)}</span>` },
        ]}
      />
    <//>
  `;
}

export function StaffHomePage() {
  const [audience] = useAudience();
  const me = useMe();
  const departments = useDepartments();
  const quick = useQuickView();
  const { filters, update } = useUrlFilters({ range: 'today' });
  const range = figureRange(filters.range);

  const ready = Boolean(me);
  const caps = useMemo(() => ({
    tier1: can(me, 'tier1'), tier2: can(me, 'tier2'), support: can(me, 'support'), billing: can(me, 'billing'), admin: can(me, 'admin'),
  }), [me?.role]);
  const userId = me?.user_id;

  // The counts in the tiles are the shell's own read of the summary: one key, so the sidebar's badges and
  // the desk make one request a minute between them and always show the same numbers.
  const counts = usePoll(() => readSummary(audience), { interval: DESK_POLL_MS, enabled: ready, key: summaryKey(audience) });

  // What the first screen draws beside them: the orders (the callout above the tiles reads the stuck ones),
  // the overdue invoices and the count of open abuse patterns, which are tiles. One round a minute, each
  // read kept with its own failure so one that does not answer leaves the rest.
  const desk = usePoll(async () => {
    const get = (path) => staffApi.get(withAudience(path, audience));
    const [orders, stuck, invoices, open] = await Promise.all([
      settle(get('staff/orders?limit=6')),
      settle(get('staff/orders?status_filter=stuck&limit=6')),
      caps.support ? settle(get('staff/invoices/stats')) : null,
      caps.support ? settle(staffApi.get('staff/abuse/patterns?status=open&limit=5')) : null,
    ]);
    return { orders, stuck, invoices, open };
  }, { interval: DESK_POLL_MS, enabled: ready, key: `home:desk:${audience}:${me?.role}:${userId}` });

  // The ticket lists follow the inbox: the socket says when something changed
  // and the read follows it; while the socket is down the page polls.
  const reloadPulse = useRef(() => {});
  const reloadTimer = useRef(0);
  const stream = useInboxStream({
    enabled: caps.tier1,
    onEvent: () => {
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => reloadPulse.current(), 300);
    },
  });
  useEffect(() => () => clearTimeout(reloadTimer.current), []);
  const pulse = usePoll(async () => {
    const get = (path) => staffApi.get(withAudience(path, audience));
    const [queue, mine, stats] = await Promise.all([
      settle(get('chat/staff/queue?limit=6')),
      settle(get('chat/staff/conversations?assigned_to_me=true&limit=6')),
      settle(get('chat/staff/stats')),
    ]);
    return { queue, mine, stats };
  }, { interval: stream.live ? PULSE_SAFETY_MS : PULSE_POLL_MS, enabled: caps.tier1, key: `home:pulse:${audience}` });
  reloadPulse.current = pulse.reload;

  // Billing and up: the period's figures against the one before. A day has no
  // line to draw, so its sparklines come from the week that ends with it.
  const figures = useLoad(async () => {
    if (!caps.billing) return null;
    const ask = (value) => staffApi.get(`staff/insights?${new URLSearchParams(periodQuery(value))}`);
    const short = (resolvePeriod({ range }).days || 0) < 3;
    const [main, week] = await Promise.all([
      ask({ range, compare: 'previous' }),
      short ? ask({ range: 'last_7', compare: 'none' }).catch(() => null) : null,
    ]);
    return { range, main, series: short ? week : main };
  }, [range, caps.billing]);

  // The page draws once the counts, the desk and the ticket lists have an answer for this audience (or an error), or
  // after 2.5 s. The figures strip has its own loading shape and fills in when its report lands.
  const settled = ready && !counts.loading && !desk.loading && !pulse.loading;

  // What sits under the first screen is read once the page is shown, each on its own clock and with its own
  // loading shape, so a slow log never holds the tiles back. A desk seen before has these in the cache and
  // draws them in its first frame.
  const [shown, setShown] = useState(settled);
  useEffect(() => { if (settled) setShown(true); }, [settled]);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SHOWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  const late = ready && shown;
  const own = caps.tier1 && (caps.admin || userId) ? `staff/activity?limit=8${caps.admin ? '' : `&actor_id=${userId}`}` : null;
  const activityRead = usePoll(() => staffApi.get(own), { interval: DESK_POLL_MS, enabled: late && Boolean(own), key: `home:activity:${own}` });
  // The route has no limit of its own, so the newest five are cut here.
  const noticesRead = usePoll(() => staffApi.get('staff/notices'), { interval: DESK_POLL_MS, enabled: late && caps.support, key: 'home:notices' });
  const alertsRead = usePoll(() => staffApi.get('staff/notifications?limit=8'), { interval: DESK_POLL_MS, enabled: late, key: `home:alerts:${userId}` });
  const blockedRead = usePoll(() => staffApi.get('staff/abuse/patterns?status=blocked&limit=50'), { interval: DESK_POLL_MS, enabled: late && caps.support, key: 'home:patterns:blocked' });
  /** A lower read the role may make that has neither an answer nor a failure yet: its panel keeps its loading shape. */
  const waitingFor = (read, wanted = true) => Boolean(wanted) && read.data == null && !read.error;

  const refresh = () => Promise.all([
    counts.reload(),
    desk.reload(),
    caps.tier1 ? pulse.reload() : null,
    caps.billing ? figures.reload() : null,
    own ? activityRead.reload() : null,
    caps.support ? noticesRead.reload() : null,
    alertsRead.reload(),
    caps.support ? blockedRead.reload() : null,
  ]);

  const [taking, setTaking] = useState(false);
  const takeNext = async () => {
    if (taking) return;
    setTaking(true);
    try {
      await takeNextTicket({ audience });
    } finally {
      setTaking(false);
      pulse.reload();
    }
  };

  const d = desk.data;
  const p = pulse.data;
  // `undefined` until the counts land, `null` when they could not be read: the tiles tell the two apart.
  const summary = counts.data ?? (counts.error ? null : undefined);
  const stats = caps.tier1 ? dataOf(p, 'stats') : null;
  const queue = dataOf(p, 'queue');
  const mine = dataOf(p, 'mine');
  const stuck = dataOf(d, 'stuck');
  const orders = dataOf(d, 'orders');
  const open = dataOf(d, 'open');
  const blocked = blockedRead.data;
  const patternCount = caps.support
    ? (open === undefined ? undefined : open === null ? null : Number(open.counts?.open ?? open.total ?? (open.patterns || []).length))
    : null;

  const tiles = ready
    ? attentionTiles({ summary, stats, invoices: dataOf(d, 'invoices'), patterns: patternCount, caps })
    : attentionTiles({ summary: undefined, caps: {} });
  // The tile and the callout name one figure for tickets past their target: the queue's own count when it has one.
  const overdue = lateItems({ summary: summary && { ...summary, sla_breached: stats?.sla_breached ?? summary.sla_breached }, stuck, caps, stuckAfter: STUCK_AFTER_SECONDS });

  const alerts = alertsRead.data?.items || [];
  const noticeRows = (noticesRead.data?.notices || [])
    .slice()
    .sort((a, b) => String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at)))
    .slice(0, 5);
  const feed = feedItems(
    { orders, activity: activityRead.data, notices: noticeRows, alerts },
    { recordLabel, actionWords, activityHref: (row) => activityHref(row, me), detail: detailLine },
  );
  // A source that has rows from an earlier read keeps them while a later read fails; one with nothing to show says so.
  const failures = [
    d?.orders?.error && { source: 'orders', message: d.orders.error, retry: desk.reload },
    activityRead.error && activityRead.data == null && { source: 'staff activity', message: activityRead.error, retry: activityRead.reload },
    noticesRead.error && noticesRead.data == null && { source: 'notices', message: noticesRead.error, retry: noticesRead.reload },
    alertsRead.error && alertsRead.data == null && { source: 'alerts', message: alertsRead.error, retry: alertsRead.reload },
  ].filter(Boolean);
  // The feed is one list of four sources, so it draws once they are all in: rows that arrived one source at a time would reshuffle.
  const feedLoading = !d || waitingFor(activityRead, own) || waitingFor(noticesRead, caps.support) || waitingFor(alertsRead);

  const waiting = Number(stats?.total_waiting || 0);
  const longest = stats?.oldest_waiting_seconds;
  const myOpen = stats?.my_open ?? summary?.assigned_to_me;
  // The inbox's rule: a tier with a claim limit stops taking at it, and the button says why.
  const atLimit = stats?.claim_limit != null && (stats?.my_open ?? 0) >= stats.claim_limit;
  const limitNote = atLimit ? `You hold ${stats.my_open} of the ${stats.claim_limit} tickets your tier may; close or release one first` : '';
  const onMyName = myOpen != null ? `${count(myOpen, 'ticket')} open on my name` : 'Open on my name';
  const queueLine = waiting
    ? html`<span class=${longest > STUCK_AFTER_SECONDS ? 'mcsh-staff-late' : ''}>${waiting} waiting in the queue${longest != null ? `, longest ${duration(longest)}` : ''}</span>`
    : 'nobody waiting in the queue';
  const ticketsLoading = !p;
  const showFigures = ready && caps.billing;
  const figureData = figures.data?.range === range ? figures.data : null;
  const subtitle = `${SUBTITLE[audience] || SUBTITLE.all}${showFigures ? `, figures ${RANGE_WORD[range]} against ${FIGURE_AGAINST[range]}` : ''}`;

  return html`
    <${StaffPage} icon="home" title=${greeting(me)} subtitle=${subtitle} onRefresh=${refresh} updatedAt=${desk.updatedAt}>
      ${summary === null && html`<${LoadError} message=${`Could not load the counts · ${counts.error}`} onRetry=${counts.reload} />`}

      <${StaffGate} ready=${settled} wait=${html`<${StaffWait} tiles=${6} rows=${5} toolbar=${false} />`}>
      ${overdue.length > 0 && html`
        <${Callout} tone=${overdue[0].tone} title=${overdue[0].text} compact
          actions=${overdue.slice(0, 2).map((item) => html`<${Button} key=${item.href} href=${item.href} size="sm" variant=${item === overdue[0] ? 'outline' : 'ghost'}>${item.label}<//>`)}>
          ${overdue.length > 1 && overdue.slice(1).map((item) => item.text).join(' · ')}
        <//>
      `}

      <${StaffSection} icon="clipboard-list" title="Needs attention" description="Worst first" />
      <${AttentionStrip} tiles=${tiles} />

      ${ready && !caps.tier1
        ? html`<${Callout} tone="info" icon="lock" compact>${TICKETS_ROLES_NOTE}<//>`
        : html`
          <div class="mcsh-dash__pair mcsh-staff-pair">
            <${Panel}
              icon="inbox"
              title=${html`Waiting for a first reply ${caps.tier1 && html`<${LiveIndicator} live=${stream.live} at=${stream.lastEventAt} />`}`}
              subtitle="In the order Take next hands them out"
              flush
              footer=${html`<${SeeAll} href="/staff/inbox" />`}
            >
              ${readFailure(p, 'queue', 'the queue', pulse.reload) || html`
                <${DataTable} stack=${true}
                  keyboard=${true}
                  quickView=${{ kind: 'ticket' }}
                  loading=${ticketsLoading}
                  rows=${queue || []}
                  emptyIcon="check-circle"
                  emptyTitle="No tickets waiting"
                  emptyBody="Every open ticket has been taken or answered."
                  rowHref=${(row) => `/staff/inbox/${row.id}`}
                  columns=${queueColumns(departments)}
                />
              `}
            <//>
            <${Panel} icon="user-check" title="My tickets" subtitle=${html`${onMyName} · ${queueLine}`} flush
              action=${caps.tier1 && html`<${Button} variant="accent" size="sm" icon="user-check" disabled=${!waiting} disabledReason=${atLimit ? limitNote : undefined} loading=${taking} onClick=${takeNext} title="Claim the ticket at the front of the queue and open it">Take next${waiting ? ` (${waiting})` : ''}<//>`}
              footer=${html`<${SeeAll} href="/staff/inbox?view=mine" />`}
            >
              ${readFailure(p, 'mine', 'your tickets', pulse.reload) || html`
                <${DataTable} stack=${true}
                  keyboard=${false}
                  quickView=${{ kind: 'ticket' }}
                  loading=${ticketsLoading}
                  rows=${mine || []}
                  emptyIcon="check-circle"
                  emptyTitle="No tickets on my name"
                  emptyBody=${waiting ? 'Take the next ticket from the queue.' : 'The queue is clear too.'}
                  rowHref=${(row) => `/staff/inbox/${row.id}`}
                  columns=${mineColumns(departments)}
                />
              `}
            <//>
          </div>
        `}

      ${showFigures && html`
        <${StaffSection}
          icon="bar-chart"
          title="How the brand is doing"
          description=${`Set against ${FIGURE_AGAINST[range]}. A tile opens Analytics for the same period.`}
          actions=${html`<${Segmented} ariaLabel="Period for the figures" options=${FIGURE_RANGES} value=${range} onChange=${(value) => update({ range: value })} />`}
        />
        ${figures.error && html`<${LoadError} message=${`Could not load the figures · ${figures.error}`} onRetry=${figures.reload} />`}
        <${FiguresStrip} tiles=${figureTiles({ main: figureData?.main, series: figureData?.series, range })} loading=${!figureData && !figures.error} />
      `}

      <div class="mcsh-dash__pair mcsh-staff-pair">
        <${Panel} icon="alert-triangle" title="Stuck orders" subtitle="Paid orders not built yet" tone=${(stuck || []).some((o) => Number(o.waiting_seconds) > STUCK_AFTER_SECONDS) ? 'warn' : ''} flush footer=${html`<${SeeAll} href="/staff/orders?status=stuck" />`}>
          ${readFailure(d, 'stuck', 'stuck orders', desk.reload) || html`
            <${DataTable} stack=${true}
              keyboard=${false}
              quickView=${{ kind: 'order' }}
              loading=${stuck === undefined}
              rows=${stuck || []}
              emptyIcon="check-circle"
              emptyTitle="No stuck orders"
              emptyBody="Every order has provisioned."
              rowHref=${(row) => `/staff/orders/${row.id}`}
              columns=${[
                { key: 'hostname', label: 'Order', fill: true, render: (r) => {
                  const sub = [`#${r.id}`, r.product_name, r.customer ? customerName(r.customer) : r.customer_email].filter(Boolean).join(' · ');
                  return html`
                    <${RowTitle} class="mcsh-staff-preview">${r.hostname || r.product_name || `#${r.id}`}<//>
                    <${RowSub} title=${sub}>${sub}<//>`;
                } },
                { key: 'status', label: 'Status', shrink: true, render: (r) => (r.status ? html`<${StatusPill} status=${r.status} />` : EMPTY) },
                { key: 'placed', label: 'Placed', align: 'right', shrink: true, render: (r) => html`<span class=${Number(r.waiting_seconds) > STUCK_AFTER_SECONDS ? 'mcsh-staff-late' : ''} title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
              ]}
            />
          `}
        <//>
        <${Panel} icon="package" title="Recent orders" subtitle="Newest first, paying customers on top" flush footer=${html`<${SeeAll} href="/staff/orders" />`}>
          ${readFailure(d, 'orders', 'orders', desk.reload) || html`
            <${DataTable} stack=${true}
              keyboard=${false}
              quickView=${{ kind: 'order' }}
              loading=${orders === undefined}
              rows=${orders || []}
              emptyIcon="package"
              emptyTitle="No orders yet"
              emptyBody="The first order a customer places lands here."
              rowHref=${(row) => `/staff/orders/${row.id}`}
              columns=${orderColumns({ compact: true })}
            />
          `}
        <//>
      </div>

      ${caps.support && html`<${PatternsToReview} open=${open} blocked=${blocked} />`}

      <div class="mcsh-staff-desk__band">
        <${LatestFeed}
          items=${feed}
          failures=${failures}
          loading=${feedLoading}
          footer=${caps.tier1 && html`<${SeeAll} href=${caps.admin ? '/staff/activity' : '/staff/activity?mine=1'} />`}
        />
        <div class="mcsh-staff-desk__side">
          <${LatestAlerts} items=${alerts.slice(0, 5)} loading=${waitingFor(alertsRead)} canSetUp=${caps.billing} />
          <${KeyboardHints} />
        </div>
      </div>
      <//>

      ${quick.node}
    <//>
  `;
}
