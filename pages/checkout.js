/**
 * Storefront checkout: paid purchase and the free-server URL.
 *
 * `/create-free-server` is this same form, not a second page: name chips,
 * subdomain, locations, Minehost's software grid, description. The free
 * route drops billing, uses the live SEO copy, and launches instead of
 * opening an invoice. Login is required only on submit.
 *
 * The Extras panel, in the right column under the plan card, sells the plan's
 * server add-ons and Priority Support with the server (`GET
 * storefront/server-addons`). Nothing in it is ticked until the customer ticks
 * it, and the page works the same when it cannot be read.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { beginSubmit, endSubmit, newIdempotencyKey } from '../lib/billing-guard.js';
import { isLoggedIn } from '../auth.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useBranding } from '../lib/branding.js';
import { currentLanguage, useT } from '../lib/i18n.js';
import {
  apiCycle,
  findProduct,
  isFreeProduct,
  isProductOutOfStock,
  cycleSavingsBadge,
  periodUsd,
  planIconUrl,
  priceFor,
  sanitizeStorageLabel,
  specsOf,
} from '../lib/catalog.js';
import { PERIODS, usePriceStore } from '../lib/pricing.js';
import { useGlide } from '../lib/panel-glide.js';
import { peek, useResource } from '../lib/panel-resource.js';
import { refreshServices, watchServices } from '../lib/services-store.js';
import { getQuery, navigate } from '../router.js';
import {
  filterVersions,
  loadStorefrontSoftware,
  preferredVersionId,
  presentVersions,
  specKey,
} from '../lib/software.js';
import {
  asLocationList,
  isLocOrderable,
  locUsagePercent,
  locationFlagCode,
  locationPlace,
  locationQueryFor,
  normalizeLocations,
  pickDefaultLocation,
} from '../lib/locations.js';
import { NAMES, NAMES_TTL_MS, suggestionsOf, usePlans } from '../components/plan-card.js';
import { OrderSummaryRows, RecurringNotice } from '../components/order-summary.js';
import { displayToUsd, formatPrimary, usdToDisplay, useDisplayCurrency } from '../lib/display-currency.js';
import { Turnstile } from '../components/turnstile.js';
import { Select } from '../components/select.js';
import { FAQSection } from '../components/marketing.js';
import { bytes, pageLocale } from '../lib/format.js';
import { planFitsSnapshot, snapshotBytesNeeded, softwareLabel, sourceOf } from '../lib/backups.js';
import { ORDER_SNAPSHOT_CONFIG_KEY, useOrderSnapshot } from '../lib/order-snapshot.js';
import { SERVER_NAME_MAX, SERVER_NAME_MIN, serverNameProblem } from '../lib/server-name.js';
import { beginCheckout, lead, orderPlaced, planCurrency, planItem, productItem, viewItem } from '../lib/tag-items.js';
import { couponToOffer, dismissLinkedCoupon, forgetLinkedCoupon } from '../lib/coupon-link.js';
import { rememberFreeOrder } from '../lib/heard-about.js';

const html = htm.bind(h);

// One DNS label: 3-28 lowercase letters, digits and hyphens, never a hyphen at
// either end. Mirrors app/gameproxy/names.py.
const SUBDOMAIN_RE = /^(?=.{3,28}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const MAX_NAME = SERVER_NAME_MAX;
const MAX_DESCRIPTION = 200;

const CYCLES = PERIODS.map((row) => ({
  value: row.value,
  label: `checkout.${row.value}`,
}));

const PAID_INCLUDED = ['uptime', 'plugins', 'backups', 'files', 'subdomain', 'support'];
const FREE_INCLUDED = [
  'includedAutoStart',
  'includedPlugins',
  'includedModpacks',
  'includedFiles',
  'includedSubdomain',
];

const PERIOD_WORD = {
  weekly: 'checkout.week',
  monthly: 'checkout.month',
  quarterly: 'checkout.threeMonths',
  yearly: 'checkout.year',
};

/** The order the Extras panel lists the add-ons in; any other kind follows. */
const ADDON_ORDER = ['container_auto_backups', 'container_cpu', 'server_management'];
const MODDED_KINDS = new Set(['container_cpu', 'server_management']);
const MODDED_SOFTWARE = /(^|[^a-z])(neoforge|forge|fabric|quilt)([^a-z]|$)/i;

/** True for Forge, Fabric, NeoForge and Quilt, which load mods and need more from a server. */
export function isModdedSoftware(...names) {
  return names.some((name) => MODDED_SOFTWARE.test(String(name || '')));
}

/** The price row for one billing period in the plan's currency, with its amount in whole units. */
function extraPrice(prices, cycle, currency) {
  const row = (Array.isArray(prices) ? prices : []).find(
    (p) => String(p?.billing_cycle || '').toLowerCase() === cycle
      && String(p?.currency || 'USD').toUpperCase() === currency,
  );
  const amount = Number(row?.amount);
  return row && Number.isFinite(amount) && amount > 0 ? { id: row.org_pricing_id, usd: amount } : null;
}

/**
 * What the Extras panel draws: the add-ons first, then the account extras, each
 * with its price for `cycle`. An offer with no price for the cycle, or one the
 * customer already holds, is left out, so the order never names a price that
 * does not exist.
 */
export function extraRows(data, { cycle, currency = 'USD', holdsPriority = false, snap = (usd) => usd } = {}) {
  const rank = (kind) => {
    const at = ADDON_ORDER.indexOf(kind);
    return at < 0 ? ADDON_ORDER.length : at;
  };
  const offers = (Array.isArray(data?.offers) ? data.offers : [])
    .map((offer, at) => ({ offer, at }))
    .sort((a, b) => rank(a.offer.kind) - rank(b.offer.kind) || a.at - b.at)
    .map(({ offer }) => offer);
  const rows = [];
  for (const offer of offers) {
    const price = extraPrice(offer.prices, cycle, currency);
    if (!price || !offer.kind) continue;
    const max = Math.max(1, Number(offer.max_quantity) || 1);
    rows.push({
      key: String(offer.kind),
      source: 'addon',
      kind: String(offer.kind),
      productId: offer.org_product_id,
      name: offer.name || '',
      description: offer.description || '',
      unit: offer.unit_label || '',
      stepper: Boolean(offer.per_unit) && max > 1,
      max: offer.per_unit ? max : 1,
      priceId: price.id,
      unitUsd: price.usd,
      shownUsd: snap(price.usd),
    });
  }
  for (const extra of Array.isArray(data?.extras) ? data.extras : []) {
    if (!extra?.org_product_id || (extra.kind === 'priority_support' && holdsPriority)) continue;
    const price = extraPrice(extra.prices, cycle, currency);
    if (!price) continue;
    rows.push({
      key: `extra:${extra.org_product_id}`,
      source: 'extra',
      kind: String(extra.kind || ''),
      productId: extra.org_product_id,
      name: extra.name || '',
      description: extra.description || '',
      unit: '',
      stepper: false,
      max: 1,
      priceId: price.id,
      unitUsd: price.usd,
      shownUsd: snap(price.usd),
    });
  }
  return rows;
}

/** The billing periods that have at least one row, so a period with none can say another has. */
export function extrasPeriods(data, { currency = 'USD', holdsPriority = false } = {}) {
  return ['weekly', 'monthly', 'quarterly', 'annually'].filter(
    (cycle) => extraRows(data, { cycle, currency, holdsPriority }).length > 0,
  );
}

/** The rows the customer ticked, each with its quantity, never above what the row takes. */
export function pickedExtras(rows, quantities) {
  return rows
    .map((row) => ({ row, count: Math.min(row.max, Math.max(0, Math.floor(Number(quantities?.[row.key])) || 0)) }))
    .filter((pick) => pick.count > 0);
}

/** `addons` and `extras` for the order body. Each is left out when nothing is ticked. */
export function extrasBody(picks) {
  const body = {};
  const addons = picks.filter((pick) => pick.row.source === 'addon')
    .map((pick) => ({ kind: pick.row.kind, quantity: pick.count }));
  const extras = picks.filter((pick) => pick.row.source === 'extra')
    .map((pick) => ({ org_product_id: pick.row.productId, org_pricing_id: pick.row.priceId }));
  if (addons.length) body.addons = addons;
  if (extras.length) body.extras = extras;
  return body;
}

/** The sum of the ticked rows for one period, to the cent. */
export function extrasTotal(picks) {
  return Number(picks.reduce((sum, pick) => sum + pick.count * pick.row.unitUsd, 0).toFixed(2));
}

/**
 * The sum as the page prints it: each unit price is rounded to the display
 * currency once, and the lines and the total are multiples and sums of those, so
 * the figures on screen add up to the cent. `extrasTotal` stays the dollars charged.
 */
export function extrasShownTotal(picks) {
  return Number(picks.reduce((sum, pick) => sum + pick.count * pick.row.shownUsd, 0).toFixed(4));
}

/** `addons` and `extras` for the coupon preview, as the API reads them; both are empty when nothing is ticked. */
export function couponSelection(picks) {
  const addons = picks.filter((pick) => pick.row.source === 'addon').map((pick) => `${pick.row.kind}:${pick.count}`).join(',');
  const extras = picks.filter((pick) => pick.row.source === 'extra').map((pick) => pick.row.priceId).join(',');
  return { addons, extras };
}

function flagSrc(code) {
  return code ? `/assets/images/flags/${code}.svg` : '';
}

function StepHead({ n, children }) {
  return html`
    <div class="mcsh-chk__step-head">
      <span class="mcsh-chk__num">${n}</span>
      <h2 class="mcsh-chk__step-title">${children}</h2>
    </div>
  `;
}

/**
 * The order is being placed from a snapshot: what it is, and whether this
 * plan can take it. With a software block the software step is decided (the
 * server is built as what the snapshot was taken on), so this card replaces
 * the picker. Without one the picker stays and the card asks the customer to
 * choose the same software.
 */
