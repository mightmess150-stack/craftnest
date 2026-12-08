/**
 * Networking: the floating-IP section of `/servers`.
 *
 * Lives on the servers page as its own tab (`/servers?tab=networking`)
 * rather than under Account, because an address is something you do to a
 * server: attach it, point reverse DNS at it, move it when the server
 * changes. The hub lists every address with where it is announced from and
 * which server holds it; `&ip=<id>` opens one address (attachment, reverse
 * DNS, the hosts of a subnet, DDoS protection from `ip-shield.js`, billing,
 * cancellation); `&view=order` is the purchase sheet.
 *
 * Purchase is a single compose sheet: location, size, and billing as custom
 * dropdowns, then a live summary. Order / idempotency / checkout stay here so
 * two tabs cannot take the same address.
 *
 * The old `/account/ips*` pages redirect here; the exports at the bottom are
 * those redirects.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { navigate } from '../router.js';
import { showToast } from '../components/toast.js';
import { PageSkeleton } from '../components/skeleton.js';
import { Select } from '../components/select.js';
import { useConfirm } from '../components/ui.js';
import { cycleLabel, cycleSuffix, money, shortDate } from '../lib/format.js';
import { MoneyDual, formatPrimary, useDisplayCurrency } from '../lib/display-currency.js';
import { publishNoticeKey } from '../lib/network.js';
import { IPS, networkingApi } from '../lib/networking-api.js';
import { locationFlagCode, locationFlagSrc } from '../lib/locations.js';
import { useMyServers, useServices } from '../lib/use-services.js';
import { markStale, useResource, warm } from '../lib/panel-resource.js';
import { serviceHref, serviceModule, serviceName } from '../lib/service-state.js';
import { canCancel, subscriptionStatus } from '../lib/subscriptions.js';
import { CancelModal, warmCancelPreview } from './subscriptions.js';
import { IpShield } from './ip-shield.js';
import {
  clearOrderInFlight,
  getIdempotencyKey,
  markOrderInFlight,
  readOrderInFlight,
  rotateIdempotencyKey,
  stashIpCheckout,
  subscribeIpEvents,
  withActionLock,
} from '../lib/ip-order-session.js';

const html = htm.bind(h);
const tc = useT('common');

export const NETWORKING_HREF = '/servers?tab=networking';
export const ORDER_HREF = '/servers?tab=networking&view=order';

export function ipHref(serviceId) {
  return `/servers?tab=networking&ip=${serviceId}`;
}

function isIpProduct(p) {
  const mod = (p.module_name || p.metadata_?.module_name || p.metadata?.module_name || '').toLowerCase();
  return mod === 'ip';
}

/** The family the product sells, as the API reads it: config_schema `version`, then metadata `address_family`. */
function productFamily(product) {
  const schema = product?.config_schema || product?.linked_config_schema || {};
  const meta = product?.metadata || product?.metadata_ || {};
  for (const value of [schema.version, meta.address_family]) {
    const family = String(value || '').trim().toLowerCase();
    if (family === 'ipv4' || family === 'ipv6') return family;
  }
  return 'ipv4';
}

function inferredPrefixLen(product) {
  if (!product) return 32;
  const schema = product.config_schema || product.linked_config_schema || {};
  const meta = product.metadata || product.metadata_ || {};
  if (schema.prefix_len != null && schema.prefix_len !== '') return Number(schema.prefix_len);
  if (meta.prefix_len != null && meta.prefix_len !== '') return Number(meta.prefix_len);
  if (productFamily(product) === 'ipv6') return 128;
  const slug = String(product.slug || meta.linked_product_slug || '').toLowerCase();
  const fromSlug = slug.match(/subnet[-_/]?(\d{2})/) || slug.match(/\/(\d{2})\b/);
  if (fromSlug) return Number(fromSlug[1]);
  return 32;
}

/** 4 or 6: the API's `version` is "ipv4" or "ipv6", and an address with a colon is IPv6. */
function ipFamily(row) {
  const version = String(row?.version ?? '').toLowerCase();
  return version === '6' || version === 'ipv6' || String(row?.address || '').includes(':') ? 6 : 4;
}

function cidrOf(row) {
  return row?.cidr || (row?.address ? `${row.address}/${row.prefix_len || (ipFamily(row) === 6 ? 128 : 32)}` : '—');
}

function statusLabel(row) {
  return row?.service_status || row?.inventory_status || row?.status || 'pending';
}

function isAttached(row) {
  return Boolean(row?.target_type);
}

function isBlock(row) {
  return row?.kind === 'block';
}

function productPricings(product) {
  return product?.pricing || product?.pricings || [];
}

function preferredPricing(pricings) {
  return pricings.find((p) => String(p.billing_cycle) === 'monthly') || pricings[0] || null;
}

/** A catalogue price in the display currency, with its billing period. The caller draws again when the currency changes. */
function formatPrice(pr) {
  if (!pr || pr.price == null) return '';
  const code = String(pr.currency || 'USD').toUpperCase();
  const text = code === 'USD' ? formatPrimary(pr.price) : money(pr.price, code);
  return `${text}${cycleSuffix(pr.billing_cycle)}`;
}

function hostCount(prefix, family = 'ipv4') {
  const width = family === 'ipv6' ? 128 : 32;
  const bits = Math.max(0, width - Number(prefix || width));
  return 2 ** bits;
}

function isSingleAddress(product) {
  return inferredPrefixLen(product) >= (productFamily(product) === 'ipv6' ? 128 : 32);
}

function sizeTitle(t, product) {
  const prefix = inferredPrefixLen(product);
  if (productFamily(product) === 'ipv6') return product?.name || t('ips.singleIp');
  if (prefix >= 32) return t('ips.singleIp');
  return product?.name || t('ips.subnet', { prefix });
}

