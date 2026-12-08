/**
 * The browser tags: GA4, Google Ads, Google Tag Manager, Meta, TikTok,
 * Microsoft UET, Reddit and X (docs/architecture/MARKETING.md, "Tags in the
 * browser"). One file for every storefront: tests/test_consent_tags.py holds
 * the four copies equal.
 *
 * `initTags()` runs before the first render. It defines each vendor's command
 * queue, sets Consent Mode before any vendor script, and arms the loader: the
 * libraries come in on the first interaction, or five seconds after `load`,
 * and only for the categories the visitor has granted. Google's tags always
 * load (advanced Consent Mode, denied until granted); Meta, TikTok, Microsoft,
 * Reddit and X load only while marketing is granted, and stop sending the
 * moment it is revoked.
 *
 * The server states what is on in `window.__ctTags` (public ids only). Tags
 * do nothing off the brand's own host, nothing under /staff or /admin, and
 * nothing while the address holds the token of an emailed link or a sign-in.
 * Under /dashboard, the customer's own account area, there are no page views,
 * banner, listeners or web vitals, but the checkout events (`begin_checkout`,
 * `add_payment_info`, `purchase`, `generate_lead`) are sent, and the user id
 * is applied before them.
 *
 * Beside the funnel events the pages send, `initTags()` reports what the page
 * itself shows: a content group and site search on page views, Discord invite
 * clicks, script errors and the Core Web Vitals. They go through `track`, so
 * they follow the same consent and route rules.
 */
import { getConsent, loadRegion, onConsentChange } from './consent.js';

export { getConsent as consentState } from './consent.js';

const INTERACTIONS = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'];
const IDLE_MS = 5000;
const CONSOLE_PREFIXES = ['/staff', '/admin'];
const EXCLUDED_PREFIXES = [...CONSOLE_PREFIXES, '/dashboard'];
const CHECKOUT_EVENTS = Object.freeze(['begin_checkout', 'add_payment_info', 'purchase', 'generate_lead']);
const TEST_FLAG_KEY = 'ct_tags_test';
const DEBUG_KEY = 'ct_tag_debug';
const PURCHASED_PREFIX = 'ct_purchased_';
const TITLE_DELAY_MS = 50;
const SEARCH_KEYS = ['q', 'query', 'search', 'keyword'];
const DISCORD_INVITE = /^(?:discord\.gg|discord(?:app)?\.com\/invite)\/([a-z0-9-]{1,40})\/?$/i;
const EXCEPTION_LIMIT = 5;
const VITAL_LIMITS = Object.freeze({ LCP: [2500, 4000], INP: [200, 500], CLS: [0.1, 0.25] });

const LIBRARIES = Object.freeze({
  gtag: 'https://www.googletagmanager.com/gtag/js?id=',
  gtm: 'https://www.googletagmanager.com/gtm.js?id=',
  meta: 'https://connect.facebook.net/en_US/fbevents.js',
  tiktok: 'https://analytics.tiktok.com/i18n/pixel/events.js?lib=ttq&sdkid=',
  microsoft: 'https://bat.bing.com/bat.js',
  reddit: 'https://www.redditstatic.com/ads/pixel.js',
  x: 'https://static.ads-twitter.com/uwt.js',
});

const MARKETING_PLATFORMS = ['meta', 'tiktok', 'microsoft', 'reddit', 'x'];

const ID_PATTERNS = Object.freeze({
  ga4: /^G-[A-Z0-9]{4,20}$/i,
  googleAds: /^AW-\d{5,15}$/,
  gtm: /^GTM-[A-Z0-9]{4,12}$/i,
  meta: /^\d{5,20}$/,
  tiktok: /^[A-Z0-9]{8,40}$/i,
  microsoft: /^\d{5,12}$/,
  reddit: /^[A-Za-z0-9_-]{3,40}$/,
  x: /^[a-z0-9]{4,12}$/i,
  label: /^[A-Za-z0-9_-]{6,60}$/,
  xEvent: /^tw-[a-z0-9]+-[a-z0-9]+$/i,
});

const ADS_LABEL_KEYS = Object.freeze({ purchase: 'purchase', sign_up: 'sign_up', generate_lead: 'lead' });

const META_EVENTS = Object.freeze({
  view_item: 'ViewContent',
  add_to_cart: 'AddToCart',
  begin_checkout: 'InitiateCheckout',
  add_payment_info: 'AddPaymentInfo',
  purchase: 'Purchase',
  sign_up: 'CompleteRegistration',
  generate_lead: 'Lead',
});

const TIKTOK_EVENTS = Object.freeze({
  view_item: 'ViewContent',
  add_to_cart: 'AddToCart',
  begin_checkout: 'InitiateCheckout',
  add_payment_info: 'AddPaymentInfo',
  purchase: 'CompletePayment',
  sign_up: 'CompleteRegistration',
  generate_lead: 'SubmitForm',
});

const UET_PAGE_TYPES = Object.freeze({
  view_item: 'product',
  begin_checkout: 'cart',
  add_payment_info: 'cart',
  purchase: 'purchase',
});

const REDDIT_EVENTS = Object.freeze({
  view_item: 'ViewContent',
  add_to_cart: 'AddToCart',
  purchase: 'Purchase',
  sign_up: 'SignUp',
  generate_lead: 'Lead',
});

const TIKTOK_METHODS = [
  'page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group',
  'enableCookie', 'disableCookie', 'holdConsent', 'revokeConsent', 'grantConsent',
];

const ANALYTICS_COOKIES = [/^_ga$/, /^_ga_/, /^_gid$/, /^_gat/];
const MARKETING_COOKIES = [/^_gcl_/, /^_gac_/, /^_fbp$/, /^_fbc$/, /^_ttp$/, /^_uetsid$/, /^_uetvid$/, /^_rdt_/, /^_twclid$/];

// ── pure helpers ────────────────────────────────────────────────────────────

function cleanId(value, pattern) {
  const text = typeof value === 'string' ? value.trim() : '';
  return pattern.test(text) ? text : '';
}

/**
 * The server's `window.__ctTags` with every id checked against the shape that
 * vendor uses, so an id is never put in a script address unchecked. The keys
 * stay the contract's; a tag without a valid id is left out.
 */
