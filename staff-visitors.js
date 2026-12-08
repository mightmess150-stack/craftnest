/**
 * The Visitors section of Analytics: who came to the storefront over the
 * page's period, how often they came back and what they read.
 *
 * It reads `staff/insights/visitors` and `staff/insights/visitors/realtime`
 * (`lib/staff-visitors.js` reads both answers and holds the words). Six
 * figures lead as tabs over one chart of the figure picked, with the
 * comparison dashed beside it and the last 30 minutes next to them; then new
 * against returning users and the devices, the pages and the countries, the
 * browsers, the systems and the referring sites, and the hours of the week
 * visitors come in. The lists count sessions, as the API's daily rollups do.
 * The page owns both reads: the period's through `useLoad`, the last 30
 * minutes through `usePoll`. A server that does not have the routes yet
 * answers 404 and the section says so quietly. While the period's days are
 * still being rolled up and it has no sessions yet, every empty chart and
 * list says the figures are being prepared.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { SkeletonRows } from './skeleton.js';
import {
  DAILY_TOP_NOTE, LIVE_HREF, PAGES_KEPT_NOTE, PREPARING_EMPTY, VISITORS_LIMIT, VISITOR_METRICS, bucketWord, chartValue, countryName, deviceLabel, deviceTone, isPreparing,
  isQuiet, metricOf, metricRows, metricValue, minuteLabel, nameOrUnknown, pagePath, plural, readRealtime, readVisitors, seriesLabels, sharePercent, shareText,
  visitorNotes,
} from '../lib/staff-visitors.js';
import { rangeText } from '../lib/staff-period.js';
import {
  BarList, Bars, DataTable, Donut, EmptyState, Heatmap, Link, LoadError, Meter, MetricTabs, Panel, RowTitle, StaffSection, TrendChart, num,
} from './staff-ui.js';

const html = htm.bind(h);

const figure = (n) => metricValue('count', n);
/** The most slices a ring holds; the API answers four device words. */
const RING_PARTS = 6;
const TREND_ID = 'staff-visitors-trend';

/** A share of a whole as a short bar with its percent beside it. */
function Share({ part, whole, label }) {
  const pct = sharePercent(part, whole);
  if (pct == null) return html`<span class="mcsh-quiet">—</span>`;
  return html`
    <span class="mcsh-staff-visitors__share">
      <${Meter} value=${pct} tone="accent" label=${label} />
      <span class="mcsh-quiet mcsh-xs">${shareText(part, whole)}</span>
    </span>
  `;
}

/** The quiet line under the heading: the time zone, bots, what is partial and the comparison. A line's slot is kept while the answer is on its way. */
function Notes({ model, compareMode }) {
  const lines = visitorNotes(model, compareMode);
  return html`<p class="mcsh-staff-visitors__notes mcsh-quiet mcsh-xs">${lines.length ? lines.join(' ') : '\u00a0'}</p>`;
}

/** The six figures as tabs over the chart of the one picked, with the comparison dashed and the figure's definition under it. */
function Trend({ model, waiting, preparing, metric, onMetric }) {
  const picked = metricOf(metric);
  const t = model ? model.totals : {};
  const before = model ? model.previous : null;
  const items = VISITOR_METRICS.map((m) => ({
    key: m.key,
    label: m.label,
    value: waiting ? '' : metricValue(m.kind, t[m.key]),
    delta: before && t[m.key] != null ? { current: t[m.key], previous: before[m.key], invert: m.invert } : undefined,
    help: m.help,
  }));
  const { rows, label, compared } = metricRows(model, picked.key);
  const names = seriesLabels(model);
  const series = [{ key: 'value', label: names.current }, ...(compared ? [{ key: 'previous', label: names.previous, dashed: true }] : [])];
  const bucket = bucketWord(model?.bucket);
  const span = model?.from && model?.to ? rangeText(model.from, model.to) : '';
  const type = picked.kind === 'count' ? 'area' : 'line';
  return html`
    <${Panel} icon="line-chart" title="Traffic" subtitle=${`By ${bucket}${span ? ` · ${span}` : ''}`} class="mcsh-staff-visitors__trend">
      <${MetricTabs} items=${items} value=${picked.key} onChange=${onMetric} ariaLabel="Figure to chart" controls=${TREND_ID} loading=${waiting} />
      <div id=${TREND_ID} role="tabpanel" aria-label=${`${picked.label} by ${bucket}`}>
        ${waiting
          ? html`<${SkeletonRows} rows=${1} height="16.25rem" panel=${false} />`
          : html`<${TrendChart} series=${series} data=${rows} type=${type} height=${260} format=${(v) => chartValue(picked.kind, v)} xFormat=${label}
              ariaLabel=${`${picked.label} by ${bucket}, ${names.current}${compared ? ` against ${names.previous}` : ''}`}
              empty=${preparing ? PREPARING_EMPTY : 'No visits in this period. The chart fills as visitors arrive.'} />`}
      </div>
      <div class="mcsh-staff-visitors__define">
        ${VISITOR_METRICS.map((m) => html`<p key=${m.key} class="mcsh-quiet mcsh-xs" aria-hidden=${m.key === picked.key ? undefined : 'true'}>${m.help}</p>`)}
      </div>
    <//>
  `;
}

