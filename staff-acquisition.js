/**
 * The Acquisition section of Analytics: where visits, sign-ups and orders came
 * from over the page's period, set against the one before it.
 *
 * It reads `staff/insights/acquisition` (`lib/staff-acquisition.js` reads the
 * answer and holds the words). Six figures lead; then the channels by last
 * touch, the first touch and how buyers moved from it to their last, the
 * sources, campaigns and landing pages, the devices, the click ids and the
 * answers to "How did you first hear about us?", and the return on ad spend.
 * Every row that counts orders is a link to the orders it counts, so a number
 * can be checked. A server that does not have the route yet answers 404 and
 * the section says so quietly. Money is in one currency at a time: a switch
 * appears when the period has orders in more than one.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { SkeletonRows } from './skeleton.js';
import { listHref } from '../lib/staff-billing.js';
import { ChannelPill } from './staff-attribution.js';
import {
  MARKETING_SETTINGS_HREF, VISITS_PARTIAL_NOTE, channelLabel, compareNote, deviceLabel, landingPath, moneyMinor, ordersHref, percentBp, ratioText, readAcquisition,
  sourceMedium,
} from '../lib/staff-acquisition.js';
import {
  BarList, DataTable, EmptyState, LoadError, Link, Meter, Panel, RowSub, RowTitle, Segmented, Stat, StatStrip, StaffSection, humanize, num,
} from './staff-ui.js';

const html = htm.bind(h);

const plural = (n, word) => `${num(n)} ${word}${Number(n) === 1 ? '' : 's'}`;

/** A share of a list's orders as a small bar with its percent beside it. */
function Share({ bp, label }) {
  if (bp == null) return html`<span class="mcsh-quiet">—</span>`;
  return html`
    <span class="mcsh-staff-acq__share">
      <${Meter} value=${bp / 100} tone="accent" label=${label} />
      <span class="mcsh-quiet mcsh-xs">${percentBp(bp, 1)}</span>
    </span>
  `;
}

/** The span a figure was counted over as the date filters of the list it leads to. */
const dates = (span) => ({ created_after: span?.from || '', created_before: span?.to || '' });
const figure = (n) => (n == null ? '—' : num(n));
const money = (minor, code) => moneyMinor(minor, code);

/** The orders list a row leads to, or nothing for a row whose filter the API would refuse. */
const linkTo = (filters, span) => ordersHref(filters, span) || null;

const andList = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

function Notes({ model, compareMode }) {
  const lines = [
    `Orders count by last touch. Revenue is without tax${model.currency ? ` and in ${model.currency}` : ''}.`,
    model.currencies.length > 1 ? `This period has orders in ${andList(model.currencies)}. Pick a currency to see its figures.` : '',
    !model.visitsComplete ? VISITS_PARTIAL_NOTE : '',
    compareNote(compareMode),
  ].filter(Boolean);
  return html`<div class="mcsh-staff-acq__notes">${lines.map((line) => html`<p key=${line} class="mcsh-quiet mcsh-xs">${line}</p>`)}</div>`;
}

function Figures({ model, span }) {
  const t = model.totals;
  const p = model.previous;
  const delta = (key) => (p && t[key] != null ? { current: t[key], previous: p[key] } : undefined);
  return html`
    <${StatStrip} cols=${6}>
      <${Stat} icon="eye" tone="cpu" label="Visits" value=${figure(t.visits)} sub="Sessions, bots left out" delta=${delta('visits')} />
      <${Stat} icon="user-plus" tone="players" label="Sign-ups" value=${figure(t.signups)} sub="Accounts created" delta=${delta('signups')}
        href=${listHref('/staff/customers', dates(span))} />
      <${Stat} icon="package" tone="time" label="Orders" value=${figure(t.orders)} sub="Paid, not free" delta=${delta('orders')}
        href=${listHref('/staff/orders', dates(span))} />
      <${Stat} icon="users" tone="players" label="New customers" value=${figure(t.newCustomers)} sub="First paid order" delta=${delta('newCustomers')} />
      <${Stat} icon="banknote" tone="mem" label="Revenue" value=${money(t.revenue, model.currency)} sub="Without tax" delta=${delta('revenue')} />
      <${Stat} icon="trending-up" tone="cpu" label="Conversion rate" value=${percentBp(t.conversion)} sub="Orders over visits" delta=${delta('conversion')} />
    <//>
  `;
}