export function readTags(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  const ga4 = cleanId(raw.ga4 && raw.ga4.measurement_id, ID_PATTERNS.ga4);
  if (ga4) out.ga4 = { measurement_id: ga4, debug: raw.ga4.debug === true };
  const ads = cleanId(raw.google_ads && raw.google_ads.conversion_id, ID_PATTERNS.googleAds);
  if (ads) {
    const labels = {};
    const given = (raw.google_ads.labels && typeof raw.google_ads.labels === 'object') ? raw.google_ads.labels : {};
    for (const key of Object.values(ADS_LABEL_KEYS)) {
      const label = cleanId(given[key], ID_PATTERNS.label);
      if (label) labels[key] = label;
    }
    out.google_ads = { conversion_id: ads, labels };
  }
  const gtm = cleanId(raw.gtm && raw.gtm.container_id, ID_PATTERNS.gtm);
  if (gtm) out.gtm = { container_id: gtm };
  const meta = cleanId(raw.meta && raw.meta.pixel_id, ID_PATTERNS.meta);
  if (meta) out.meta = { pixel_id: meta };
  const tiktok = cleanId(raw.tiktok && raw.tiktok.pixel_id, ID_PATTERNS.tiktok);
  if (tiktok) out.tiktok = { pixel_id: tiktok };
  const microsoft = cleanId(raw.microsoft && raw.microsoft.uet_id, ID_PATTERNS.microsoft);
  if (microsoft) out.microsoft = { uet_id: microsoft };
  const reddit = cleanId(raw.reddit && raw.reddit.pixel_id, ID_PATTERNS.reddit);
  if (reddit) out.reddit = { pixel_id: reddit };
  const x = cleanId(raw.x && raw.x.pixel_id, ID_PATTERNS.x);
  if (x) {
    const events = {};
    const given = (raw.x.events && typeof raw.x.events === 'object') ? raw.x.events : {};
    for (const [name, tag] of Object.entries(given)) {
      const clean = cleanId(tag, ID_PATTERNS.xEvent);
      if (clean) events[name] = clean;
    }
    out.x = { pixel_id: x, events };
  }
  const consent = raw.consent && typeof raw.consent === 'object' ? raw.consent : {};
  out.consent = {
    banner: consent.banner === true,
    privacy_path: /^\/(?![/\\])/.test(String(consent.privacy_path)) ? consent.privacy_path : '/privacy',
  };
  out.hosts = Array.isArray(raw.hosts) ? raw.hosts.filter((h) => typeof h === 'string' && h) : [];
  return out;
}

function underPrefix(pathname, prefixes) {
  const path = String(pathname || '/').split('?')[0].split('#')[0].toLowerCase();
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function isExcludedPath(pathname) {
  return underPrefix(pathname, EXCLUDED_PREFIXES);
}

/** localhost, a loopback or private address, or a name that only resolves on one machine. */
export function isTestHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return true;
  return /\.(local|test|invalid|internal|example)$/.test(host);
}

function bareHost(host) {
  return String(host || '').toLowerCase().replace(/^www\./, '');
}

/**
 * Whether tags may run on this host: the brand's own (`hosts` as the server
 * stamps it, else any name that is not a test host). A test host, or a host
 * the brand does not own, runs them only when `override` is true, which is the
 * tab's `?ct_tags=1`.
 */
export function hostAllowed(hostname, hosts, override = false) {
  const host = bareHost(hostname);
  const own = Array.isArray(hosts) ? hosts.map(bareHost).filter(Boolean) : [];
  const production = own.length ? own.includes(host) : !isTestHost(host);
  return production || override === true;
}

function compact(object) {
  const out = {};
  for (const [key, value] of Object.entries(object)) {
    if (value !== undefined && value !== null && value !== '') out[key] = value;
  }
  return out;
}

function itemsOf(params) {
  return Array.isArray(params && params.items) ? params.items.filter((item) => item && typeof item === 'object') : [];
}

function units(items) {
  return items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
}

/** The invoice number a purchase carries: the caller's `transaction_id`, else the event id without its `purchase:`. */
function transactionOf(params, eventId) {
  if (params && params.transaction_id) return String(params.transaction_id);
  if (eventId) return String(eventId).replace(/^purchase:/, '');
  return undefined;
}

function metaParams(params, extra) {
  const items = itemsOf(params);
  const out = { value: params.value, currency: params.currency };
  if (items.length) {
    out.content_ids = items.map((item) => item.item_id);
    out.contents = items.map((item) => compact({ id: item.item_id, quantity: item.quantity || 1, item_price: item.price }));
    out.content_type = 'product';
    out.num_items = units(items);
    if (items.length === 1) {
      out.content_name = items[0].item_name;
      out.content_category = items[0].item_category;
    }
  }
  return compact({ ...out, ...extra });
}

function tiktokParams(params, extra) {
  const items = itemsOf(params);
  const out = { value: params.value, currency: params.currency };
  if (items.length) {
    out.content_type = 'product';
    out.contents = items.map((item) => compact({
      content_id: item.item_id,
      content_name: item.item_name,
      content_category: item.item_category,
      quantity: item.quantity || 1,
      price: item.price,
    }));
  }
  return compact({ ...out, ...extra });
}

/**
 * The calls one GA4 event becomes on one platform: a list of argument lists,
 * each run on that platform's own function (`gtag`, `fbq`, `ttq.<method>`,
 * `uetq.push`, `rdt`, `twq`, or `dataLayer.push` for `gtm`). An empty list
 * means the platform has no such event.
 *
 * `opts`: `eventId` (the id the server sends too, `purchase:<invoice_number>`),
 * `initial` (the first page view of a load, which some platforms already count
 * when they start), `cfg` (the tags config: Google Ads labels and X event
 * tags) and `extra` (touch parameters for Meta and TikTok).
 */
