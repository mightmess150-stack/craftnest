/**
 * What the reporting screens decide without drawing: the Acquisition section
 * of Analytics (`staff/insights/acquisition`), the Attribution card of an
 * order and of a customer, the Conversions card of an order, the channel of a
 * live visitor and the filters the orders list takes from them.
 *
 * Pure functions with no DOM, so node can test them
 * (`tests/js/staff-acquisition.test.mjs`). Both staff consoles carry this file
 * as a byte-identical copy. Every reader here answers a missing list with an
 * empty list and a missing figure with `null`, which the formatters write as
 * the console's absent value, because the API may be older than the page or
 * hand back less than the contract says.
 */
import { humanize, money, num } from './staff-format.js';
import { listHref } from './staff-billing.js';

/** Where the settings that feed these reports live, for the empty states that point at them. */
export const MARKETING_SETTINGS_HREF = '/staff/settings?tab=marketing';

/** How many rows each ranked list of the acquisition report asks for. */
export const ACQUISITION_LIMIT = 10;

const DASH = '\u2014';

const asNumber = (v) => (v == null || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v));
const text = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const record = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const rows = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);

// --- figures ------------------------------------------------------------------------------------------

/** The digits a currency shows after the point: 2 for dollars, 0 for yen, 3 for dinars. */
export function minorDigits(currency) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: String(currency || 'USD').toUpperCase() }).resolvedOptions().maximumFractionDigits;
  } catch {
    return 2;
  }
}

/** An amount in minor units (cents) as money in its currency. */
export function moneyMinor(minor, currency = 'USD') {
  const n = asNumber(minor);
  if (n == null) return DASH;
  return money(n / 10 ** minorDigits(currency), currency);
}

/** Basis points as a percent: 342 is "3.42%". `digits` is how many decimals to keep (two by default). */
export function percentBp(bp, digits = 2) {
  const n = asNumber(bp);
  if (n == null) return DASH;
  return `${num(n / 100, { decimals: digits })}%`;
}

/** A ratio of revenue to spend: 3.4 is "3.40x". */
export function ratioText(value) {
  const n = asNumber(value);
  return n == null ? DASH : `${num(n, { decimals: 2 })}x`;
}

// --- channels -----------------------------------------------------------------------------------------

/** The channel registry's keys and the words the console writes for them, in the order a report lists them. */
export const CHANNELS = [
  ['paid_search', 'Paid search'],
  ['paid_social', 'Paid social'],
  ['display', 'Display'],
  ['organic_search', 'Organic search'],
  ['organic_social', 'Organic social'],
  ['email', 'Email'],
  ['affiliate', 'Affiliate'],
  ['referral', 'Referral'],
  ['direct', 'Direct'],
  ['other', 'Other'],
];
const CHANNEL_LABELS = Object.fromEntries(CHANNELS);
export const CHANNEL_KEYS = CHANNELS.map(([key]) => key);

/** A channel as the API sends it (`{ key, label }`, or just the key) as `{ key, label }`; null for none. */
export function readChannel(value) {
  const key = text(typeof value === 'string' ? value : record(value).key);
  if (!key) return null;
  return { key, label: channelLabel(value) };
}

/** The words for a channel: the console's own for a known key (sentence case), else what the API says, humanized. */
export function channelLabel(value) {
  const key = text(typeof value === 'string' ? value : record(value).key);
  if (CHANNEL_LABELS[key]) return CHANNEL_LABELS[key];
  const own = typeof value === 'object' ? text(record(value).label) : '';
  return humanize(own || key) || DASH;
}

/** The status word a channel's pill takes its colour from: paid is blue, earned is green, direct and other rest. */
export function channelStatus(key) {
  if (key === 'paid_search' || key === 'paid_social' || key === 'display') return 'info';
  if (key === 'direct' || key === 'other' || !CHANNEL_LABELS[key]) return 'closed';
  return 'active';
}

/** A device word as a person reads it. */
export function deviceLabel(device) {
  return humanize(text(device)) || 'Unknown';
}