function Channels({ model, span }) {
  return html`
    <${Panel} icon="layers" title="Channels" subtitle="By the channel of the last visit before the order" flush=${true}>
      <${DataTable}
        rows=${model.channels}
        stack=${true}
        emptyIcon="compass"
        emptyTitle="No visits or orders in this period"
        emptyBody="Channels appear here once visitors arrive and buy."
        rowHref=${(r) => linkTo({ channel: r.channel?.key }, span)}
        columns=${[
          { key: 'channel', label: 'Channel', fill: true, render: (r) => html`
            <span class="mcsh-staff-cell"><${ChannelPill} channel=${r.channel} /><${Share} bp=${r.share} label=${`${channelLabel(r.channel)} share of orders`} /></span>
          ` },
          { key: 'visits', label: 'Visits', align: 'num', render: (r) => figure(r.visits) },
          { key: 'signups', label: 'Sign-ups', align: 'num', render: (r) => figure(r.signups) },
          { key: 'orders', label: 'Orders', align: 'num', render: (r) => figure(r.orders) },
          { key: 'new', label: 'New customers', align: 'num', render: (r) => figure(r.newCustomers) },
          { key: 'revenue', label: 'Revenue', align: 'num', render: (r) => money(r.revenue, model.currency) },
        ]}
      />
    <//>
  `;
}

function FirstTouch({ model, span }) {
  return html`
    <${Panel} icon="git-branch" title="First touch" subtitle="Orders by the channel that first brought the buyer">
      <${BarList} empty="No orders in this period. Orders appear here once a visitor buys."
        format=${(v) => plural(v, 'order')}
        items=${model.firstTouch.map((r) => ({
          label: channelLabel(r.channel),
          value: r.orders,
          sub: `${plural(r.signups ?? 0, 'sign-up')} · ${money(r.revenue, model.currency)}`,
          href: linkTo({ first_channel: r.channel?.key }, span) || undefined,
        }))} />
    <//>
  `;
}

function Matrix({ model, span }) {
  return html`
    <${Panel} icon="filter" title="First touch to last touch" subtitle="How buyers moved between channels" flush=${true}>
      <${DataTable}
        rows=${model.matrix}
        stack=${true}
        emptyIcon="git-branch"
        emptyTitle="No orders in this period"
        emptyBody="Orders appear here once a visitor buys."
        rowHref=${(r) => linkTo({ first_channel: r.first?.key, channel: r.last?.key }, span)}
        columns=${[
          { key: 'first', label: 'First touch', fill: true, render: (r) => html`<${ChannelPill} channel=${r.first} />` },
          { key: 'last', label: 'Last touch', shrink: true, render: (r) => html`<${ChannelPill} channel=${r.last} />` },
          { key: 'orders', label: 'Orders', align: 'num', render: (r) => figure(r.orders) },
          { key: 'revenue', label: 'Revenue', align: 'num', render: (r) => money(r.revenue, model.currency) },
        ]}
      />
    <//>
  `;
}