export function mapEvent(platform, name, params = {}, opts = {}) {
  const p = params && typeof params === 'object' ? params : {};
  const { eventId, initial = false, cfg = {}, extra } = opts;
  const transaction = transactionOf(p, eventId);
  switch (platform) {
    case 'ga4': {
      const body = { ...p };
      if (name === 'purchase' && transaction && body.transaction_id === undefined) body.transaction_id = transaction;
      return [['event', name, body]];
    }
    case 'gtm': {
      const body = { event: name, ...p };
      if (eventId) body.event_id = eventId;
      return [[body]];
    }
    case 'google_ads': {
      const labelKey = ADS_LABEL_KEYS[name];
      const ads = cfg.google_ads;
      const label = labelKey && ads && ads.labels ? ads.labels[labelKey] : '';
      if (!label || !ads.conversion_id) return [];
      return [['event', 'conversion', compact({
        send_to: `${ads.conversion_id}/${label}`,
        value: p.value,
        currency: p.currency,
        transaction_id: name === 'purchase' ? transaction : undefined,
      })]];
    }
    case 'meta': {
      if (name === 'page_view') return [['track', 'PageView', compact(extra || {})]];
      const event = META_EVENTS[name];
      if (!event) return [];
      const call = ['track', event, metaParams(p, extra)];
      if (eventId) call.push({ eventID: eventId });
      return [call];
    }
    case 'tiktok': {
      if (name === 'page_view') return [['page']];
      const event = TIKTOK_EVENTS[name];
      if (!event) return [];
      const call = ['track', event, tiktokParams(p, extra)];
      if (eventId) call.push({ event_id: eventId });
      return [call];
    }
    case 'microsoft': {
      if (name === 'page_view') return initial ? [] : [['event', 'page_view', compact({ page_path: p.page_path })]];
      if (!(name in UET_PAGE_TYPES) && name !== 'sign_up' && name !== 'generate_lead') return [];
      const items = itemsOf(p);
      return [['event', name, compact({
        revenue_value: p.value,
        currency: p.currency,
        ecomm_prodid: items.length ? items.map((item) => item.item_id) : undefined,
        ecomm_pagetype: UET_PAGE_TYPES[name],
        transaction_id: name === 'purchase' ? transaction : undefined,
        event_id: eventId,
      })]];
    }
    case 'reddit': {
      if (name === 'page_view') return [['track', 'PageVisit']];
      const event = REDDIT_EVENTS[name];
      if (!event) return [];
      const items = itemsOf(p);
      return [['track', event, compact({
        value: p.value,
        currency: p.currency,
        itemCount: items.length ? units(items) : undefined,
        products: items.length ? items.map((item) => compact({ id: item.item_id, name: item.item_name, category: item.item_category })) : undefined,
        conversionId: eventId,
      })]];
    }
    case 'x': {
      if (name === 'page_view') return initial ? [] : [['track', 'PageView']];
      const tag = cfg.x && cfg.x.events ? cfg.x.events[name] : '';
      if (!tag) return [];
      const items = itemsOf(p);
      return [['event', tag, compact({
        value: p.value,
        currency: p.currency,
        conversion_id: eventId,
        contents: items.length ? items.map((item) => compact({ content_id: item.item_id, content_name: item.item_name, content_price: item.price, num_items: item.quantity || 1 })) : undefined,
      })]];
    }
    default:
      return [];
  }
}

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

/**
 * What Meta and TikTok get beside an event's own parameters: the page (host
 * and path, never the query), and where this visit came from, read from the
 * address and the referrer. The first and last touch live in the `_ct_attr`
 * cookie, which only the server can read.
 */
export function touchParams(href, referrer, title) {
  const out = {};
  try {
    const url = new URL(href === undefined ? location.href : href);
    out.event_url = `${url.host}${url.pathname}`;
    for (const key of UTM_KEYS) {
      const value = url.searchParams.get(key);
      if (value) out[key] = value.slice(0, 100);
    }
  } catch {
    /* no usable address: the event goes without it */
  }
  const from = referrer === undefined ? safeReferrer() : referrer;
  if (from) {
    try {
      const host = new URL(from).host;
      if (host && host !== out.event_url?.split('/')[0]) out.traffic_source = host;
    } catch {
      /* a referrer that is not an address is ignored */
    }
  }
  const page = title === undefined ? safeTitle() : title;
  if (page) out.page_title = String(page).slice(0, 150);
  return out;
}

function safeReferrer() {
  try {
    return document.referrer || '';
  } catch {
    return '';
  }
}

function safeTitle() {
  try {
    return document.title || '';
  } catch {
    return '';
  }
}

/** Which libraries the page loads for this config and consent. A library never loads for a category that is denied. */
export function loaderPlan(cfg, consent) {
  const libs = [];
  if (!cfg) return libs;
  if (cfg.gtm) libs.push('gtm');
  if ((cfg.ga4 && !cfg.gtm) || cfg.google_ads) libs.push('gtag');
  if (consent && consent.marketing) {
    for (const platform of MARKETING_PLATFORMS) if (cfg[platform]) libs.push(platform);
  }
  return libs;
}

/** The four Consent Mode v2 signals for a consent state. */
export function googleConsent(consent) {
  const grant = (on) => (on ? 'granted' : 'denied');
  return {
    analytics_storage: grant(consent.analytics),
    ad_storage: grant(consent.marketing),
    ad_user_data: grant(consent.marketing),
    ad_personalization: grant(consent.marketing),
  };
}

