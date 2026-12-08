/**
 * Paid add-ons for one server, as the storefront reads them. Pure helpers with
 * no imports from the page layer, so the pages, the service list and the node
 * tests all use one set of rules.
 *
 * `GET portal/servers/{uuid}/addons` answers `{ server, offers, attached }`.
 * Every reader here works when a field is missing: an older API leaves a
 * server with no offers and no add-ons.
 */
import { billingCycleKey } from './priority-support.js';

export const KIND_CPU = 'container_cpu';
export const KIND_BACKUPS = 'container_auto_backups';
export const KIND_MANAGEMENT = 'server_management';

/** The customer's name for each kind, as a key under `server:addons.kind`. The API's product name stands in for a kind not listed. */
const NAME_KEYS = {
  [KIND_CPU]: 'serverAddons.kind.container_cpu',
  [KIND_BACKUPS]: 'serverAddons.kind.container_auto_backups',
  [KIND_MANAGEMENT]: 'serverAddons.kind.server_management',
};

export function nameKey(kind) {
  return NAME_KEYS[kind] || null;
}

/** What the sheet says an add-on adds, as a key under `server:serverAddons.adds`, or null for a kind the page does not know. */
export function addsKey(kind) {
  return nameKey(kind) ? `serverAddons.adds.${kind}` : null;
}

/** The order offers are listed in. A kind the page does not know follows these. */
export const KIND_ORDER = [KIND_CPU, KIND_BACKUPS, KIND_MANAGEMENT];

export const ADDON_MODULE = 'addon';

/** An add-on that bills on its own, as every add-on on a free server does. */
export const BILLING_OWN = 'own';

/** The reasons an offer can be refused, each with a sentence in `server:upgrades.reason`. */
export const REASONS = [
  'snapshots_disabled',
  'max_reached',
  'no_price_for_cycle',
  'billing_cycle',
  'server_not_ready',
  'unpaid_order',
  'not_owner',
  'not_available',
];

function lower(value) {
  return String(value ?? '').toLowerCase();
}

const EXTRA_CYCLES = {
  semi_annually: 'semi_annually',
  semiannually: 'semi_annually',
  'semi-annually': 'semi_annually',
  biennially: 'biennially',
  biennial: 'biennially',
  daily: 'daily',
  hourly: 'hourly',
};

/**
 * A billing cycle as the add-on rows name it. The cycles `billingCycleKey`
 * knows come from it; the ones it does not (six months, two years, a day, an
 * hour) stay what they are, so a price is never worded as "per month" by
 * accident.
 */
export function addonCycle(cycle) {
  const raw = lower(cycle).trim();
  const leaf = raw.includes('.') ? raw.split('.').pop() : raw;
  return EXTRA_CYCLES[leaf] || billingCycleKey(cycle);
}

function dictOf(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export const addonsPath = (uuid) => `portal/servers/${encodeURIComponent(uuid)}/addons`;
export const previewPath = (uuid) => `${addonsPath(uuid)}/preview`;
export const autoBackupsPath = (uuid) => `portal/servers/${encodeURIComponent(uuid)}/auto-backups`;
export const addonsKey = (uuid) => `${uuid}:addons`;
export const autoBackupsKey = (uuid) => `${uuid}:auto-backups`;

/**
 * The body the preview and the order both post. `cycle` is the billing period
 * the customer picked on a free server, whose add-ons bill on their own; a
 * paid server takes its own period, so the field is left out for it.
 */
export function orderBody(kind, quantity = 1, cycle = null) {
  const body = { kind: String(kind || ''), quantity: clampQuantity(quantity, 99) };
  if (cycle) body.billing_cycle = String(cycle);
  return body;
}

/** A whole number from 1 up to `max`; a bad value reads as 1. */
export function clampQuantity(value, max = 1) {
  const top = Math.max(1, Math.floor(Number(max)) || 1);
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, top);
}

/** Whether a kind is sold per unit with a stepper (extra CPU), as opposed to one at a time. */
export function isPerUnit(offer) {
  return offer?.kind === KIND_CPU || Number(offer?.max_quantity) > 1;
}