function Sources({ model, span }) {
  return html`
    <${Panel} icon="link" title="Sources" subtitle="Where the visit came from, as source and medium" flush=${true}>
      <${DataTable}
        rows=${model.sources}
        stack=${true}
        emptyIcon="link"
        emptyTitle="No sources in this period"
        emptyBody="Sources appear here once visitors arrive from other sites, ads or emails."
        rowHref=${(r) => (r.source ? linkTo({ source: r.source, medium: r.medium }, span) : null)}
        columns=${[
          { key: 'source', label: 'Source and medium', fill: true, render: (r) => html`<${RowTitle}>${sourceMedium(r.source, r.medium)}<//>` },
          { key: 'channel', label: 'Channel', shrink: true, render: (r) => html`<${ChannelPill} channel=${r.channel} />` },
          { key: 'visits', label: 'Visits', align: 'num', render: (r) => figure(r.visits) },
          { key: 'orders', label: 'Orders', align: 'num', render: (r) => figure(r.orders) },
          { key: 'new', label: 'New customers', align: 'num', hideBelow: 'md', render: (r) => figure(r.newCustomers) },
          { key: 'revenue', label: 'Revenue', align: 'num', render: (r) => money(r.revenue, model.currency) },
        ]}
      />
    <//>
  `;
}

function Campaigns({ model, span }) {
  return html`
    <${Panel} icon="megaphone" title="Campaigns" subtitle="By the campaign name on the link" flush=${true}>
      <${DataTable}
        rows=${model.campaigns}
        stack=${true}
        emptyIcon="megaphone"
        emptyTitle="No campaigns in this period"
        emptyBody="A campaign appears here once a visitor arrives from a link that names one."
        rowHref=${(r) => (r.campaign ? linkTo({ campaign: r.campaign }, span) : null)}
        columns=${[
          { key: 'campaign', label: 'Campaign', fill: true, render: (r) => html`
            <${RowTitle}>${r.campaign || '—'}<//>
            <${RowSub}>${sourceMedium(r.source, r.medium)}<//>
          ` },
          { key: 'visits', label: 'Visits', align: 'num', render: (r) => figure(r.visits) },
          { key: 'orders', label: 'Orders', align: 'num', render: (r) => figure(r.orders) },
          { key: 'revenue', label: 'Revenue', align: 'num', render: (r) => money(r.revenue, model.currency) },
        ]}
      />
    <//>
  `;
}

function LandingPages({ model }) {
  return html`
    <${Panel} icon="globe" title="Landing pages" subtitle="The first page of a visit" flush=${true}>
      <${DataTable}
        rows=${model.landingPages}
        stack=${true}
        emptyIcon="globe"
        emptyTitle="No landing pages in this period"
        emptyBody="Pages appear here once visitors arrive."
        columns=${[
          { key: 'path', label: 'Page', fill: true, render: (r) => html`<${RowTitle} class="mcsh-mono" title=${r.path}>${landingPath(r.path) || '—'}<//>` },
          { key: 'visits', label: 'Visits', align: 'num', render: (r) => figure(r.visits) },
          { key: 'signups', label: 'Sign-ups', align: 'num', render: (r) => figure(r.signups) },
          { key: 'orders', label: 'Orders', align: 'num', render: (r) => figure(r.orders) },
          { key: 'revenue', label: 'Revenue', align: 'num', render: (r) => money(r.revenue, model.currency) },
        ]}
      />
    <//>
  `;
}

function Devices({ model, span }) {
  return html`
    <${Panel} icon="smartphone" title="Devices" subtitle="Orders by the device the buyer used">
      <${BarList} empty="No orders in this period. Orders appear here once a visitor buys."
        format=${(v) => plural(v, 'order')}
        items=${model.devices.map((r) => ({
          label: deviceLabel(r.device),
          value: r.orders,
          sub: `${plural(r.visits ?? 0, 'visit')} · ${money(r.revenue, model.currency)}`,
          href: (r.device ? linkTo({ device: r.device }, span) : null) || undefined,
        }))} />
    <//>
  `;
}

function ClickIds({ model }) {
  const c = model.clickIds;
  const none = !c.orders;
  return html`
    <${Panel} icon="zap" title="Click ID coverage" subtitle="Orders that carry an ad network's click ID">
      ${none
        ? html`<${EmptyState} compact icon="zap" title="No orders in this period" body="Orders appear here once a visitor buys." />`
        : html`
          <div class="mcsh-staff-acq__figure">
            <strong>${percentBp(c.rate, 1)}</strong>
            <span class="mcsh-quiet mcsh-sm">${figure(c.withClickId)} of ${plural(c.orders, 'order')} carried one</span>
          </div>
          <${BarList} empty="No ad network clicks in this period." format=${(v) => plural(v, 'order')}
            items=${c.networks.map((n) => ({ label: n.network, value: n.orders }))} />
        `}
    <//>
  `;
}

function HeardAbout({ model, span }) {
  return html`
    <${Panel} icon="message-circle" title="How customers heard about us" subtitle="The answer buyers give after an order">
      <${BarList} empty="Nobody has answered yet. Buyers are asked once after they order."
        format=${(v) => plural(v, 'order')}
        items=${model.heardAbout.map((r) => ({
          label: r.label || humanize(r.source),
          value: r.orders,
          sub: `${percentBp(r.share, 1)} of orders`,
          href: (r.source ? linkTo({ heard_about: r.source }, span) : null) || undefined,
        }))} />
    <//>
  `;
}

function ReturnOnSpend({ model }) {
  const spend = model.returns;
  if (!spend) {
    return html`
      <p class="mcsh-quiet mcsh-sm">
        No ad spend in this period. Connect an ad platform, or add what you spent, in the <${Link} href=${MARKETING_SETTINGS_HREF} class="mcsh-staff-link">Marketing settings<//> to see what ads return.
      </p>
    `;
  }
  const code = model.currency;
  const total = spend.totals.find((t) => !code || t.currency === code) || spend.totals[0];
  return html`
    <${Panel} icon="coins" title="Return on ad spend" subtitle=${`By ad platform${code ? `, in ${code}` : ''}`} flush=${true}
      footer=${total && html`
        <div class="mcsh-staff-footline">
          <span>Total spend <strong>${money(total.spend, total.currency || code)}</strong> · revenue <strong>${money(total.revenue, total.currency || code)}</strong></span>
          <span>${total.roas != null ? html`Return <strong>${ratioText(total.roas)}</strong>` : 'No return yet'}${total.cac != null ? html` · cost per new customer <strong>${money(total.cac, total.currency || code)}</strong>` : ''}</span>
        </div>
      `}>
      <${DataTable}
        rows=${spend.rows}
        stack=${true}
        emptyIcon="coins"
        emptyTitle="No spend or paid orders in this period"
        emptyBody="Spend appears here once a connected platform reports it or you add it by hand."
        columns=${[
          { key: 'platform', label: 'Platform', fill: true, render: (r) => html`<${RowTitle}>${r.label}<//>` },
          { key: 'spend', label: 'Spend', align: 'num', render: (r) => money(r.spend, r.currency || code) },
          { key: 'orders', label: 'Orders', align: 'num', render: (r) => figure(r.orders) },
          { key: 'new', label: 'New customers', align: 'num', render: (r) => figure(r.newCustomers) },
          { key: 'cac', label: 'Cost per new customer', align: 'num', title: 'Spend divided by new customers', render: (r) => (r.cac == null ? '—' : money(r.cac, r.currency || code)) },
          { key: 'roas', label: 'Return', align: 'num', title: 'Revenue divided by spend', render: (r) => ratioText(r.roas) },
        ]}
      />
    <//>
  `;
}

/**
 * `load` is the page's `useLoad` of the route (404 read as `{ unavailable: true }`),
 * `span` the `{ from, to }` the figures cover, `compareMode` the picker's own
 * word, and `onCurrency` takes the code the member picked.
 */
export function AcquisitionSection({ load, span, compareMode, onCurrency }) {
  const model = readAcquisition(load.data);
  const waiting = load.loading && !load.data;
  const head = html`<${StaffSection} icon="compass" title="Acquisition" description="Where visits, sign-ups and orders came from" />`;
  if (load.error && !load.data) {
    return html`${head}<${LoadError} message=${load.error} onRetry=${load.reload} />`;
  }
  if (load.data?.unavailable) {
    return html`
      ${head}
      <${Panel}>
        <${EmptyState} compact icon="compass" title="Not available on this server" body="This server does not report acquisition yet." />
      <//>
    `;
  }
  if (waiting || !model) {
    return html`${head}<${SkeletonRows} rows=${2} height="9rem" panel=${false} />`;
  }
  const covered = { from: model.from || span?.from, to: model.to || span?.to };
  const switchable = model.currencies.length > 1;
  return html`
    ${head}
    <div class="mcsh-staff-acq__bar">
      <${Notes} model=${model} compareMode=${compareMode} />
      ${switchable && html`<${Segmented} ariaLabel="Currency" value=${model.currency} onChange=${onCurrency} options=${model.currencies.map((code) => ({ value: code, label: code }))} />`}
    </div>
    <${Figures} model=${model} span=${covered} />
    <${Channels} model=${model} span=${covered} />
    <div class="mcsh-staff-grid mcsh-staff-grid--pair">
      <${FirstTouch} model=${model} span=${covered} />
      <${Matrix} model=${model} span=${covered} />
    </div>
    <${Sources} model=${model} span=${covered} />
    <div class="mcsh-staff-grid mcsh-staff-grid--pair">
      <${Campaigns} model=${model} span=${covered} />
      <${LandingPages} model=${model} />
    </div>
    <div class="mcsh-staff-acq__trio">
      <${Devices} model=${model} span=${covered} />
      <${ClickIds} model=${model} />
      <${HeardAbout} model=${model} span=${covered} />
    </div>
    <${ReturnOnSpend} model=${model} />
  `;
}