/** "google / cpc", or just the one that exists; the dash for neither. */
export function sourceMedium(source, medium) {
  return [text(source), text(medium)].filter(Boolean).join(' / ') || DASH;
}

/** A landing address as its path alone: no host, no query. */
export function landingPath(landing) {
  const raw = text(landing);
  if (!raw) return '';
  const path = raw.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '').split(/[?#]/)[0];
  return path || '/';
}

/** Whether two touches say the same thing, so the card can say it once. */
export function sameTouch(a, b) {
  if (!a || !b) return false;
  const pick = (t) => [readChannel(t.channel)?.key, text(t.source), text(t.medium), text(t.campaign), landingPath(t.landing), text(t.at)].join('|');
  return pick(a) === pick(b);
}

// --- the orders list's attribution filters --------------------------------------------------------------

/** The exact-match filters `staff/orders` takes from an order's attribution, with the words a chip says. */
export const ATTRIBUTION_FILTERS = [
  { key: 'channel', label: 'Channel' },
  { key: 'first_channel', label: 'First touch' },
  { key: 'source', label: 'Source' },
  { key: 'medium', label: 'Medium' },
  { key: 'campaign', label: 'Campaign' },
  { key: 'device', label: 'Device' },
  { key: 'heard_about', label: 'Heard about' },
  { key: 'coupon_campaign', label: 'Coupon campaign' },
];

/** What a chip says for one attribution filter: "Channel: Paid search". */
export function filterChip(key, value) {
  const spec = ATTRIBUTION_FILTERS.find((f) => f.key === key);
  const word = key === 'channel' || key === 'first_channel' ? channelLabel(value) : key === 'device' || key === 'heard_about' ? humanize(value) : text(value);
  return `${spec ? spec.label : humanize(key)}: ${word || DASH}`;
}

/** The orders list for one slice of the report, carrying the period the figure was counted over. */
export function ordersHref(filters, period) {
  const query = {};
  for (const spec of ATTRIBUTION_FILTERS) {
    const v = text(record(filters)[spec.key]);
    // The API refuses a channel outside its registry, so a row with an unknown one has no list to open.
    if (v && (!/channel$/.test(spec.key) || CHANNEL_KEYS.includes(v))) query[spec.key] = v;
  }
  if (Object.keys(query).length === 0) return '';
  if (period?.from) query.created_after = period.from;
  if (period?.to) query.created_before = period.to;
  return listHref('/staff/orders', query);
}

// --- the acquisition answer -------------------------------------------------------------------------

/** The query the acquisition route takes for the page's period: it compares with the previous period or with nothing. */
export function acquisitionQuery(query, { currency = '', limit = ACQUISITION_LIMIT } = {}) {
  const q = record(query);
  const out = {};
  if (q.from) out.from = q.from;
  if (q.to) out.to = q.to;
  out.compare = q.compare && q.compare !== 'none' ? 'previous' : 'none';
  const code = text(currency).toUpperCase();
  if (/^[A-Z]{3}$/.test(code)) out.currency = code;
  out.limit = limit;
  return out;
}

/** One line under the section when the page compares with something the section cannot (the same days last year). */
export function compareNote(compareMode) {
  if (!compareMode || compareMode === 'none' || compareMode === 'previous') return '';
  return 'Acquisition figures compare with the days just before the period.';
}

const totalsOf = (t) => {
  const v = record(t);
  return {
    visits: asNumber(v.visits), signups: asNumber(v.signups), orders: asNumber(v.orders), newCustomers: asNumber(v.new_customers),
    revenue: asNumber(v.revenue_minor), conversion: asNumber(v.conversion_rate_bp),
  };
};

/** A ranked channel row: its own `channel`, else the `key` and `label` the API puts on the row itself. */
const channelRow = (r) => ({
  channel: readChannel(r.channel ?? { key: r.key, label: r.label }), visits: asNumber(r.visits), signups: asNumber(r.signups), orders: asNumber(r.orders),
  newCustomers: asNumber(r.new_customers), revenue: asNumber(r.revenue_minor), share: asNumber(r.share_bp),
});

/**
 * The acquisition answer as the section draws it, every list an array and
 * every figure a number or null. `null` for no answer, or the 404 an older
 * server gives (`{ unavailable: true }`).
 */
export function readAcquisition(answer) {
  if (!answer || typeof answer !== 'object' || answer.unavailable) return null;
  const totals = record(answer.totals);
  const clicks = record(answer.click_ids);
  const spend = answer.return && typeof answer.return === 'object' ? answer.return : null;
  return {
    from: text(answer.from), to: text(answer.to),
    currency: text(answer.currency).toUpperCase() || null,
    currencies: (Array.isArray(answer.currencies) ? answer.currencies : []).map((c) => text(c).toUpperCase()).filter(Boolean),
    visitsComplete: answer.visits_complete !== false,
    truncated: answer.truncated === true,
    totals: totalsOf(totals),
    previous: totals.previous && typeof totals.previous === 'object' ? totalsOf(totals.previous) : null,
    channels: rows(answer.channels).map((r) => channelRow(r)),
    firstTouch: rows(answer.first_touch).map((r) => channelRow(r)),
    matrix: rows(answer.matrix).map((r) => ({ first: readChannel(r.first), last: readChannel(r.last), orders: asNumber(r.orders), revenue: asNumber(r.revenue_minor) })),
    sources: rows(answer.sources).map((r) => ({
      source: text(r.source), medium: text(r.medium), channel: readChannel(r.channel), visits: asNumber(r.visits), orders: asNumber(r.orders),
      newCustomers: asNumber(r.new_customers), revenue: asNumber(r.revenue_minor),
    })),
    campaigns: rows(answer.campaigns).map((r) => ({
      campaign: text(r.campaign), source: text(r.source), medium: text(r.medium), visits: asNumber(r.visits), orders: asNumber(r.orders), revenue: asNumber(r.revenue_minor),
    })),
    landingPages: rows(answer.landing_pages).map((r) => ({
      path: text(r.path), visits: asNumber(r.visits), signups: asNumber(r.signups), orders: asNumber(r.orders), revenue: asNumber(r.revenue_minor),
    })),
    devices: rows(answer.devices).map((r) => ({ device: text(r.device), visits: asNumber(r.visits), orders: asNumber(r.orders), revenue: asNumber(r.revenue_minor) })),
    clickIds: {
      orders: asNumber(clicks.orders), withClickId: asNumber(clicks.with_click_id), rate: asNumber(clicks.rate_bp),
      networks: rows(clicks.networks).map((r) => ({ network: text(r.network), orders: asNumber(r.orders) })).filter((r) => r.network),
    },
    heardAbout: rows(answer.heard_about).map((r) => ({ source: text(r.source), label: text(r.label), orders: asNumber(r.orders), share: asNumber(r.share_bp) })),
    returns: spend ? { rows: rows(spend.rows).map(returnRow), totals: rows(spend.totals).map(returnRow), truncated: spend.truncated === true } : null,
  };
}

/** One row of the return on ad spend, from `app/modules/ad_spend/report.py`'s own shape. */
export function returnRow(r) {
  const row = record(r);
  return {
    platform: text(row.platform) || null, label: text(row.label) || humanize(row.platform) || 'Other paid traffic', currency: text(row.currency).toUpperCase() || null,
    spend: asNumber(row.spend_minor), orders: asNumber(row.orders), newCustomers: asNumber(row.new_customers), revenue: asNumber(row.revenue_minor),
    cac: asNumber(row.cac_minor), roas: asNumber(row.roas),
  };
}

/** Whether the section has nothing at all to show for the period. */
export function isQuiet(model) {
  if (!model) return true;
  const t = model.totals;
  return ![t.visits, t.signups, t.orders, t.newCustomers, t.revenue].some((v) => Number(v) > 0);
}

/** "Visits are partial before 180 days ago": the note the section shows when the span reaches past what the sessions keep. */
export const VISITS_PARTIAL_NOTE = 'Visits are partial before 180 days ago.';

// --- one order or one customer ------------------------------------------------------------------------

const CONSENT_SOURCE = { choice: "the visitor's choice", default: "the region's default" };

/** "Analytics allowed, marketing not allowed", with who decided and the signal that overrides it. */
export function consentText(consent) {
  if (!consent || typeof consent !== 'object') return '';
  const c = record(consent);
  const part = (name, on) => `${name} ${on ? 'allowed' : 'not allowed'}`;
  const who = CONSENT_SOURCE[c.source] ? ` (${CONSENT_SOURCE[c.source]})` : '';
  return `${part('Analytics', c.analytics === true)}, ${part('marketing', c.marketing === true)}${who}`;
}

/** The sentence for the address an order was placed from. The API never sends the address, only its state and network. */
export function addressText(address) {
  const a = record(address);
  const network = text(a.network);
  if (a.state === 'kept') return network ? `Kept in full for 30 days, then cut to its network, ${network}` : 'Kept in full for 30 days, then cut to its network';
  if (a.state === 'truncated') return network ? `Cut to its network, ${network}` : 'Cut to its network';
  return 'Not kept';
}

/** The ways an account is made, in the words the customer page uses. */
export const ACQUISITION_METHODS = {
  email: 'Email and password', code: 'Email code', checkout: 'Guest checkout', discord: 'Discord', google: 'Google', github: 'GitHub', microsoft: 'Microsoft', staff: 'Staff',
};

export function methodText(method) {
  const key = text(method);
  return ACQUISITION_METHODS[key] || humanize(key) || '';
}

/** The click ids of a block: the network and the value. */
export function clickIdRows(ids) {
  return rows(ids)
    .filter((c) => text(c.network) || text(c.value))
    .map((c) => ({ key: text(c.key), network: text(c.network) || humanize(c.key), value: text(c.value) }))
    .filter((c) => c.network);
}

/** The coupon of an order block as one line: "SPRING20 · spring-launch". */
export function couponText(coupon) {
  const c = record(coupon);
  const code = text(c.code);
  if (!code) return '';
  return [code, text(c.campaign)].filter(Boolean).join(' \u00b7 ');
}

// --- conversions of one order ---------------------------------------------------------------------

const EVENT_WORDS = {
  purchase: 'Purchase', renewal: 'Renewal', upgrade: 'Upgrade', free_server: 'Free server', sign_up: 'Sign-up', lead: 'Lead', refund: 'Refund', chargeback: 'Chargeback',
};

export function eventLabel(event) {
  const key = text(event);
  return EVENT_WORDS[key] || humanize(key) || DASH;
}

/** The deliveries answer as rows: `{ id, platform, event, status, error, at }`. */
export function readDeliveries(answer) {
  return rows(record(answer).deliveries).map((d, i) => ({
    id: d.id ?? i, platform: text(d.name) || humanize(d.kind) || DASH, kind: text(d.kind), event: text(d.event), status: text(d.status),
    error: text(d.error), attempts: asNumber(d.attempts), at: d.created_at ?? d.updated_at ?? null,
  }));
}

/** The invoice whose deliveries the order page asks for: the attribution's, else the first invoice listed. */
export function invoiceNumberOf(data) {
  const d = record(data);
  const own = text(record(d.attribution).invoice_number);
  if (own) return own;
  const first = Array.isArray(d.invoices) ? d.invoices[0] : null;
  return text(record(first).invoice_number);
}

// --- live ---------------------------------------------------------------------------------------------

/** The `channels` of the live answer as ranked rows `{ key, label, visitors }`. */
export function liveChannels(answer) {
  return rows(record(answer).channels)
    .map((r) => ({ channel: readChannel(r), visitors: asNumber(r.visitors) }))
    .filter((r) => r.channel);
}
