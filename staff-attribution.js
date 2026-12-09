/**
 * Where an order or a customer came from, and what was sent about the order.
 *
 * `AttributionCard` is the same card on the order page and in the customer's
 * rail: the first and last touch with their channel, the click ids, the
 * answer to "How did you first hear about us?", the coupon, the device and
 * country, the consent the visitor gave and, for an order, whether the buyer
 * was new and what is kept of their address. `ConversionsCard` lists what each
 * ad platform was sent for an order's invoice and is shown to admins only.
 * `ChannelPill` is the one way a channel is drawn, here and in Live and the
 * orders list. The words and the reading of each answer are in
 * `lib/staff-acquisition.js`.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { SkeletonRows } from './skeleton.js';
import { can } from '../lib/staff-view.js';
import {
  MARKETING_SETTINGS_HREF, addressText, channelLabel, channelStatus, clickIdRows, consentText, couponText, deviceLabel, eventLabel, landingPath, methodText,
  ordersHref, readChannel, readDeliveries, sameTouch, sourceMedium,
} from '../lib/staff-acquisition.js';
import {
  Button, Callout, CopyText, DataTable, Facts, LoadError, Panel, RowSub, RowTitle, StatusPill, ago, dateOnly, useLoad, when,
} from './staff-ui.js';

const html = htm.bind(h);

/** A channel as a pill: the colour says paid, earned or neither, the words say which. */
export function ChannelPill({ channel, size = 'sm' }) {
  const found = readChannel(channel);
  if (!found) return html`<span class="mcsh-quiet">—</span>`;
  return html`<${StatusPill} status=${channelStatus(found.key)} label=${channelLabel(found)} size=${size} />`;
}

/** One touch: its channel pill and `source / medium`, then the campaign, the landing page and the day under it. */
function TouchBlock({ touch }) {
  if (!touch || typeof touch !== 'object') return html`<span class="mcsh-quiet">—</span>`;
  const where = sourceMedium(touch.source, touch.medium);
  const under = [touch.campaign, landingPath(touch.landing), touch.at ? dateOnly(touch.at) : ''].filter((part) => typeof part === 'string' && part).join(' · ');
  return html`
    <span class="mcsh-staff-attr__touch">
      <span class="mcsh-staff-attr__line">
        <${ChannelPill} channel=${touch.channel} />
        <span class="mcsh-staff-attr__source" title=${where}>${where}</span>
      </span>
      ${under && html`<span class="mcsh-staff-attr__sub" title=${under}>${under}</span>`}
    </span>
  `;
}

/** The click ids of a block: the ad network each names and its value, which staff can copy. */
function ClickIds({ ids }) {
  const found = clickIdRows(ids);
  if (!found.length) return html`<span class="mcsh-quiet">None</span>`;
  return html`
    <span class="mcsh-staff-attr__ids">
      ${found.map((c, i) => html`
        <span key=${`${c.key}${i}`} class="mcsh-staff-attr__id">
          <span class="mcsh-staff-attr__network">${c.network}</span>
          ${c.value && html`<${CopyText} value=${c.value} label=${`Copy ${c.network} click ID`} />`}
        </span>
      `)}
    </span>
  `;
}

function HeardAbout({ answer }) {
  if (!answer || typeof answer !== 'object') return html`<span class="mcsh-quiet">No answer</span>`;
  const label = typeof answer.label === 'string' && answer.label ? answer.label : typeof answer.source === 'string' ? answer.source : '';
  const detail = typeof answer.detail === 'string' ? answer.detail.trim() : '';
  if (!label && !detail) return html`<span class="mcsh-quiet">No answer</span>`;
  return html`
    <span class="mcsh-staff-attr__touch">
      <span class="mcsh-staff-attr__source" title=${label}>${label}</span>
      ${detail && html`<span class="mcsh-staff-attr__sub" title=${detail}>${`“${detail}”`}</span>`}
    </span>
  `;
}

function Consent({ consent }) {
  const words = consentText(consent);
  if (!words) return null;
  return html`
    <span class="mcsh-staff-attr__touch">
      <span class="mcsh-staff-attr__source" title=${words}>${words}</span>
      ${consent.gpc === true && html`<span class="mcsh-staff-attr__sub">Global Privacy Control was on</span>`}
    </span>
  `;
}