function sizeHint(t, product) {
  const prefix = inferredPrefixLen(product);
  const hosts = hostCount(prefix, productFamily(product));
  const plan = preferredPricing(productPricings(product));
  const price = formatPrice(plan);
  const count = isSingleAddress(product)
    ? t('ips.oneAddress')
    : t('ips.addressCount', { count: hosts });
  return price ? `${count} · ${price}` : `/${prefix} · ${count}`;
}

export function poolAvailable(p) {
  if (!p) return false;
  if (typeof p.available === 'boolean') return p.available;
  return true;
}

/** Where a service lives, as the pools name it: the node's airport code. */
export function serviceLocationCode(service) {
  const detail = service?.resource?.detail || {};
  const raw = detail.location || detail.location_code || service?.location || service?.location_code || '';
  return String(raw).trim().toLowerCase();
}

/** A pool's location in the same vocabulary: `fra-v4` and `fra` are both `fra`. */
export function poolLocationCode(pool) {
  const raw = String(pool?.region || pool?.slug || '').trim().toLowerCase();
  return raw.split(/[^a-z0-9]+/)[0] || '';
}

/**
 * The pool the sheet opens on.
 *
 * An address is bought to go on a server, so the sheet opens on the region of
 * the customer's first server that has a pool with stock (the server being
 * ordered for first, when there is one) rather than on whichever pool the
 * API happened to list first. Only when none of their servers is somewhere an
 * address is sold does it fall back to the first pool with stock.
 */
export function defaultPoolFor(pools, servers, { attachTo = null } = {}) {
  const ready = (pools || []).filter(poolAvailable);
  if (!ready.length) return null;
  const ordered = [...(servers || [])];
  if (attachTo != null) {
    const i = ordered.findIndex((s) => String(s?.id) === String(attachTo));
    if (i > 0) ordered.unshift(ordered.splice(i, 1)[0]);
  }
  for (const service of ordered) {
    const code = serviceLocationCode(service);
    if (!code) continue;
    const match = ready.find((p) => poolLocationCode(p) === code);
    if (match) return match;
  }
  return ready[0];
}

/**
 * The country flag for a pool, beside its name wherever the sheet names one.
 * A pool with no country (anycast), or one whose flag asset is missing, gets
 * the globe instead of a broken image. `code` overrides the pool lookup so an
 * IP row (whose country sits on `pool_country_code`) can use the same mark.
 */
export function LocationFlag({ pool, code, size = 14 }) {
  const resolved = code || locationFlagCode(pool);
  const src = locationFlagSrc(resolved);
  const [broken, setBroken] = useState('');
  const showImage = src && broken !== src;
  return html`
    <span class="mcsh-loc-flag" aria-hidden="true" data-country=${resolved || ''}>
      ${showImage
        ? html`<img src=${src} alt="" width="20" height="15" loading="lazy" onError=${() => setBroken(src)} />`
        : html`<${Icon} name="globe" size=${size} />`}
    </span>
  `;
}

/** The server (from the shared store) that a row is attached to, if any. */
function attachedServer(row, servers) {
  if (!row?.target_service_id) return null;
  const id = Number(row.target_service_id);
  return (servers || []).find((s) => Number(s.platform_service_id) === id) || null;
}

/**
 * The subscription behind an address.
 *
 * `portal/ips` names the platform service; billing (the subscription page,
 * cancel-preview, cancel) is keyed by the org service that wraps it. The
 * shared services list carries both ids, so the join happens here.
 */
export function ipSubscription(services, platformServiceId) {
  if (platformServiceId == null || platformServiceId === '') return null;
  const id = Number(platformServiceId);
  return (services || []).find(
    (s) => serviceModule(s) === 'ip' && Number(s?.platform_service_id) === id,
  ) || null;
}

export function subscriptionHref(subscription) {
  return subscription?.id != null ? `/account/subscriptions/${subscription.id}` : '/account';
}

function Field({ id, label, hint, children }) {
  return html`
    <div class="mcsh-ips-field">
      <label class="mcsh-ips-field__label" for=${id}>${label}</label>
      ${children}
      ${hint && html`<p class="mcsh-ips-field__hint">${hint}</p>`}
    </div>
  `;
}

/** The service state in the page's language where `common:status` has the word, as the API spells it where not. */
function StatusPill({ status }) {
  const key = String(status || 'pending').toLowerCase();
  return html`<span class=${`mcsh-ips-pill is-${key}`}>${tc(`status.${key}`, { defaultValue: key })}</span>`;
}

function CopyButton({ t, value }) {
  const [copied, setCopied] = useState(false);
  async function copy(e) {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(String(value));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch { /* clipboard unavailable: nothing to say */ }
  }
  return html`
    <button type="button" class="mcsh-netw-copy" title=${t('ips.copy')} aria-label=${t('ips.copy')} onClick=${copy}>
      <${Icon} name=${copied ? 'check' : 'copy'} size=${14} />
      <span>${copied ? t('ips.copied') : t('ips.copy')}</span>
    </button>
  `;
}

function BackLink({ t }) {
  return html`
    <a class="mcsh-netw-back" href=${NETWORKING_HREF} onClick=${go(NETWORKING_HREF)}>
      <${Icon} name="chevron-left" size=${16} />
      <span>${t('ips.backToNetworking')}</span>
    </a>
  `;
}

// ────────────────────────────────────────────────────────────────── hub

/** Read the list ahead of the tab, so the first visit finds it. */
export function warmIps() {
  return warm(IPS.key, IPS.load);
}

function useIpList() {
  const found = useResource(IPS.key, IPS.load, { words: (err) => formatApiError(err) });
  const items = found.data ? found.data.items : (found.error ? [] : null);
  return {
    items,
    orders: found.data ? found.data.orders : [],
    error: found.data ? '' : found.error,
    reload: found.reload,
    dropOrder: (order) => found.setData((now) => (now ? { ...now, orders: now.orders.filter((x) => x.id !== order.id) } : now)),
  };
}