/** The last 30 minutes: how many are active, a bar a minute and the pages they have open. */
function Realtime({ poll }) {
  const now = readRealtime(poll?.data);
  const error = poll?.error || '';
  // A server without the route is asked nothing more, so the footer stops promising a refresh.
  const footer = html`
    <div class="mcsh-staff-footline">
      <span>${now?.unavailable ? '' : 'Refreshes every 30 seconds'}</span>
      <${Link} href=${LIVE_HREF} class="mcsh-staff-link">Open Live<//>
    </div>
  `;
  let body;
  if (error && !now) {
    body = html`<${LoadError} message=${error} onRetry=${poll.reload} />`;
  } else if (now?.unavailable) {
    body = html`<${EmptyState} compact icon="activity" title="Not available on this server" body="This server does not report the last 30 minutes yet." />`;
  } else if (!now) {
    body = html`<${SkeletonRows} rows=${3} height="4rem" panel=${false} />`;
  } else {
    const n = now.perMinute.length;
    const active = now.active;
    body = html`
      ${error && html`<p class="mcsh-quiet mcsh-xs">Could not refresh · ${error}. These are the last figures we got.</p>`}
      <div class="mcsh-staff-visitors__now">
        <strong>${active == null ? '—' : num(active)}</strong>
        <span class="mcsh-quiet mcsh-sm">${Number(active) === 1 ? 'visitor active' : 'visitors active'}</span>
      </div>
      ${n > 0 && html`
        <div class="mcsh-staff-chart">
          <${Bars} values=${now.perMinute} labels=${now.perMinute.map((_, i) => minuteLabel(i, n))} tone="info" format=${(v) => plural(v, 'visitor')} />
          <div class="mcsh-staff-chart__axis"><span>${minuteLabel(0, n)}</span><span>${minuteLabel(n - 1, n)}</span></div>
        </div>
      `}
      <p class="mcsh-staff-visitors__label mcsh-quiet mcsh-xs">Pages open now</p>
      <${BarList} format=${(v) => num(v)} empty="Nobody has a page open right now. Pages show here within a minute of a visit."
        items=${now.pages.slice(0, 5).map((p) => ({ label: pagePath(p.path) || '/', value: p.users }))} />
    `;
  }
  return html`
    <${Panel} icon="activity" title="Last 30 minutes" subtitle="Visitors on the storefront now, bots left out" footer=${footer}
      help="Active visitors are the browsers seen on the storefront in the last 30 minutes. Each bar counts the visitors seen in one minute.">
      ${body}
    <//>
  `;
}

function NewReturning({ model, waiting, preparing }) {
  const t = model ? model.totals : {};
  // The legend writes each part's share of the two together, so the parts carry no line of their own.
  const items = [
    { key: 'new', label: 'New', value: t.new_users, tone: 'accent' },
    { key: 'returning', label: 'Returning', value: t.returning_users, tone: 'info' },
  ];
  return html`
    <${Panel} icon="user-plus" title="New and returning" subtitle="Users by whether they visited before the period"
      help="A new user's first visit falls in the period. A returning user visited the storefront before it.">
      ${waiting
        ? html`<${SkeletonRows} rows=${1} height="10rem" panel=${false} />`
        : html`<${Donut} items=${items} format=${(v) => num(v)} center=${{ value: figure(t.users), label: Number(t.users) === 1 ? 'user' : 'users' }}
            ariaLabel="New and returning users" empty=${preparing ? PREPARING_EMPTY : 'No users in this period. The chart fills as visitors arrive.'} />`}
    <//>
  `;
}

