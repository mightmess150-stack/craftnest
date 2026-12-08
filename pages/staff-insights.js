/**
 * Analytics (the sidebar's Insight › Analytics, at /staff/insights): how the
 * brand is doing over a period, set against another, without a spreadsheet.
 *
 * One `PeriodPicker` drives the page (the range, the comparison and the swap
 * live in the address). Six figures lead, each with its change against the
 * comparison and the shape of the period; revenue, orders and support are
 * charts with the comparison dashed; revenue by product and tickets by
 * department are ranked bars. Every figure, chart point and bar is a link to
 * the list it counts, so a number can be checked. "Build a report…" opens the
 * report builder on the same period. Billing roles only; the sidebar hides
 * the page from support, and a role that reaches the address reads why.
 *
 * Two sections close the page. Visitors (`components/staff-visitors.js`)
 * charts users, sessions, views, bounce rate and visit length over the
 * period from `staff/insights/visitors`, with the figure picked kept in the
 * address as `metric`, and polls the last 30 minutes every 30 seconds.
 * Acquisition (`components/staff-acquisition.js`) says where visits, sign-ups
 * and orders came from. Its Visits are the same count as the Sessions above it.
 * Its read is the heaviest on the page, so it starts only when the section
 * comes near the screen (`useNearScreen`); until then the section shows its
 * skeleton.
 *
 * The page opens on its first screen: the six figures and the Revenue chart
 * are read at once and are all the gate waits for. The Orders and Support
 * charts and the Visitors section read when they come near the screen, the
 * same way Acquisition does.
 *
 * Money is never added across currencies: the API answers the brand's main
 * currency and the page reads every amount in it.
 */
import { h } from '../vendor/preact.mjs';
import { useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { SkeletonRows } from '../components/skeleton.js';
import { AcquisitionSection } from '../components/staff-acquisition.js';
import { VisitorsSection } from '../components/staff-visitors.js';
import { downloadWithToken } from '../components/staff-invoice-actions.js';
import { can, fetchMe, useMe } from '../lib/staff-view.js';
import { useUpdatedAt } from '../lib/staff-billing-load.js';
import { INSIGHTS_ROLES_NOTE, figureHref, insightFigures, insightPeriod, listHref, periodLinkQuery, queryString, reportHref } from '../lib/staff-billing.js';
import { acquisitionQuery } from '../lib/staff-acquisition.js';
import { DEFAULT_METRIC, REALTIME_POLL_MS, readMetric, visitorsQuery } from '../lib/staff-visitors.js';
import { periodDefaults, rangeText } from '../lib/staff-period.js';
import { useNearScreen } from '../lib/staff-near-screen.js';
import {
  BarList,
  Button,
  Callout,
  Facts,
  Link,
  LoadError,
  Panel,
  PeriodPicker,
  Stat,
  StatStrip,
  StaffGate,
  StaffPage,
  StaffWait,
  TrendChart,
  compact,
  departmentName,
  describe,
  duration,
  money,
  num,
  useDepartments,
  useLoad,
  usePoll,
  useUrlFilters,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const plural = (n, word) => `${num(n)} ${word}${Number(n) === 1 ? '' : 's'}`;

/** "23 Aug": a day on a chart's axis, in the same short months as `dateOnly` (en-GB says "Sept"). */
function dayLabel(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('Sept', 'Sep');
}

/** A money figure short enough for a chart's axis: "$1.2K". */
function moneyShort(value, code) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code || 'USD', notation: 'compact', maximumFractionDigits: 1 }).format(Number(value));
  } catch {
    return compact(value);
  }
}

/** One figure of the strip, in its own format. */
function showFigure(fig, code) {
  if (fig.value == null) return null;
  if (fig.kind === 'money') return money(fig.value, code);
  if (fig.kind === 'duration') return duration(fig.value) || '—';
  return num(fig.value);
}

/** A report's series (`staff/insights/report`) as the rows a `TrendChart` draws, with the comparison beside each point. */
function chartRows(report) {
  const points = Array.isArray(report?.series) ? report.series : [];
  const labels = new Map();
  const rows = points.map((pt) => {
    const x = pt.x ?? pt.key;
    labels.set(x, pt.label || x);
    return { x, value: pt.value, previous: pt.previous, filter: pt.filter };
  });
  return { rows, xFormat: (x) => labels.get(x) ?? String(x ?? ''), compared: points.some((pt) => pt.previous != null) };
}