function Stat({ icon, label, value, tone }) {
  return html`
    <div class=${`mcsh-netw-stat${tone ? ` is-${tone}` : ''}`}>
      <span class="mcsh-netw-stat__mark"><${Icon} name=${icon} size=${16} /></span>
      <span class="mcsh-netw-stat__value">${value}</span>
      <span class="mcsh-netw-stat__label">${label}</span>
    </div>
  `;
}

function OpenOrders({ t, orders, onCancelled }) {
  if (!orders.length) return null;

  async function cancelOpenOrder(order) {
    if (!order.idempotency_key) return;
    try {
      await networkingApi.cancelOrder(order.idempotency_key);
      onCancelled(order);
      showToast(t('ips.cancelled'), 'success');
    } catch (err) {
      showToast(formatApiError(err), 'error');
    }
  }

  return orders.map((o) => html`
    <div class="mcsh-ips-resume" key=${o.id}>
      <span class="mcsh-ips-resume__mark"><${Icon} name="clock" size=${18} /></span>
      <div class="mcsh-ips-resume__copy">
        <strong>${t('ips.openOrder')}</strong>
        <span>${o.status}${o.hold_expires_at ? ` · ${t('ips.holdUntil')}` : ''}</span>
      </div>
      <div class="mcsh-ips-resume__actions">
        <button
          type="button"
          class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
          onClick=${() => {
            const invoiceId = o.org_invoice_id || o.invoice_id;
            navigate(invoiceId ? `/account/invoices/${invoiceId}` : NETWORKING_HREF);
          }}
        >
          ${t('ips.resume')}
        </button>
        ${o.idempotency_key && html`
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => cancelOpenOrder(o)}>
            ${t('ips.cancelOrder')}
          </button>
        `}
      </div>
    </div>
  `);
}

function AddressRow({ t, row, servers }) {
  const server = attachedServer(row, servers);
  const href = ipHref(row.service_id);
  const attached = isAttached(row);
  const block = isBlock(row);
  return html`
    <a class="mcsh-netw-row" href=${href} onClick=${go(href)} onPointerEnter=${() => warmIp(row.service_id)} onFocus=${() => warmIp(row.service_id)}>
      <span class=${`mcsh-netw-row__rail${attached ? ' is-attached' : block ? ' is-block' : ' is-free'}`}></span>
      <span class="mcsh-netw-row__mark"><${Icon} name=${block ? 'layers' : 'globe'} size=${18} /></span>
      <span class="mcsh-netw-row__main">
        <span class="mcsh-netw-row__top">
          <code class="mcsh-ips-addr">${cidrOf(row)}</code>
          <${StatusPill} status=${statusLabel(row)} />
        </span>
        <span class="mcsh-netw-row__meta">
          <span class="mcsh-netw-chip"><${Icon} name="map" size=${12} />${row.geo_label || row.pool_slug || t('ips.unassigned')}</span>
          ${block
            ? html`<span class="mcsh-netw-chip"><${Icon} name="layers" size=${12} />${t('ips.hostsSummary', { attached: row.hosts_attached || 0, total: row.hosts_total || 0 })}</span>`
            : attached
              ? html`<span class="mcsh-netw-chip is-attached"><${Icon} name="server" size=${12} />${server ? serviceName(server) : `#${row.target_service_id}`}</span>`
              : html`<span class="mcsh-netw-chip is-free"><${Icon} name="plus-circle" size=${12} />${t('ips.readyToAttach')}</span>`}
          ${row.ptr_hostname && html`<span class="mcsh-netw-chip"><${Icon} name="link" size=${12} />${row.ptr_hostname}</span>`}
        </span>
      </span>
      <span class="mcsh-netw-row__side">
        ${row.amount != null && html`<span class="mcsh-netw-row__price">${formatPrimary(row.amount)}${cycleSuffix(row.billing_cycle)}</span>`}
        ${row.next_due_date && html`<span class="mcsh-netw-row__renew">${t('ips.renews', { date: shortDate(row.next_due_date) })}</span>`}
      </span>
      <${Icon} name="chevron-right" size=${16} class="mcsh-ips-row__chev" />
    </a>
  `;
}

function Hub({ t }) {
  useDisplayCurrency();
  const { items, orders, error, reload, dropOrder } = useIpList();
  const { servers } = useMyServers({ poll: false });

  if (items === null && !error) {
    return html`<div class="mcsh-netw"><${PageSkeleton} shape="list" /></div>`;
  }

  const rows = items || [];
  const attached = rows.filter((r) => isAttached(r)).length;
  const blocks = rows.filter(isBlock).length;
  const free = rows.filter((r) => !isAttached(r) && !isBlock(r) && String(statusLabel(r)).toLowerCase() === 'active').length;

  return html`
    <div class="mcsh-netw">
      ${error && html`<p class="mcsh-net-error">${error}</p>`}
      <${OpenOrders} t=${t} orders=${orders} onCancelled=${(o) => { dropOrder(o); reload(); }} />

      ${!rows.length ? html`
        <div class="mcsh-netw-intro">
          <div class="mcsh-ips-empty mcsh-netw-empty">
            <span class="mcsh-ips-empty__mark"><${Icon} name="globe" size=${28} /></span>
            <h2>${t('ips.emptyTitle')}</h2>
            <p>${t('ips.hubLede')}</p>
            <a class="mcsh-btn mcsh-btn-accent" href=${ORDER_HREF} onClick=${go(ORDER_HREF)}>
              <${Icon} name="plus" size=${16} />
              <span>${t('ips.order')}</span>
            </a>
          </div>
          <${WhyPanel} t=${t} />
        </div>
      ` : html`
        <div class="mcsh-netw-stats">
          <${Stat} icon="globe" label=${t('ips.statAddresses')} value=${rows.length} />
          <${Stat} icon="server" label=${t('ips.statAttached')} value=${attached} tone="attached" />
          <${Stat} icon="plus-circle" label=${t('ips.statFree')} value=${free} tone=${free ? 'free' : ''} />
          <${Stat} icon="layers" label=${t('ips.statSubnets')} value=${blocks} />
        </div>
        <div class="mcsh-ips-panel mcsh-netw-panel">
          <div class="mcsh-ips-panel__head mcsh-netw-panel__head">
            <span>${t('ips.count', { count: rows.length })}</span>
            <span class="mcsh-netw-panel__hint">${t('ips.rowsHint')}</span>
          </div>
          <div class="mcsh-ips-list">
            ${rows.map((row) => html`<${AddressRow} key=${row.service_id} t=${t} row=${row} servers=${servers} />`)}
          </div>
        </div>
        <${WhyPanel} t=${t} compact />
      `}
    </div>
  `;
}