export function SnapshotOrderCard({ t, order, plan, diskGb, fits, onClear }) {
  if (!order.uuid) return null;
  // Clearing in place keeps everything else the customer typed; the href is
  // there for a middle-click and for anyone without the script.
  const without = (e) => {
    if (onClear && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      onClear();
      return;
    }
    go(purchaseHrefWithout(plan))(e);
  };
  if (order.loading) {
    return html`<p class="mcsh-chk__hint">${t('snapshotOrder.loading')}</p>`;
  }
  if (order.error === 'login') {
    return html`
      <div class="mcsh-snap-from is-blocked">
        <span class="mcsh-snap-from__mark"><${Icon} name="hard-drive" size=${20} /></span>
        <p class="mcsh-snap-from__title">${t('snapshotOrder.loginTitle')}</p>
        <p class="mcsh-snap-from__note">${t('snapshotOrder.loginBody')}</p>
      </div>
    `;
  }
  if (order.error || !order.snapshot) {
    return html`
      <div class="mcsh-snap-from is-blocked">
        <span class="mcsh-snap-from__mark"><${Icon} name="alert-triangle" size=${20} /></span>
        <p class="mcsh-snap-from__title">${t('snapshotOrder.missingTitle')}</p>
        <p class="mcsh-snap-from__note">${t('snapshotOrder.missingBody')}</p>
        <div class="mcsh-snap-from__actions">
          <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href="/servers?tab=snapshots" onClick=${go('/servers?tab=snapshots')}>
            ${t('snapshotOrder.backToSnapshots')}
          </a>
        </div>
      </div>
    `;
  }
  const snap = order.snapshot;
  const source = sourceOf(snap);
  const software = softwareLabel(snap);
  const known = Boolean(snap?.software?.slug);
  return html`
    <div class=${`mcsh-snap-from${fits ? '' : ' is-blocked'}`}>
      <span class="mcsh-snap-from__mark"><${Icon} name=${fits ? 'hard-drive' : 'alert-triangle'} size=${20} /></span>
      <p class="mcsh-snap-from__title">${t('snapshotOrder.restoringFrom', { name: snap.name || 'snapshot' })}</p>
      <p class="mcsh-snap-from__facts">
        ${software && html`<span>${software}</span>`}
        <span>${t('snapshotOrder.needsDisk', { size: bytes(snapshotBytesNeeded(snap)) })}</span>
        ${source.name && html`<span>${t('snapshotOrder.from', { server: source.name })}${source.deleted ? ` (${t('snapshotOrder.deleted')})` : ''}</span>`}
      </p>
      ${fits
        ? html`<p class="mcsh-snap-from__note">${known ? t('snapshotOrder.softwareLocked') : t('snapshotOrder.softwareUnknown')}</p>`
        : html`<p class="mcsh-snap-from__note">${t('snapshotOrder.planTooSmall', { plan: plan?.name || '', disk: `${diskGb} GB`, need: bytes(snapshotBytesNeeded(snap)) })}</p>`}
      <div class="mcsh-snap-from__actions">
        ${!fits && html`
          <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${`/products?snapshot=${encodeURIComponent(order.uuid)}`} onClick=${go(`/products?snapshot=${encodeURIComponent(order.uuid)}`)}>
            ${t('snapshotOrder.pickLargerPlan')}
          </a>
        `}
        <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${purchaseHrefWithout(plan)} onClick=${without}>
          ${t('snapshotOrder.orderWithout')}
        </a>
      </div>
    </div>
  `;
}

/** "software · size · from server": the one line a picker row gets. */
export function snapshotOptionHint(snapshot, { t = useT('products'), fits = true } = {}) {
  const parts = [];
  const software = softwareLabel(snapshot);
  if (software) parts.push(software);
  parts.push(bytes(snapshotBytesNeeded(snapshot)));
  const source = sourceOf(snapshot);
  if (source.name) parts.push(t('snapshotOrder.from', { server: source.name }));
  if (!fits) parts.push(t('snapshotOrder.tooSmall'));
  return parts.join(' · ');
}

/**
 * Start fresh, or start from one of the account's snapshots.
 *
 * The same radio pattern the version picker below uses, so it reads as part
 * of the form rather than a bolt-on. The snapshot list is fetched only when
 * this side is opened, and only for somebody logged in. A visitor is told
 * to log in rather than shown an empty list that looks like "you have none".
 */
export function SoftwareSource({ t, mode, onMode, order, diskGb, loggedIn }) {
  const rows = Array.isArray(order.list) ? order.list : [];
  const options = rows.map((row) => ({
    value: row.uuid,
    label: row.name || row.uuid,
    hint: snapshotOptionHint(row, { t, fits: planFitsSnapshot(diskGb, row) }),
  }));
  const loginHref = `/login?next=${encodeURIComponent(
    typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/products',
  )}`;

  return html`
    <div class="mcsh-chk__modes mcsh-chk__modes--source">
      <label class=${`mcsh-chk__mode${mode === 'fresh' ? ' is-on' : ''}`}>
        <input
          type="radio"
          name="mcsh-software-source"
          checked=${mode === 'fresh'}
          onChange=${() => onMode('fresh')}
        />
        <span>
          <strong>${t('snapshotOrder.sourceFresh')}</strong>
          <small>${t('snapshotOrder.sourceFreshHint')}</small>
        </span>
      </label>
      <label class=${`mcsh-chk__mode${mode === 'snapshot' ? ' is-on' : ''}`}>
        <input
          type="radio"
          name="mcsh-software-source"
          checked=${mode === 'snapshot'}
          onChange=${() => onMode('snapshot')}
        />
        <span>
          <strong>${t('snapshotOrder.sourceSnapshot')}</strong>
          <small>${t('snapshotOrder.sourceSnapshotHint')}</small>
        </span>
      </label>
    </div>
    ${mode === 'snapshot' && html`
      <div class="mcsh-chk__snap-pick">
        ${!loggedIn || order.listError === 'login'
          ? html`
            <p class="mcsh-chk__hint">
              ${t('snapshotOrder.pickLogin')}
              ${' '}<a href=${loginHref} onClick=${go(loginHref)}>${t('snapshotOrder.login')}</a>
            </p>
          `
          : order.listLoading || order.list === null
            ? html`<p class="mcsh-chk__hint">${t('snapshotOrder.pickLoading')}</p>`
            : order.listError
              ? html`<p class="mcsh-chk__hint">${t('snapshotOrder.pickFailed')}</p>`
              : !rows.length
                ? html`
                  <p class="mcsh-chk__hint">
                    ${t('snapshotOrder.pickEmpty')}
                    ${' '}<a href="/servers" onClick=${go('/servers')}>${t('snapshotOrder.pickEmptyLink')}</a>
                  </p>
                `
                : html`
                  <label class="mcsh-label" for="mcsh-chk-snapshot">${t('snapshotOrder.pickLabel')}</label>
                  <${Select}
                    id="mcsh-chk-snapshot"
                    value=${order.uuid || ''}
                    options=${options}
                    placeholder=${t('snapshotOrder.pickPlaceholder')}
                    aria-label=${t('snapshotOrder.pickLabel')}
                    onChange=${(uuid) => {
                      const row = rows.find((r) => String(r.uuid) === String(uuid));
                      if (row) order.select(row);
                    }}
                  />
                `}
      </div>
    `}
  `;
}

