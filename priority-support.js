/**
 * Priority Support, as the storefront reads it. Pure helpers with no imports,
 * so the pages, the service list and the node tests all use one set of rules.
 *
 * The API answers `GET chat/support-tier` with the customer's tier, the
 * priorities they may choose, their service and the offer. Every reader here
 * works when a field is missing: an older API leaves a customer on the
 * standard tier with low and medium priority and no offer.
 */

export const STANDARD_PRIORITIES = ['low', 'medium'];
export const ALL_PRIORITIES = ['low', 'medium', 'high', 'critical'];

const CYCLE_ORDER = ['monthly', 'quarterly', 'yearly'];
const CYCLE_MONTHS = {
  hourly: 12 / (365 * 24),
  daily: 12 / 365,
  weekly: 12 / 52,
  monthly: 1,
  quarterly: 3,
  semi_annually: 6,
  yearly: 12,
  biennially: 24,
};

function lower(value) {
  return String(value ?? '').toLowerCase();
}

/**
 * A billing cycle as one of `hourly`, `daily`, `weekly`, `monthly`,
 * `quarterly`, `semi_annually`, `yearly`, `biennially` or `one_time`. A missing
 * cycle reads as monthly, the platform's default. A word this file does not
 * know reads as `unknown`, which has no label, so a page leaves the period out
 * instead of naming the wrong one.
 */
export function billingCycleKey(cycle) {
  const raw = lower(cycle).trim();
  const leaf = raw.includes('.') ? raw.split('.').pop() : raw;
  if (!leaf || leaf === 'monthly' || leaf === 'month') return 'monthly';
  if (leaf === 'hourly' || leaf === 'hour') return 'hourly';
  if (leaf === 'daily' || leaf === 'day') return 'daily';
  if (leaf === 'weekly' || leaf === 'week') return 'weekly';
  if (leaf === 'quarterly' || leaf === 'quarter') return 'quarterly';
  if (leaf === 'semi_annually' || leaf === 'semi-annually' || leaf === 'semiannually' || leaf === 'biannually') return 'semi_annually';
  if (leaf === 'yearly' || leaf === 'annually' || leaf === 'annual' || leaf === 'year') return 'yearly';
  if (leaf === 'biennially' || leaf === 'biennial') return 'biennially';
  if (leaf === 'one_time' || leaf === 'one-time' || leaf === 'onetime' || leaf === 'once') return 'one_time';
  return 'unknown';
}

/** The tier name the API sent, `standard` when it sent nothing usable. */
export function tierName(tier) {
  return lower(tier?.tier) === 'priority' ? 'priority' : 'standard';
}

export function isPriorityTier(tier) {
  return tierName(tier) === 'priority';
}

/**
 * The priority values this customer may pick, in the order the form lists
 * them. Standard customers get low and medium, so a form drawn before the
 * answer arrives never offers a priority the server would lower.
 */
export function allowedPriorityValues(tier) {
  const sent = tier?.allowed_priorities;
  if (!Array.isArray(sent)) return [...STANDARD_PRIORITIES];
  const wanted = new Set(sent.map(lower));
  const list = ALL_PRIORITIES.filter((value) => wanted.has(value));
  return list.length ? list : [...STANDARD_PRIORITIES];
}

/** `rows` (`{ value }` objects) narrowed to the values this customer may pick. */
export function filterPriorityOptions(rows, tier) {
  const allowed = new Set(allowedPriorityValues(tier));
  return (rows || []).filter((row) => allowed.has(lower(row?.value)));
}

/** The value to keep selected: the current one when allowed, else the first allowed. A missing `tier` is the standard tier. */
export function clampPriority(value, tier) {
  const allowed = allowedPriorityValues(tier);
  const current = lower(value);
  if (allowed.includes(current)) return current;
  return allowed.includes('medium') ? 'medium' : allowed[0];
}

/**
 * The priority a ticket carries. With the customer's tier it is `clampPriority`.
 * With no tier (the read failed or has not landed) the answer is unknown, so the
 * choice stands and the API, which lowers what the account may not use, decides.
 */
export function settlePriority(value, tier) {
  if (tier && typeof tier === 'object') return clampPriority(value, tier);
  const current = lower(value);
  return ALL_PRIORITIES.includes(current) ? current : 'medium';
}

