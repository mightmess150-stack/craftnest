/**
 * The plan catalog, as the storefront wants to show it.
 *
 * The API returns one row per plan *and* hardware tier: Cow on Budget and
 * Creeper on Performance are two products that share a plan_key. The
 * storefront shows one ladder with a tier switch above it, so the rows are
 * folded back into steps here rather than in each page that renders plans.
 */
import { useEffect, useState } from '../vendor/hooks.mjs';
import { api } from '../api.js';
import { formatDual, formatPrimary } from './display-currency.js';
import { money } from './format.js';
import { isolateLtr, useT } from './i18n.js';
import { periodDollars } from './pricing.js';

const tc = useT('common');
const tp = useT('products');

/** `label` is looked up each time it is read, in the page's language. */
export const TIERS = ['budget', 'performance'].map((code) => ({
  code,
  get label() {
    return tp(`planCard.tier.${code}`);
  },
}));

/** Budget is the default face of the ladder. It is cheaper, and the free plan lives there. */
export const DEFAULT_TIER = 'budget';

const TIER_STORAGE = 'mcsh_hardware_tier';

let _tier = DEFAULT_TIER;
try {
  const saved = localStorage.getItem(TIER_STORAGE);
  if (TIERS.some((row) => row.code === saved)) _tier = saved;
} catch {
  /* In private mode the default tier stands. */
}

const _tierListeners = new Set();

export function hardwareTier() {
  return _tier;
}

export function setHardwareTier(value) {
  if (!TIERS.some((row) => row.code === value) || value === _tier) return;
  _tier = value;
  try {
    localStorage.setItem(TIER_STORAGE, value);
  } catch {
    /* ignore */
  }
  for (const fn of _tierListeners) fn(value);
}

/** Subscribe a component to the Budget / Performance switch. */
export function useTierStore() {
  const [value, setValue] = useState(_tier);
  useEffect(() => {
    _tierListeners.add(setValue);
    return () => _tierListeners.delete(setValue);
  }, []);
  return { hardwareTier: value, setHardwareTier };
}

let _cache = null;
let _inflight = null;

export async function loadPlans({ force = false } = {}) {
  if (_cache && !force) return _cache;
  if (!_inflight) {
    _inflight = api
      .get('storefront/products?game=minecraft&per_page=200', { public: true })
      .then((data) => {
        const list = Array.isArray(data) ? data : data?.products || data?.items || [];
        _cache = list;
        return _cache;
      })
      .finally(() => {
        _inflight = null;
      });
  }
  return _inflight;
}

let _externalCache;
let _externalInflight = null;

/** Whether a catalog row is the External Server product, by kind rather than slug. */
export function isExternalServerProduct(product) {
  const meta = product?.metadata || {};
  return (
    String(meta.product_kind || '').toLowerCase() === 'external_server'
    || String(product?.module_name || '').toLowerCase() === 'external_server'
  );
}

/**
 * The External Server product this storefront sells, or null when it does
 * not sell one. Found by kind, never by slug: the slug is the brand's, the
 * kind is the product's, and the page has to work for any brand's catalog.
 */
export async function loadExternalServerProduct({ force = false } = {}) {
  if (_externalCache !== undefined && !force) return _externalCache;
  if (!_externalInflight) {
    _externalInflight = api
      .get('storefront/products?category=external&per_page=50', { public: true })
      .then((data) => {
        const list = Array.isArray(data) ? data : data?.products || data?.items || [];
        _externalCache = list.find(isExternalServerProduct) || null;
        return _externalCache;
      })
      .catch(() => {
        _externalCache = null;
        return null;
      })
      .finally(() => {
        _externalInflight = null;
      });
  }
  return _externalInflight;
}

function tierOf(product) {
  const meta = product?.metadata || {};
  if (meta.tier_code) return String(meta.tier_code).toLowerCase();
  const code = product?.hardware_tier?.code || product?.hardware_tier?.slug || '';
  return String(code).toLowerCase() === 'performance' ? 'performance' : 'budget';
}

function ramOf(product) {
  const meta = product?.metadata || {};
  if (meta.ram_gb) return Number(meta.ram_gb);
  const cfg = product?.config_schema || {};
  if (cfg.ram_mb) return Number(cfg.ram_mb) / 1024;
  return 0;
}