function amountOf(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** One price row of an offer: the period it is for, as the API names it and as the page words it. */
function shapePrice(raw) {
  const row = dictOf(raw);
  const amount = amountOf(row.amount);
  if (amount == null) return null;
  return {
    id: row.org_pricing_id ?? null,
    period: String(row.billing_cycle || ''),
    cycle: addonCycle(row.billing_cycle),
    amount,
    currency: String(row.currency || 'USD'),
  };
}

/** How long each period is, for listing a free server's prices shortest first. */
const CYCLE_RANK = ['hourly', 'daily', 'weekly', 'monthly', 'quarterly', 'semi_annually', 'yearly', 'biennially'];

function cycleRank(cycle) {
  const at = CYCLE_RANK.indexOf(cycle);
  return at < 0 ? CYCLE_RANK.length : at;
}

/** One offer as the card draws it. Numbers are numbers, and a missing price is null. */
export function shapeOffer(raw) {
  const offer = dictOf(raw);
  const price = dictOf(offer.price);
  const amount = amountOf(price.amount);
  const own = offer.billing === BILLING_OWN;
  const listed = (Array.isArray(offer.prices) ? offer.prices : []).map(shapePrice).filter(Boolean);
  const prices = own && listed.length
    ? listed.map((row, index) => ({ row, index })).sort((a, b) => cycleRank(a.row.cycle) - cycleRank(b.row.cycle) || a.index - b.index).map(({ row }) => row)
    : [];
  const orderable = offer.orderable === true && amount != null;
  const reason = offer.reason
    ? String(offer.reason)
    : offer.orderable === true && amount == null ? 'no_price_for_cycle' : null;
  return {
    kind: String(offer.kind || ''),
    orgProductId: offer.org_product_id ?? null,
    name: String(offer.name || ''),
    adds: String(offer.adds || ''),
    unit: String(offer.unit_label || ''),
    max: orderable ? Math.max(0, Math.floor(Number(offer.max_quantity) || 0)) : 0,
    attached: Math.max(0, Math.floor(Number(offer.attached_quantity) || 0)),
    price: amount,
    currency: String(price.currency || 'USD'),
    cycle: addonCycle(price.billing_cycle),
    billing: own ? BILLING_OWN : 'server',
    prices,
    orderable,
    reason: orderable ? null : reason,
    message: String(offer.message || ''),
    applies: offer.applies === 'now' || offer.applies === 'after_restart' ? offer.applies : null,
    notes: Array.isArray(offer.notes) ? offer.notes.map(String) : [],
  };
}

function kindRank(kind) {
  const at = KIND_ORDER.indexOf(kind);
  return at < 0 ? KIND_ORDER.length : at;
}

/** The offers, in the order the card lists them. Stable for kinds the page does not know. */
export function shapeOffers(data) {
  const rows = Array.isArray(data?.offers) ? data.offers : [];
  return rows
    .map(shapeOffer)
    .filter((offer) => offer.kind)
    .map((offer, index) => ({ offer, index }))
    .sort((a, b) => kindRank(a.offer.kind) - kindRank(b.offer.kind) || a.index - b.index)
    .map(({ offer }) => offer);
}

/** One add-on the server already has. */
export function shapeAttachedRow(raw) {
  const row = dictOf(raw);
  const status = lower(row.status).split('.').pop();
  return {
    id: row.org_service_id ?? null,
    kind: String(row.kind || ''),
    name: String(row.name || ''),
    quantity: Math.max(1, Math.floor(Number(row.quantity) || 1)),
    status,
    amount: amountOf(row.amount),
    cycle: addonCycle(row.billing_cycle),
    due: row.next_due_date || null,
    adds: String(row.adds || ''),
    billing: row.billing === BILLING_OWN ? BILLING_OWN : 'server',
    endsAtTerm: row.cancel_at_end === true,
    removable: row.removable !== false,
  };
}

export function shapeAttached(data) {
  return (Array.isArray(data?.attached) ? data.attached : [])
    .map(shapeAttachedRow)
    .filter((row) => row.id != null);
}

/** The server's own facts from the same answer. */
export function shapeServer(data) {
  const server = dictOf(data?.server);
  return {
    uuid: server.uuid || null,
    name: String(server.name || ''),
    cycle: addonCycle(server.billing_cycle),
    due: server.next_due_date || null,
    free: server.free === true,
    plan: String(server.plan_name || ''),
  };
}

/** The locale key of the sentence for a refusal, or null for a reason the page does not know. */
export function reasonKey(reason) {
  return REASONS.includes(reason) ? `upgrades.reason.${reason}` : null;
}

/** What a refused offer sends the customer to do next: `order` (the unpaid order), or `none`. */
export function refusalStep(offer) {
  if (!offer || offer.orderable) return 'none';
  if (offer.reason === 'unpaid_order') return 'order';
  return 'none';
}

/** The page of the waiting order for an offer, else the account page that lists orders. */
export function unpaidOrderHref(offer, attached) {
  const waiting = (attached || []).find((row) => row.kind === offer?.kind && row.status === 'pending');
  return waiting ? `/account/subscriptions/${waiting.id}` : '/account';
}

/** Whether the Add button shows: the customer owns the server and the offer is open. */
export function canAdd(offer, { owner = true } = {}) {
  return Boolean(owner && offer?.orderable && offer.max > 0 && offer.price != null);
}

/** The words after a price, as the locale key of `account:subscriptions.per*`. */
export function perKey(cycle) {
  switch (addonCycle(cycle)) {
    case 'daily': return 'account:subscriptions.perDay';
    case 'hourly': return 'account:subscriptions.perHour';
    case 'weekly': return 'account:subscriptions.perWeek';
    case 'quarterly': return 'account:subscriptions.perQuarter';
    case 'semi_annually': return 'account:subscriptions.perSixMonths';
    case 'yearly': return 'account:subscriptions.perYear';
    case 'biennially': return 'account:subscriptions.perTwoYears';
    default: return 'account:subscriptions.perMonth';
  }
}

/** The sentence about when a previewed order reaches the server. */
export function appliesKey(applies) {
  return applies === 'after_restart' ? 'upgrades.dialog.appliesRestart' : 'upgrades.dialog.appliesNow';
}

/** The three outcomes the status label of an attached add-on can be. */
export function attachedStage(row) {
  if (!row) return 'none';
  if (row.status === 'pending') return 'pending';
  if (row.status === 'suspended') return 'suspended';
  if (row.status === 'failed') return 'failed';
  if (row.status === 'active') return row.endsAtTerm ? 'ending' : 'active';
  return 'none';
}

/** Whether Cancel shows for an attached add-on. */
export function canCancelAttached(row) {
  const stage = attachedStage(row);
  return Boolean(row?.removable && (stage === 'active' || stage === 'pending' || stage === 'suspended'));
}

/** Whether Keep shows: the add-on is set to end and can still be saved. */
export function canKeepAttached(row) {
  return attachedStage(row) === 'ending';
}

/** The body of the cancel call: pending orders end now on their own, the rest at the end of the term. */
export function cancelBody() {
  return { immediate: false };
}

/** Whether an order's answer sends the customer to an invoice, and which. */
export function invoiceTarget(order) {
  const id = order?.invoice_id ?? order?.invoice?.id;
  return id ? `/account/invoices/${id}` : null;
}

// ── automatic backups ───────────────────────────────────────────────────────

/**
 * Which state the Daily snapshots row shows for `GET portal/servers/{uuid}/auto-backups`:
 * `on`, `paused`, `no_room` (on, but the last run found no room), `not_included`,
 * `snapshots_off`, or `unavailable` for a server with none and no reason.
 */
export function autoBackupsStage(status) {
  if (!status || typeof status !== 'object') return 'none';
  const reason = status.reason || null;
  if (status.available === true) {
    if (status.paused === true || status.enabled === false) return 'paused';
    return reason === 'no_room' ? 'no_room' : 'on';
  }
  if (reason === 'not_included') return 'not_included';
  if (reason === 'snapshots_off') return 'snapshots_off';
  return 'unavailable';
}

/** The body of the pause and resume call. */
export function autoBackupsBody(enabled) {
  return { enabled: Boolean(enabled) };
}

/** The offer for automatic backups among the shaped offers, or null. */
export function backupsOffer(offers) {
  return (offers || []).find((offer) => offer.kind === KIND_BACKUPS) || null;
}

// ── placements ──────────────────────────────────────────────────────────────

/** The offer for one kind among the shaped offers, or null. */
export function offerFor(offers, kind) {
  return (offers || []).find((offer) => offer.kind === kind) || null;
}

/** The server's add-ons of one kind that are on it: active, ending at the term's end, or suspended. */
export function heldRows(attached, kind) {
  return (attached || []).filter((row) => {
    if (row.kind !== kind) return false;
    const stage = attachedStage(row);
    return stage === 'active' || stage === 'ending' || stage === 'suspended';
  });
}

/** How many units of one kind the server has working: suspended ones count for nothing. */
export function heldQuantity(attached, kind) {
  return (attached || [])
    .filter((row) => row.kind === kind && ['active', 'ending'].includes(attachedStage(row)))
    .reduce((sum, row) => sum + row.quantity, 0);
}

/**
 * What a placement of one kind should draw:
 * `held` (the server has it), `waiting` (an order for it waits for payment),
 * `offer` (the customer can buy it) or `none` (nothing, so no empty box).
 */
export function placementState(offers, attached, kind) {
  const offer = offerFor(offers, kind);
  const held = heldRows(attached, kind);
  const waiting = (attached || []).find((row) => row.kind === kind && attachedStage(row) === 'pending') || null;
  if (held.length && !(kind === KIND_CPU && offer?.orderable)) return { state: 'held', offer, held, waiting };
  if (waiting || offer?.reason === 'unpaid_order') return { state: 'waiting', offer, held, waiting };
  if (offer && canAdd(offer)) return { state: 'offer', offer, held, waiting };
  if (held.length) return { state: 'held', offer, held, waiting };
  return { state: 'none', offer, held, waiting };
}

/** The periods a free server's add-on can be bought for, shortest first; one entry on a paid server. */
export function cycleChoices(offer) {
  if (!offer) return [];
  if (offer.billing === BILLING_OWN && offer.prices.length) return offer.prices;
  if (offer.price == null) return [];
  return [{ id: null, period: '', cycle: offer.cycle, amount: offer.price, currency: offer.currency }];
}

/** Whether the customer picks the period: only a server on the free plan bills its add-ons on their own. */
export function picksCycle(offer) {
  return offer?.billing === BILLING_OWN && offer.prices.length > 0;
}

/** The period the sheet starts on: monthly when the store sells it, else the shortest. */
export function defaultPeriod(offer) {
  if (!picksCycle(offer)) return null;
  return (offer.prices.find((row) => row.cycle === 'monthly') || offer.prices[0]).period;
}

/** The price row for a period, or null. */
export function priceForPeriod(offer, period) {
  return cycleChoices(offer).find((row) => row.period === period) || null;
}

// ── the high CPU nudge ──────────────────────────────────────────────────────

/** The share of the CPU limit, in percent, at or above which a sample counts as high. */
export const CPU_NUDGE_PERCENT = 90;
/** How long the samples must stay high before the nudge shows. */
export const CPU_NUDGE_AFTER_MS = 60 * 1000;
/** How long a dismissed nudge stays away for that server. */
export const CPU_NUDGE_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

export const cpuNudgeKey = (uuid) => `mcsh_cpu_nudge:${uuid}`;

/** Where a dismissal of one kind's offer is kept for one server: the CPU nudge keeps its own key. */
export function snoozeKey(uuid, kind = KIND_CPU) {
  return kind === KIND_CPU ? cpuNudgeKey(uuid) : `mcsh_addon_snooze:${kind}:${uuid}`;
}

/** The sample as a share of the limit, or null when either is unknown. */
export function cpuShare(cpuAbsolute, limitPercent) {
  const used = Number(cpuAbsolute);
  const limit = Number(limitPercent);
  if (cpuAbsolute == null || !Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return null;
  return (used / limit) * 100;
}

/**
 * Folds one live sample into the run of high ones. `since` is when the run
 * began, or null; a sample under the line, or with no reading, ends the run.
 * `due` is true once the run has lasted `CPU_NUDGE_AFTER_MS`.
 */
export function cpuStreak(since, share, now) {
  if (share == null || share < CPU_NUDGE_PERCENT) return { since: null, due: false };
  const began = since == null ? now : since;
  return { since: began, due: now - began >= CPU_NUDGE_AFTER_MS };
}

/** Whether the customer dismissed this server's offer of `kind` less than a week ago. */
export function nudgeSnoozed(uuid, now, storage, kind = KIND_CPU) {
  try {
    const at = Number(storage?.getItem(snoozeKey(uuid, kind)));
    return Number.isFinite(at) && at > 0 && now - at < CPU_NUDGE_SNOOZE_MS;
  } catch {
    return false;
  }
}

/** Remember a dismissal for this server. Storage that refuses the write only means the nudge may come back. */
export function snoozeNudge(uuid, now, storage, kind = KIND_CPU) {
  try {
    storage?.setItem(snoozeKey(uuid, kind), String(now));
  } catch {
    /* private mode */
  }
}

// ── holding the room of a placement while it loads ─────────────────────────

/**
 * A placement that draws after its answer lands holds the height it had the
 * last time on this browser, per server, slot and width, so the page does not
 * move when it arrives. A slot that drew nothing holds 0, and holds nothing.
 */
export function reserveKey(uuid, slot, narrow = false) {
  return `mcsh_sa_h:${slot}:${uuid}:${narrow ? 'm' : 'd'}`;
}

/** The height remembered under `key`, in px, or `fallback` when there is none. */
export function readReserve(storage, key, fallback) {
  try {
    const raw = storage?.getItem(key);
    if (raw == null || raw === '') return fallback;
    const px = Number(raw);
    return Number.isFinite(px) && px >= 0 && px < 2000 ? Math.round(px) : fallback;
  } catch {
    return fallback;
  }
}

export function writeReserve(storage, key, px) {
  try {
    storage?.setItem(key, String(Math.max(0, Math.round(Number(px) || 0))));
  } catch {
    /* private mode */
  }
}

/** Seconds a refused call says to wait: the body's `retry_after_seconds`, else the `Retry-After` header, else null. */
export function retryAfterSeconds(err) {
  const body = err?.detail && typeof err.detail === 'object' ? Number(err.detail.retry_after_seconds) : NaN;
  const header = Number(err?.retryAfter);
  const seconds = Number.isFinite(body) && body > 0 ? body : Number.isFinite(header) && header > 0 ? header : null;
  return seconds == null ? null : Math.ceil(seconds);
}

/** Whether an error is the rate limit the preview and the order share. */
export function isRateLimited(err) {
  return err?.status === 429 || Boolean(err?.detail && typeof err.detail === 'object' && err.detail.error === 'rate_limited');
}

// ── cancelling a server that holds add-ons ──────────────────────────────────

/** The add-ons `cancel-preview` says a server holds, each as `{ id, kind, name, quantity, amount, cycle, due }`. */
export function shapeCancelAddons(quote) {
  return (Array.isArray(quote?.addons) ? quote.addons : [])
    .map((raw) => {
      const row = dictOf(raw);
      return {
        id: row.org_service_id ?? null,
        kind: String(row.kind || ''),
        name: String(row.name || ''),
        quantity: Math.max(1, Math.floor(Number(row.quantity) || 1)),
        amount: amountOf(row.amount),
        cycle: addonCycle(row.billing_cycle),
        due: row.next_due_date || null,
      };
    })
    .filter((row) => row.id != null);
}

/** The ids to send as `keep_addon_ids`: every add-on the customer left unticked. */
export function keepAddonIds(rows, ending) {
  return (rows || []).filter((row) => !ending.has(row.id)).map((row) => row.id);
}

// ── a service in the customer's list ────────────────────────────────────────

function metaOf(service) {
  return dictOf(service?.product?.metadata || service?.product?.metadata_ || service?.metadata);
}

/** Whether a service is a server add-on: it belongs to a server and is never listed as one. */
export function isServerAddonService(service) {
  if (!service) return false;
  if (lower(service.module_name) === ADDON_MODULE) return true;
  if (metaOf(service).server_addon === true) return true;
  return dictOf(service.config).server_addon === true;
}

/** The org service id of the server an add-on is on, or null. */
export function addonServerId(service) {
  const raw = dictOf(service?.config).addon_of_org_service_id;
  const id = Number(raw);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/** The kind an add-on service sells, or ''. */
export function addonKind(service) {
  return String(dictOf(service?.config).kind || metaOf(service).addon_kind || '');
}

/**
 * `{ name, server }` for an add-on row: its own name and the name of the server
 * it is on, or null when that server is not in the list. `kindName(kind)` is
 * the customer's name for a kind we know (`serverAddons.kind.*`), and the
 * product's own name stands in for a kind it does not name.
 */
export function addonRowParts(service, services, nameOf, kindName) {
  const product = String(service?.product?.name || service?.product_name || service?.hostname || '');
  const known = typeof kindName === 'function' ? kindName(addonKind(service)) : null;
  const name = known ? String(known) : product;
  const serverId = addonServerId(service);
  const server = serverId == null
    ? null
    : (services || []).find((row) => Number(row?.id) === serverId && !isServerAddonService(row));
  const label = server ? String((typeof nameOf === 'function' ? nameOf(server) : server.hostname) || '') : '';
  return { name, server: label || null, serverRow: server || null };
}

/** The panel uuid of the server an add-on is on, or null when the list does not hold that server. */
export function addonServerUuid(service, services, uuidOf) {
  const { serverRow } = addonRowParts(service, services);
  const uuid = serverRow && typeof uuidOf === 'function' ? uuidOf(serverRow) : null;
  return uuid || null;
}

/** The panel address of the server an add-on is on, or null when the list does not hold it. */
export function addonServerHref(service, services, uuidOf) {
  const { serverRow } = addonRowParts(service, services);
  const uuid = serverRow && typeof uuidOf === 'function' ? uuidOf(serverRow) : null;
  return uuid ? `/servers/${encodeURIComponent(uuid)}` : null;
}

// ── Server Management, the ticket template ─────────────────────────────────

/** The servers the API says have Server Management, as `{ id, uuid, name, hostname }`. */
export function shapeManagedServers(data) {
  const rows = Array.isArray(data?.servers) ? data.servers : [];
  return rows
    .map((row) => ({
      id: row?.org_service_id ?? null,
      uuid: row?.server_uuid || null,
      name: String(row?.name || row?.hostname || ''),
      hostname: String(row?.hostname || ''),
    }))
    .filter((row) => row.id != null);
}

/** A ticket opened about a server with Server Management. */
export function isManagedTicket(conv) {
  return conv?.managed === true;
}

/**
 * The subject and body the Request plugins or mods template starts from.
 * `tr` is the translator for the support namespace. The customer edits both.
 */
export function managedRequestTemplate(server, tr) {
  const name = String(server?.name || server?.hostname || '').trim();
  return {
    serviceId: server?.id != null ? String(server.id) : '',
    subject: tr('compose.managed.subject', { server: name }),
    body: tr('compose.managed.body'),
  };
}

/** Whether `text` is still exactly what a template wrote, so a new choice may replace it. */
export function isTemplateText(text, ...written) {
  const clean = String(text ?? '').trim();
  return clean === '' || written.some((value) => clean === String(value ?? '').trim());
}