function minutes(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** First reply targets, each a number of minutes or null. */
export function tierTargets(tier) {
  return {
    current: minutes(tier?.first_reply_minutes),
    standard: minutes(tier?.standard_first_reply_minutes),
    priority: minutes(tier?.priority_first_reply_minutes),
  };
}

/** The offer's price rows in the cycles the brand sells, cheapest period first. */
export function offerCycles(offer) {
  const rows = Array.isArray(offer?.pricing) ? offer.pricing : [];
  const sold = rows
    .map((row) => ({ ...row, cycle: billingCycleKey(row?.billing_cycle) }))
    .filter((row) => CYCLE_ORDER.includes(row.cycle) && Number.isFinite(Number(row.price)));
  return sold.sort((a, b) => CYCLE_ORDER.indexOf(a.cycle) - CYCLE_ORDER.indexOf(b.cycle));
}

/** The lowest price the offer lists, as `{ price, currency, cycle }`, or null. */
export function cheapestOffer(offer) {
  const rows = offerCycles(offer);
  if (!rows.length) return null;
  const best = rows.reduce((low, row) => (Number(row.price) < Number(low.price) ? row : low));
  return { price: Number(best.price), currency: best.currency || 'USD', cycle: best.cycle };
}

/** What a cycle's price comes to each month, rounded to the cent. */
export function monthlyShare(price, cycle) {
  const months = CYCLE_MONTHS[billingCycleKey(cycle)];
  const n = Number(price);
  if (!months || !Number.isFinite(n)) return null;
  return Math.round((n / months) * 100) / 100;
}

/** The body the order call posts. */
export function orderBody(offer, pricing) {
  return {
    org_product_id: Number(offer?.org_product_id),
    org_pricing_id: Number(pricing?.org_pricing_id),
  };
}

function productMeta(service) {
  return service?.product?.metadata || service?.product?.metadata_ || service?.metadata || {};
}

/**
 * A service that is a product of its own and not a server: Priority Support
 * today. It has no panel, no console and no join address, so no server list,
 * picker or switcher may show it.
 */
export function isStandaloneService(service) {
  if (!service) return false;
  const meta = productMeta(service);
  if (meta.support_tier) return true;
  const kinds = [service.product_type, service.product?.product_type, meta.product_type, service.module_name];
  return kinds.some((kind) => lower(kind) === 'custom_standalone');
}

/** The tier a standalone service sells, or '' when it sells none. */
export function serviceSupportTier(service) {
  const tier = lower(productMeta(service).support_tier);
  return tier === 'priority' ? 'priority' : '';
}

export function isPrioritySupportService(service) {
  return serviceSupportTier(service) === 'priority';
}

/**
 * Monthly cost of a standalone service. A server's price carries the
 * platform's period discounts, which a flat product does not, so it divides by
 * the months in the period.
 */
export function standaloneMonthly(service) {
  const price = Number(service?.amount ?? service?.pricing?.price);
  if (!Number.isFinite(price)) return 0;
  const cycle = service?.billing_cycle || service?.pricing?.billing_cycle;
  if (billingCycleKey(cycle) === 'one_time') return price;
  return monthlyShare(price, cycle) ?? 0;
}

/** The catalogue product that sells Priority Support, from a public product list. */
export function findPriorityProduct(products) {
  const list = Array.isArray(products) ? products : (products?.products || []);
  return list.find((product) => serviceSupportTier({ product }) === 'priority') || null;
}

/** A catalogue product as the same offer shape `chat/support-tier` sends. */
export function offerFromProduct(product) {
  if (!product) return null;
  return {
    org_product_id: product.id,
    name: product.name || '',
    description: product.description || '',
    pricing: (Array.isArray(product.pricing) ? product.pricing : []).map((row) => ({
      org_pricing_id: row?.org_pricing_id ?? row?.id,
      billing_cycle: row?.billing_cycle,
      price: row?.price,
      currency: row?.currency,
    })),
  };
}

/** What state a Priority Support service is in, for the page that shows it. */
export function serviceStage(service) {
  if (!service) return 'none';
  const status = lower(service.status).split('.').pop();
  if (status === 'active') return service.cancel_at_end ? 'ending' : 'active';
  if (status === 'pending' || status === 'unpaid' || status === 'provisioning') return 'pending';
  if (status === 'suspended') return 'suspended';
  return 'none';
}