/**
 * What `staff/insights/report` says for one metric over the page's period, split by the period's own bucket.
 * A chart under the first screen passes `enabled` false until it is near the screen, and shows its skeleton until then.
 * The metric is in the read's name: the loader's text is the same for every chart, so without it the three charts
 * would share one cache entry and all draw the first chart's series.
 */
function useSeries(metric, billing, qs, bucket, enabled = true) {
  const by = bucket === 'hour' ? 'day' : bucket;
  return useLoad(() => (billing ? staffApi.get(`staff/insights/report?metric=${metric}&dimension=${by}&${qs}`) : Promise.resolve(null)), [metric, qs, by, billing], { enabled });
}

/** A chart in a panel: a skeleton while it loads, its own error with a retry, the chart when it is there. */
function ChartPanel({ icon, title, subtitle, help, load, series, type = 'line', format, footer, height = 200 }) {
  const { rows, xFormat, compared } = chartRows(load.data);
  const keys = compared ? [...series, { key: 'previous', label: 'Previous period', dashed: true }] : series;
  return html`
    <${Panel} icon=${icon} title=${title} subtitle=${subtitle} help=${help} footer=${footer}>
      ${load.error && !load.data
        ? html`<${LoadError} message=${load.error} onRetry=${load.reload} />`
        : load.loading && !load.data
          ? html`<${SkeletonRows} rows=${1} height="12rem" panel=${false} />`
          : html`<${TrendChart} series=${keys} data=${rows} type=${type} format=${format} xFormat=${xFormat} height=${height}
            href=${(x, row) => reportHref(row?.filter)} ariaLabel=${`${title} over the period`} empty="No data for this period" />`}
    <//>
  `;
}