/** The facts of an order's or a customer's attribution block, in the order a person asks about them. */
function attributionItems(a, order) {
  const first = a.first && typeof a.first === 'object' ? a.first : null;
  const last = a.last && typeof a.last === 'object' ? a.last : null;
  const touches = !first && !last
    ? [{ label: 'Source', value: html`<span class="mcsh-staff-attr__touch"><span class="mcsh-staff-attr__line"><${ChannelPill} channel="direct" /></span><span class="mcsh-staff-attr__sub">No campaign or referrer was recorded</span></span>` }]
    : first && last && sameTouch(first, last)
      ? [{ label: 'First and last touch', value: html`<${TouchBlock} touch=${first} />` }]
      : [{ label: 'First touch', value: html`<${TouchBlock} touch=${first} />` }, { label: 'Last touch', value: html`<${TouchBlock} touch=${last} />` }];
  const place = [a.device_type ? deviceLabel(a.device_type) : '', typeof a.country_code === 'string' ? a.country_code : ''].filter(Boolean).join(' · ');
  return [
    ...touches,
    { label: 'Click IDs', value: html`<${ClickIds} ids=${a.click_ids} />` },
    { label: 'Heard about', value: html`<${HeardAbout} answer=${a.heard_about} />` },
    order && a.coupon !== undefined ? { label: 'Coupon', value: couponText(a.coupon) || html`<span class="mcsh-quiet">None</span>` } : null,
    order && a.affiliate_code ? { label: 'Affiliate code', value: String(a.affiliate_code), mono: true } : null,
    { label: 'Device', value: place || null },
    { label: 'Consent', value: html`<${Consent} consent=${a.consent} />` },
    order && typeof a.is_new_customer === 'boolean' ? { label: 'Buyer', value: `${a.is_new_customer ? 'New customer' : 'Returning customer'}${a.is_free === true ? ' · free order' : ''}` } : null,
    !order && a.method ? { label: 'Joined with', value: methodText(a.method) } : null,
    order && a.address ? { label: 'Address', value: addressText(a.address) } : null,
    a.recorded_at ? { label: 'Recorded', value: html`<span title=${when(a.recorded_at)}>${dateOnly(a.recorded_at)}</span>` } : null,
  ];
}

/**
 * `attribution` is the block the order hub or the customer hub answers: an
 * object, `null` for none recorded, and absent from an API that predates it,
 * which draws nothing rather than a claim that nothing was recorded.
 */
export function AttributionCard({ attribution, kind = 'order', class: cls = '' }) {
  if (attribution === undefined) return null;
  const order = kind === 'order';
  const subtitle = order ? 'Where this order came from' : 'Where this account came from';
  if (!attribution || typeof attribution !== 'object') {
    return html`
      <${Panel} icon="compass" title="Attribution" subtitle=${subtitle} class=${cls}>
        <${Callout} tone="muted" compact icon="compass" title="No source recorded">
          ${order ? 'Orders placed before attribution, staff-created orders and renewals have none.' : 'Accounts that staff created, and accounts made before attribution, have none.'}
        <//>
      <//>
    `;
  }
  const lastKey = readChannel(attribution.last?.channel)?.key;
  const channelHref = order && lastKey ? ordersHref({ channel: lastKey }) : '';
  return html`
    <${Panel} icon="compass" title="Attribution" subtitle=${subtitle} class=${cls}
      footer=${channelHref && html`<${Button} size="sm" variant="ghost" iconRight="chevron-right" href=${channelHref}>Orders from this channel<//>`}>
      <${Facts} cols=${1} layout=${order ? 'grid' : 'rows'} class="mcsh-staff-attr" items=${attributionItems(attribution, order)} />
    <//>
  `;
}

/** The deliveries of one invoice, or nothing for a route this server lacks or a member it refuses. */
function loadDeliveries(invoiceNumber) {
  return staffApi
    .get(`staff/marketing/conversions/deliveries?invoice_number=${encodeURIComponent(invoiceNumber)}&limit=50`)
    .catch((err) => (err?.status === 403 || err?.status === 404 ? { hidden: true } : Promise.reject(err)));
}

/** What each ad platform was sent for an order's invoice. Admins and owners only: below that it draws nothing and asks nothing. */
export function ConversionsCard({ invoiceNumber, me }) {
  const allowed = can(me, 'admin') && Boolean(invoiceNumber);
  const load = useLoad(() => (allowed ? loadDeliveries(invoiceNumber) : Promise.resolve(null)), [allowed, invoiceNumber]);
  if (!allowed || load.data?.hidden) return null;
  const rows = readDeliveries(load.data);
  const waiting = load.loading && !load.data;
  return html`
    <${Panel} icon="send" title="Conversions" subtitle="What each ad platform was sent for this order" flush=${!load.error && !waiting && rows.length > 0}>
      ${load.error && !load.data
        ? html`<${LoadError} message=${load.error} onRetry=${load.reload} />`
        : waiting
          ? html`<${SkeletonRows} rows=${2} height="2.5rem" panel=${false} />`
          : rows.length === 0
            ? html`
              <${Callout} tone="muted" compact icon="send" title="Nothing was sent for this order"
                actions=${html`<${Button} size="sm" variant="outline" href=${MARKETING_SETTINGS_HREF}>Open Marketing settings<//>`}>
                An ad platform gets each paid order once it is turned on in the Marketing settings.
              <//>
            `
            : html`
            <${DataTable}
              rows=${rows}
              rowKey=${(d) => d.id}
              stack=${true}
              columns=${[
                { key: 'platform', label: 'Platform', fill: true, render: (d) => html`
                  <${RowTitle}>${d.platform}<//>
                  ${d.error && d.status !== 'sent' && html`<${RowSub} title=${d.error}>${d.error}<//>`}
                ` },
                { key: 'event', label: 'Event', shrink: true, render: (d) => eventLabel(d.event) },
                { key: 'status', label: 'Status', shrink: true, render: (d) => (d.status ? html`<${StatusPill} status=${d.status} size="sm" />` : html`<span class="mcsh-quiet">—</span>`) },
                { key: 'at', label: 'Time', align: 'right', shrink: true, render: (d) => html`<span title=${when(d.at)}>${ago(d.at)}</span>` },
              ]}
            />
          `}
    <//>
  `;
}