/** Map the storefront period toggle onto the billing_cycle the API stores. */
export function apiCycle(period) {
  const key = String(period || 'monthly').toLowerCase();
  if (key === 'yearly') return 'annually';
  return key;
}

/** The pricing row for `cycle`, or null. It never falls back to another period's row. */
export function priceFor(product, cycle = 'monthly') {
  const rows = product?.pricing || [];
  const wanted = apiCycle(cycle);
  return rows.find((p) => String(p.billing_cycle).toLowerCase() === wanted) || null;
}

/**
 * US dollars for a period, to the cent. Prefer the catalog row checkout will
 * charge; only scale from monthly when that row is missing (free / sparse
 * fixtures). This is the figure for a sum or an analytics value.
 */
export function periodUsd(product, period) {
  const row = priceFor(product, period);
  if (row && row.price != null && Number.isFinite(Number(row.price))) {
    return Number(Number(row.price).toFixed(2));
  }
  return periodDollars(monthlyCents(product), period);
}

/**
 * The period's price as text in the display currency. A component that prints
 * it calls `useDisplayCurrency()`, so it draws again when the choice or the
 * rates change.
 */
export function periodPrice(product, period) {
  return formatPrimary(periodUsd(product, period));
}

/** What a free plan costs, in whole units of the display currency: `$0`. */
export function freePrice() {
  return money(0, formatDual(0).code, { compact: true });
}

export function pricingIdForCycle(product, cycle = 'monthly') {
  const row = priceFor(product, cycle);
  return row?.id != null ? Number(row.id) : null;
}

const CYCLE_MONTHS = {
  quarterly: 3,
  yearly: 12,
  annually: 12,
};

/** `Save 35%` vs paying monthly for the same span. Weekly is a premium and has no badge. */
export function cycleSavingsBadge(product, period) {
  const months = CYCLE_MONTHS[apiCycle(period)] || CYCLE_MONTHS[period];
  if (!months || months <= 1) return null;
  const monthly = priceFor(product, 'monthly');
  const priced = priceFor(product, period);
  if (!monthly || !priced) return null;
  const atMonthly = Number(monthly.price) * months;
  const cyclePrice = Number(priced.price);
  if (!(atMonthly > cyclePrice)) return null;
  const pct = Math.round(((atMonthly - cyclePrice) / atMonthly) * 100);
  return pct > 0 ? tc('billing.savePercent', { percent: pct }) : null;
}

/** Badge for the global period toggle, from the first paid product that has both rows. */
export function periodSavingsBadge(products, period) {
  for (const product of products || []) {
    if (isFreeProduct(product)) continue;
    const badge = cycleSavingsBadge(product, period);
    if (badge) return badge;
  }
  return null;
}

/** Monthly figure in cents. The period toggle scales from this, as live does. */
export function monthlyCents(product) {
  const row = priceFor(product, 'monthly');
  if (!row) return 0;
  return Math.round(Number(row.price) * 100);
}

export function isFreeProduct(product) {
  if (product?.metadata?.free_tier === true) return true;
  const rows = product?.pricing || [];
  if (!rows.length) return false;
  return monthlyCents(product) === 0;
}

/** Out of stock at product level. Disable the plan CTA so checkout is not a surprise. */
export function isProductOutOfStock(product) {
  if (!product) return true;
  return product.is_orderable_now === false || product.stock_status === 'out_of_stock';
}

/**
 * Fold the flat product list into the ladder the storefront renders.
 *
 * Each step carries both tiers when they exist, so switching tier swaps the
 * price and the hardware line without the cards reordering underneath the
 * pointer. The free plan has no Performance twin and is omitted on that tier.
 */
export function buildLadder(products) {
  const steps = new Map();
  for (const product of products || []) {
    const meta = product.metadata || {};
    const key = meta.plan_key || product.slug;
    if (!key) continue;
    const existing = steps.get(key) || {
      key,
      name: product.name,
      icon: meta.icon || key,
      ram_gb: ramOf(product),
      ideal_players: meta.ideal_players || null,
      free_tier: Boolean(meta.free_tier),
      most_popular: Boolean(meta.most_popular),
      use_case: meta.use_case || '',
      tiers: {},
    };
    existing.tiers[tierOf(product)] = product;
    // The free plan exists on one fleet only; anything else takes the richer row.
    if (!existing.ram_gb) existing.ram_gb = ramOf(product);
    if (meta.most_popular) existing.most_popular = true;
    steps.set(key, existing);
  }
  return [...steps.values()].sort((a, b) => {
    if (a.free_tier !== b.free_tier) return a.free_tier ? -1 : 1;
    return a.ram_gb - b.ram_gb;
  });
}

