/**
 * Reports (/staff/insights/reports, billing and up): one figure, split the
 * way a person chooses, over a period and against another.
 *
 * The page opens on a sentence, "Show [net revenue] by [plan] as [ranked
 * bars] (top 10)", and only offers the pairs the report route accepts (the
 * registry says which dimensions each figure takes). Under it the chart, a
 * footer with the total against the previous period, and the table behind the
 * chart, whose every row links to the list it counts. The builder's whole
 * state is in the address, so a report can be sent to a colleague, and a saved
 * report (`staff/views`, entity `report`) is that address under a name, shared
 * with the team or mailed on a schedule. The CSV is the table on screen.
 */
import { h } from '../vendor/preact.mjs';
import { useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { SkeletonRows } from '../components/skeleton.js';
import { SaveReportDialog, SavedReports } from '../components/staff-report-saves.js';
import { can, fetchMe, useMe } from '../lib/staff-view.js';
import { useUpdatedAt } from '../lib/staff-billing-load.js';
import {
  INSIGHTS_ROLES_NOTE, changeOf, changeText, chartsFor, insightPeriod, queryString, reportCsv, reportFilters, reportHref, reportQuery, reportValue,
  validChart, validDimension,
} from '../lib/staff-billing.js';
import { periodDefaults, rangeText } from '../lib/staff-period.js';
import {
  BarList,
  Button,
  Callout,
  DataTable,
  LoadError,
  Panel,
  PeriodPicker,
  PickField,
  RowSub,
  RowTitle,
  StaffGate,
  StaffPage,
  StaffWait,
  TrendChart,
  compact,
  describe,
  money,
  useLoad,
  useSavedViews,
  useUrlFilters,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const LIMITS = [5, 10, 20, 50].map((n) => ({ value: String(n), label: String(n) }));

/** A rise in these is the bad one. */
const INVERT = new Set(['refunds', 'orders_failed', 'median_first_reply']);

const DEFAULTS = { metric: 'net_revenue', dimension: 'plan', chart: 'list', limit: 10 };

/** A money figure short enough for a chart's axis: "$1.2K". */
function moneyShort(value, code) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code || 'USD', notation: 'compact', maximumFractionDigits: 1 }).format(Number(value));
  } catch {
    return compact(value);
  }
}

const isTime = (registry, key) => {
  const found = (registry?.dimensions || []).find((d) => d.key === key);
  return found ? found.kind === 'time' : ['day', 'week', 'month'].includes(key);
};