function WhyPanel({ t, compact }) {
  const points = [
    ['server', 'ips.whyOwnAddress'],
    ['link', 'ips.whyPtr'],
    ['refresh-cw', 'ips.whyKeep'],
  ];
  return html`
    <section class=${`mcsh-set-card mcsh-netw-why${compact ? ' is-compact' : ''}`}>
      <div class="mcsh-set-card-title">
        <${Icon} name="info" size=${16} />
        <h3>${t('ips.whatIsTitle')}</h3>
      </div>
      <ul>
        ${points.map(([icon, key]) => html`
          <li key=${key}><span class="mcsh-netw-why__mark"><${Icon} name=${icon} size=${14} /></span><span>${t(key)}</span></li>
        `)}
      </ul>
      <div class="mcsh-netw-why__note">
        <span class="mcsh-netw-why__mark"><${Icon} name="info" size=${14} /></span>
        <div>
          <h4>${t('ips.notDomainTitle')}</h4>
          <p>${t('ips.notDomainBody')}</p>
        </div>
      </div>
    </section>
  `;
}

// ────────────────────────────────────────────────────────────────── order

/**
 * The purchase sheet: location, size, billing, live summary, submit, plus the
 * resume banner for an order still waiting on payment.
 *
 * `embedded` drops the tab chrome so it sits inside another card (the server
 * Network tab). `singleOnly` hides subnet SKUs, and `attachToOrgServiceId`
 * asks the API to put the address on that server the moment it is
 * provisioned, so the customer never has to come back and attach it by hand.
 */