function Devices({ model, waiting, preparing }) {
  // The legend writes each device's share of the sessions, so a slice carries no line of its own.
  const items = (model ? model.devices : []).filter((d) => d.sessions != null).map((d) => ({
    key: d.device, label: deviceLabel(d.device), value: d.sessions, tone: deviceTone(d.device),
  })).slice(0, RING_PARTS);
  return html`
    <${Panel} icon="smartphone" title="Devices" subtitle="Sessions by the kind of device">
      ${waiting
        ? html`<${SkeletonRows} rows=${1} height="10rem" panel=${false} />`
        : html`<${Donut} items=${items} format=${(v) => num(v)} ariaLabel="Sessions by device"
            empty=${preparing ? PREPARING_EMPTY : 'No sessions in this period. Devices show here once visitors arrive.'} />`}
    <//>
  `;
}

/** What the pages list says when it has no rows: still being prepared, nothing kept, nothing recorded, or nobody came. */
function pagesEmpty(model) {
  if (isPreparing(model)) return { title: 'Still being prepared', body: PREPARING_EMPTY };
  const visited = model && Number(model.totals.sessions) > 0;
  if (visited && !model.pagesComplete) return { title: 'No page views kept for this period', body: PAGES_KEPT_NOTE };
  if (visited) return { title: 'No page views recorded', body: 'Visits were counted but no page views were. Check that the tracking script runs on every page.' };
  return { title: 'No page views in this period', body: 'Pages show here once visitors open the storefront.' };
}