/** The report on a download: the rows on screen as CSV. */
function download(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** What changed, as a figure and a word in its own colour. */
function Change({ value, previous, invert }) {
  const c = changeOf(value, previous, { invert });
  const cls = c.tone === 'good' ? 'mcsh-staff-ok' : c.tone === 'bad' ? 'mcsh-staff-late' : 'mcsh-quiet';
  return html`<span class=${cls}>${changeText(value, previous)}</span>`;
}

export function StaffReportsPage() {
  const defaults = useRef({ ...DEFAULTS, ...periodDefaults() }).current;
  const { filters, update } = useUrlFilters(defaults);
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const billing = can(me, 'billing');
  const [saving, setSaving] = useState(null); // null | { view } where view is null for a new report
  const saved = useSavedViews('report');
  const registry = useLoad(() => (billing ? staffApi.get('staff/insights/report/registry') : Promise.resolve(null)), [billing]);

  const reg = registry.data;
  const metrics = reg?.metrics || [];
  const metric = metrics.find((m) => m.key === filters.metric) || null;
  const dimension = validDimension(reg, filters.metric, filters.dimension);
  const time = isTime(reg, dimension);
  const chart = validChart(time, filters.chart);
  const limit = Math.min(50, Math.max(1, Number(filters.limit) || 10));
  const { query, capped, period } = insightPeriod(filters);
  const qs = queryString({ metric: filters.metric, dimension, limit, ...query });
  const ready = Boolean(reg) || Boolean(registry.error);
  const report = useLoad(() => (billing && ready ? staffApi.get(`staff/insights/report?${qs}`) : Promise.resolve(null)), [qs, billing, ready]);
  const updatedAt = useUpdatedAt(report.data);

  const header = { icon: 'line-chart', title: 'Reports', back: { href: '/staff/insights', label: 'Analytics' } };
  if (me && !billing) {
    return html`<${StaffPage} ...${header} subtitle="One figure, split the way you choose"><${Callout} tone="info" icon="lock" compact>${INSIGHTS_ROLES_NOTE}<//><//>`;
  }

  const answer = report.data;
  const format = answer?.metric?.format || metric?.format;
  const code = answer?.currency || 'USD';
  const rows = Array.isArray(answer?.rows) ? answer.rows : [];
  const compared = answer?.previous_total != null || rows.some((r) => r?.previous != null);
  const invert = INVERT.has(filters.metric);
  const labels = new Map();
  const points = (time ? (answer?.series || rows) : rows).map((r) => {
    const x = r.x ?? r.key ?? r.label;
    labels.set(x, r.label || x);
    return { x, value: r.value, previous: r.previous, filter: r.filter };
  });
  const show = (v) => reportValue(v, format, code);
  const currencies = Array.isArray(answer?.currencies) ? answer.currencies : [];
  const several = currencies.length > 1;
  const metricLabel = answer?.metric?.label || metric?.label || '';
  const dimensionLabel = answer?.dimension?.label || (reg?.dimensions || []).find((d) => d.key === dimension)?.label || dimension;
  const title = metricLabel ? `${metricLabel} by ${dimensionLabel.toLowerCase()}` : 'Report';
  const periodWords = rangeText(period.from, period.to);
  const compareWords = period.compare ? ` against ${rangeText(period.compare.from, period.compare.to)}` : '';
  const dimensionOptions = (metric?.dimensions || []).map((key) => ({ value: key, label: (reg?.dimensions || []).find((d) => d.key === key)?.label || key }));
  const chartOptions = chartsFor(time).map((c) => ({ value: c.key, label: c.label }));
  const totalWord = format === 'duration' ? 'Overall' : 'Total';
  const reload = () => { report.reload(); saved.reload(); };

  const pickMetric = (key) => {
    const next = validDimension(reg, key, dimension);
    update({ metric: key, dimension: next, chart: validChart(isTime(reg, next), chart) });
  };
  const pickDimension = (key) => update({ dimension: key, chart: validChart(isTime(reg, key), chart) });

  const active = (saved.views || []).find((v) => {
    const want = reportQuery({ ...defaults, ...reportFilters(v.query) });
    const have = reportQuery({ ...filters, dimension, chart });
    return JSON.stringify(want) === JSON.stringify(have);
  })?.id ?? null;
  const loadSaved = (view) => {
    update({ ...defaults, ...reportFilters(view.query) });
    showToast(`Report “${view.name}” loaded`);
  };
  const deleteSaved = async (view) => {
    try {
      await saved.remove(view.id);
      showToast(`Report “${view.name}” deleted`);
    } catch (err) {
      showToast(`Could not delete “${view.name}” · ${describe(err)}`, 'error');
    }
  };
  const exportCsv = () => {
    download(reportCsv(answer), `report-${filters.metric}-by-${dimension}-${period.from}-to-${period.to}.csv`);
    showToast(`${title} exported as CSV`);
  };
  const toSave = { ...filters, dimension, chart };

  const chartBody = () => {
    if (report.error && !answer) return html`<${LoadError} message=${report.error} onRetry=${report.reload} />`;
    if (!answer) return html`<${SkeletonRows} rows=${1} height="13rem" panel=${false} />`;
    if (chart === 'list') {
      return html`<${BarList} format=${show} empty="Nothing to show for this period"
        items=${rows.map((r) => ({ label: r.label, value: r.value, sub: compared && r.previous != null ? `Before ${show(r.previous)}` : undefined, href: reportHref(r.filter) }))} />`;
    }
    const series = [{ key: 'value', label: metricLabel || 'Value' }, ...(compared ? [{ key: 'previous', label: 'Previous period', dashed: true }] : [])];
    return html`<${TrendChart} series=${series} data=${points} type=${chart === 'line' ? 'line' : 'bar'} height=${240}
      format=${format === 'money' ? (v) => moneyShort(v, code) : format === 'duration' || format === 'percent' ? (v) => reportValue(v, format) : undefined}
      xFormat=${(x) => labels.get(x) ?? String(x ?? '')} href=${(x, row) => reportHref(row?.filter)} ariaLabel=${title} empty="Nothing to show for this period" />`;
  };

  return html`
    <${StaffPage} ...${header} subtitle="One figure, split the way you choose, over a period" onRefresh=${reload} updatedAt=${updatedAt} refreshing=${report.loading && Boolean(answer)}
      actions=${html`<${Button} size="sm" variant="ghost" icon="download" disabled=${!answer || !rows.length} onClick=${exportCsv} title="The table below, as a CSV">Export CSV<//>`}
    >
      <${StaffGate} ready=${ready && !report.loading && saved.loaded} wait=${html`<${StaffWait} rows=${3} height="9rem" toolbar=${false} />`}>
      <div class="mcsh-staff-grid mcsh-staff-grid--detail">
        <div class="mcsh-stack">
          <${Panel} icon="sliders" title="What to show">
            <div class="mcsh-staff-sentence" role="group" aria-label="What the report shows">
              <span class="mcsh-staff-sentence__word">Show</span>
              <${PickField} label="Figure" value=${filters.metric} options=${metrics.map((m) => ({ value: m.key, label: m.label }))} onChange=${pickMetric} disabled=${!reg} placeholder="Choose a figure" size="sm" />
              <span class="mcsh-staff-sentence__word">by</span>
              <${PickField} label="Split by" value=${dimension} options=${dimensionOptions} onChange=${pickDimension} disabled=${!reg} size="sm" />
              <span class="mcsh-staff-sentence__word">as</span>
              <${PickField} label="Chart" value=${chart} options=${chartOptions} onChange=${(v) => update({ chart: v })} size="sm" />
              ${!time && html`
                <span class="mcsh-staff-sentence__word">top</span>
                <${PickField} label="How many" value=${String(limit)} options=${LIMITS} onChange=${(v) => update({ limit: Number(v) })} size="sm" class="mcsh-staff-sentence__short" />
              `}
            </div>
            <div class="mcsh-staff-periodbar">
              <${PeriodPicker} value=${filters} onChange=${(patch) => update(patch)} ariaLabel="Period" />
              <span class="mcsh-quiet mcsh-sm">${capped ? 'All time shows the last 366 days at most.' : period.compare ? `Set against ${rangeText(period.compare.from, period.compare.to)}.` : 'Not set against another period.'}</span>
            </div>
          <//>

          ${several && html`<${Callout} tone="info" compact>This report has money in ${currencies.map((c) => c.currency).join(' and ')}. The chart and table read ${code}; the total lists each currency.<//>`}
          ${answer?.truncated && html`<${Callout} tone="warn" compact>Only the newest 20,000 tickets were read for this median, so it may differ a little from the whole period.<//>`}

          <${Panel} icon=${chart === 'list' ? 'bar-chart' : 'line-chart'} title=${title} subtitle=${`${periodWords}${compareWords}`}
            footer=${answer && html`
              <div class="mcsh-staff-footline">
                <span>${totalWord} <strong>${several ? currencies.map((c) => money(c.total, c.currency)).join(' + ') : show(answer.total)}</strong></span>
                ${compared && html`<span><span class="mcsh-quiet">Previous ${several ? currencies.map((c) => money(c.previous_total, c.currency)).join(' + ') : show(answer.previous_total)}</span> <${Change} value=${answer.total} previous=${answer.previous_total} invert=${invert} /></span>`}
              </div>
            `}>
            ${chartBody()}
          <//>

          <${Panel} icon="list" title="The figures" subtitle=${time ? 'One row per period; a row opens the list it counts' : 'The biggest groups first; a row opens the list it counts'} flush=${true}>
            <${DataTable}
              loading=${report.loading && !answer}
              rows=${rows}
              rowKey=${(r) => r.key ?? r.label}
              rowHref=${(r) => reportHref(r.filter) || null}
              emptyIcon="line-chart"
              emptyTitle="Nothing to report for this period"
              emptyBody="Pick a longer period, or another figure."
              columns=${[
                { key: 'label', label: dimensionLabel, fill: true, render: (r) => html`
                  <${RowTitle}>${r.label}<//>
                  ${r.by_currency && html`<${RowSub}>${Object.entries(r.by_currency).filter(([c]) => c !== code).map(([c, v]) => money(v, c)).join(' + ')}<//>`}
                ` },
                { key: 'value', label: metricLabel || 'Value', align: 'num', render: (r) => show(r.value) },
                ...(compared ? [
                  { key: 'previous', label: 'Previous', align: 'num', hideBelow: 'md', render: (r) => (r.previous == null ? html`<span class="mcsh-quiet">—</span>` : show(r.previous)) },
                  { key: 'change', label: 'Change', align: 'num', render: (r) => html`<${Change} value=${r.value} previous=${r.previous} invert=${invert} />` },
                ] : []),
              ]}
              footer=${answer && rows.length ? html`<span class="mcsh-quiet mcsh-xs">${totalWord}: ${several ? currencies.map((c) => money(c.total, c.currency)).join(' + ') : show(answer.total)}</span>` : undefined}
            />
          <//>
        </div>

        <div class="mcsh-stack">
          <${SavedReports} views=${saved.views} loaded=${saved.loaded} supported=${saved.supported} error=${saved.error} me=${me} active=${active}
            onLoad=${loadSaved} onSave=${() => setSaving({ view: null })} onUpdate=${(view) => setSaving({ view })} onDelete=${deleteSaved} />
          ${registry.error && html`<${LoadError} message=${`Could not read what reports can show · ${registry.error}`} onRetry=${registry.reload} />`}
        </div>
      </div>
      <//>
      ${saving && html`<${SaveReportDialog} view=${saving.view} query=${reportQuery(toSave)} me=${me}
        onSaved=${() => { setSaving(null); saved.reload(); }} onClose=${() => setSaving(null)} />`}
    <//>
  `;
}