/** SHA-256 of the trimmed, lowercased value, as lowercase hex; null when the browser cannot hash. */
export async function sha256Hex(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase();
  if (!text) return null;
  try {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle) return null;
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

const SENSITIVE_PARAMS = /^(token|access_token|id_token|refresh_token|code|state|key|secret|password|pass|otp|email|reset|auth|session|sid|signature|sig|invite|nonce)$/i;
const QUIET_PATHS = /^\/(auth\/callback|reset-password|verify|verify-email|forgot-password|auth\/support-session)(\/|$)/;

/** A path with its query, minus anything that signs a person in or names them, and any value that looks like an email address. */
export function cleanPath(path) {
  const raw = String(path || '/');
  const at = raw.indexOf('?');
  const pathname = (at === -1 ? raw : raw.slice(0, at)).split('#')[0] || '/';
  if (at === -1 || QUIET_PATHS.test(pathname)) return pathname;
  const params = new URLSearchParams(raw.slice(at + 1).split('#')[0]);
  for (const [key, value] of [...params]) if (SENSITIVE_PARAMS.test(key) || /\S@\S/.test(value)) params.delete(key);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

// The pages an emailed link opens with its token in the query, after a language segment or none.
const LINK_PATHS = /^(?:\/[a-z]{2}(?:-[a-z0-9]{2,4})?)?\/(reset-password|update-password|verify-email|unsubscribe)(?:\/|$)/i;
// A hash parameter that signs a person in: what a sign-in callback or a support hand-off carries.
const SECRET_HASH_PARAMS = /(^|_)(token|code)$/i;

/**
 * Whether the address holds something that signs a person in: any query on a
 * page an emailed link opens, or a token in the hash of any page. A vendor's
 * library reads the address bar itself and reports it whole, so `cleanPath`
 * cannot protect such a page. `tagsActive` keeps every tag off it until the
 * page has taken the secret out of the address or the visitor has moved on.
 */
export function holdsSecret(pathname, search, hash) {
  const query = String(search || '').replace(/^\?/, '');
  if (query && LINK_PATHS.test(String(pathname || ''))) return true;
  const fragment = String(hash || '').replace(/^#/, '');
  if (!fragment) return false;
  try {
    for (const key of new URLSearchParams(fragment).keys()) if (SECRET_HASH_PARAMS.test(key)) return true;
  } catch {
    /* a hash that is not a list of parameters holds none */
  }
  return false;
}

// ── state ───────────────────────────────────────────────────────────────────

function tagState() {
  const root = globalThis;
  if (!root.__ctTagState) {
    root.__ctTagState = {
      started: false,
      cfg: null,
      ready: false,
      fired: false,
      applied: null,
      libs: {},
      active: {},
      pending: [],
      lastView: null,
      lastLocation: '',
      lastSearch: '',
      thrown: new Set(),
      firstSent: false,
      identity: null,
      identityKey: '',
      stopArming: null,
    };
  }
  return root.__ctTagState;
}

function debugOn() {
  try {
    if (new URLSearchParams(location.search).get('ga_debug') === '1') return true;
  } catch {
    /* no address to read */
  }
  try {
    const flagged = globalThis.localStorage && globalThis.localStorage.getItem(DEBUG_KEY);
    return flagged === '1' || flagged === 'true';
  } catch {
    return false;
  }
}

function log(...args) {
  if (debugOn() && typeof console !== 'undefined' && console.debug) console.debug('[ct-tags]', ...args);
}

function testOverride() {
  try {
    const store = globalThis.sessionStorage;
    if (new URLSearchParams(location.search).get('ct_tags') === '1') store.setItem(TEST_FLAG_KEY, '1');
    return store.getItem(TEST_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

function configured() {
  const s = tagState();
  if (!s.cfg) s.cfg = readTags(globalThis.__ctTags);
  return s.cfg;
}

function hostOk(cfg) {
  return hostAllowed(location.hostname, cfg && cfg.hosts, testOverride());
}

/** Whether the consent banner is on for this brand and host. The banner module asks. */
export function bannerConfig() {
  const cfg = configured();
  if (!cfg || !cfg.consent.banner || !hostOk(cfg)) return null;
  return { privacyPath: cfg.consent.privacy_path };
}

/**
 * Tags may act now: configured, the brand's own host, no secret in the
 * address (`holdsSecret`), and not a staff, admin or dashboard route. A
 * checkout event `name` is also allowed under /dashboard, never in the
 * consoles.
 */
export function tagsActive(name) {
  const cfg = configured();
  if (!cfg || !hostOk(cfg)) return false;
  const path = location.pathname;
  if (holdsSecret(path, location.search, location.hash)) return false;
  return !isExcludedPath(path) || (CHECKOUT_EVENTS.includes(name) && !underPrefix(path, CONSOLE_PREFIXES));
}

/** The user id also goes on in the account area, so a checkout event sent there carries it. */
function identityActive() {
  return tagsActive(CHECKOUT_EVENTS[0]);
}

// ── vendor queues ───────────────────────────────────────────────────────────

function addScript(src, onload) {
  const script = document.createElement('script');
  script.async = true;
  script.src = src;
  if (onload) script.onload = onload;
  document.head.appendChild(script);
}

function prepareGoogle() {
  const w = globalThis;
  w.dataLayer = w.dataLayer || [];
  if (typeof w.gtag !== 'function') {
    // gtag.js reads each command as an `arguments` object, as Google's snippet pushes it.
    w.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      w.dataLayer.push(arguments);
    };
  }
}

function prepareMeta() {
  const w = globalThis;
  if (w.fbq) return;
  const fbq = function fbq() {
    // eslint-disable-next-line prefer-rest-params
    if (fbq.callMethod) fbq.callMethod.apply(fbq, arguments);
    // eslint-disable-next-line prefer-rest-params
    else fbq.queue.push(arguments);
  };
  w.fbq = fbq;
  if (!w._fbq) w._fbq = fbq;
  fbq.push = fbq;
  fbq.loaded = true;
  fbq.version = '2.0';
  fbq.queue = [];
}

function prepareTikTok() {
  const w = globalThis;
  w.TiktokAnalyticsObject = 'ttq';
  const ttq = (w.ttq = w.ttq || []);
  if (ttq._i) return;
  const defer = (target, method) => {
    target[method] = (...args) => {
      target.push([method, ...args]);
    };
  };
  ttq.methods = TIKTOK_METHODS;
  ttq.setAndDefer = defer;
  TIKTOK_METHODS.forEach((method) => defer(ttq, method));
  ttq.instance = (name) => {
    const instance = ttq._i[name] || [];
    TIKTOK_METHODS.forEach((method) => defer(instance, method));
    return instance;
  };
  ttq._i = {};
  ttq._t = {};
  ttq._o = {};
}

function prepareMicrosoft() {
  const w = globalThis;
  w.uetq = w.uetq || [];
}

function prepareReddit() {
  const w = globalThis;
  if (w.rdt) return;
  const rdt = function rdt() {
    // eslint-disable-next-line prefer-rest-params
    if (rdt.sendEvent) rdt.sendEvent.apply(rdt, arguments);
    // eslint-disable-next-line prefer-rest-params
    else rdt.callQueue.push(arguments);
  };
  rdt.callQueue = [];
  w.rdt = rdt;
}

function prepareX() {
  const w = globalThis;
  if (w.twq) return;
  const twq = function twq() {
    // eslint-disable-next-line prefer-rest-params
    if (twq.exe) twq.exe.apply(twq, arguments);
    // eslint-disable-next-line prefer-rest-params
    else twq.queue.push(arguments);
  };
  twq.version = '1.1';
  twq.queue = [];
  w.twq = twq;
}

const PREPARE = { meta: prepareMeta, tiktok: prepareTikTok, microsoft: prepareMicrosoft, reddit: prepareReddit, x: prepareX };

function removeStub(platform) {
  const w = globalThis;
  if (platform === 'meta') {
    delete w.fbq;
    delete w._fbq;
  } else if (platform === 'tiktok') {
    delete w.ttq;
  } else if (platform === 'microsoft') {
    w.uetq = [];
  } else if (platform === 'reddit') {
    delete w.rdt;
  } else if (platform === 'x') {
    delete w.twq;
  }
}

/** The first commands each platform needs before any event: its start-up, queued until the library arrives. */
function activate(platform) {
  const s = tagState();
  if (s.active[platform]) return;
  s.active[platform] = true;
  const w = globalThis;
  const cfg = s.cfg;
  PREPARE[platform]();
  if (platform === 'meta') {
    w.fbq('init', cfg.meta.pixel_id);
  } else if (platform === 'tiktok') {
    const id = cfg.tiktok.pixel_id;
    const instance = [];
    instance._u = LIBRARIES.tiktok + id;
    w.ttq._i[id] = instance;
    w.ttq._t[id] = Date.now();
    w.ttq._o[id] = {};
  } else if (platform === 'microsoft') {
    w.uetq.push('consent', 'default', { ad_storage: 'granted' });
  } else if (platform === 'reddit') {
    w.rdt('init', cfg.reddit.pixel_id);
  } else if (platform === 'x') {
    w.twq('config', cfg.x.pixel_id);
  }
}

function run(platform, call) {
  const w = globalThis;
  log(platform, ...call);
  if (platform === 'ga4' || platform === 'google_ads') w.gtag(...call);
  else if (platform === 'gtm') w.dataLayer.push(call[0]);
  else if (platform === 'meta') w.fbq(...call);
  else if (platform === 'tiktok') w.ttq[call[0]](...call.slice(1));
  else if (platform === 'microsoft') w.uetq.push(...call);
  else if (platform === 'reddit') w.rdt(...call);
  else if (platform === 'x') w.twq(...call);
}

function safeRun(platform, call) {
  try {
    run(platform, call);
  } catch (err) {
    log('failed', platform, err);
  }
}

/** Runs the calls an event becomes on each platform that is configured and allowed to hear it. Returns how many platforms it reached. */
function dispatch(name, params, opts) {
  const s = tagState();
  const cfg = s.cfg;
  ensureGoogle(name);
  const consent = getConsent();
  let reached = 0;
  const send = (platform, extra) => {
    const calls = mapEvent(platform, name, params, { ...opts, cfg, ...extra });
    if (!calls.length) return;
    for (const call of calls) safeRun(platform, call);
    reached += 1;
  };
  if (cfg.gtm) send('gtm');
  else if (cfg.ga4) send('ga4');
  if (cfg.google_ads) send('google_ads');
  if (consent.marketing) {
    const touch = touchParams();
    for (const platform of MARKETING_PLATFORMS) {
      if (!cfg[platform]) continue;
      activate(platform);
      send(platform, platform === 'meta' || platform === 'tiktok' ? { extra: touch } : {});
    }
  }
  return reached;
}

// ── loading ─────────────────────────────────────────────────────────────────

function googleIds(cfg) {
  const ids = [];
  if (cfg.ga4 && !cfg.gtm) ids.push(cfg.ga4.measurement_id);
  if (cfg.google_ads) ids.push(cfg.google_ads.conversion_id);
  return ids;
}

function usesGoogle(cfg) {
  return Boolean(cfg.ga4 || cfg.google_ads || cfg.gtm);
}

/** `js` and `config` go out once, after Consent Mode's default and before the first event. */
function ensureGoogle(name) {
  const s = tagState();
  const cfg = s.cfg;
  if (s.googleConfigured || !usesGoogle(cfg) || !tagsActive(name)) return;
  s.googleConfigured = true;
  const w = globalThis;
  w.gtag('js', new Date());
  const debug = (cfg.ga4 && cfg.ga4.debug) || debugOn();
  for (const id of googleIds(cfg)) {
    const options = { send_page_view: false };
    if (debug && cfg.ga4 && id === cfg.ga4.measurement_id) options.debug_mode = true;
    w.gtag('config', id, options);
  }
}

function startLibrary(lib) {
  const s = tagState();
  const cfg = s.cfg;
  const w = globalThis;
  log('load', lib);
  if (lib === 'gtag') {
    addScript(LIBRARIES.gtag + encodeURIComponent(googleIds(cfg)[0]));
  } else if (lib === 'gtm') {
    w.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
    addScript(LIBRARIES.gtm + encodeURIComponent(cfg.gtm.container_id));
  } else if (lib === 'meta') {
    activate('meta');
    addScript(LIBRARIES.meta);
  } else if (lib === 'tiktok') {
    activate('tiktok');
    addScript(LIBRARIES.tiktok + encodeURIComponent(cfg.tiktok.pixel_id));
  } else if (lib === 'microsoft') {
    activate('microsoft');
    addScript(LIBRARIES.microsoft, () => {
      if (!w.UET) return;
      const queue = w.uetq;
      w.uetq = new w.UET({ ti: cfg.microsoft.uet_id, enableAutoSpaTracking: false, q: queue });
      w.uetq.push('pageLoad');
    });
  } else if (lib === 'reddit') {
    activate('reddit');
    addScript(LIBRARIES.reddit);
  } else if (lib === 'x') {
    activate('x');
    addScript(LIBRARIES.x);
  }
}

/** A checkout event sent from the account area loads the libraries at once: no page there arms the loader for them. */
function loadLibraries(name) {
  const s = tagState();
  const early = CHECKOUT_EVENTS.includes(name) && isExcludedPath(location.pathname);
  if (!s.started || !s.ready || !(s.fired || early) || !tagsActive(name)) return;
  for (const lib of loaderPlan(s.cfg, getConsent())) {
    if (s.libs[lib]) continue;
    s.libs[lib] = true;
    try {
      startLibrary(lib);
    } catch (err) {
      log('failed to load', lib, err);
    }
  }
}

/** True for a press on the consent banner or the footer link: choosing is not a reason to load anything. */
function onConsentControl(event) {
  const target = event && event.target;
  return Boolean(target && typeof target.closest === 'function'
    && target.closest('.ct-consent, .ct-consent-backdrop, [data-ct-consent]'));
}

/**
 * The first interaction, or five seconds after load, lets the libraries in. A
 * press on the consent banner does not count: where marketing is granted by
 * default, the visitor who opts out as their first move must not have already
 * loaded the ad libraries by pressing the button.
 */
function armLoader() {
  const s = tagState();
  let timer = 0;
  const stop = () => {
    clearTimeout(timer);
    INTERACTIONS.forEach((type) => globalThis.removeEventListener(type, interact));
    globalThis.removeEventListener('load', wait);
    s.stopArming = null;
  };
  const fire = () => {
    stop();
    s.fired = true;
    loadLibraries();
  };
  const interact = (event) => {
    if (!onConsentControl(event)) fire();
  };
  const wait = () => {
    timer = setTimeout(fire, IDLE_MS);
  };
  s.stopArming = stop;
  INTERACTIONS.forEach((type) => globalThis.addEventListener(type, interact, { passive: true }));
  if (document.readyState === 'complete') wait();
  else globalThis.addEventListener('load', wait, { once: true });
}

// ── consent changes ─────────────────────────────────────────────────────────

function expireCookies(patterns) {
  try {
    const host = location.hostname;
    const parts = host.split('.');
    const domains = ['', host, `.${host}`];
    for (let i = 1; i < parts.length - 1; i += 1) domains.push(`.${parts.slice(i).join('.')}`);
    const names = String(document.cookie || '').split(';').map((c) => c.split('=')[0].trim()).filter(Boolean);
    for (const name of names) {
      if (!patterns.some((re) => re.test(name))) continue;
      for (const domain of domains) {
        document.cookie = `${name}=; Max-Age=0; Path=/${domain ? `; Domain=${domain}` : ''}`;
      }
    }
  } catch {
    /* cookies are blocked, so there is nothing to clear */
  }
}

function grantMarketing() {
  const s = tagState();
  const cfg = s.cfg;
  const w = globalThis;
  for (const platform of MARKETING_PLATFORMS) {
    if (!cfg[platform]) continue;
    if (s.revoked && s.revoked[platform]) {
      s.revoked[platform] = false;
      if (platform === 'meta') w.fbq('consent', 'grant');
      else if (platform === 'tiktok') w.ttq.grantConsent();
      else if (platform === 'microsoft') w.uetq.push('consent', 'update', { ad_storage: 'granted' });
    }
  }
  if (s.firstSent) sendPageView(currentPath(), true, { google: false });
  loadLibraries();
  applyIdentity();
}

function revokeMarketing() {
  const s = tagState();
  const cfg = s.cfg;
  const w = globalThis;
  s.revoked = s.revoked || {};
  for (const platform of MARKETING_PLATFORMS) {
    if (!cfg[platform]) continue;
    if (!s.libs[platform]) {
      removeStub(platform);
      PREPARE[platform]();
      s.active[platform] = false;
      continue;
    }
    s.revoked[platform] = true;
    try {
      if (platform === 'meta') w.fbq('consent', 'revoke');
      else if (platform === 'tiktok') w.ttq.revokeConsent();
      else if (platform === 'microsoft') w.uetq.push('consent', 'update', { ad_storage: 'denied' });
    } catch (err) {
      log('revoke failed', platform, err);
    }
  }
  expireCookies(MARKETING_COOKIES);
  s.identityKey = '';
}

function reconcile(next) {
  const s = tagState();
  const prev = s.applied;
  s.applied = { analytics: next.analytics, marketing: next.marketing };
  if (!prev || (prev.analytics === next.analytics && prev.marketing === next.marketing)) return;
  if (usesGoogle(s.cfg)) globalThis.gtag('consent', 'update', googleConsent(next));
  if (prev.marketing !== next.marketing) {
    if (next.marketing) grantMarketing();
    else revokeMarketing();
  }
  if (prev.analytics !== next.analytics) {
    if (next.analytics) {
      applyIdentity();
    } else {
      expireCookies(ANALYTICS_COOKIES);
      if (s.cfg.ga4 || s.cfg.gtm) globalThis.gtag('set', { user_id: undefined });
      s.identityKey = '';
    }
  }
}

/** A choice is an interaction: it lets the libraries in at once, for what it granted. */
function onConsent(next) {
  const s = tagState();
  if (!s.started || !s.ready) return;
  if (s.stopArming) s.stopArming();
  s.fired = true;
  reconcile(next);
  loadLibraries();
}

// ── page views and events ───────────────────────────────────────────────────

function currentPath() {
  return `${location.pathname || '/'}${location.search || ''}`;
}

function whenReady(fn) {
  const s = tagState();
  if (s.ready) fn();
  else s.pending.push(fn);
}

function pageLang() {
  try {
    return String(document.documentElement.lang || '').split(/[-_]/)[0].toLowerCase();
  } catch {
    return '';
  }
}

/** The first segment of the path, lowercased, with a leading language segment skipped; `home` for the root. */
function contentGroup(pathname) {
  const parts = pathname.split('/').filter(Boolean).map((part) => part.toLowerCase());
  if (parts[0] && parts[0] === pageLang()) parts.shift();
  return (parts[0] || 'home').slice(0, 100);
}

/** The visitor's search words from the cleaned address (`cleanPath` has already dropped an email address), or ''. */
function searchTerm(cleaned) {
  const at = cleaned.indexOf('?');
  if (at === -1) return '';
  const params = new URLSearchParams(cleaned.slice(at + 1));
  for (const key of SEARCH_KEYS) {
    const term = (params.get(key) || '').trim();
    if (term) return term.slice(0, 100);
  }
  return '';
}

function sendPageView(path, initial, { google = true } = {}) {
  const s = tagState();
  if (!tagsActive()) return;
  ensureGoogle();
  const cleaned = cleanPath(path);
  const pathname = cleaned.split('?')[0];
  const params = {
    page_path: cleaned,
    page_location: `${location.origin}${cleaned}`,
    page_title: safeTitle(),
    content_group: contentGroup(pathname),
  };
  if (google && s.lastLocation) params.page_referrer = s.lastLocation;
  s.firstSent = true;
  const cfg = s.cfg;
  const consent = getConsent();
  const send = (platform, extra) => {
    for (const call of mapEvent(platform, 'page_view', params, { cfg, initial, ...extra })) safeRun(platform, call);
  };
  if (google) {
    if (cfg.gtm) send('gtm');
    else if (cfg.ga4) send('ga4');
  }
  if (consent.marketing) {
    const touch = touchParams();
    for (const platform of MARKETING_PLATFORMS) {
      if (!cfg[platform]) continue;
      activate(platform);
      send(platform, platform === 'meta' ? { extra: touch } : {});
    }
  }
  if (google) {
    s.lastLocation = params.page_location;
    const term = searchTerm(cleaned);
    const key = term ? `${pathname}\n${term}` : '';
    if (key && key !== s.lastSearch) dispatch('search', { search_term: term }, {});
    s.lastSearch = key;
  }
}

/**
 * Counts a page view for `path` (the route's path and query; the address on
 * screen when omitted). The router calls it on every route change and
 * `initTags` calls it for the landing page, so a view is counted once. The same
 * path twice in a row is one view.
 */
export function pageView(path) {
  const s = tagState();
  if (!s.started) return;
  const target = path || currentPath();
  const key = cleanPath(target);
  if (key === s.lastView) return;
  s.lastView = key;
  whenReady(() => {
    if (s.firstSent) setTimeout(() => sendPageView(target, false), TITLE_DELAY_MS);
    else sendPageView(target, true);
    loadLibraries();
  });
}

function wasPurchased(transaction) {
  try {
    return Boolean(globalThis.localStorage && globalThis.localStorage.getItem(`${PURCHASED_PREFIX}${transaction}`));
  } catch {
    return false;
  }
}

function markPurchased(transaction) {
  try {
    if (globalThis.localStorage) globalThis.localStorage.setItem(`${PURCHASED_PREFIX}${transaction}`, '1');
  } catch {
    /* storage blocked: the page's own once-only check still holds */
  }
}

/**
 * Sends a GA4 event to every platform that is on and allowed to hear it.
 * `eventId` is the id the server sends too (`purchase:<invoice_number>`);
 * `email` is the buyer's address for Google's enhanced conversions, used on a
 * purchase or sign up with marketing granted. A purchase goes once per invoice
 * per browser. Returns true when at least one platform was sent the event.
 */
export function track(name, params = {}, opts = {}) {
  const s = tagState();
  if (!s.started || !name) return false;
  const eventId = opts && opts.eventId ? String(opts.eventId) : undefined;
  const email = opts && opts.email ? String(opts.email).trim().toLowerCase() : '';
  let sent = false;
  whenReady(() => {
    if (!tagsActive(name)) return;
    const body = params && typeof params === 'object' ? params : {};
    const transaction = name === 'purchase' ? transactionOf(body, eventId) : undefined;
    if (transaction && wasPurchased(transaction)) return;
    const consent = getConsent();
    if (email && consent.marketing && (name === 'purchase' || name === 'sign_up') && s.cfg.google_ads) {
      safeRun('google_ads', ['set', 'user_data', { email }]);
    }
    const reached = dispatch(name, body, { eventId });
    sent = reached > 0;
    if (sent && transaction) markPurchased(transaction);
    loadLibraries(name);
  });
  return sent;
}

// ── identity ────────────────────────────────────────────────────────────────

async function applyIdentity() {
  const s = tagState();
  const who = s.identity;
  if (!who || !s.started || !s.ready || !identityActive()) return;
  const consent = getConsent();
  const key = `${consent.analytics ? 1 : 0}${consent.marketing ? 1 : 0}`;
  if (s.identityKey === key) return;
  s.identityKey = key;
  const cfg = s.cfg;
  const [userHash, emailHash] = await Promise.all([sha256Hex(who.userId), sha256Hex(who.email)]);
  if (consent.analytics && userHash && (cfg.ga4 || cfg.gtm)) {
    if (cfg.gtm) safeRun('gtm', [{ user_id: userHash }]);
    if (cfg.ga4) safeRun('ga4', ['set', { user_id: userHash }]);
  }
  if (!consent.marketing) return;
  if (cfg.meta && (emailHash || userHash)) {
    activate('meta');
    safeRun('meta', ['init', cfg.meta.pixel_id, compact({ em: emailHash, external_id: userHash })]);
  }
  if (cfg.tiktok && (emailHash || userHash)) {
    activate('tiktok');
    safeRun('tiktok', ['identify', compact({ email: emailHash, external_id: userHash })]);
  }
  if (cfg.reddit && (emailHash || userHash)) {
    activate('reddit');
    safeRun('reddit', ['init', cfg.reddit.pixel_id, compact({ email: emailHash, externalId: userHash })]);
  }
}

/**
 * Tells the tags who is signed in, hashed. GA4 gets `user_id` (SHA-256 of the
 * customer id) only while analytics is granted; Meta, TikTok and Reddit get a
 * hashed email only while marketing is granted. Nothing raw leaves the page.
 */
export function identify({ userId, email } = {}) {
  const s = tagState();
  if (!s.started) return Promise.resolve();
  const next = { userId: userId === undefined || userId === null ? '' : String(userId), email: email ? String(email) : '' };
  const same = s.identity && s.identity.userId === next.userId && s.identity.email === next.email;
  s.identity = next;
  if (!same) s.identityKey = '';
  return new Promise((resolve) => {
    whenReady(() => resolve(applyIdentity()));
  });
}

// ── what the page reports ───────────────────────────────────────────────────

/** Counts a click on a Discord invite link. It never stops or delays the click. */
function onClick(event) {
  try {
    const target = event && event.target;
    const link = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
    if (!link || !tagsActive()) return;
    const url = new URL(link.href, location.href);
    const invite = DISCORD_INVITE.exec(`${url.hostname.replace(/^www\./i, '')}${url.pathname}`);
    if (invite) track('join_group', { group_id: invite[1] });
  } catch (err) {
    log('click failed', err);
  }
}

/**
 * Reports an error as GA4's `exception`: `description` is `<name>: <message>`
 * with every address replaced by `<url>` and every email address by `<email>`
 * (150 characters at most). Five different ones per page load at most, and
 * `Script error.` (a cross-origin script the browser hides) never.
 */
export function trackException(error, { fatal = false } = {}) {
  try {
    const s = tagState();
    if (!s.started || !tagsActive()) return false;
    const e = error && typeof error === 'object' ? error : { message: error };
    const message = e.message === undefined || e.message === null ? '' : String(e.message);
    if (message === 'Script error.') return false;
    const description = [e.name || 'Error', message].filter(Boolean).join(': ').slice(0, 500)
      .replace(/https?:\/\/\S+/gi, '<url>')
      .replace(/\S+@\S+/g, '<email>')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 150);
    if (s.thrown.size >= EXCEPTION_LIMIT || s.thrown.has(description)) return false;
    s.thrown.add(description);
    return track('exception', { description, fatal: Boolean(fatal) });
  } catch (err) {
    log('exception failed', err);
    return false;
  }
}

function onError(event) {
  try {
    const file = event && event.filename;
    if (file && new URL(file, location.href).origin !== location.origin) return;
  } catch {
    /* a file name that is not an address counts as unknown */
  }
  trackException(event && (event.error || { message: event.message }));
}

function onRejection(event) {
  trackException(event && event.reason);
}

function vitalRating(name, value) {
  const [good, poor] = VITAL_LIMITS[name];
  return value <= good ? 'good' : value <= poor ? 'needs-improvement' : 'poor';
}

/**
 * LCP, CLS and INP of this page load, sent once when the page first hides.
 * INP follows web-vitals: the longest duration per interaction id, skipping
 * one interaction for every 50 (the count is the browser's, else estimated
 * from the id range, which grows by 7). A metric the browser cannot measure
 * is left out.
 */
function startVitals() {
  if (typeof PerformanceObserver !== 'function') return;
  const seen = {};
  const flush = [];
  const watch = (type, handle, options) => {
    try {
      const observer = new PerformanceObserver((list) => handle(list.getEntries()));
      observer.observe({ type, buffered: true, ...options });
      flush.push(() => handle(observer.takeRecords()));
      return true;
    } catch {
      return false;
    }
  };
  watch('largest-contentful-paint', (entries) => {
    if (entries.length) seen.LCP = entries[entries.length - 1].startTime;
  });
  let shifts = 0;
  let began = -Infinity;
  let latest = -Infinity;
  if (watch('layout-shift', (entries) => {
    for (const entry of entries) {
      if (entry.hadRecentInput) continue;
      if (entry.startTime - latest < 1000 && entry.startTime - began < 5000) shifts += entry.value;
      else {
        shifts = entry.value;
        began = entry.startTime;
      }
      latest = entry.startTime;
      seen.CLS = Math.max(seen.CLS || 0, shifts);
    }
  })) seen.CLS = seen.CLS || 0;
  const slow = [];
  let low = Infinity;
  let high = 0;
  watch('event', (entries) => {
    for (const entry of entries) {
      if (!entry.interactionId) continue;
      low = Math.min(low, entry.interactionId);
      high = Math.max(high, entry.interactionId);
      const known = slow.find((item) => item.id === entry.interactionId);
      if (known) known.duration = Math.max(known.duration, entry.duration);
      else slow.push({ id: entry.interactionId, duration: entry.duration });
    }
    slow.sort((a, b) => b.duration - a.duration);
    slow.length = Math.min(slow.length, 10);
    if (slow.length) {
      const count = (typeof performance === 'object' && performance.interactionCount) || (high - low) / 7 + 1;
      seen.INP = slow[Math.min(slow.length - 1, Math.floor(count / 50))].duration;
    }
  }, { durationThreshold: 40 });
  let sent = false;
  const report = () => {
    if (sent) return;
    sent = true;
    for (const read of flush) {
      try {
        read();
      } catch {
        /* an observer that cannot be read keeps what it has */
      }
    }
    for (const name of ['LCP', 'CLS', 'INP']) {
      const raw = seen[name];
      if (raw === undefined) continue;
      const shift = name === 'CLS';
      track(name, {
        value: Math.round(shift ? raw * 1000 : raw),
        metric_value: shift ? Number(raw.toFixed(4)) : Math.round(raw),
        metric_rating: vitalRating(name, raw),
        metric_id: `${Date.now()}-${Math.floor(Math.random() * 9e12)}`,
      });
    }
  };
  globalThis.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') report();
  }, true);
  globalThis.addEventListener('pagehide', report, true);
}

function watchPage() {
  try {
    globalThis.addEventListener('click', onClick, { capture: true, passive: true });
    globalThis.addEventListener('error', onError);
    globalThis.addEventListener('unhandledrejection', onRejection);
    if (!isExcludedPath(location.pathname)) startVitals();
  } catch (err) {
    log('watch failed', err);
  }
}

// ── start ───────────────────────────────────────────────────────────────────

function becomeReady() {
  const s = tagState();
  if (s.ready) return;
  s.ready = true;
  reconcile(getConsent());
  ensureGoogle();
  const pending = s.pending.splice(0);
  for (const fn of pending) {
    try {
      fn();
    } catch (err) {
      log('failed', err);
    }
  }
  loadLibraries();
}

/**
 * Starts the tags for this page load. Call it once, before the first render.
 * It never throws and does nothing for a brand with no tags, off the brand's
 * own host, or when the server stamped no config.
 */
export function initTags() {
  try {
    const s = tagState();
    if (s.started) return;
    const cfg = configured();
    if (!cfg || !hostOk(cfg)) return;
    const wantsTags = ['ga4', 'google_ads', 'gtm', ...MARKETING_PLATFORMS].some((key) => cfg[key]);
    if (!wantsTags) return;
    s.started = true;
    const consent = getConsent();
    s.applied = { analytics: consent.analytics, marketing: consent.marketing };
    if (usesGoogle(cfg)) {
      prepareGoogle();
      globalThis.gtag('consent', 'default', googleConsent(consent));
      globalThis.gtag('set', 'ads_data_redaction', true);
    }
    for (const platform of MARKETING_PLATFORMS) if (cfg[platform]) PREPARE[platform]();
    onConsentChange(onConsent);
    pageView(currentPath());
    armLoader();
    if (cfg.ga4 || cfg.gtm) watchPage();
    if (consent.chosen) {
      becomeReady();
    } else {
      loadRegion().then(becomeReady, becomeReady);
    }
  } catch (err) {
    log('init failed', err);
  }
}