export function StaffInsightsPage() {
  // The figure the Visitors chart draws rides in the address beside the period; the period readers ignore it.
  const defaults = useRef({ ...periodDefaults(), metric: DEFAULT_METRIC }).current;
  const { filters, update } = useUrlFilters(defaults);
  const [exporting, setExporting] = useState(false);
  const departments = useDepartments();
  // Billing roles only, as the API has it: support reaching the address by
  // hand gets a lock sentence, not a 403 over blank tiles.
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const billing = can(me, 'billing');

  const { query, capped, period } = insightPeriod(filters);
  const qs = queryString(query);
  const words = period.range === 'custom' || period.all ? rangeText(period.from, period.to) : '';
  const insights = useLoad(() => (billing ? staffApi.get(`staff/insights?${qs}`) : Promise.resolve(null)), [qs, billing]);
  // The first screen is the six figures and the Revenue chart, and they are read at once. The Orders and Support
  // charts and the Visitors section sit under it: each reads when it comes near the screen and shows its skeleton
  // until then, and the gate waits for none of them.
  const revenueLoad = useSeries('net_revenue', billing, qs, period.bucket);
  const chartsMark = useRef(null);
  const chartsNear = useNearScreen(chartsMark);
  const ordersLoad = useSeries('orders_placed', billing, qs, period.bucket, chartsNear);
  const ticketsLoad = useSeries('tickets_opened', billing, qs, period.bucket, chartsNear);
  // The visitors routes take the period; a server without them answers 404, which the section reads as "not available".
  const visitorsMark = useRef(null);
  const visitorsNear = useNearScreen(visitorsMark);
  const visitorsPath = `staff/insights/visitors?${queryString(visitorsQuery(query, { limit: 10 }))}`;
  const visitors = useLoad(() => (billing
    ? staffApi.get(visitorsPath).catch((err) => (err?.status === 404 ? { unavailable: true } : Promise.reject(err)))
    : Promise.resolve(null)), [visitorsPath, billing], { enabled: visitorsNear });
  // The last 30 minutes, every 30 seconds while the tab is visible. After a 404 the poll stops asking the server.
  const realtimeGone = useRef(false);
  const realtime = usePoll(() => (realtimeGone.current
    ? Promise.resolve({ unavailable: true })
    : staffApi.get('staff/insights/visitors/realtime').catch((err) => {
      if (err?.status !== 404) return Promise.reject(err);
      realtimeGone.current = true;
      return { unavailable: true };
    })), { interval: REALTIME_POLL_MS, enabled: billing && visitorsNear, key: 'insights:realtime' });
  const metric = readMetric(filters);
  // The acquisition route takes the period and a currency; a server without it answers 404, which the section reads as "not available".
  // It is the heaviest read here, so it waits until the section comes near the screen; until then it answers null at once.
  const [currency, setCurrency] = useState('');
  const acquisitionMark = useRef(null);
  const near = useNearScreen(acquisitionMark);
  const acquisitionPath = `staff/insights/acquisition?${queryString(acquisitionQuery(query, { currency }))}`;
  const acquisition = useLoad(() => (billing && near
    ? staffApi.get(acquisitionPath).catch((err) => (err?.status === 404 ? { unavailable: true } : Promise.reject(err)))
    : Promise.resolve(null)), [acquisitionPath, billing, near]);
  const updatedAt = useUpdatedAt(insights.data);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const file = `insights-${period.from}-to-${period.to}.csv`;
      await downloadWithToken(`staff/insights/export.csv?${queryString({ from: period.from, to: period.to })}`, file);
      showToast(`Analytics for ${rangeText(period.from, period.to)} downloaded as ${file}`);
    } catch (err) {
      showToast(`Could not export the analytics · ${describe(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  const header = { icon: 'bar-chart', title: 'Analytics' };
  if (me && !billing) {
    return html`
      <${StaffPage} ...${header} subtitle="Money, orders, customers, support and visitors over a period">
        <${Callout} tone="info" icon="lock" compact>${INSIGHTS_ROLES_NOTE}<//>
      <//>
    `;
  }

  const reload = () => { insights.reload(); revenueLoad.reload(); ordersLoad.reload(); ticketsLoad.reload(); visitors.reload(); realtime.reload(); acquisition.reload(); };
  const d = insights.data;
  const loading = insights.loading && !d;
  const rev = d?.revenue;
  const sup = d?.support;
  const totals = d?.totals;
  const code = totals?.currency || revenueLoad.data?.currency || 'USD';
  const figures = insightFigures(d);
  const compared = Boolean(d?.previous_totals);
  const activeDelta = rev && rev.active_services_at_start != null ? Number(rev.active_services) - Number(rev.active_services_at_start) : 0;
  const dates = { created_after: period.from, created_before: period.to };
  const labels = (d?.series || []).map(dayLabel);
  const subs = {
    net: 'Payments less refunds',
    payments: rev?.payment_count ? plural((rev.payment_count || []).reduce((a, v) => a + (Number(v) || 0), 0), 'payment') : '',
    refunds: rev?.total_refund_count != null ? plural(rev.total_refund_count, 'refund') : '',
    new_customers: 'Accounts created',
    orders_placed: totals ? `${num(totals.orders_failed ?? 0)} failed` : '',
    median_first_reply: sup?.sla_compliance_percent != null ? `${sup.sla_compliance_percent}% within SLA` : '',
  };
  const tones = { net: 'mem', payments: 'mem', refunds: 'warn', new_customers: 'players', orders_placed: 'time', median_first_reply: 'cpu' };
  const icons = { net: 'banknote', payments: 'credit-card', refunds: 'coins', new_customers: 'users', orders_placed: 'package', median_first_reply: 'inbox' };

  return html`
    <${StaffPage} ...${header} subtitle=${`Money, orders, customers, support and visitors${words ? `, ${words}` : ''}`}
      onRefresh=${reload} updatedAt=${updatedAt} refreshing=${insights.loading && Boolean(d)}
      actions=${html`
        <${Button} size="sm" variant="accent" icon="line-chart" href=${listHref('/staff/insights/reports', periodLinkQuery(filters))}>Build a report…<//>
        <${Button} size="sm" variant="ghost" icon="download" disabled=${!d} loading=${exporting} onClick=${exportCsv} title="The daily figures of this period as a CSV">Export CSV<//>
      `}
    >
      <div class="mcsh-staff-periodbar">
        <${PeriodPicker} value=${filters} onChange=${(patch) => update(patch)} ariaLabel="Period" />
        <span class="mcsh-quiet mcsh-sm">${capped ? 'All time shows the last 366 days at most.' : period.compare ? `Set against ${rangeText(period.compare.from, period.compare.to)}.` : 'Not set against another period.'}</span>
      </div>
      ${insights.error && html`<${LoadError} message=${insights.error} onRetry=${insights.reload} />`}

      <${StaffGate} ready=${(Boolean(d) || Boolean(insights.error)) && !revenueLoad.loading && !acquisition.loading}
        wait=${html`<${StaffWait} tiles=${6} rows=${3} height="5.5rem" toolbar=${false} />`}>
      <${StatStrip} cols=${6}>
        ${figures.map((fig) => html`
          <${Stat} key=${fig.key} icon=${icons[fig.key]} tone=${tones[fig.key]} loading=${loading} label=${fig.label} value=${showFigure(fig, code)} sub=${subs[fig.key]}
            delta=${compared && fig.value != null ? { current: fig.value, previous: fig.previous, invert: fig.invert } : undefined}
            spark=${fig.spark.length > 1 ? fig.spark : undefined} href=${figureHref(fig.key, period)} />
        `)}
      <//>

      <${ChartPanel} icon="banknote" title="Revenue" subtitle=${`Payments less refunds, by ${period.bucket === 'hour' ? 'day' : period.bucket}`} load=${revenueLoad}
        series=${[{ key: 'value', label: 'Net revenue' }]} type="area" format=${(v) => moneyShort(v, code)} height=${240}
        footer=${figures[0].value != null && html`
          <div class="mcsh-staff-footline">
            <span>Net revenue <strong>${money(figures[0].value, code)}</strong>${compared && figures[0].previous != null ? html` <span class="mcsh-quiet">against ${money(figures[0].previous, code)}</span>` : ''}</span>
            <${Link} href=${figureHref('net', period)} class="mcsh-staff-link">See the payments<//>
          </div>
        `} />

      <div class="mcsh-staff-grid mcsh-staff-grid--pair" ref=${chartsMark}>
        <${ChartPanel} icon="package" title="Orders" subtitle=${`Placed, by ${period.bucket === 'hour' ? 'day' : period.bucket}`} load=${ordersLoad}
          series=${[{ key: 'value', label: 'Orders placed' }]} type="bar" format=${(v) => num(v)}
          footer=${totals && html`
            <div class="mcsh-staff-footline">
              <span>${plural(totals.orders_placed, 'order')} placed${totals.orders_failed ? `, ${num(totals.orders_failed)} failed` : ''}</span>
              ${totals.orders_failed > 0 ? html`<${Link} href=${listHref('/staff/orders', { status: 'failed', ...dates })} class="mcsh-staff-link">See the failed orders<//>` : html`<${Link} href=${listHref('/staff/orders', dates)} class="mcsh-staff-link">See the orders<//>`}
            </div>
          `} />
        <${ChartPanel} icon="inbox" title="Support" subtitle=${`Tickets opened, by ${period.bucket === 'hour' ? 'day' : period.bucket}`} load=${ticketsLoad}
          series=${[{ key: 'value', label: 'Tickets opened' }]} type="bar" format=${(v) => num(v)}
          footer=${sup && html`<div class="mcsh-staff-footline"><span>${num(sup.total_opened)} opened · ${num(sup.closed)} closed</span><${Link} href=${listHref('/staff/inbox', dates)} class="mcsh-staff-link">See the tickets<//></div>`} />
      </div>

      <${Panel} icon="coins" title="Support speed" subtitle="Replies and resolutions, for the tickets in this period">
        <${Facts} cols=${3} items=${[
          { label: 'First reply', value: sup?.first_response_median_seconds != null ? duration(sup.first_response_median_seconds) : null, help: 'Median time to the first staff reply' },
          { label: 'Resolution', value: sup?.resolution_median_seconds != null ? duration(sup.resolution_median_seconds) : null, help: 'Median time from opening to closing' },
          { label: 'Within SLA', value: sup?.sla_compliance_percent != null ? html`<strong class=${sup.sla_compliance_percent < 90 ? 'mcsh-staff-late' : 'mcsh-staff-ok'}>${sup.sla_compliance_percent}%</strong> <span class="mcsh-quiet mcsh-xs">of ${num(sup.sla_answered)} answered</span>` : null, help: 'The share of answered tickets whose first reply came inside the department\u2019s target' },
        ]} />
      <//>

      <div class="mcsh-staff-grid mcsh-staff-grid--pair">
        <${Panel} icon="banknote" title="Refunds" subtitle="Money returned, per day" help="Refunds are shown as positive money handed back.">
          ${loading ? html`<${SkeletonRows} rows=${1} height="6rem" panel=${false} />` : html`
            <${TrendChart} series=${[{ key: 'value', label: 'Refunded' }]} type="bar" format=${(v) => moneyShort(v, code)} height=${160}
              data=${(rev?.refunds || []).map((v, i) => ({ x: (d?.series || [])[i], value: Math.abs(Number(v) || 0) }))}
              xFormat=${dayLabel} href=${(x) => listHref('/staff/payments', { type: 'refund', created_after: x, created_before: x })} ariaLabel="Refunds per day" empty="No refunds in this period" />
          `}
        <//>
        <${Panel} icon="log-out" title="Churn" subtitle="Services canceled or terminated, per day" help="A service counts on the day it was canceled or terminated, whichever came first; a suspension is not churn.">
          ${loading ? html`<${SkeletonRows} rows=${1} height="6rem" panel=${false} />` : html`
            <${TrendChart} series=${[{ key: 'value', label: 'Ended', tone: 'danger' }]} type="bar" format=${(v) => num(v)} height=${160}
              data=${(d?.orders?.ended || []).map((v, i) => ({ x: (d?.series || [])[i], value: v }))}
              xFormat=${dayLabel} ariaLabel="Services ended per day" empty="Nothing ended in this period" />
            ${d?.orders?.new_already_ended > 0 && html`<p class="mcsh-quiet mcsh-xs">${plural(d.orders.new_already_ended, 'order')} placed in this period ${d.orders.new_already_ended === 1 ? 'has' : 'have'} already ended.</p>`}
          `}
        <//>
      </div>

      <div class="mcsh-staff-grid mcsh-staff-grid--pair">
        <${Panel} icon="package" title="Revenue by product" subtitle="Paid invoice lines by the product they billed">
          ${loading ? html`<${SkeletonRows} rows=${3} height="1.25rem" panel=${false} />` : html`
            <${BarList} format=${(v) => money(v, code)} empty="No paid invoices in this period"
              items=${(rev?.by_product || []).map((r) => ({ label: r.product, value: Number(r.total), sub: plural(r.invoices, 'invoice'), href: listHref('/staff/orders', { plan: r.product }) }))} />
          `}
        <//>
        <${Panel} icon="inbox" title="Tickets by department" subtitle="Opened in this period">
          ${loading ? html`<${SkeletonRows} rows=${3} height="1.25rem" panel=${false} />` : html`
            <${BarList} format=${(v) => plural(v, 'ticket')} empty="No tickets in this period"
              items=${(sup?.by_department || []).map((r) => ({ label: departmentName(r.department, departments), value: r.count, href: listHref('/staff/inbox', { department: r.department }) }))} />
          `}
        <//>
      </div>

      <${Panel} icon="trending-up" title="Right now" subtitle="Figures that ignore the period" help="Recurring revenue is what the services active right now bill in a month, normalized from their cycles. Outstanding is what customers still owe on unpaid and overdue invoices.">
        <${Facts} cols=${3} items=${[
          { label: 'Recurring', value: rev ? html`<${Link} href="/staff/orders?status=active" class="mcsh-staff-link">${money(totals?.mrr ?? rev.mrr, code)} a month<//>` : null },
          { label: 'Active services', value: rev && rev.active_services != null ? html`<${Link} href="/staff/orders?status=active" class="mcsh-staff-link">${num(rev.active_services)}<//>${activeDelta ? html` <span class="mcsh-quiet mcsh-xs">${activeDelta > 0 ? '+' : ''}${num(activeDelta)} net in the period</span>` : ''}` : null },
          { label: 'Outstanding', value: rev ? html`<${Link} href="/staff/invoices?status=due" class="mcsh-staff-link">${money(rev.outstanding_total, code)}<//> <span class="mcsh-quiet mcsh-xs">on ${plural(rev.outstanding_count, 'open invoice')}</span>` : null },
        ]} />
      <//>

      <div ref=${visitorsMark} class="mcsh-staff-visitors__start" aria-hidden="true"></div>
      <${VisitorsSection} load=${visitors} realtime=${realtime} metric=${metric} onMetric=${(key) => update({ metric: key })} compareMode=${period.compareMode} />

      <div ref=${acquisitionMark} class="mcsh-staff-visitors__end" aria-hidden="true"></div>
      <${AcquisitionSection} load=${acquisition} span=${{ from: period.from, to: period.to }} compareMode=${period.compareMode} onCurrency=${setCurrency} />
      <//>
    <//>
  `;
}