function Pages({ model, waiting }) {
  const total = model ? model.totals.views : null;
  const empty = pagesEmpty(model);
  return html`
    <${Panel} icon="file-text" title="Pages" subtitle="The pages viewed most in the period" flush=${true}
      help=${`Views count each time a page opens, and sessions count the visits that opened the page. ${DAILY_TOP_NOTE}`}
      footer=${model && !model.pagesComplete && model.pages.length > 0 && html`<p class="mcsh-quiet mcsh-xs">${PAGES_KEPT_NOTE}</p>`}>
      <${DataTable}
        rows=${model ? model.pages.slice(0, VISITORS_LIMIT) : []}
        stack=${true}
        loading=${waiting}
        emptyIcon="file-text"
        emptyTitle=${empty.title}
        emptyBody=${empty.body}
        columns=${[
          { key: 'path', label: 'Page', fill: true, render: (r) => html`<${RowTitle} class="mcsh-mono" title=${r.path || '/'}>${pagePath(r.path) || '/'}<//>` },
          { key: 'views', label: 'Views', align: 'num', render: (r) => figure(r.views) },
          { key: 'sessions', label: 'Sessions', align: 'num', render: (r) => figure(r.sessions) },
          { key: 'share', label: 'Share of views', render: (r) => html`<${Share} part=${r.views} whole=${total} label=${`${pagePath(r.path) || '/'} share of views`} />` },
        ]}
      />
    <//>
  `;
}

/** A ranked list in a panel, with a skeleton of its own height while the answer is on its way. */
function Ranked({ icon, title, subtitle, help, waiting, items, empty }) {
  return html`
    <${Panel} icon=${icon} title=${title} subtitle=${subtitle} help=${help}>
      ${waiting
        ? html`<${SkeletonRows} rows=${5} height="1.75rem" panel=${false} />`
        : html`<${BarList} items=${items.slice(0, VISITORS_LIMIT)} format=${(v) => num(v)} empty=${empty} />`}
    <//>
  `;
}

/** A ranked list's rows: each row's sessions, with its share of the period's sessions under the name. */
const bySessions = (list, sessions, name) => list.filter((r) => r.sessions != null)
  .map((r) => ({ label: name(r), value: r.sessions, sub: `${shareText(r.sessions, sessions)} of sessions` }));

function Hours({ model, waiting, preparing }) {
  const zone = model?.zone;
  return html`
    <${Panel} icon="clock" title="When visitors come" subtitle=${zone ? `Sessions by weekday and hour, in ${zone} time` : 'Sessions by weekday and hour'}
      help="Each square counts the sessions that started in that hour of that weekday, over the whole period.">
      ${waiting
        ? html`<${SkeletonRows} rows=${1} height="11rem" panel=${false} />`
        : html`<${Heatmap} data=${model.hours} format=${(v) => plural(v, 'session')}
            empty=${preparing ? PREPARING_EMPTY : 'No visits in this period. The grid fills as visitors arrive.'} />`}
    <//>
  `;
}

/**
 * `load` is the page's `useLoad` of `staff/insights/visitors` (404 read as
 * `{ unavailable: true }`), `realtime` its `usePoll` of the last 30 minutes
 * (404 read the same way), `metric` the key of the figure charted (from the
 * address) and `onMetric(key)` picks another. `compareMode` is the picker's
 * own word, for the line that says what the changes compare with.
 */
export function VisitorsSection({ load, realtime, metric, onMetric, compareMode }) {
  const model = readVisitors(load.data);
  const head = html`<${StaffSection} icon="users" title="Visitors" description="Who came to the storefront, how often and what they read" />`;
  if (load.error && !load.data) {
    return html`${head}<${LoadError} message=${load.error} onRetry=${load.reload} />`;
  }
  if (model?.unavailable) {
    return html`
      ${head}
      <${Panel}>
        <${EmptyState} compact icon="users" title="Not available on this server" body="This server does not report visitors yet." />
      <//>
    `;
  }
  const waiting = !model;
  const sessions = model ? model.totals.sessions : null;
  const quiet = isQuiet(model);
  // A period whose days are not rolled up yet is empty for now, not empty because nobody came.
  const preparing = isPreparing(model);
  const emptyOf = (none, unknown) => (preparing ? PREPARING_EMPTY : quiet ? none : unknown);
  return html`
    ${head}
    <${Notes} model=${model} compareMode=${compareMode} />
    <div class="mcsh-staff-visitors__lead">
      <${Trend} model=${model} waiting=${waiting} preparing=${preparing} metric=${metric} onMetric=${onMetric} />
      <${Realtime} poll=${realtime} />
    </div>
    <div class="mcsh-staff-grid mcsh-staff-grid--pair">
      <${NewReturning} model=${model} waiting=${waiting} preparing=${preparing} />
      <${Devices} model=${model} waiting=${waiting} preparing=${preparing} />
    </div>
    <div class="mcsh-staff-grid mcsh-staff-grid--pair">
      <${Pages} model=${model} waiting=${waiting} />
      <${Ranked} icon="globe" title="Countries" subtitle="Sessions by country" waiting=${waiting}
        help=${`Each session counts in the country it came from. ${DAILY_TOP_NOTE}`}
        empty=${emptyOf('No sessions in this period. Countries show here once visitors arrive.', 'No country is known for the sessions in this period.')}
        items=${bySessions(model ? model.countries : [], sessions, (r) => countryName(r.code))} />
    </div>
    <div class="mcsh-staff-visitors__trio">
      <${Ranked} icon="compass" title="Browsers" subtitle="Sessions by browser" waiting=${waiting} help=${DAILY_TOP_NOTE}
        empty=${emptyOf('No sessions in this period. Browsers show here once visitors arrive.', 'No browser is known for the sessions in this period.')}
        items=${bySessions(model ? model.browsers : [], sessions, (r) => nameOrUnknown(r.name))} />
      <${Ranked} icon="monitor" title="Operating systems" subtitle="Sessions by operating system" waiting=${waiting} help=${DAILY_TOP_NOTE}
        empty=${emptyOf('No sessions in this period. Systems show here once visitors arrive.', 'No operating system is known for the sessions in this period.')}
        items=${bySessions(model ? model.systems : [], sessions, (r) => nameOrUnknown(r.name))} />
      <${Ranked} icon="link" title="Referring sites" subtitle="Sessions that came from a link on another site" waiting=${waiting}
        help=${`The site whose link a visitor followed to arrive. A visit typed in or opened from a bookmark has none. ${DAILY_TOP_NOTE}`}
        empty=${emptyOf('No sessions in this period. Sites show here once visitors arrive from links.', 'No session came from a link on another site in this period.')}
        items=${bySessions(model ? model.referrers : [], sessions, (r) => r.domain)} />
    </div>
    <${Hours} model=${model} waiting=${waiting} preparing=${preparing} />
  `;
}