/** The product to show for a step on the selected tier, falling back sensibly. */
export function productFor(step, tier) {
  if (!step) return null;
  return step.tiers[tier] || step.tiers.budget || step.tiers.performance || null;
}

/**
 * Steps that actually have a SKU on `tier`.
 *
 * The free plan is budget-only (there is no free Performance server), so it
 * drops off the ladder when Performance is selected, the way Minehost does it.
 */
export function stepsForTier(steps, tier) {
  return (steps || []).filter((step) => {
    if (step.free_tier && tier !== 'budget') return false;
    return Boolean(step.tiers[tier]);
  });
}

/** The four cards the home page features, matching live's 1st / 4th / 6th / 7th. */
export function featuredSteps(steps, tier) {
  const keys =
    tier === 'performance' ? ['zombie', 'creeper', 'blaze', 'wither'] : ['free', 'creeper', 'blaze', 'wither'];
  return keys.map((key) => (steps || []).find((step) => step.key === key)).filter(Boolean);
}

export function purchaseHref(product, period = 'monthly', { snapshot = '' } = {}) {
  if (!product) return '/products';
  // A snapshot the new server is to be restored from rides along on the query
  // string, from the snapshot list through the plan picker into checkout.
  const seed = snapshot ? `snapshot=${encodeURIComponent(snapshot)}` : '';
  if (isFreeProduct(product)) return seed ? `/create-free-server?${seed}` : '/create-free-server';
  const billing = encodeURIComponent(period || 'monthly');
  return `/products/${encodeURIComponent(product.slug)}/purchase?billing=${billing}${seed ? `&${seed}` : ''}`;
}

export function findProduct(products, slug) {
  const wanted = decodeURIComponent(String(slug || ''));
  if (!wanted) return null;
  return (products || []).find((product) => product.slug === wanted) || null;
}

/**
 * Live org-product rows can still say "Unmetered NVMe SSD". A sized volume
 * is metered by definition, so drop that word and keep the medium.
 */
export function sanitizeStorageLabel(label, fallback = 'NVMe SSD') {
  const cleaned = String(label || '')
    .replace(/\bunmetered\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

/** A line like "40 GB NVMe SSD", never "40 GB Unmetered NVMe SSD". */
export function storageLine(diskGb, label, fallback) {
  const n = Number(diskGb);
  const disk = Number.isFinite(n) && n > 0 ? n : 0;
  return isolateLtr(`${disk} GB ${sanitizeStorageLabel(label, fallback)}`);
}

export function specsOf(product) {
  const meta = product?.metadata || {};
  const cfg = product?.config_schema || {};
  return {
    ram_gb: meta.ram_gb || (cfg.ram_mb ? Math.round(cfg.ram_mb / 1024) : 0),
    vcpu: meta.vcpu || cfg.vcpu || 0,
    disk_gb: meta.disk_gb || (cfg.disk_mb ? Math.round(cfg.disk_mb / 1024) : 0),
    storage_label: sanitizeStorageLabel(meta.storage_label),
    hardware_labels: meta.hardware_labels || [],
    ideal_players: meta.ideal_players || null,
    free_tier: Boolean(meta.free_tier),
  };
}

export function planIconUrl(icon) {
  const name = String(icon || '').replace(/[^a-z0-9-]/gi, '');
  return name ? `/assets/images/plans/${name}.png` : '/assets/images/plans/creeper.png';
}

/**
 * The 160px copy of a plan icon, for the plan cards that draw it at 50px.
 * The 512px masters stay for everything that reads them at size.
 * `scripts/generate_mcserverhost_images.py` writes one per master.
 */
export function planIconCardUrl(url) {
  return String(url || '').replace(/^(\/assets\/images\/plans\/[a-z0-9-]+)\.png$/i, '$1-160.webp');
}