function OrderSheet({
  t,
  embedded = false,
  singleOnly = false,
  attachToOrgServiceId = null,
  onOrdered = null,
}) {
  const display = useDisplayCurrency();
  const [products, setProducts] = useState([]);
  const [pools, setPools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [productId, setProductId] = useState('');
  const [pricingId, setPricingId] = useState('');
  const [poolId, setPoolId] = useState('');
  // Whether the customer has picked a location themselves. Until they do, the
  // sheet keeps following their servers as the store answers.
  const [poolTouched, setPoolTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [openOrders, setOpenOrders] = useState([]);
  const [peerBusy, setPeerBusy] = useState(Boolean(readOrderInFlight()));
  const { servers: myServers } = useMyServers({ poll: false });

  useEffect(() => subscribeIpEvents((msg) => {
    if (msg.type === 'order:start') setPeerBusy(true);
    if (msg.type === 'order:done') setPeerBusy(false);
  }), []);

  useEffect(() => {
    let alive = true;
    // The open orders are read with the sizes, so the sheet is drawn once with
    // them in place: they stand above the form, and one that arrived afterwards
    // would push it down.
    const asking = networkingApi.orders().then((data) => data.items || []).catch(() => []);
    (async () => {
      try {
        const data = await (await import('../api.js')).api.get('storefront/products', { public: true });
        const list = Array.isArray(data) ? data : (data.products || data.items || []);
        let ipProducts = list.filter(isIpProduct);
        if (singleOnly) {
          // A game server takes IPv4 floating IPs only, so its tab offers no IPv6.
          const singles = ipProducts.filter((p) => productFamily(p) === 'ipv4' && inferredPrefixLen(p) >= 32);
          if (singles.length) ipProducts = singles;
        }
        if (!alive) return;
        setProducts(ipProducts);
        if (ipProducts.length) setProductId(String(ipProducts[0].id));
      } catch (err) {
        showToast(formatApiError(err), 'error');
      } finally {
        const orders = await asking;
        if (alive) {
          setOpenOrders(orders);
          setLoading(false);
        }
      }
    })();
    return () => { alive = false; };
  }, [singleOnly]);

  const product = products.find((p) => String(p.id) === String(productId));
  const pricings = productPricings(product);
  const pool = pools.find((p) => String(p.id) === String(poolId));
  const pricing = pricings.find((p) => String(p.id) === String(pricingId));
  const prefixLen = inferredPrefixLen(product);
  const family = productFamily(product);
  const hasStock = pools.some(poolAvailable);

  useEffect(() => {
    if (!product) return;
    const first = preferredPricing(pricings);
    setPricingId(String(first?.id || ''));
  }, [productId]);

  useEffect(() => {
    let alive = true;
    networkingApi.pools({ version: family, prefix_len: prefixLen }).then((data) => {
      if (alive) setPools(data.pools || []);
    }).catch(() => {
      if (alive) setPools([]);
    });
    return () => { alive = false; };
  }, [family, prefixLen]);

  // The location opens on the customer's servers (see `defaultPoolFor`). The
  // pools and the servers arrive in either order, and a size change can take
  // the chosen pool out of stock, so this settles the pick whenever either
  // moves, but never over a choice the customer has made that still stands.
  useEffect(() => {
    const ready = pools.filter(poolAvailable);
    if (poolTouched && poolId && ready.some((p) => String(p.id) === String(poolId))) return;
    const pick = defaultPoolFor(pools, myServers, { attachTo: attachToOrgServiceId });
    const next = pick ? String(pick.id) : '';
    if (next !== poolId) setPoolId(next);
  }, [pools, myServers, poolTouched, poolId, attachToOrgServiceId]);

  const locationOptions = useMemo(() => pools.map((p) => ({
    value: String(p.id),
    label: p.geo_label || p.name || p.slug,
    icon: html`<${LocationFlag} pool=${p} />`,
    disabled: !poolAvailable(p),
  })), [pools]);

  const sizeOptions = useMemo(() => products.map((p) => ({
    value: String(p.id),
    label: sizeTitle(t, p),
    hint: sizeHint(t, p),
  })), [products, t, display.code, display.ready]);

  const billingOptions = useMemo(() => pricings.map((pr) => ({
    value: String(pr.id),
    label: pr.name || cycleLabel(pr.billing_cycle) || t('ips.billingPlan'),
    hint: formatPrice(pr),
  })), [pricings, t, display.code, display.ready]);

  async function submit(e) {
    e.preventDefault();
    if (!productId || !pricingId || !poolId || busy || peerBusy) return;
    setBusy(true);
    const idempotencyKey = getIdempotencyKey();
    markOrderInFlight({ idempotency_key: idempotencyKey });
    try {
      const body = {
        org_product_id: Number(productId),
        org_pricing_id: Number(pricingId),
        pool_id: Number(poolId),
        prefix_len: Number(prefixLen),
        version: family,
        idempotency_key: idempotencyKey,
      };
      if (attachToOrgServiceId) body.attach_to_org_service_id = Number(attachToOrgServiceId);
      const res = await networkingApi.order(body);
      markStale(IPS.key);
      rotateIdempotencyKey();
      clearOrderInFlight();
      showToast(res.replay ? t('ips.resumed') : t('ips.ordered'), 'success');
      const invoiceId = res.invoice_id || res.invoice?.id;
      if (invoiceId) {
        stashIpCheckout({
          invoiceId,
          orgServiceId: res.service_id,
          platformServiceId: res.intent?.service_id || res.platform_service_id,
          // Ordered from a server's Network tab: the paid invoice points back
          // there, where the address will already be attached.
          returnTo: attachToOrgServiceId
            ? `${window.location.pathname}${window.location.search}`
            : null,
        });
        onOrdered?.(res);
        navigate(`/account/invoices/${invoiceId}`);
      } else {
        onOrdered?.(res);
        if (!embedded) navigate(NETWORKING_HREF);
      }
    } catch (err) {
      const detail = formatApiError(err);
      if (/no longer available|hold expired|stock/i.test(detail)) {
        rotateIdempotencyKey();
      }
      if (/already in progress/i.test(detail)) {
        try {
          const existing = await networkingApi.orderByKey(idempotencyKey);
          const invoiceId = existing.org_invoice_id || existing.invoice_id;
          if (invoiceId) {
            showToast(t('ips.otherTab'), 'info');
            navigate(`/account/invoices/${invoiceId}`);
            return;
          }
        } catch { /* fall through */ }
      }
      showToast(detail, 'error');
    } finally {
      clearOrderInFlight();
      setBusy(false);
    }
  }

  if (loading) {
    if (embedded) return html`<div class="mcsh-ips-form-loading" aria-busy="true"></div>`;
    return html`<div class="mcsh-netw mcsh-ips--order"><${PageSkeleton} shape="form" /></div>`;
  }

  const summaryWhere = pool?.geo_label || pool?.name || pool?.slug || t('ips.chooseLocation');
  const summaryPrice = formatPrice(pricing) || '—';
  const sheetClass = embedded ? 'mcsh-ips-sheet mcsh-ips-sheet--embedded' : 'mcsh-ips-sheet';
  // A size picker with one entry is not a choice; the summary line still names it.
  const showSize = !(singleOnly && products.length <= 1);

  return html`
    <div class=${embedded ? 'mcsh-ips-form mcsh-ips-form--embedded' : 'mcsh-netw mcsh-ips--order'}>
      ${!embedded && html`<${BackLink} t=${t} />`}

      <${OpenOrders} t=${t} orders=${openOrders} onCancelled=${(o) => setOpenOrders((prev) => prev.filter((x) => x.id !== o.id))} />

      ${!products.length && html`
        <div class="mcsh-ips-empty">
          <span class="mcsh-ips-empty__mark"><${Icon} name="globe" size=${28} /></span>
          <h2>${t('ips.noProducts')}</h2>
          <p>${t('ips.noProductsBody')}</p>
        </div>
      `}

      ${!!products.length && html`
        <form class=${sheetClass} onSubmit=${submit}>
          ${/* On the tab the sheet is a panel section card and carries its own
               title; embedded in the server's Network tab the surrounding
               card already has one. */ ''}
          ${!embedded && html`
            <div class="mcsh-set-card-title">
              <${Icon} name="plus-circle" size=${16} />
              <h3>${t('ips.orderTitle')}</h3>
            </div>
            <p class="mcsh-set-hint mcsh-ips-sheet__hint">${t('ips.orderSubtitle')}</p>
          `}
          <div class="mcsh-ips-fields">
            <${Field} id="ip-location" label=${t('ips.location')} hint=${t('ips.locationHint')}>
              <${Select}
                id="ip-location"
                class="mcsh-ips-pick"
                value=${poolId}
                options=${locationOptions}
                placeholder=${t('ips.chooseLocation')}
                disabled=${!pools.length}
                onChange=${(value) => { setPoolId(String(value)); setPoolTouched(true); }}
                aria-label=${t('ips.location')}
              />
            <//>
            ${showSize && html`
              <${Field} id="ip-size" label=${t('ips.size')} hint=${t('ips.sizeHint')}>
                <${Select}
                  id="ip-size"
                  class="mcsh-ips-pick"
                  value=${productId}
                  options=${sizeOptions}
                  placeholder=${t('ips.chooseSize')}
                  onChange=${setProductId}
                  aria-label=${t('ips.size')}
                />
              <//>
            `}
            ${pricings.length > 1 && html`
              <${Field} id="ip-billing" label=${t('ips.billingPlan')} hint=${t('ips.billingHint')}>
                <${Select}
                  id="ip-billing"
                  class="mcsh-ips-pick"
                  value=${pricingId}
                  options=${billingOptions}
                  placeholder=${t('ips.chooseBilling')}
                  onChange=${setPricingId}
                  aria-label=${t('ips.billingPlan')}
                />
              <//>
            `}
          </div>

          <div class="mcsh-ips-foot">
            <div class="mcsh-ips-summary">
              <div class="mcsh-ips-summary__copy">
                <span class="mcsh-ips-summary__cidr">/${prefixLen}</span>
                <span class="mcsh-ips-dot" aria-hidden="true"></span>
                <span class="mcsh-ips-summary__where">
                  ${pool && html`<${LocationFlag} pool=${pool} />`}
                  ${summaryWhere}
                </span>
              </div>
              <strong class="mcsh-ips-summary__price">${summaryPrice}</strong>
            </div>

            ${!hasStock && html`<p class="mcsh-ips-stock-warn">${t('ips.noStock')}</p>`}

            <button
              class="mcsh-btn mcsh-btn-accent mcsh-ips-submit"
              type="submit"
              disabled=${busy || peerBusy || !hasStock || !poolId || !pricingId}
            >
              ${busy || peerBusy ? t('ips.ordering') : t('ips.continue')}
            </button>
          </div>
        </form>
      `}
    </div>
  `;
}

// ───────────────────────────────────────────────────────────────── detail

function HostsTable({ t, hosts }) {
  if (!hosts || !hosts.length) return null;
  return html`
    <div class="mcsh-netw-hosts">
      <div class="mcsh-netw-hosts__head">
        <span>${t('ips.colAddress')}</span>
        <span>${t('ips.colRole')}</span>
        <span>${t('ips.colState')}</span>
      </div>
      ${hosts.map((host) => html`
        <div class="mcsh-netw-hosts__row" key=${host.address}>
          <code>${host.address}</code>
          <span class="mcsh-netw-hosts__role">${t(`ips.hostRole.${host.role || 'host'}`)}</span>
          <span class=${`mcsh-netw-hosts__state${host.attached ? ' is-attached' : host.attachable ? ' is-free' : ''}`}>
            ${host.attached ? t('ips.hostAttached') : host.attachable ? t('ips.hostFree') : t('ips.hostReserved')}
          </span>
        </div>
      `)}
    </div>
  `;
}

const ipKey = (id) => `networking:ip:${id}`;

/** An address, what it can be attached to, and its reverse DNS name, read together. */
const loadIp = (id) => Promise.all([
  networkingApi.get(id),
  networkingApi.attachTargets().catch(() => ({ items: [] })),
  networkingApi.getPtr(id).catch(() => ({ hostname: '' })),
]).then(([detail, targs, ptrRow]) => ({
  detail,
  targets: targs.items || [],
  ptr: ptrRow.hostname || detail.ptr_hostname || '',
}));

/** The server an address would be attached to unless the visitor picks another. */
function firstTarget(targets) {
  const first = targets.find((x) => x.module_name === 'container' && !x.has_floating_ip)
    || targets.find((x) => x.module_name === 'container')
    || targets[0];
  return first ? `${first.module_name}:${first.service_id}` : '';
}

/** Read an address ahead of its page, so a press on its row finds it. */
export function warmIp(id) {
  return warm(ipKey(id), () => loadIp(Number(id)));
}

function IpDetail({ t, serviceId }) {
  useDisplayCurrency();
  const id = Number(serviceId);
  const found = useResource(ipKey(id), () => loadIp(id), { words: (err) => formatApiError(err) });
  const row = found.data ? found.data.detail : null;
  const targets = found.data ? found.data.targets : [];
  const error = found.data ? '' : found.error;
  const [ptr, setPtr] = useState(() => found.data?.ptr || '');
  const [targetKey, setTargetKey] = useState(() => firstTarget(targets));
  const [busy, setBusy] = useState(false);
  const [noticeKey, setNoticeKey] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const { confirm, modal: confirmModal } = useConfirm();
  const { servers } = useMyServers({ poll: false });
  // The whole list, not just the servers: the address's own billing row is
  // in it, and that row is what the subscription link and Cancel act on.
  const { items: services } = useServices({ poll: false });
  const subscription = useMemo(() => ipSubscription(services, id), [services, id]);
  const subscriptionId = subscription ? subscription.id : null;
  useEffect(() => {
    if (subscription && canCancel(subscription)) warmCancelPreview(subscription);
  }, [subscriptionId]);

  /** What the form starts from: the name the address resolves to, and the first server it could go to. */
  useEffect(() => {
    if (!found.data) return;
    setPtr(found.data.ptr);
    const keys = found.data.targets.map((x) => `${x.module_name}:${x.service_id}`);
    setTargetKey((now) => (keys.includes(now) ? now : firstTarget(found.data.targets)));
  }, [found.data]);

  /** Read again, and hand the answer to every page that shows this address. */
  async function reload() {
    markStale(IPS.key);
    found.setData(await loadIp(id));
  }

  async function doAttach(e) {
    e.preventDefault();
    if (!targetKey) return;
    const [type, sid] = targetKey.split(':');
    // A container rebinds its ports onto the address and restarts if it is
    // running; that deserves a confirmation the VPS path does not need.
    if (type === 'container') {
      const ok = await confirm({
        title: t('ips.attachConfirmTitle'),
        body: t('ips.attachConfirmBody', { address: row?.cidr || row?.address || '' }),
        confirmLabel: t('ips.attach'),
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const res = await withActionLock(`attach:${id}`, () => networkingApi.attach(id, {
        target_type: type,
        target_service_id: Number(sid),
        is_primary: true,
      }));
      showToast(t('ips.attachedOk'), 'success');
      setNoticeKey(publishNoticeKey(res?.publish));
      await reload();
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function doDetach() {
    const ok = await confirm({
      title: t('ips.detachConfirmTitle'),
      body: t('ips.detachConfirmBody'),
      confirmLabel: t('ips.detach'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await withActionLock(`detach:${id}`, () => networkingApi.detach(id, {}));
      showToast(t('ips.detachedOk'), 'success');
      setNoticeKey(publishNoticeKey(res?.publish));
      await reload();
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function savePtr(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await networkingApi.setPtr(id, { hostname: ptr });
      found.setData((now) => (now ? { ...now, ptr } : now));
      showToast(t('ips.ptrSaved'), 'success');
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return html`
      <div class="mcsh-netw">
        <${BackLink} t=${t} />
        <p class="mcsh-net-error">${error}</p>
      </div>
    `;
  }
  if (!row) {
    return html`<div class="mcsh-netw"><${PageSkeleton} shape="detail" /></div>`;
  }

  const server = attachedServer(row, servers);
  const attached = isAttached(row);
  const block = isBlock(row);
  const targetOptions = targets.map((tg) => ({
    value: `${tg.module_name}:${tg.service_id}`,
    label: String(tg.hostname || tg.resource_uuid || tg.service_id),
    hint: tg.has_floating_ip ? t('ips.hasIp') : '',
  }));
  const billingHref = subscriptionHref(subscription);
  // The same three readings the subscription page's danger zone gives.
  const billingState = subscription ? subscriptionStatus(subscription) : '';
  const cancelHintKey = billingState === 'unpaid'
    ? 'subscriptionDetail.cancelPendingDesc'
    : billingState === 'suspended'
      ? 'subscriptionDetail.cancelSuspendedDesc'
      : 'ips.cancelHint';

  return html`
    <div class="mcsh-netw mcsh-netw--detail">
      <${BackLink} t=${t} />
      <div class="mcsh-netw-hero">
        <span class="mcsh-netw-hero__mark"><${Icon} name=${block ? 'layers' : 'globe'} size=${22} /></span>
        <div class="mcsh-netw-hero__copy">
          <p class="mcsh-netw-hero__kind">${block ? t('ips.subnetTitle') : t('ips.onServerTitle')}</p>
          <div class="mcsh-netw-hero__addr">
            <h2 class="mcsh-netw-hero__cidr"><code>${cidrOf(row)}</code></h2>
            <${CopyButton} t=${t} value=${row.address || cidrOf(row)} />
          </div>
          <div class="mcsh-netw-row__meta">
            <span class="mcsh-netw-chip"><${Icon} name="map" size=${12} />${row.geo_label || row.pool_slug || t('ips.unassigned')}</span>
            ${attached
              ? html`<span class="mcsh-netw-chip is-attached"><${Icon} name="server" size=${12} />${t('ips.attachedToServer', { name: server ? serviceName(server) : `#${row.target_service_id}` })}</span>`
              : block
                ? html`<span class="mcsh-netw-chip"><${Icon} name="layers" size=${12} />${t('ips.hostsSummary', { attached: row.hosts_attached || 0, total: row.hosts_total || 0 })}</span>`
                : html`<span class="mcsh-netw-chip is-free"><${Icon} name="plus-circle" size=${12} />${t('ips.readyToAttach')}</span>`}
            ${row.gateway && html`<span class="mcsh-netw-chip"><${Icon} name="network" size=${12} />${t('ips.gateway', { gateway: row.gateway })}</span>`}
          </div>
        </div>
        <${StatusPill} status=${statusLabel(row)} />
      </div>

      <div class="mcsh-netw-grid">
        <div class="mcsh-netw-grid__main">
          ${!block && html`
            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="server" size=${16} />
                <h3>${t('ips.attachTitle')}</h3>
              </div>
              <p class="mcsh-set-hint">${t('ips.attachHint')}</p>
              ${noticeKey && html`<p class="mcsh-set-hint mcsh-ips-notice" role="status">${t(noticeKey)}</p>`}
              ${attached ? html`
                <div class="mcsh-netw-attached">
                  <div class="mcsh-netw-attached__server">
                    <span class="mcsh-netw-attached__mark"><${Icon} name="server" size=${18} /></span>
                    <div>
                      <strong>${server ? serviceName(server) : `#${row.target_service_id}`}</strong>
                      <span>${row.attached_at ? t('ips.since', { date: shortDate(row.attached_at) }) : t('ips.attached')}</span>
                    </div>
                  </div>
                  <div class="mcsh-netw-attached__actions">
                    ${server && html`
                      <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${serviceHref(server)} onClick=${go(serviceHref(server))}>${t('ips.openServer')}</a>
                    `}
                    <button class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" type="button" disabled=${busy} onClick=${doDetach}>
                      ${t('ips.detach')}
                    </button>
                  </div>
                </div>
              ` : html`
                <form class="mcsh-ips-attach" onSubmit=${doAttach}>
                  <${Field} id="ip-target" label=${t('ips.target')}>
                    <${Select}
                      id="ip-target"
                      class="mcsh-ips-pick"
                      value=${targetKey}
                      options=${targetOptions}
                      placeholder=${t('ips.selectTarget')}
                      disabled=${!targets.length}
                      onChange=${setTargetKey}
                      aria-label=${t('ips.target')}
                    />
                  <//>
                  ${!targets.length && html`<p class="mcsh-ips-field__hint">${t('ips.noServers')}</p>`}
                  <button class="mcsh-btn mcsh-btn-accent" type="submit" disabled=${busy || !targets.length || !targetKey}>
                    ${t('ips.attach')}
                  </button>
                </form>
              `}
            </section>
          `}

          ${block ? html`
            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="layers" size=${16} />
                <h3>${t('ips.hostsTitle')}</h3>
              </div>
              <p class="mcsh-set-hint">${t('ips.hostsHint')}</p>
              <${HostsTable} t=${t} hosts=${row.hosts} />
            </section>
            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="link" size=${16} />
                <h3>${t('ips.ptrTitle')}</h3>
              </div>
              <p class="mcsh-set-hint">${t('ips.ptrBlockHint')}</p>
            </section>
          ` : html`
            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="link" size=${16} />
                <h3>${t('ips.ptrTitle')}</h3>
              </div>
              <p class="mcsh-set-hint">${t('ips.ptrHint')}</p>
              <form class="mcsh-ips-ptr" onSubmit=${savePtr}>
                <label class="mcsh-ips-field">
                  <span class="mcsh-ips-field__label">${t('ips.ptrHostname')}</span>
                  <input
                    class="mcsh-input"
                    maxlength="253"
                    required
                    value=${ptr}
                    onInput=${(e) => setPtr(e.target.value)}
                    placeholder="play.example.com"
                  />
                </label>
                <button class="mcsh-btn mcsh-btn-ghost" type="submit" disabled=${busy || !ptr}>
                  ${t('ips.savePtr')}
                </button>
              </form>
            </section>
          `}
          ${row.address && html`<${IpShield} serviceId=${id} address=${row.address} supportService=${subscription?.id} />`}
        </div>

        <aside class="mcsh-netw-grid__side">
          <section class="mcsh-set-card mcsh-netw-facts">
            <div class="mcsh-set-card-title">
              <${Icon} name="credit-card" size=${16} />
              <h3>${t('ips.billingTitle')}</h3>
            </div>
            <dl class="mcsh-netw-dl">
              <dt>${t('ips.status')}</dt><dd><${StatusPill} status=${statusLabel(row)} /></dd>
              ${row.amount != null && html`<dt>${t('ips.price')}</dt><dd><${MoneyDual} usd=${row.amount} />${cycleSuffix(row.billing_cycle)}</dd>`}
              ${row.next_due_date && html`<dt>${t('ips.nextDue')}</dt><dd>${shortDate(row.next_due_date)}</dd>`}
              ${row.created_at && html`<dt>${t('ips.ordered')}</dt><dd>${shortDate(row.created_at)}</dd>`}
              <dt>${t('ips.location')}</dt><dd>${row.geo_label || row.pool_slug || t('ips.unassigned')}</dd>
              <dt>${t('ips.version')}</dt><dd>IPv${ipFamily(row)}</dd>
            </dl>
            <a class="mcsh-netw-facts__link" href=${billingHref} onClick=${go(billingHref)}>
              <span>${t('ips.viewSubscription')}</span>
              <${Icon} name="chevron-right" size=${14} />
            </a>
          </section>
          ${subscription && canCancel(subscription) && html`
            <section class="mcsh-set-card mcsh-netw-danger">
              <div class="mcsh-set-card-title">
                <${Icon} name="ban" size=${16} />
                <h3>${t('ips.cancelTitle')}</h3>
              </div>
              <p class="mcsh-set-hint">${t(cancelHintKey)}</p>
              <button
                type="button"
                class="mcsh-btn mcsh-btn-danger mcsh-netw-danger__go"
                disabled=${busy}
                onClick=${() => setCancelOpen(true)}
              >
                <${Icon} name="ban" size=${16} />
                <span>${t('ips.cancelSubscription')}</span>
              </button>
            </section>
          `}
          <${WhyPanel} t=${t} compact />
        </aside>
      </div>
      ${confirmModal}
      ${cancelOpen && subscription && html`
        <${CancelModal}
          service=${subscription}
          onClose=${() => setCancelOpen(false)}
          onCancelled=${() => {
            // The address is on its way back to the pool; this view has
            // nothing left to show for it, so the hub takes over.
            showToast(t('ips.cancelledOk'), 'ok');
            markStale(IPS.key);
            navigate(NETWORKING_HREF);
          }}
        />
      `}
    </div>
  `;
}

// ────────────────────────────────────────────────────────────────── entry

/**
 * The Networking tab of `/servers`. `view` and `ip` come from the query
 * (`&view=order`, `&ip=<service id>`); the fixture passes them as props.
 */
/**
 * The purchase sheet for another card to embed. The server Network tab
 * renders it with the server as attach target.
 */
export function IpOrderForm(props) {
  const t = useT('account');
  return html`<${OrderSheet} t=${t} embedded ...${props} />`;
}

export function NetworkingTab({ view, ip }) {
  const t = useT('account');
  if (ip) return html`<${IpDetail} t=${t} serviceId=${ip} />`;
  if (view === 'order') return html`<${OrderSheet} t=${t} />`;
  return html`<${Hub} t=${t} />`;
}

// The former Account pages. Anyone arriving on an old link lands on the tab.

function Redirect({ to }) {
  useEffect(() => {
    navigate(to, { replace: true });
  }, [to]);
  return html`<div class="mcsh-page"><${PageSkeleton} shape="list" /></div>`;
}

export function IpsPage() {
  return html`<${Redirect} to=${NETWORKING_HREF} />`;
}

export function OrderIpPage() {
  return html`<${Redirect} to=${ORDER_HREF} />`;
}

export function IpDetailPage({ serviceId }) {
  return html`<${Redirect} to=${ipHref(serviceId)} />`;
}