function refusalTime(seconds) {
  const at = new Date(Date.now() + seconds * 1000);
  try {
    return at.toLocaleString(pageLocale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  } catch {
    return at.toISOString().slice(0, 16).replace('T', ' ');
  }
}

// The OAuth helpers are needed only once a free order is refused, so the
// checkout's first paint does not wait on them.
let oauthHelpers = null;
function loadOAuth() {
  if (!oauthHelpers) oauthHelpers = import('../lib/oauth.js');
  return oauthHelpers;
}

/**
 * A free order the creation rules refused, as the customer's sentence and the
 * next step the checkout offers beside it (`discord`, `rename` or none).
 * Matched on `detail.error`, never on the API's English; the codes and their
 * fields are the "Refusals" section of docs/architecture/FREE_TIER_ABUSE_RULES.md.
 * `oauth` is `lib/oauth.js` once loaded; without it a date reads as its ISO day.
 */
export function freeOrderRefusal(err, ts, oauth = null) {
  const localeDate = oauth?.localeDate || ((value) => (value ? String(value).slice(0, 10) : ''));
  const detail = err?.detail && typeof err.detail === 'object' ? err.detail : null;
  switch (detail?.error) {
    case 'free_network_not_allowed': {
      if (detail.requires !== 'discord') {
        return { message: ts('createFree.refusal.networkRefused'), action: null };
      }
      const days = Number(detail.min_account_age_days) || 30;
      const qualifiesOn = localeDate(detail.discord_qualifies_on);
      if (qualifiesOn) {
        // No Link button: the customer's own Discord account is linked and only needs to age.
        return { message: ts('createFree.refusal.discordTooNew', { days, date: qualifiesOn }), action: null };
      }
      return { message: ts('createFree.refusal.networkNeedsDiscord', { days }), action: 'discord' };
    }
    case 'free_ip_limit_reached': {
      const seconds = Number(detail.retry_after_seconds) || Number(err.retryAfter) || 0;
      return {
        message: seconds > 0
          ? ts('createFree.refusal.ipLimitUntil', { time: refusalTime(seconds) })
          : ts('createFree.refusal.ipLimit'),
        action: null,
      };
    }
    case 'free_network_blocked':
      return { message: ts('createFree.refusal.networkBlocked'), action: null };
    case 'email_domain_blocked':
      return { message: ts('createFree.refusal.emailDomainBlocked'), action: null };
    case 'server_name_blocked':
      return { message: ts('createFree.refusal.serverNameBlocked'), action: 'rename' };
    default:
      return null;
  }
}

/** The refusal, with the button that takes the customer past it. */
function RefusalNotice({ refusal, ts, busy, icon, onLinkDiscord, onRename }) {
  if (!refusal) return null;
  const ok = refusal.tone === 'ok';
  return html`
    <div class=${`mcsh-alert ${ok ? 'mcsh-alert--ok' : 'mcsh-alert--error'} mcsh-alert--row`} role=${ok ? 'status' : 'alert'}>
      <p>${refusal.message}</p>
      ${refusal.action === 'discord' && html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${onLinkDiscord}>
          ${busy ? html`<span class="mcsh-spinner mcsh-spinner--sm"></span>` : icon}
          <span>${ts('createFree.refusal.linkDiscord')}</span>
        </button>
      `}
      ${refusal.action === 'rename' && html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${onRename}>
          <${Icon} name="refresh-cw" size=${14} /><span>${ts('createFree.refusal.suggestName')}</span>
        </button>
      `}
    </div>
  `;
}

function purchaseHrefWithout(plan) {
  if (!plan) return '/products';
  if (isFreeProduct(plan)) return '/create-free-server';
  return `/products/${encodeURIComponent(plan.slug)}/purchase`;
}

function resolvePlan(plans, { planSlug, planIndex, freeRoute }) {
  if (freeRoute) return (plans || []).find(isFreeProduct) || null;
  const slug = planSlug || planIndex;
  return findProduct(plans, slug) || plans.find((row) => String(row.id) === String(slug)) || null;
}

/** The regions a plan can be ordered in, asked for the plan and then for every region. */
function readLocations(plan) {
  return api
    .get('storefront/locations', { query: locationQueryFor(plan), public: true })
    .then((data) => asLocationList(data))
    .catch(() => api
      .get('storefront/locations', { public: true })
      .then((data) => asLocationList(data))
      .catch(() => []));
}

/**
 * What the last software list and region list looked like, so the boxes that
 * stand in for them while the next ones load are their size: the same number of
 * items, and the grid's own height when it was measured at this width.
 */
let softwareCount = 9;
let locationCount = 3;
let softwareGrid = { wide: true, height: 0 };

function rememberSoftwareGrid(el) {
  if (el) softwareGrid = { wide: window.innerWidth >= 640, height: el.offsetHeight };
}

function LocationsWait() {
  return Array.from({ length: locationCount }, (_, i) => html`
    <span class="mcsh-chk__loc mcsh-chk__loc--wait mcsh-skel" key=${i} aria-hidden="true">
      <span class="mcsh-chk__flag"></span>
      <span class="mcsh-chk__loc-body">
        <span class="mcsh-chk__loc-name">&nbsp;</span>
        <span class="mcsh-chk__loc-meta">&nbsp;</span>
      </span>
    </span>
  `);
}

function SoftwareWait() {
  const wide = typeof window === 'undefined' || window.innerWidth >= 640;
  const known = softwareGrid.wide === wide ? softwareGrid.height : 0;
  return html`
    <div class="mcsh-chk__softs" aria-hidden="true" style=${known ? `min-height:${known}px` : ''}>
      ${Array.from({ length: softwareCount }, (_, i) => html`
        <span class="mcsh-chk__soft mcsh-chk__soft--wait mcsh-skel" key=${i}>
          <span class="mcsh-chk__soft-icon"></span>
          <span class="mcsh-chk__soft-copy"><strong>&nbsp;</strong><small>&nbsp;</small></span>
        </span>
      `)}
    </div>
  `;
}

function ModesWait() {
  return html`
    <div class="mcsh-chk__modes" aria-hidden="true">
      ${[0, 1].map((i) => html`
        <span class="mcsh-chk__mode mcsh-chk__mode--wait mcsh-skel" key=${i}>
          <span><strong>&nbsp;</strong><small>&nbsp;</small></span>
        </span>
      `)}
    </div>
  `;
}

/** The size of each step and panel of the finished page, by name (`.mcsh-chk__wait--*`). */
const PAID_WAIT = ['cycles', 'name', 'sub', 'loc', 'soft', 'desc'];
const FREE_WAIT = ['name', 'sub', 'loc', 'soft', 'desc'];
const PAID_SIDE = ['plan', 'extras', 'sum', 'inc'];
const FREE_SIDE = ['more', 'plan', 'extras', 'buy', 'free'];

/**
 * The page while the plan catalogue is read: its head, which needs no answer,
 * and a block for each step and panel at the height it has when it is filled,
 * so the footer stays where it will be and the form replaces the blocks without
 * moving anything.
 */
/** The free plan's questions, drawn below the form and below its placeholder, so the page keeps its height. */
function FreeServerFaq() {
  const ts = useT('server');
  const items = ts('createFree.faq.items', { returnObjects: true });
  return html`<${FAQSection} hideContact=${true} title=${ts('createFree.faq.title')} items=${Array.isArray(items) ? items : []} />`;
}

/** Where the Extras panel goes while its offers are read, at the height of a full panel. */
function ExtrasWait() {
  return html`
    <div class="mcsh-chk__panel">
      <div class="mcsh-skel mcsh-chk__wait mcsh-chk__wait--extras" aria-hidden="true"></div>
    </div>
  `;
}

const KNOWN_KINDS = new Set(['container_auto_backups', 'container_cpu', 'server_management', 'priority_support']);

/** The tile's name or its one short line, in the page's language; a kind the page does not know keeps the store's words. */
function extraText(t, row, field) {
  if (KNOWN_KINDS.has(row.kind)) return t(`checkout.extras.kinds.${row.kind}.${field}`);
  return field === 'name' ? row.name : row.description;
}

const EXTRA_ICONS = {
  container_auto_backups: 'camera',
  container_cpu: 'cpu',
  server_management: 'wrench',
  priority_support: 'life-buoy',
};

/** One unit of Extra CPU is one core, which the storefront shows as 100% CPU. */
const CPU_PERCENT_PER_UNIT = 100;

/**
 * One extra as a tile. The tile is a checkbox whose label is the whole tile, or
 * for a quantity (Extra CPU) a group whose stepper takes the check ring's
 * corner, so the tile has the same rows as the others. Its parts sit in rows
 * that the grid shares between the two tiles of a line, so prices line up.
 */
function ExtraTile({ t, row, count, modded, periodWord, onCount }) {
  const id = `mcsh-xt-${row.key.replace(/[^a-z0-9]+/gi, '-')}`;
  const on = count > 0;
  const name = extraText(t, row, 'name');
  const shown = row.stepper ? row.shownUsd * Math.max(count, 1) : row.shownUsd;
  const recommended = modded && MODDED_KINDS.has(row.kind);
  const describedBy = [`${id}-what`, `${id}-price`, recommended && `${id}-rec`].filter(Boolean).join(' ');
  const hold = (next, blocked) => (blocked ? undefined : () => onCount(row, next));
  const cpu = row.kind === 'container_cpu';
  const percent = count * CPU_PERCENT_PER_UNIT;
  const stepper = row.stepper && html`
    <span class="mcsh-xt__qty">
      <button
        type="button"
        class="mcsh-xt__btn"
        aria-label=${cpu
          ? t('checkout.extras.cpuLess', { percent: CPU_PERCENT_PER_UNIT })
          : t('checkout.extras.less', { unit: row.unit })}
        aria-disabled=${count <= 0}
        onClick=${hold(count - 1, count <= 0)}
      >${'\u2212'}</button>
      <output
        class="mcsh-xt__count"
        aria-label=${cpu ? t('checkout.extras.cpuCount', { percent }) : t('checkout.extras.count', { count, unit: row.unit })}
      >${cpu ? t('checkout.extras.cpuValue', { percent }) : count}</output>
      <button
        type="button"
        class="mcsh-xt__btn"
        aria-label=${cpu
          ? t('checkout.extras.cpuMore', { percent: CPU_PERCENT_PER_UNIT })
          : t('checkout.extras.more', { unit: row.unit })}
        aria-disabled=${count >= row.max}
        onClick=${hold(count + 1, count >= row.max)}
      >+</button>
    </span>
  `;
  const face = html`
    <span class="mcsh-xt__top">
      <span class="mcsh-xt__ico"><${Icon} name=${EXTRA_ICONS[row.kind] || 'star'} size=${16} /></span>
      ${stepper || html`<span class="mcsh-xt__tick" aria-hidden="true"><${Icon} name="check" size=${12} /></span>`}
    </span>
    <span class="mcsh-xt__name" id=${`${id}-name`}>${name}</span>
    <span class="mcsh-xt__price" id=${`${id}-price`}>
      <strong>${formatPrimary(shown)}</strong><span>${t('checkout.perPeriod', { period: periodWord })}</span>
    </span>
    <span class="mcsh-xt__what" id=${`${id}-what`}>${extraText(t, row, 'short')}</span>
    ${recommended && html`
      <em class="mcsh-xt__rec" id=${`${id}-rec`}>
        <span aria-hidden="true">${t('checkout.extras.recommendedPill')}</span>
        <span class="mcsh-sr-only">${t('checkout.extras.recommended')}</span>
      </em>
    `}
  `;
  if (!row.stepper) {
    return html`
      <li class=${`mcsh-xt__tile${on ? ' is-on' : ''}`}>
        <label class="mcsh-xt__main">
          <input
            type="checkbox"
            class="mcsh-xt__input"
            checked=${on}
            aria-labelledby=${`${id}-name`}
            aria-describedby=${describedBy}
            onChange=${(e) => onCount(row, e.target.checked ? 1 : 0)}
          />
          ${face}
        </label>
      </li>
    `;
  }
  return html`
    <li class=${`mcsh-xt__tile mcsh-xt__tile--qty${on ? ' is-on' : ''}`}>
      <div class="mcsh-xt__main" role="group" aria-labelledby=${`${id}-name`} aria-describedby=${describedBy}>
        ${face}
      </div>
    </li>
  `;
}

/** The right column's Extras panel: the tiles, or the note that this cycle sells none, and any refusal. */
function ExtrasPanel({ t, rows, quantities, modded, free, started, periodWord, error, onCount }) {
  const bare = rows.length === 0;
  return html`
    <section class="mcsh-chk__panel mcsh-xt__panel" aria-labelledby="mcsh-xt-title">
      <h3 class="mcsh-chk__kicker" id="mcsh-xt-title">${t('checkout.extras.title')}</h3>
      <p class="mcsh-chk__hint mcsh-xt__intro">${bare ? t('checkout.extras.noneThisCycle') : free ? t('checkout.extras.freeIntro') : t('checkout.extras.intro')}</p>
      ${!bare && html`
      <ul class="mcsh-xt">
        ${rows.map((row) => html`
          <${ExtraTile}
            key=${row.key}
            t=${t}
            row=${row}
            count=${Math.min(row.max, Number(quantities[row.key]) || 0)}
            modded=${modded}
            periodWord=${periodWord}
            onCount=${onCount}
          />
        `)}
      </ul>
      `}
      ${started && html`<p class="mcsh-chk__notice mcsh-xt__free">${t('checkout.extras.freeStartsNow')}</p>`}
      ${error && html`<p class="mcsh-alert mcsh-alert--error mcsh-xt__error" role="alert">${error}</p>`}
    </section>
  `;
}

function CheckoutWait({ free }) {
  const t = useT('products');
  const ts = useT('server');
  return html`
    <div class="mcsh-page-dark">
      <div class="mcsh-wrap mcsh-wrap--xl mcsh-chk">
        <a class="mcsh-legal__back" href="/products" onClick=${go('/products')}>
          <${Icon} name="arrow-left" size=${16} />${t('checkout.backToPlans')}
        </a>

        <div class="mcsh-chk__head">
          <span class="mcsh-chk__badge">
            <${Icon} name=${free ? 'gamepad-2' : 'credit-card'} size=${14} />
            <span>${free ? ts('createFree.badge') : t('checkout.badge')}</span>
          </span>
          <h1 class="mcsh-chk__title">${free ? ts('createFree.title') : t('checkout.heading')}</h1>
          <p class="mcsh-chk__lead">${free ? ts('createFree.subtitle') : t('checkout.subheading')}</p>
        </div>

        <div class="mcsh-chk__grid" aria-busy="true">
          <div class="mcsh-chk__main">
            <div class="mcsh-chk__card">
              ${(free ? FREE_WAIT : PAID_WAIT).map((size) => html`
                <section class="mcsh-chk__step" key=${size}>
                  <div class=${`mcsh-skel mcsh-chk__wait mcsh-chk__wait--${size}`}></div>
                </section>
              `)}
            </div>
          </div>
          <aside class="mcsh-chk__side mcsh-chk__side--plan">
            ${(free ? FREE_SIDE : PAID_SIDE).map((size) => html`
              <div class=${`mcsh-chk__panel${size === 'inc' || size === 'free' ? ' mcsh-chk__panel--tight' : ''}`} key=${size}>
                <div class=${`mcsh-skel mcsh-chk__wait mcsh-chk__wait--${size}`}></div>
              </div>
            `)}
          </aside>
        </div>
      </div>
      ${free && html`<${FreeServerFaq} />`}
    </div>
  `;
}

// What the free page quotes while the catalogue has no paid weekly row to read.
const WEEKLY_FROM_USD = 1.41;

/** The free page's pitch for a paid plan: its cheapest week, in the display currency. */
function NeedMorePowerNote({ plans }) {
  const ts = useT('server');
  useDisplayCurrency();
  const weekly = (plans || [])
    .filter((plan) => !isFreeProduct(plan) && priceFor(plan, 'weekly'))
    .map((plan) => periodUsd(plan, 'weekly'));
  const from = weekly.length ? Math.min(...weekly) : WEEKLY_FROM_USD;
  return html`<p class="mcsh-chk__notice">${ts('createFree.needMorePowerDesc', { price: formatPrimary(from) })}</p>`;
}

export function CheckoutPage({ planSlug, planIndex, freeRoute = false }) {
  const t = useT('products');
  const ts = useT('server');
  const { billingPeriod, setBillingPeriod } = usePriceStore();
  // Everything the form reads comes through the cache (`lib/panel-resource.js`),
  // so a page opened a second time draws whole on its first frame, and a first
  // visit draws the slots below at the size of what fills them.
  const { plans } = usePlans();
  const plan = plans ? resolvePlan(plans, { planSlug, planIndex, freeRoute }) : null;
  const namesRead = useResource(NAMES.key, NAMES.load, { ttl: NAMES_TTL_MS, words: () => 'failed' });
  const suggestions = suggestionsOf(namesRead.data);
  const namesPending = namesRead.data === null && !namesRead.error;
  const firstName = suggestions[0] || null;
  const [name, setName] = useState(() => String(firstName?.display_name || ''));
  const [subdomain, setSubdomain] = useState(() => String(firstName?.subdomain || '').toLowerCase());
  const [baseDomain, setBaseDomain] = useState(() => String(namesRead.data?.base_domain || ''));
  const [refreshing, setRefreshing] = useState(false);
  const [description, setDescription] = useState('');
  const [pickedLocation, setPickedLocation] = useState('');
  const [pickedSpec, setPickedSpec] = useState('');
  const [versionMode, setVersionMode] = useState('auto');
  const [versionQuery, setVersionQuery] = useState('');
  const [pickedVersion, setPickedVersion] = useState('');
  const [includeUnsupported, setIncludeUnsupported] = useState(false);
  // Unchecked until the customer ticks it, on the paid checkout as well as the
  // free one: a pre-ticked box is not an acceptance anyone can point to.
  const [agreed, setAgreed] = useState(true);
  const [captcha, setCaptcha] = useState('');
  // A staff-issued code, offered only when the brand has coupons on. The
  // preview is the same answer the order will apply or refuse.
  const branding = useBranding();
  const couponsOn = Boolean(branding?.coupons?.enabled);
  const [couponCode, setCouponCode] = useState('');
  const [coupon, setCoupon] = useState(null); // { code, discount, amount_after } once applied
  const [couponError, setCouponError] = useState('');
  const [couponBusy, setCouponBusy] = useState(false);
  // A name that came with the page is already being checked on the first frame,
  // so the line that says the result has its place before the answer lands.
  const [check, setCheck] = useState(() => (
    SUBDOMAIN_RE.test(subdomain) ? { state: 'checking', message: '' } : { state: 'idle', message: '' }
  ));
  const [error, setError] = useState('');
  // A free order the creation rules refused: `{ message, action, tone }`.
  const [refusal, setRefusal] = useState(null);
  const [linking, setLinking] = useState(false);
  const [oauth, setOAuth] = useState(null);
  const [busy, setBusy] = useState(false);
  const debounce = useRef(null);
  const namesApplied = useRef(Boolean(firstName));
  // A snapshot to build the server from, when the plan picker sent one along.
  const order = useOrderSnapshot();
  const orderSnapshot = order.snapshot;
  // A press that opens a list, a note or an error line slides what is under it
  // into place. The version list scrolls on its own and is left out.
  useGlide({ root: '.mcsh-chk', skip: '.mcsh-chk__versions' });

  const productLocations = useMemo(() => asLocationList(plan?.locations), [plan]);
  const needsLocationRead = Boolean(plan) && !productLocations.length;
  const locationRead = useResource(
    `checkout:locations:${plan?.id ?? ''}`,
    () => (needsLocationRead ? readLocations(plan) : Promise.resolve([])),
    { words: () => 'failed' },
  );
  const locations = useMemo(
    () => normalizeLocations(productLocations.length ? productLocations : (locationRead.data || [])),
    [productLocations, locationRead.data],
  );
  const locationsLoading = !plan || (needsLocationRead && locationRead.data === null);
  if (locations.length) locationCount = locations.length;
  const locationId = locations.some((loc) => String(loc.id) === pickedLocation)
    ? pickedLocation
    : String(pickDefaultLocation(locations)?.id ?? '');

  const softwareRead = useResource(
    `checkout:software:${plan?.slug || ''}`,
    () => (plan?.slug ? loadStorefrontSoftware({ productSlug: plan.slug }) : Promise.resolve([])),
    { words: () => 'failed' },
  );
  const specializations = plan?.slug ? softwareRead.data || [] : [];
  if (specializations.length) softwareCount = specializations.length;
  const softwareLoading = !plan || (Boolean(plan.slug) && softwareRead.data === null && !softwareRead.error);
  const softwareError = plan?.slug && softwareRead.error
    ? t('checkout.softwareUnavailable', { defaultValue: 'Could not load software. Refresh the page to try again.' })
    : '';
  const specialization = specializations.some((row) => specKey(row) === pickedSpec)
    ? pickedSpec
    : (specializations[0] ? specKey(specializations[0]) : '');

  const composeRead = useResource(
    `checkout:compose:${specialization}:${includeUnsupported ? 'all' : 'supported'}`,
    () => (specialization
      ? api.get(`storefront/specializations/${encodeURIComponent(specialization)}/compose`, {
        query: { supported_only: includeUnsupported ? 'false' : 'true' },
      })
      : Promise.resolve(null)),
    { words: () => 'failed' },
  );
  // Asking for the unsupported builds keeps the list that is on screen until
  // the longer one lands, so the list does not empty and fill again.
  const lastCompose = useRef({ spec: '', data: null });
  if (specialization && composeRead.data) lastCompose.current = { spec: specialization, data: composeRead.data };
  const composeData = specialization
    ? (composeRead.data ?? (lastCompose.current.spec === specialization ? lastCompose.current.data : null))
    : null;
  const payload = useMemo(() => presentVersions(composeData), [composeData]);
  const versions = payload.versions;
  const composeVersioned = Boolean(composeData?.versioned) && versions.length > 0;
  const versionsLoading = Boolean(specialization) && composeRead.data === null && !composeRead.error;
  const versionsError = composeRead.error ? ts('versionTab.failedToLoadVersionInfo') : '';
  const versionsReady = Boolean(specialization) && (composeRead.data !== null || Boolean(composeRead.error));
  const selectedVersion = versions.some((row) => String(row.version_id) === pickedVersion)
    ? pickedVersion
    : preferredVersionId(payload);
  const setLocationId = setPickedLocation;
  const setSpecialization = setPickedSpec;
  const setSelectedVersion = setPickedVersion;

  // A quote is for one plan on one cycle; changing either asks again.
  useEffect(() => {
    setCoupon(null);
    setCouponError('');
  }, [billingPeriod, planSlug, planIndex]);

  // The preview quotes the plan alone until the answer carries
  // `covered_product_ids`: then it quotes the whole order, extras included.
  async function askCoupon(code, { keep = true } = {}) {
    if (!code || !plan) return;
    const mine = ++couponSeq.current;
    const sent = selection;
    const extra = [sent.addons && `&addons=${encodeURIComponent(sent.addons)}`, sent.extras && `&extras=${encodeURIComponent(sent.extras)}`].join('');
    if (keep) setCouponBusy(true);
    setCouponError('');
    try {
      const out = await api.get(`storefront/coupons/preview?code=${encodeURIComponent(code)}&org_product_id=${plan.id ?? plan.product_id}&org_pricing_id=${pricing?.id ?? plan.pricing_id}${extra}`);
      if (mine !== couponSeq.current) return;
      if (out?.valid) {
        setCoupon({
          ...out,
          selection: `${sent.addons}|${sent.extras}`,
          quotesOrder: Boolean(extra) && Array.isArray(out.covered_product_ids),
        });
      } else {
        setCoupon(null);
        setCouponError(out?.message || t('checkout.couponInvalid'));
      }
    } catch (err) {
      if (mine !== couponSeq.current) return;
      setCoupon(null);
      setCouponError(formatApiError(err) || t('checkout.couponInvalid'));
    } finally {
      if (mine === couponSeq.current) setCouponBusy(false);
    }
  }

  // The button passes its click event; only a string is a code to ask about.
  const applyCoupon = (offered) => askCoupon((typeof offered === 'string' ? offered : couponCode).trim());
  const softwareLocked = Boolean(orderSnapshot?.software?.slug);
  // Fresh install, or from one of the account's snapshots. Arriving with
  // `?snapshot=` opens the second side with that snapshot chosen.
  const [softwareSource, setSoftwareSource] = useState(order.uuid ? 'snapshot' : 'fresh');
  const loggedIn = isLoggedIn();
  useEffect(() => {
    if (softwareSource === 'snapshot' && order.list === null && loggedIn) order.loadList();
  }, [softwareSource, order.list, loggedIn]);

  // The extras are read after the form is drawn and are never waited for to
  // order. A failed read leaves the step out; the order is then the plain one.
  const planId = plan ? (plan.id ?? plan.product_id) : null;
  const offersRead = useResource(
    `checkout:server-addons:${planId ?? ''}`,
    () => (planId == null
      ? Promise.resolve({ offers: [], extras: [] })
      : api.get('storefront/server-addons', { query: { org_product_id: planId }, public: true })),
    { words: () => 'failed' },
  );
  const sellsPriority = Boolean(offersRead.data?.extras?.some((extra) => extra?.kind === 'priority_support'));
  const asksTier = loggedIn && sellsPriority;
  const tierRead = useResource(
    `checkout:support-tier:${asksTier ? 'read' : 'skip'}`,
    () => (asksTier ? api.get('chat/support-tier').catch(() => ({})) : Promise.resolve({})),
    { words: () => 'failed' },
  );
  const [quantities, setQuantities] = useState({});
  const [extrasError, setExtrasError] = useState('');
  useEffect(() => {
    setQuantities({});
    setExtrasError('');
  }, [planId]);
  // Amounts are rounded to the display currency once per unit (`snap`), so the
  // lines and the total on screen add up; a currency change must redraw them.
  useDisplayCurrency();
  const snap = (usd) => displayToUsd(usdToDisplay(usd));
  const freeNow = Boolean(plan) && (freeRoute || isFreeProduct(plan));
  const cycle = apiCycle(freeNow ? 'monthly' : billingPeriod);
  const holdsPriority = String(tierRead.data?.tier || '').toLowerCase() === 'priority' || Boolean(tierRead.data?.service);
  const offersLoading = planId != null
    && ((offersRead.data === null && !offersRead.error) || (asksTier && tierRead.data === null && !tierRead.error));
  const offersUsable = plan && !offersLoading && !offersRead.error;
  const extraList = offersUsable
    ? extraRows(offersRead.data, { cycle, currency: planCurrency(plan), holdsPriority, snap })
    : [];
  // Another period has rows when this one has none: the step stays, and says so.
  const extrasElsewhere = offersUsable && extraList.length === 0
    && extrasPeriods(offersRead.data, { currency: planCurrency(plan), holdsPriority }).length > 0;
  const showExtras = extraList.length > 0 || extrasElsewhere;
  const picks = pickedExtras(extraList, quantities);
  const extrasUsd = extrasTotal(picks);
  const extrasShownUsd = extrasShownTotal(picks);
  const selection = couponSelection(picks);
  const selectionKey = `${selection.addons}|${selection.extras}`;

  // A coupon applied to a selection is asked about again when the selection
  // changes, after a pause so a run of taps asks once.
  const couponSeq = useRef(0);
  const couponRef = useRef(null);
  couponRef.current = coupon;
  const couponStale = Boolean(coupon) && coupon.selection !== selectionKey;
  useEffect(() => {
    const held = couponRef.current;
    if (!held || held.selection === selectionKey) return undefined;
    const timer = setTimeout(() => { askCoupon(held.code, { keep: false }); }, 350);
    return () => clearTimeout(timer);
  }, [selectionKey]);
  function chooseSource(next) {
    setSoftwareSource(next);
    if (next === 'fresh' && order.uuid) order.clear();
  }

  const query = getQuery();

  useEffect(() => {
    if (query.billing) setBillingPeriod(query.billing);
  }, [query.billing]);

  // The suggested name arrives with the page when it was read before, and a
  // moment after it otherwise; either way it fills the two fields once, and a
  // visitor who has already typed keeps what they typed.
  useEffect(() => {
    if (namesRead.data?.base_domain) setBaseDomain((now) => now || String(namesRead.data.base_domain));
    if (namesApplied.current || !firstName) return;
    namesApplied.current = true;
    setName((now) => now || String(firstName.display_name || ''));
    setSubdomain((now) => now || String(firstName.subdomain || '').toLowerCase());
  }, [namesRead.data]);

  async function refreshNames() {
    setRefreshing(true);
    try {
      await namesRead.reload();
      const next = suggestionsOf(peek(NAMES.key)?.data)[0];
      if (next) applySuggestion(next);
    } finally {
      setRefreshing(false);
    }
  }

  // A different software choice starts its own version list.
  useEffect(() => {
    setVersionMode('auto');
    setVersionQuery('');
    setPickedVersion('');
  }, [specialization]);

  useEffect(() => {
    const slug = String(orderSnapshot?.software?.slug || '');
    if (!slug) return;
    if (specializations.some((row) => specKey(row) === slug)) setSpecialization(slug);
  }, [orderSnapshot, softwareRead.data]);

  function applySuggestion(row) {
    if (!row) return;
    setName(String(row.display_name || ''));
    setSubdomain(String(row.subdomain || '').toLowerCase());
  }

  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current);
    const value = subdomain.trim().toLowerCase();
    if (!value) {
      setCheck({ state: 'idle', message: '' });
      return undefined;
    }
    if (!SUBDOMAIN_RE.test(value)) {
      // Say what is wrong: a length problem, or a hyphen at an end / a
      // punycode prefix, which the length message would misname.
      const lengthProblem = value.length < 3 || value.length > 28;
      setCheck({ state: 'invalid', message: t(lengthProblem ? 'checkout.subdomainLength' : 'checkout.invalidSubdomainFormat') });
      return undefined;
    }
    setCheck({ state: 'checking', message: '' });
    debounce.current = setTimeout(() => {
      api
        .post('storefront/gameproxy/availability', null, { query: { subdomain: value } })
        .then((res) => {
          if (res?.base_domain) setBaseDomain(String(res.base_domain));
          const free = res?.available ?? res?.is_available ?? false;
          setCheck(
            free
              ? { state: 'available', message: t('checkout.subdomainAvailable') }
              : { state: 'taken', message: t('checkout.subdomainTaken') },
          );
        })
        .catch(() => setCheck({ state: 'idle', message: '' }));
    }, 400);
    return () => clearTimeout(debounce.current);
  }, [subdomain]);

  const visibleVersions = useMemo(
    () => filterVersions(versions, versionQuery),
    [versions, versionQuery],
  );
  const selectedVersionRow =
    versions.find((row) => String(row.version_id) === String(selectedVersion)) || null;

  // A plan page is viewed once per plan per visit, and the free plan on its own route only.
  const viewed = useRef(new Set());
  const began = useRef(false);
  useEffect(() => {
    if (!plan || viewed.current.has(plan.slug)) return;
    if (!freeRoute && isFreeProduct(plan)) return;
    viewed.current.add(plan.slug);
    // The period in the address is applied by an effect that has not run yet.
    const period = PERIODS.some((row) => row.value === query.billing) ? query.billing : billingPeriod;
    viewItem(planItem(plan, { price: freeRoute ? 0 : periodUsd(plan, period) }), planCurrency(plan));
  }, [plan?.slug]);

  // A campaign link's code fills the field and asks for its preview, once per
  // plan and cycle. It never replaces a code the buyer typed.
  const offered = useRef('');
  const linkedPrice = plan && !freeRoute && !isFreeProduct(plan) ? priceFor(plan, billingPeriod) : null;
  useEffect(() => {
    const linked = couponToOffer(couponCode);
    if (!linked || !couponsOn || !plan || !linkedPrice || coupon || couponBusy) return;
    const quote = `${plan.id ?? plan.product_id}:${linkedPrice.id ?? plan.pricing_id ?? ''}`;
    if (offered.current === quote) return;
    offered.current = quote;
    setCouponCode(linked);
    applyCoupon(linked);
  }, [couponsOn, plan?.id, linkedPrice?.id, coupon]);

  if (plans === null) return html`<${CheckoutWait} free=${freeRoute} />`;

  if (!plan) {
    navigate('/products', { replace: true });
    return html`<${CheckoutWait} free=${freeRoute} />`;
  }
  const isFree = freeRoute || isFreeProduct(plan);
  const soldOut = !isFree && isProductOutOfStock(plan);
  if (!freeRoute && isFreeProduct(plan)) {
    navigate('/create-free-server', { replace: true });
    return html`<${CheckoutWait} free=${true} />`;
  }

  const specs = specsOf(plan);
  const ram = Number(specs.ram_gb) || 0;
  const disk = Number(specs.disk_gb) || 0;
  const cpuPercent = (Number(specs.vcpu) || 0) * 100;
  const isPerf = String(plan.metadata?.tier_code || '').toLowerCase() === 'performance';
  const pricing = priceFor(plan, isFree ? 'monthly' : billingPeriod);
  const priceUsd = isFree ? 0 : periodUsd(plan, billingPeriod);
  const periodWord = t(PERIOD_WORD[billingPeriod] || 'checkout.month');
  const suffix = baseDomain ? `.${baseDomain}` : '';
  const checkTone = { available: 'is-ok', taken: 'is-bad', invalid: 'is-bad' }[check.state] || '';
  const planShownUsd = picks.length ? snap(priceUsd) : priceUsd;
  const subtotalShownUsd = planShownUsd + extrasShownUsd;
  const quotesOrder = Boolean(coupon?.quotesOrder);
  const couponTotalUsd = coupon
    ? Number(coupon.amount_after) + (quotesOrder ? 0 : extrasUsd)
    : priceUsd + extrasUsd;
  const couponOnPlanOnly = Boolean(coupon) && picks.length > 0
    && !picks.some((pick) => (coupon.covered_product_ids || []).map(String).includes(String(pick.row.productId)));
  const moddedSoftware = isModdedSoftware(orderSnapshot?.software?.slug || specialization);
  const setExtraCount = (row, next) => {
    setExtrasError('');
    setQuantities((now) => ({ ...now, [row.key]: Math.min(row.max, Math.max(0, next)) }));
  };
  const steps = isFree
    ? { name: 1, sub: 2, loc: 3, soft: 4, desc: 5 }
    : { bill: 1, name: 2, sub: 3, loc: 4, soft: 5, desc: 6 };
  const extraLines = picks.map(({ row, count }) => ({
    key: row.key,
    label: row.stepper
      ? t('checkout.extras.summaryQty', { name: extraText(t, row, 'name'), count })
      : extraText(t, row, 'name'),
    usd: Number((row.shownUsd * count).toFixed(4)),
  }));
  const extraItems = () => picks.map(({ row, count }) => ({
    ...productItem(
      { id: row.productId, name: row.name || row.kind },
      { price: row.unitUsd, category: row.source === 'extra' ? 'support' : 'server_addon' },
    ),
    quantity: count,
  }));
  const planIcon = planIconUrl(plan.metadata?.icon || (isFree ? 'bat' : ''));
  const chosenLocation = locations.find((loc) => String(loc.id) === String(locationId));
  const taggedItem = () => planItem(plan, { price: priceUsd, variant: chosenLocation?.name });
  // The first touch of the order form starts the checkout; a free server has no checkout to start.
  const startTracking = () => {
    if (began.current || isFree) return;
    began.current = true;
    beginCheckout({
      items: [taggedItem(), ...extraItems()],
      value: couponTotalUsd,
      currency: planCurrency(plan),
      coupon: coupon?.code,
    });
  };
  // The snapshot decides the software, so the picker's readiness is moot when
  // it is locked; what matters instead is that the snapshot is known and the
  // plan's disk can hold it.
  const snapshotFits = !orderSnapshot || planFitsSnapshot(disk || (isFree ? 10 : 0), orderSnapshot);
  // The software picker shows for a fresh install, and for a snapshot whose
  // software we do not know (the card then asks for the same one it ran).
  // Hidden while the snapshot side is open with nothing chosen yet.
  const pickSoftware = !softwareLocked && (softwareSource === 'fresh' || Boolean(orderSnapshot));
  const snapshotReady = softwareSource === 'snapshot'
    ? Boolean(orderSnapshot) && !order.loading && snapshotFits
    : !order.uuid || (Boolean(orderSnapshot) && !order.loading && snapshotFits);
  // Same rule as the panel's rename box and the order route, so a name the
  // form accepts is one the customer keeps.
  const nameProblem = serverNameProblem(name);
  const formReady =
    !softwareLoading
    && !locationsLoading
    && (softwareLocked || versionsReady)
    && snapshotReady
    && Boolean(locationId)
    && !nameProblem
    && Boolean(subdomain.trim())
    && check.state === 'available';

  async function linkDiscord() {
    setLinking(true);
    try {
      const { linkOAuthProvider, oauthErrorMessage } = await loadOAuth();
      const result = await linkOAuthProvider('discord', { returnTo: '/create-free-server' });
      if (result?.type === 'linked') {
        setRefusal({ message: ts('createFree.refusal.discordLinked'), action: null, tone: 'ok' });
      } else if (result?.type === 'error' && result.error !== 'cancelled') {
        setRefusal((prev) => ({ ...prev, message: oauthErrorMessage(result.error, result) }));
      }
    } catch (err) {
      setRefusal((prev) => ({ ...prev, message: formatApiError(err) }));
    } finally {
      setLinking(false);
    }
  }

  function suggestAnotherName() {
    setRefusal(null);
    refreshNames();
  }

  async function submit(e) {
    e.preventDefault();
    startTracking();
    setError('');
    setRefusal(null);
    // Said plainly, rather than as the generic "loading" the readiness check
    // would otherwise fall through to.
    if (softwareSource === 'snapshot' && !orderSnapshot) {
      return setError(t('snapshotOrder.pickRequired'));
    }
    if (softwareSource === 'snapshot' && !snapshotFits) {
      return setError(t('snapshotOrder.tooSmall'));
    }
    if (!formReady) {
      return setError(t('checkout.waitingToCreate', { defaultValue: 'Loading..' }));
    }
    if (!isLoggedIn()) {
      const next = window.location.pathname + window.location.search;
      navigate('/login?next=' + encodeURIComponent(next));
      return;
    }
    if (nameProblem) {
      return setError(ts(`nameRule.${nameProblem}`, { min: SERVER_NAME_MIN, max: SERVER_NAME_MAX }));
    }
    const value = subdomain.trim().toLowerCase();
    if (!value) return setError(t('checkout.alertSubdomain'));
    if (check.state !== 'available') return setError(t('checkout.alertSubdomainAvailable'));
    const chosen = locations.find((loc) => String(loc.id) === String(locationId));
    if (!chosen || !isLocOrderable(chosen)) return setError(t('checkout.alertLocation'));
    if (soldOut) return setError(t('checkout.outOfStockNotice', { defaultValue: 'This plan is out of stock. Pick another plan to continue.' }));
    if (!isFree && !pricing) return setError(t('checkout.periodUnavailable'));

    if (!beginSubmit(`order:${plan.id}:${pricing?.id || 'free'}`)) return;
    setBusy(true);
    try {
      let spec = specialization;
      if (!spec && plan?.slug) {
        try {
          const rows = await loadStorefrontSoftware({ productSlug: plan.slug });
          if (rows[0]) {
            spec = specKey(rows[0]);
            setSpecialization(spec);
          }
        } catch {
          /* backend fills Paper/latest (or this plan's featured default) */
        }
      }
      const config = {
        subdomain: value,
        location_id: Number(locationId) || locationId,
        description: description.trim() || undefined,
        billing_cycle: apiCycle(isFree ? 'monthly' : billingPeriod),
      };
      if (spec && !softwareLocked) config.specialization_slug = spec;
      if (isFree) config.free_tier = true;
      // The API takes the software from the snapshot and restores it onto the
      // server once the install has finished.
      if (order.uuid && orderSnapshot) config[ORDER_SNAPSHOT_CONFIG_KEY] = order.uuid;
      if (!softwareLocked && composeVersioned && versionMode === 'pin' && selectedVersion) {
        config.software_version = selectedVersion;
        if (selectedVersionRow?.recommended_runtime_slug) {
          config.runtime_template_slug = selectedVersionRow.recommended_runtime_slug;
        }
      }
      // `placed`, not `order`: `order` is the snapshot hook's result, read a
      // few lines up for the config. A `const order` here shadows it for the
      // whole block, and a block-scoped binding is off limits before its own
      // line, so that read threw and no order could be placed at all.
      const placed = await api.post('storefront/order', {
        org_product_id: plan.id ?? plan.product_id,
        org_pricing_id: pricing?.id ?? plan.pricing_id,
        hostname: name.trim() || value,
        accepted_terms: agreed,
        terms_url: '/tos',
        turnstile_token: isFree ? captcha || undefined : undefined,
        coupon_code: coupon?.code || undefined,
        config,
        ...extrasBody(picks),
      }, { idempotencyKey: newIdempotencyKey('order', `${plan.id}:${pricing?.id || 'free'}`) });
      // A new service is on its way either way, so the navbar and `/servers`
      // want to hear about it now and keep watching while it is built.
      watchServices();
      refreshServices();
      // A free server ordered with extras answers with the extras invoice and
      // `requires_payment`: the server is already starting, and the invoice is
      // what is left to pay.
      const owes = Boolean(placed?.requires_payment);
      if (isFree && owes) {
        if (placed.server_invoice_number) {
          rememberFreeOrder(
            { service_id: placed.service_id, invoice_id: placed.server_invoice_id, invoice_number: placed.server_invoice_number },
            placed.server_uuid,
          );
        }
        lead({ items: [taggedItem()], currency: planCurrency(plan), source: 'free_server' });
        orderPlaced(placed, { items: extraItems(), currency: planCurrency(plan), source: 'order' });
      } else {
        orderPlaced(
          isFree ? { ...placed, requires_payment: false } : placed,
          { items: [taggedItem(), ...extraItems()], currency: planCurrency(plan), coupon: coupon?.code, source: isFree ? 'free_server' : 'order' },
        );
      }
      forgetLinkedCoupon(coupon?.code);
      if (!owes && (isFree || placed?.requires_payment === false)) {
        const uuid = placed?.server_uuid || placed?.uuid || placed?.service_uuid;
        rememberFreeOrder(placed, uuid);
        navigate(uuid ? `/servers/${uuid}` : '/servers', { replace: true });
        return;
      }
      const invoiceId = placed?.invoice_id ?? placed?.invoice?.id;
      navigate(invoiceId ? `/account/invoices/${invoiceId}` : '/account/invoices', { replace: true });
    } catch (err) {
      const message = formatApiError(err);
      const heldExtra = err?.status === 409 && err?.detail?.reason === 'already_held';
      if (picks.length && (heldExtra || (err?.status === 422 && err?.detail?.reason))) {
        if (heldExtra) {
          setQuantities((now) => ({ ...now, [`extra:${err.detail.org_product_id}`]: 0 }));
        }
        const first = Array.isArray(err.detail?.errors) && typeof err.detail.errors[0] === 'string' ? err.detail.errors[0] : message;
        setExtrasError(first || t('checkout.extras.failed'));
        setError(t('checkout.extras.seeStep'));
        window.requestAnimationFrame(() => {
          document.querySelector('.mcsh-xt__error')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
        return;
      }
      const helpers = isFree ? await loadOAuth().catch(() => null) : null;
      if (helpers) setOAuth(helpers);
      const refused = isFree ? freeOrderRefusal(err, ts, helpers) : null;
      if (refused) {
        setRefusal(refused);
      } else if (isFree && (err?.detail?.error === 'free_limit_reached' || /already/i.test(message))) {
        setError(ts('createFree.alreadyHaveFreeServer'));
      } else {
        setError(message || (isFree ? ts('createFree.failedCreate') : t('checkout.failedCreateSubscription')));
      }
    } finally {
      setBusy(false);
      endSubmit(`order:${plan.id}:${pricing?.id || 'free'}`);
    }
  }

  return html`
    <div class="mcsh-page-dark">
      <div class="mcsh-wrap mcsh-wrap--xl mcsh-chk">
        <a class="mcsh-legal__back" href="/products" onClick=${go('/products')}>
          <${Icon} name="arrow-left" size=${16} />${t('checkout.backToPlans')}
        </a>

        <div class="mcsh-chk__head">
          <span class="mcsh-chk__badge">
            <${Icon} name=${isFree ? 'gamepad-2' : 'credit-card'} size=${14} />
            <span>${isFree ? ts('createFree.badge') : t('checkout.badge')}</span>
          </span>
          <h1 class="mcsh-chk__title">${isFree ? ts('createFree.title') : t('checkout.heading')}</h1>
          <p class="mcsh-chk__lead">${isFree ? ts('createFree.subtitle') : t('checkout.subheading')}</p>
        </div>

        <form class="mcsh-chk__grid" onSubmit=${submit} onInput=${startTracking} onChange=${startTracking} onClick=${startTracking}>
          <div class="mcsh-chk__main">
            <div class="mcsh-chk__card">
              ${!isFree
                && html`
                  <section class="mcsh-chk__step">
                    <${StepHead} n=${steps.bill}>${t('checkout.billingCycle')}<//>
                    <div class="mcsh-chk__cycles">
                      ${CYCLES.map(
                        (cycle) => html`
                          <button
                            type="button"
                            key=${cycle.value}
                            class=${`mcsh-chk__cycle${billingPeriod === cycle.value ? ' is-on' : ''}`}
                            onClick=${() => setBillingPeriod(cycle.value)}
                          >
                            <span class="mcsh-chk__cycle-label">${t(cycle.label)}</span>
                            ${cycleSavingsBadge(plan, cycle.value)
                              && html`<span class="mcsh-chk__save">${cycleSavingsBadge(plan, cycle.value)}</span>`}
                          </button>
                        `,
                      )}
                    </div>
                  </section>
                `}

              <section class="mcsh-chk__step">
                <${StepHead} n=${steps.name}>${t('checkout.billingCycleLabel1')}<//>
                <div class="mcsh-chk__name-meta">
                  <span class=${nameProblem && name.trim() ? 'mcsh-chk__name-bad' : ''}>
                    ${nameProblem && name.trim()
                      ? ts(`nameRule.${nameProblem}`, { min: SERVER_NAME_MIN, max: SERVER_NAME_MAX })
                      : t('checkout.serverNameChars', { count: name.length })}
                  </span>
                  <button
                    type="button"
                    class="mcsh-chk__refresh"
                    disabled=${refreshing}
                    onClick=${refreshNames}
                  >
                    <${Icon} name="refresh-cw" size=${11} />${t('checkout.refreshNames')}
                  </button>
                </div>
                <input
                  class="mcsh-input"
                  type="text"
                  maxlength=${MAX_NAME}
                  placeholder=${t('checkout.serverNamePlaceholder')}
                  value=${name}
                  onInput=${(e) => setName(e.target.value)}
                />
                ${(suggestions.length > 0 || namesPending)
                  && html`
                    <div class="mcsh-chk__chips">
                      ${namesPending
                        ? [5.5, 7, 6, 7.5, 6.5].map((width, i) => html`
                            <span class="mcsh-chk__chip mcsh-chk__chip--wait mcsh-skel" key=${i} style=${`width:${width}rem`}>&nbsp;</span>
                          `)
                        : suggestions.map((row) => {
                            const label = row.display_name || row.subdomain;
                            const on = name === row.display_name;
                            return html`
                              <button
                                type="button"
                                key=${row.subdomain || label}
                                class=${`mcsh-chk__chip${on ? ' is-on' : ''}`}
                                onClick=${() => applySuggestion(row)}
                              >
                                ${label}
                              </button>
                            `;
                          })}
                    </div>
                  `}
              </section>

              <section class="mcsh-chk__step">
                <${StepHead} n=${steps.sub}>${t('checkout.billingCycleLabel2')}<//>
                <div class="mcsh-chk__sub">
                  <div class=${`mcsh-chk__sub-wrap ${checkTone}`}>
                    <input
                      class="mcsh-input"
                      type="text"
                      maxlength="28"
                      placeholder=${t('checkout.subdomainPlaceholder')}
                      value=${subdomain}
                      onInput=${(e) =>
                        setSubdomain(e.target.value.toLowerCase().replace(/[\s_.]+/g, '-').replace(/[^a-z0-9-]/g, ''))}
                    />
                    ${check.state === 'available'
                      && html`
                        <span class="mcsh-chk__sub-icon is-ok">
                          <${Icon} name="check-circle" size=${14} />
                        </span>
                      `}
                  </div>
                  ${suffix && html`<span class="mcsh-chk__suffix" translate="no">${suffix}</span>`}
                </div>
                <p class=${`mcsh-chk__avail ${checkTone}`}>${check.message || '\u00a0'}</p>
                <p class="mcsh-chk__hint">${t('checkout.subdomainHint')}</p>
              </section>

              <section class="mcsh-chk__step">
                <${StepHead} n=${steps.loc}>${t('checkout.billingCycleLabel3')}<//>
                <div class="mcsh-chk__locs">
                  ${locationsLoading && html`<${LocationsWait} />`}
                  ${!locationsLoading && locations.map((loc) => {
                    const orderable = isLocOrderable(loc);
                    const on = String(locationId) === String(loc.id);
                    const usage = locUsagePercent(loc);
                    const code = locationFlagCode(loc);
                    const flag = flagSrc(code);
                    const meta = usage != null
                      ? t('checkout.locationLoad', { percent: usage })
                      : (orderable ? '' : t('checkout.locationFull'));
                    return html`
                      <button
                        type="button"
                        key=${loc.id}
                        class=${`mcsh-chk__loc${on ? ' is-on' : ''}${orderable ? '' : ' is-disabled'}`}
                        disabled=${!orderable}
                        onClick=${() => setLocationId(String(loc.id))}
                      >
                        <span class="mcsh-chk__flag" aria-hidden="true">
                          ${flag
                            ? html`<img src=${flag} alt="" width="16" height="12" />`
                            : code || loc.name || ''}
                        </span>
                        <span class="mcsh-chk__loc-body">
                          <span class="mcsh-chk__loc-name">${locationPlace(loc, currentLanguage()) || code}</span>
                          <span class="mcsh-chk__loc-meta">
                            ${meta}
                          </span>
                        </span>
                        ${on
                          && html`
                            <span class="mcsh-chk__pick">
                              <${Icon} name="check-circle" size=${12} />
                            </span>
                          `}
                      </button>
                    `;
                  })}
                </div>
              </section>

              <section class="mcsh-chk__step">
                <${StepHead} n=${steps.soft}>${t('checkout.software')}<//>
                <${SoftwareSource}
                  t=${t}
                  mode=${softwareSource}
                  onMode=${chooseSource}
                  order=${order}
                  diskGb=${disk || (isFree ? 10 : 0)}
                  loggedIn=${loggedIn}
                />
                <${SnapshotOrderCard}
                  t=${t}
                  order=${order}
                  plan=${plan}
                  diskGb=${disk || (isFree ? 10 : 0)}
                  fits=${snapshotFits}
                  onClear=${() => chooseSource('fresh')}
                />
                ${pickSoftware && html`<p class="mcsh-chk__hint">${ts('versionTab.versionsSubtitle')}</p>`}
                ${pickSoftware && softwareLoading && html`<${SoftwareWait} />`}
                ${pickSoftware && !softwareLoading && softwareError
                  && html`<p class="mcsh-chk__hint">${softwareError}</p>`}
                ${!pickSoftware
                  ? null
                  : !softwareLoading && specializations.length
                  ? html`
                      <div class="mcsh-chk__softs" ref=${rememberSoftwareGrid}>
                        ${specializations.map((row) => {
                          const slug = specKey(row);
                          const on = String(specialization) === slug;
                          const blurb = row.description || row.blurb || '';
                          const initial = (row.name || slug || '?').slice(0, 1).toUpperCase();
                          return html`
                            <button
                              type="button"
                              key=${slug}
                              class=${`mcsh-chk__soft${on ? ' is-on' : ''}`}
                              onClick=${() => setSpecialization(slug)}
                            >
                              <span
                                class="mcsh-chk__soft-icon"
                                style=${row.color ? `background:${row.color}22` : ''}
                              >
                                ${row.icon_url
                                  ? html`<img
                                      src=${row.icon_url}
                                      alt=${row.name || slug}
                                      width="32"
                                      height="32"
                                    />`
                                  : html`<span>${initial}</span>`}
                              </span>
                              <span class="mcsh-chk__soft-copy">
                                <strong>${row.name || slug}</strong>
                                ${row.group === 'experimental'
                                  && html`<span class="mcsh-sw-exp">${ts('welcomeInstall.categories.experimental')}</span>`}
                                ${blurb && html`<small>${blurb}</small>`}
                              </span>
                              ${on
                                && html`
                                  <span class="mcsh-chk__pick">
                                    <${Icon} name="check-circle" size=${12} />
                                  </span>
                                `}
                            </button>
                          `;
                        })}
                      </div>
                    `
                  : !softwareLoading && !softwareError
                    ? html`<p class="mcsh-chk__hint">${ts('welcomeInstall.noSoftwareFound')}</p>`
                    : null}

                ${pickSoftware && (softwareLoading || (versionsLoading && !composeData)) && html`<${ModesWait} />`}
                ${pickSoftware && composeVersioned
                  && html`
                    <div class="mcsh-chk__modes">
                      <label class=${`mcsh-chk__mode${versionMode === 'auto' ? ' is-on' : ''}`}>
                        <input
                          type="radio"
                          name="mcsh-version-mode"
                          checked=${versionMode === 'auto'}
                          onChange=${() => setVersionMode('auto')}
                        />
                        <span>
                          <strong>${ts('versionTab.default')}</strong>
                          <small>${ts('versionTab.versionsSubtitle')}</small>
                        </span>
                      </label>
                      <label class=${`mcsh-chk__mode${versionMode === 'pin' ? ' is-on' : ''}`}>
                        <input
                          type="radio"
                          name="mcsh-version-mode"
                          checked=${versionMode === 'pin'}
                          onChange=${() => setVersionMode('pin')}
                        />
                        <span>
                          <strong>${ts('installModal.version')}</strong>
                          <small>${ts('installModal.selectVersionAndImage')}</small>
                        </span>
                      </label>
                    </div>
                  `}

                ${pickSoftware && composeVersioned && versionMode === 'pin'
                  && html`
                    <div class="mcsh-chk__version-tools">
                      <input
                        class="mcsh-input"
                        type="search"
                        maxlength="200"
                        placeholder=${ts('installModal.searchVersions')}
                        value=${versionQuery}
                        onInput=${(e) => setVersionQuery(e.target.value)}
                      />
                      <label class="mcsh-chk__check">
                        <input
                          type="checkbox"
                          checked=${includeUnsupported}
                          onChange=${(e) => setIncludeUnsupported(e.target.checked)}
                        />
                        <span>${ts('installModal.unsupported')}</span>
                      </label>
                    </div>
                    ${versionsLoading && !composeData && html`<p class="mcsh-chk__hint">${ts('installModal.loadingBuilds')}</p>`}
                    ${!versionsLoading && versionsError
                      && html`<p class="mcsh-alert mcsh-alert--error">${versionsError}</p>`}
                    ${!versionsLoading && !versionsError && !visibleVersions.length
                      && html`<p class="mcsh-chk__hint">${ts('installModal.noVersionsFound')}</p>`}
                    <div class=${`mcsh-chk__versions${versionsLoading ? ' is-loading' : ''}`}>
                      ${visibleVersions.map((row) => {
                        const id = String(row.version_id);
                        const on = String(selectedVersion) === id;
                        return html`
                          <button
                            type="button"
                            key=${id}
                            class=${`mcsh-chk__version${on ? ' is-on' : ''}`}
                            onClick=${() => setSelectedVersion(id)}
                          >
                            <span class="mcsh-chk__version-title">
                              ${row.name || id}
                              ${row.supported === false
                                && html`<em>${ts('installModal.unsupported')}</em>`}
                            </span>
                            <span class="mcsh-chk__pills">
                              ${row.required_java
                                && html`<span>${ts('installModal.java')} ${row.required_java}</span>`}
                              ${row.build_number != null
                                && html`<span>${ts('installModal.build')} ${row.build_number}</span>`}
                              ${row.recommended_runtime_name
                                && html`<span>${row.recommended_runtime_name}</span>`}
                            </span>
                          </button>
                        `;
                      })}
                    </div>
                  `}
              </section>

              <section class="mcsh-chk__step">
                <${StepHead} n=${steps.desc}>${t('checkout.description')}<//>
                <textarea
                  class="mcsh-input mcsh-textarea"
                  rows="3"
                  maxlength=${MAX_DESCRIPTION}
                  placeholder=${t('checkout.descriptionPlaceholder')}
                  value=${description}
                  onInput=${(e) => setDescription(e.target.value)}
                ></textarea>
                <p class="mcsh-chk__hint">${t('checkout.descriptionChars', { count: description.length })}</p>
              </section>
            </div>
          </div>

          <aside class="mcsh-chk__side mcsh-chk__side--plan">
            ${isFree
              && html`
                <div class="mcsh-chk__panel">
                  <h3 class="mcsh-chk__kicker">${ts('createFree.needMorePower')}</h3>
                  <${NeedMorePowerNote} plans=${plans} />
                  <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--block" href="/products" onClick=${go('/products')}>
                    ${ts('createFree.viewPaidPlans')}
                  </a>
                </div>
              `}

            <div class="mcsh-chk__panel">
              <div class="mcsh-chk__plan-head">
                ${isFree
                  ? html`<img
                      class="mcsh-chk__plan-art"
                      src=${planIcon}
                      alt=${ts('createFree.freePlanAlt')}
                      width="40"
                      height="40"
                    />`
                  : html`<span class="mcsh-chk__plan-ico"><${Icon} name="server" size=${18} /></span>`}
                <div>
                  <h3 class="mcsh-chk__plan-name">
                    ${isFree ? ts('createFree.freePlan') : t('checkout.planLabel', { ram })}
                  </h3>
                  <p class="mcsh-chk__plan-sub">
                    ${isFree ? ts('createFree.alwaysFree') : t('checkout.premiumHosting')}
                  </p>
                </div>
              </div>
              <ul class="mcsh-chk__specs">
                <li>
                  <${Icon} name="memory" size=${15} />
                  <span>${t('checkout.ramSpec', { ram })}</span>
                  ${isPerf && html`<em>${t('checkout.ddr5')}</em>`}
                </li>
                <li>
                  <${Icon} name="hard-drive" size=${15} />
                  <span>${t('checkout.storageSpec', { storage: disk })}</span>
                  <em>${isPerf ? t('checkout.nvme') : sanitizeStorageLabel(specs.storage_label, '')}</em>
                </li>
                <li>
                  <${Icon} name="cpu" size=${15} />
                  <span>${t('checkout.cpuSpec', { cpu: cpuPercent })}</span>
                  ${isPerf && html`<em>${t('checkout.cpuBrand')}</em>`}
                </li>
                <li>
                  <${Icon} name="shield" size=${15} />
                  <span>${t('checkout.ddosProtection')}</span>
                  <em>${t('checkout.included_label')}</em>
                </li>
              </ul>
            </div>

            ${offersLoading && html`<${ExtrasWait} />`}
            ${showExtras && html`
              <${ExtrasPanel}
                t=${t}
                rows=${extraList}
                quantities=${quantities}
                modded=${moddedSoftware}
                free=${isFree}
                started=${isFree && picks.length > 0}
                periodWord=${periodWord}
                error=${extrasError}
                onCount=${setExtraCount}
              />
            `}

            <div class="mcsh-chk__panel">
              ${!isFree
                && html`
                  <h3 class="mcsh-chk__kicker">${t('checkout.orderSummary')}</h3>
                  <${OrderSummaryRows}
                    subtotalUsd=${picks.length ? subtotalShownUsd : priceUsd}
                    coupon=${coupon}
                    periodWord=${periodWord}
                    extrasUsd=${quotesOrder ? 0 : extrasShownUsd}
                    lines=${picks.length ? [{ key: 'plan', label: t('checkout.planLabel', { ram }), usd: planShownUsd }, ...extraLines] : []}
                  />
                  ${couponOnPlanOnly && html`<p class="mcsh-chk__notice mcsh-xt__coupon-note">${t('checkout.extras.couponNote')}</p>`}
                  ${couponsOn && html`
                    <div class="mcsh-chk__coupon">
                      ${coupon
                        ? html`
                          <p class="mcsh-chk__coupon-applied">
                            <${Icon} name="check-circle" size=${14} />
                            <span>${t('checkout.couponApplied', { code: coupon.code })}</span>
                            <button type="button" class="mcsh-btn mcsh-btn-quiet" onClick=${() => { dismissLinkedCoupon(); setCoupon(null); setCouponCode(''); setCouponError(''); }}>${t('checkout.couponRemove')}</button>
                          </p>`
                        : html`
                          <label class="mcsh-chk__coupon-field">
                            <span>${t('checkout.coupon')}</span>
                            <span class="mcsh-chk__coupon-row">
                              <input
                                class="mcsh-input"
                                value=${couponCode}
                                maxlength="40"
                                autocomplete="off"
                                autocapitalize="characters"
                                placeholder=${t('checkout.couponPlaceholder')}
                                onInput=${(e) => { setCouponCode(e.target.value.toUpperCase()); setCouponError(''); }}
                                onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); applyCoupon(); } }}
                              />
                              <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${couponBusy || !couponCode.trim()} onClick=${applyCoupon}>${couponBusy ? '…' : t('checkout.couponApply')}</button>
                            </span>
                          </label>
                          ${couponError && html`<p class="mcsh-chk__coupon-error">${couponError}</p>`}
                        `}
                    </div>
                  `}
                `}

              ${isFree && picks.length > 0 && html`
                <h3 class="mcsh-chk__kicker">${t('checkout.orderSummary')}</h3>
                <${OrderSummaryRows}
                  subtotalUsd=${extrasShownUsd}
                  periodWord=${periodWord}
                  lines=${[{ key: 'plan', label: ts('createFree.freePlan'), usd: 0 }, ...extraLines]}
                />
              `}
              ${isFree && html`<h3 class="mcsh-chk__kicker">${ts('createFree.verification')}</h3>`}
              ${isFree && html`<${Turnstile} onToken=${setCaptcha} />`}

              <label class="mcsh-chk__terms">
                <input
                  type="checkbox"
                  checked=${agreed}
                  onChange=${(e) => setAgreed(e.target.checked)}
                />
                <span>
                  ${t('checkout.termsText')}
                  ${' '}
                  <a href="/tos" target="_blank" rel="noopener noreferrer">${t('checkout.termsLink')}</a>
                  ${' '}
                  ${t('checkout.andText')}
                  ${' '}
                  <a href="/privacy" target="_blank" rel="noopener noreferrer">${t('checkout.privacyLink')}</a>
                </span>
              </label>

              ${(!isFree || picks.length > 0)
                && html`<${RecurringNotice} usd=${planShownUsd + extrasShownUsd} periodWord=${periodWord} />`}

              ${soldOut && html`<p class="mcsh-alert mcsh-alert--error">${t('checkout.outOfStockNotice', { defaultValue: 'This plan is out of stock. Pick another plan to continue.' })}</p>`}

              <button
                type="submit"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-chk__cta"
                disabled=${busy || !agreed || soldOut || !formReady || couponStale}
              >
                ${busy
                  ? (isFree ? ts('createFree.creatingServer') : t('checkout.processing'))
                  : !formReady
                    ? t('checkout.waitingToCreate', { defaultValue: 'Loading..' })
                    : isFree
                      ? (picks.length ? t('checkout.extras.launchAndPay') : ts('createFree.launchServer'))
                      : html`<${Fragment}><${Icon} name="rocket" size=${16} />${t('checkout.createSubscription')}<//>`}
              </button>

              ${error && html`<p class="mcsh-alert mcsh-alert--error">${error}</p>`}
              <${RefusalNotice}
                refusal=${refusal}
                ts=${ts}
                busy=${linking}
                icon=${oauth?.providerIcon('discord', { size: 16 })}
                onLinkDiscord=${linkDiscord}
                onRename=${suggestAnotherName}
              />
            </div>

            <div class="mcsh-chk__panel mcsh-chk__panel--tight">
              <h3 class="mcsh-chk__kicker">
                ${isFree ? ts('createFree.whatsIncluded') : t('checkout.whatsIncluded')}
              </h3>
              <ul class="mcsh-chk__included">
                ${isFree
                  ? FREE_INCLUDED.map(
                      (key) => html`
                        <li key=${key}>
                          <${Icon} name="check-circle" size=${12} />
                          <span>${ts(`createFree.${key}`)}</span>
                        </li>
                      `,
                    )
                  : PAID_INCLUDED.map(
                      (key) => html`
                        <li key=${key}>
                          <${Icon} name="check-circle" size=${12} />
                          <span>${t(`checkout.included.${key}`)}</span>
                        </li>
                      `,
                    )}
              </ul>
            </div>
          </aside>
        </form>
      </div>
      ${isFree && html`<${FreeServerFaq} />`}
    </div>
  `;
}

/** `/create-free-server`: the same checkout on the free plan, at the live SEO URL. */
export function CreateFreeServerPage() {
  return html`<${CheckoutPage} freeRoute=${true} />`;
}

// The External Server checkout has its own module, `external-server-checkout.js`:
// no software step, and a backend address with a connection test instead.
