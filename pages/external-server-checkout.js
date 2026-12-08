/**
 * `/products/external-server/purchase`: connect a server hosted elsewhere.
 *
 * The same skeleton as the paid checkout (cycle, name, subdomain, region,
 * summary, terms) with the software step replaced by the two things an
 * external server needs from its owner: the address players would use today,
 * and whether the backend is set up to read PROXY protocol. "Test connection"
 * asks the platform to ping that address before anything is paid for, so a
 * wrong port or a closed firewall is found here rather than after checkout.
 *
 * The product is found by kind, not slug; the page works for any brand that
 * sells one and sends its visitors back to the plans when the brand does not.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { beginSubmit, endSubmit, newIdempotencyKey } from '../lib/billing-guard.js';
import { isLoggedIn } from '../auth.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useBranding } from '../lib/branding.js';
import { currentLanguage, useT } from '../lib/i18n.js';
import { hostPort } from '../lib/format.js';
import { GEYSER_PORT_DEFAULT, GEYSER_PORT_MAX, GEYSER_PORT_MIN, geyserPortBody, geyserPortProblem } from '../lib/geyser-port.js';
import {
  cycleSavingsBadge,
  isProductOutOfStock,
  periodUsd,
  priceFor,
} from '../lib/catalog.js';
import { PERIODS, usePriceStore } from '../lib/pricing.js';
import { refreshServices, watchServices } from '../lib/services-store.js';
import { getQuery, navigate } from '../router.js';
import { locationFlagCode, locationPlace } from '../lib/locations.js';
import { NAMES, NAMES_TTL_MS, suggestionsOf, useExternalProduct } from '../components/plan-card.js';
import { OrderSummaryRows, RecurringNotice } from '../components/order-summary.js';
import { useGlide } from '../lib/panel-glide.js';
import { peek, useResource } from '../lib/panel-resource.js';
import { SERVER_NAME_MAX, SERVER_NAME_MIN, serverNameProblem } from '../lib/server-name.js';
import { beginCheckout, orderPlaced, productItem, viewItem } from '../lib/tag-items.js';

const html = htm.bind(h);

// One DNS label: 3-28 lowercase letters, digits and hyphens, never a hyphen at
// either end. Mirrors app/gameproxy/names.py.
const SUBDOMAIN_RE = /^(?=.{3,28}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const HOST_RE = /^(\[?[0-9a-f:.]+\]?|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)$/i;

const CYCLES = PERIODS.map((row) => ({ value: row.value, label: `checkout.${row.value}` }));

const PERIOD_WORD = {
  weekly: 'checkout.week',
  monthly: 'checkout.month',
  quarterly: 'checkout.threeMonths',
  yearly: 'checkout.year',
};

const MODES = [
  { value: 'minecraft_java', label: 'external.checkout.java', hint: 'external.checkout.javaHint', port: 25565 },
  { value: 'minecraft_bedrock', label: 'external.checkout.bedrock', hint: 'external.checkout.bedrockHint', port: 19132 },
];

const INCLUDED = ['ddos', 'proxy', 'domain', 'list', 'nothing'];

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
 * Split "host:port" pasted into the host box, as people do: `[2001:db8::1]:25565`
 * for IPv6. A bare IPv6 literal is left whole, since its last group could be read
 * as a port.
 */
export function splitHostPort(raw) {
  const value = String(raw || '').trim();
  const bracketed = value.match(/^\[([0-9a-fA-F:.]+)\](?::(\d{1,5}))?$/);
  if (bracketed) return { host: bracketed[1], port: bracketed[2] || null };
  const match = value.match(/^([^:\s[\]]+):(\d{1,5})$/);
  if (match) return { host: match[1], port: match[2] };
  return { host: value, port: null };
}

/** What the probe answer reads as, in one line. */
export function describeProbe(t, probe) {
  if (!probe) return '';
  if (!probe.ok) {
    return t('external.checkout.testFail', { error: probe.error || t('external.checkout.noAnswer') });
  }
  if (probe.players_online != null && probe.players_max != null) {
    return t('external.checkout.testOk', {
      ms: probe.latency_ms ?? '—',
      version: probe.version_name || '—',
      online: probe.players_online,
      max: probe.players_max,
    });
  }
  return t('external.checkout.testOkShort', { ms: probe.latency_ms ?? '—' });
}

/** The regions before they are read: a box for each, the size of a region. */
function RegionsWait() {
  return Array.from({ length: 3 }, (_, i) => html`
    <span class="mcsh-chk__loc mcsh-chk__loc--wait mcsh-skel" key=${i} aria-hidden="true">
      <span class="mcsh-chk__flag"></span>
      <span class="mcsh-chk__loc-body">
        <span class="mcsh-chk__loc-name">&nbsp;</span>
        <span class="mcsh-chk__loc-meta">&nbsp;</span>
      </span>
    </span>
  `);
}

const EXTERNAL_WAIT = ['cycles', 'name', 'sub', 'edition', 'backend', 'region'];
const EXTERNAL_SIDE = ['plan', 'sum', 'inc', 'setup'];

/**
 * The page while the catalogue is read: its head and blocks the size of its
 * steps and panels, so the footer stays where it will be and the form replaces
 * them without moving anything.
 */
function ExternalWait() {
  const t = useT('products');
  return html`
    <div class="mcsh-page-dark">
      <div class="mcsh-wrap mcsh-wrap--xl mcsh-chk">
        <a class="mcsh-legal__back" href="/products" onClick=${go('/products')}>
          <${Icon} name="arrow-left" size=${16} />${t('checkout.backToPlans')}
        </a>
        <div class="mcsh-chk__head">
          <span class="mcsh-chk__badge">
            <${Icon} name="globe" size=${14} />
            <span>${t('external.checkout.badge')}</span>
          </span>
          <h1 class="mcsh-chk__title">${t('external.checkout.heading')}</h1>
          <p class="mcsh-chk__lead">${t('external.checkout.subheadingNoDomain')}</p>
        </div>
        <div class="mcsh-chk__grid" aria-busy="true">
          <div class="mcsh-chk__main">
            <div class="mcsh-chk__card">
              ${EXTERNAL_WAIT.map((size) => html`
                <section class="mcsh-chk__step" key=${size}>
                  <div class=${`mcsh-skel mcsh-chk__wait mcsh-chk__wait--x${size}`}></div>
                </section>
              `)}
            </div>
          </div>
          <aside class="mcsh-chk__side">
            ${EXTERNAL_SIDE.map((size) => html`
              <div class=${`mcsh-chk__panel${size === 'inc' || size === 'setup' ? ' mcsh-chk__panel--tight' : ''}`} key=${size}>
                <div class=${`mcsh-skel mcsh-chk__wait mcsh-chk__wait--x${size}`}></div>
              </div>
            `)}
          </aside>
        </div>
      </div>
    </div>
  `;
}

export function ExternalServerCheckoutPage() {
  const t = useT('products');
  const ts = useT('server');
  const { billingPeriod, setBillingPeriod } = usePriceStore();
  const branding = useBranding();
  const couponsOn = Boolean(branding?.coupons?.enabled);

  // undefined: catalog still answering. null: this brand does not sell one.
  const product = useExternalProduct();
  // Name suggestions, and the regions, come through the cache, so a page opened
  // before draws whole on its first frame and a first visit draws the slots below
  // at the size of what fills them.
  const namesRead = useResource(NAMES.key, NAMES.load, { ttl: NAMES_TTL_MS, words: () => 'failed' });
  const suggestions = suggestionsOf(namesRead.data);
  const namesPending = namesRead.data === null && !namesRead.error;
  const firstName = suggestions[0] || null;
  const regionsRead = useResource('checkout:external-regions', () => api.get('storefront/external-servers/regions', { public: true }), { words: () => 'failed' });
  const [name, setName] = useState(() => String(firstName?.display_name || ''));
  const [subdomain, setSubdomain] = useState(() => String(firstName?.subdomain || '').toLowerCase());
  const [baseDomain, setBaseDomain] = useState(() => String(regionsRead.data?.base_domain || namesRead.data?.base_domain || ''));
  const [refreshing, setRefreshing] = useState(false);
  // A name that came with the page is already being checked on the first frame,
  // so the line that says the result has its place before the answer lands.
  const [check, setCheck] = useState(() => (
    SUBDOMAIN_RE.test(subdomain) ? { state: 'checking', message: '' } : { state: 'idle', message: '' }
  ));
  const namesApplied = useRef(Boolean(firstName));
  const [mode, setMode] = useState('minecraft_java');
  const [bridge, setBridge] = useState(false);
  const [geyserPort, setGeyserPort] = useState(String(GEYSER_PORT_DEFAULT));
  const [host, setHost] = useState('');
  const [port, setPort] = useState('25565');
  const [portTouched, setPortTouched] = useState(false);
  const [proxyProtocol, setProxyProtocol] = useState(false);
  const regions = regionsRead.data ? (Array.isArray(regionsRead.data.regions) ? regionsRead.data.regions : []) : (regionsRead.error ? [] : null);
  const [pickedRegion, setPickedRegion] = useState('');
  const setRegionId = setPickedRegion;
  const defaultRegion = regionsRead.data?.default_region_id ?? (regions || [])[0]?.id;
  const regionId = (regions || []).some((r) => String(r.id) === pickedRegion)
    ? pickedRegion
    : (defaultRegion != null ? String(defaultRegion) : '');
  const [probe, setProbe] = useState(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState('');
  const [agreed, setAgreed] = useState(true);
  const [couponCode, setCouponCode] = useState('');
  const [coupon, setCoupon] = useState(null);
  const [couponError, setCouponError] = useState('');
  const [couponBusy, setCouponBusy] = useState(false);
  const viewed = useRef(false);
  const began = useRef(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const debounce = useRef(null);
  // A press that tests the connection, or reveals a note, slides what is under it into place.
  useGlide({ root: '.mcsh-chk' });

  const query = getQuery();
  useEffect(() => {
    if (query.billing) setBillingPeriod(query.billing);
  }, [query.billing]);

  useEffect(() => {
    const base = regionsRead.data?.base_domain || namesRead.data?.base_domain;
    if (base) setBaseDomain((now) => now || String(base));
  }, [regionsRead.data, namesRead.data]);

  useEffect(() => {
    setCoupon(null);
    setCouponError('');
  }, [billingPeriod]);

  // The suggested name fills the two fields once, and a visitor who has already
  // typed keeps what they typed.
  useEffect(() => {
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

  // A new address is a new answer; the old verdict must not stay on screen.
  useEffect(() => {
    setProbe(null);
    setProbeError('');
  }, [host, port, mode]);

  function chooseMode(next) {
    setMode(next);
    if (next === 'minecraft_bedrock') setProxyProtocol(false);
    if (!portTouched) setPort(String(MODES.find((m) => m.value === next)?.port || 25565));
  }

  function onHostInput(value) {
    const parts = splitHostPort(value);
    setHost(parts.host);
    if (parts.port) {
      setPort(parts.port);
      setPortTouched(true);
    }
  }

  const hostValue = host.trim().toLowerCase();
  const portNumber = Number(port);
  const backendValid = HOST_RE.test(hostValue) && Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535;
  const geyserOn = bridge && mode !== 'minecraft_bedrock';
  const geyserProblem = geyserOn ? geyserPortProblem(geyserPort, port) : '';

  async function testConnection() {
    if (!backendValid || probing) return;
    if (!isLoggedIn()) {
      const next = window.location.pathname + window.location.search;
      navigate('/login?next=' + encodeURIComponent(next));
      return;
    }
    setProbing(true);
    setProbeError('');
    try {
      const res = await api.post('storefront/external-servers/probe', {
        upstream_host: hostValue,
        upstream_port: portNumber,
        mode,
        proxy_protocol: proxyProtocol,
      });
      setProbe(res?.probe || null);
    } catch (err) {
      setProbeError(formatApiError(err) || t('external.checkout.testFailed'));
    } finally {
      setProbing(false);
    }
  }

  const applyCoupon = async () => {
    const code = couponCode.trim();
    if (!code || !product || !pricing) return;
    setCouponBusy(true);
    setCouponError('');
    try {
      const out = await api.get(`storefront/coupons/preview?code=${encodeURIComponent(code)}&org_product_id=${product.id}&org_pricing_id=${pricing.id}`);
      if (out?.valid) setCoupon(out);
      else setCouponError(out?.message || t('checkout.couponInvalid'));
    } catch (err) {
      setCouponError(formatApiError(err) || t('checkout.couponInvalid'));
    } finally {
      setCouponBusy(false);
    }
  };

  useEffect(() => {
    if (!product || viewed.current) return;
    viewed.current = true;
    const row = priceFor(product, billingPeriod);
    viewItem(productItem(product, { price: periodUsd(product, billingPeriod) }), row?.currency);
  }, [product]);

  if (product === undefined) return html`<${ExternalWait} />`;
  if (product === null) {
    navigate('/products', { replace: true });
    return html`<${ExternalWait} />`;
  }

  const soldOut = isProductOutOfStock(product);
  const pricing = priceFor(product, billingPeriod);
  const priceUsd = periodUsd(product, billingPeriod);
  const periodWord = t(PERIOD_WORD[billingPeriod] || 'checkout.month');
  const suffix = baseDomain ? `.${baseDomain}` : '';
  const checkTone = { available: 'is-ok', taken: 'is-bad', invalid: 'is-bad' }[check.state] || '';
  const nameProblem = serverNameProblem(name);
  const isBedrock = mode === 'minecraft_bedrock';
  const regionRows = regions || [];
  const regionChosen = regionRows.some((r) => String(r.id) === String(regionId));
  const formReady = Boolean(pricing) && regions !== null;

  const startTracking = () => {
    if (began.current || !pricing) return;
    began.current = true;
    beginCheckout({
      items: [productItem(product, { price: priceUsd })],
      value: coupon ? Number(coupon.amount_after) : priceUsd,
      currency: pricing.currency,
      coupon: coupon?.code,
    });
  };

  async function submit(e) {
    e.preventDefault();
    startTracking();
    setError('');
    if (!formReady) return setError(t('checkout.waitingToCreate', { defaultValue: 'Loading..' }));
    if (!isLoggedIn()) {
      const next = window.location.pathname + window.location.search;
      navigate('/login?next=' + encodeURIComponent(next));
      return;
    }
    if (!name.trim()) return setError(t('external.checkout.nameRequired'));
    if (nameProblem) {
      return setError(ts(`nameRule.${nameProblem}`, { min: SERVER_NAME_MIN, max: SERVER_NAME_MAX }));
    }
    const value = subdomain.trim().toLowerCase();
    if (!value || check.state !== 'available') return setError(t('external.checkout.subdomainRequired'));
    if (!backendValid) return setError(t('external.checkout.backendRequired'));
    if (geyserProblem) return setError(t(`external.checkout.geyserPortProblem.${geyserProblem}`));
    if (!regionChosen) return setError(t('external.checkout.regionRequired'));
    if (soldOut) return setError(t('checkout.outOfStockNotice', { defaultValue: 'This plan is out of stock. Pick another plan to continue.' }));
    if (!pricing) return setError(t('checkout.periodUnavailable'));

    const lock = `order:${product.id}:${pricing.id}`;
    if (!beginSubmit(lock)) return;
    setBusy(true);
    try {
      const placed = await api.post('storefront/order', {
        org_product_id: product.id,
        org_pricing_id: pricing.id,
        hostname: name.trim(),
        accepted_terms: agreed,
        terms_url: '/tos',
        coupon_code: coupon?.code || undefined,
        config: {
          subdomain: value,
          mode,
          bedrock_bridge: geyserOn,
          geyser_port: geyserPortBody(bridge, isBedrock, geyserPort),
          upstream_host: hostValue,
          upstream_port: portNumber,
          proxy_protocol: !isBedrock && proxyProtocol,
          location_id: Number(regionId),
          display_name: name.trim(),
        },
      }, { idempotencyKey: newIdempotencyKey('order', `${product.id}:${pricing.id}`) });
      watchServices();
      refreshServices();
      orderPlaced(placed, {
        items: [productItem(product, { price: priceUsd })],
        currency: pricing.currency,
        coupon: coupon?.code,
        source: 'external_server',
      });
      if (placed?.requires_payment === false) {
        navigate(placed?.service_id ? `/external-servers/${placed.service_id}` : '/servers?tab=external', { replace: true });
        return;
      }
      const invoiceId = placed?.invoice_id ?? placed?.invoice?.id;
      navigate(invoiceId ? `/account/invoices/${invoiceId}` : '/account/invoices', { replace: true });
    } catch (err) {
      setError(formatApiError(err) || t('checkout.failedCreateSubscription'));
    } finally {
      setBusy(false);
      endSubmit(lock);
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
            <${Icon} name="globe" size=${14} />
            <span>${t('external.checkout.badge')}</span>
          </span>
          <h1 class="mcsh-chk__title">${t('external.checkout.heading')}</h1>
          <p class="mcsh-chk__lead">
            ${baseDomain
              ? t('external.checkout.subheading', { domain: baseDomain })
              : t('external.checkout.subheadingNoDomain')}
          </p>
        </div>

        <form class="mcsh-chk__grid" onSubmit=${submit} onInput=${startTracking} onChange=${startTracking} onClick=${startTracking}>
          <div class="mcsh-chk__main">
            <div class="mcsh-chk__card">
              <section class="mcsh-chk__step">
                <${StepHead} n=${1}>${t('checkout.billingCycle')}<//>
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
                        ${cycleSavingsBadge(product, cycle.value)
                          && html`<span class="mcsh-chk__save">${cycleSavingsBadge(product, cycle.value)}</span>`}
                      </button>
                    `,
                  )}
                </div>
              </section>

              <section class="mcsh-chk__step">
                <${StepHead} n=${2}>${t('checkout.billingCycleLabel1')}<//>
                <div class="mcsh-chk__name-meta">
                  <span class=${nameProblem && name.trim() ? 'mcsh-chk__name-bad' : ''}>
                    ${nameProblem && name.trim()
                      ? ts(`nameRule.${nameProblem}`, { min: SERVER_NAME_MIN, max: SERVER_NAME_MAX })
                      : t('checkout.serverNameChars', { count: name.length })}
                  </span>
                  <button type="button" class="mcsh-chk__refresh" disabled=${refreshing} onClick=${refreshNames}>
                    <${Icon} name="refresh-cw" size=${11} />${t('checkout.refreshNames')}
                  </button>
                </div>
                <input
                  class="mcsh-input"
                  type="text"
                  maxlength=${SERVER_NAME_MAX}
                  placeholder=${t('checkout.serverNamePlaceholder')}
                  value=${name}
                  onInput=${(e) => setName(e.target.value)}
                />
                ${(suggestions.length > 0 || namesPending) && html`
                  <div class="mcsh-chk__chips">
                    ${namesPending
                      ? [5.5, 7, 6, 7.5, 6.5].map((width, i) => html`
                          <span class="mcsh-chk__chip mcsh-chk__chip--wait mcsh-skel" key=${i} style=${`width:${width}rem`}>&nbsp;</span>
                        `)
                      : suggestions.map((row) => {
                          const label = row.display_name || row.subdomain;
                          const on = name === row.display_name;
                          return html`
                            <button type="button" key=${row.subdomain || label} class=${`mcsh-chk__chip${on ? ' is-on' : ''}`} onClick=${() => applySuggestion(row)}>
                              ${label}
                            </button>
                          `;
                        })}
                  </div>
                `}
              </section>

              <section class="mcsh-chk__step">
                <${StepHead} n=${3}>${t('checkout.billingCycleLabel2')}<//>
                <div class="mcsh-chk__sub">
                  <div class=${`mcsh-chk__sub-wrap ${checkTone}`}>
                    <input
                      class="mcsh-input"
                      type="text"
                      maxlength="28"
                      placeholder=${t('checkout.subdomainPlaceholder')}
                      value=${subdomain}
                      onInput=${(e) => setSubdomain(e.target.value.toLowerCase().replace(/[\s_.]+/g, '-').replace(/[^a-z0-9-]/g, ''))}
                    />
                    ${check.state === 'available' && html`
                      <span class="mcsh-chk__sub-icon is-ok"><${Icon} name="check-circle" size=${14} /></span>
                    `}
                  </div>
                  ${suffix && html`<span class="mcsh-chk__suffix">${suffix}</span>`}
                </div>
                <p class=${`mcsh-chk__avail ${checkTone}`}>${check.message || '\u00a0'}</p>
                <p class="mcsh-chk__hint">${t('external.checkout.subdomainHint')}</p>
              </section>

              <section class="mcsh-chk__step">
                <${StepHead} n=${4}>${t('external.checkout.edition')}<//>
                <div class="mcsh-chk__modes">
                  ${MODES.map((row) => html`
                    <label key=${row.value} class=${`mcsh-chk__mode${mode === row.value ? ' is-on' : ''}`}>
                      <input type="radio" name="mcsh-ext-mode" checked=${mode === row.value} onChange=${() => chooseMode(row.value)} />
                      <span>
                        <strong>${t(row.label)}</strong>
                        <small>${t(row.hint)}</small>
                      </span>
                    </label>
                  `)}
                </div>
                ${!isBedrock && html`
                  <label class="mcsh-chk__check mcsh-ext-check">
                    <input type="checkbox" checked=${bridge} onChange=${(e) => setBridge(e.target.checked)} />
                    <span>
                      <strong>${t('external.checkout.geyserSameAddress')}</strong>
                      <small>${t('external.checkout.geyserSameAddressHint')}</small>
                    </span>
                  </label>
                  ${bridge && html`
                    <div class="mcsh-ext-geyser">
                      <label class="mcsh-chk__hint mcsh-ext-geyser__label" for="mcsh-ext-geyser-port">${t('external.checkout.geyserPort')}</label>
                      <input
                        id="mcsh-ext-geyser-port"
                        class="mcsh-input mcsh-ext-geyser__port"
                        type="number"
                        min=${GEYSER_PORT_MIN}
                        max=${GEYSER_PORT_MAX}
                        inputmode="numeric"
                        aria-invalid=${geyserProblem ? 'true' : 'false'}
                        aria-describedby="mcsh-ext-geyser-port-hint"
                        value=${geyserPort}
                        onInput=${(e) => setGeyserPort(e.target.value)}
                      />
                      <p id="mcsh-ext-geyser-port-hint" class="mcsh-chk__hint">${t('external.checkout.geyserPortHint')}</p>
                      ${geyserProblem && html`<p class="mcsh-chk__avail is-bad" role="alert">${t(`external.checkout.geyserPortProblem.${geyserProblem}`)}</p>`}
                    </div>
                  `}
                `}
              </section>

              <section class="mcsh-chk__step">
                <${StepHead} n=${5}>${t('external.checkout.backend')}<//>
                <p class="mcsh-chk__hint">${t('external.checkout.backendHint')}</p>
                <div class="mcsh-ext-backend">
                  <input
                    class="mcsh-input mcsh-ext-backend__host"
                    type="text"
                    maxlength="253"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder=${t('external.checkout.hostPlaceholder')}
                    value=${host}
                    onInput=${(e) => onHostInput(e.target.value)}
                  />
                  <input
                    class="mcsh-input mcsh-ext-backend__port"
                    type="number"
                    min="1"
                    max="65535"
                    inputmode="numeric"
                    aria-label=${t('external.checkout.port')}
                    value=${port}
                    onInput=${(e) => { setPort(e.target.value); setPortTouched(true); }}
                  />
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-ghost mcsh-ext-backend__test"
                    disabled=${!backendValid || probing}
                    onClick=${testConnection}
                  >
                    ${probing
                      ? html`<${Icon} name="loader" size=${14} class="mcsh-spin-icon" /> ${t('external.checkout.testing')}`
                      : html`<${Icon} name="activity" size=${14} /> ${t('external.checkout.testConnection')}`}
                  </button>
                </div>
                ${probe && html`
                  <p class=${`mcsh-chk__avail ${probe.ok ? 'is-ok' : 'is-bad'}`}>${describeProbe(t, probe)}</p>
                `}
                ${probeError && html`<p class="mcsh-chk__avail is-bad">${probeError}</p>`}

                <label class=${`mcsh-chk__check mcsh-ext-check${isBedrock ? ' is-disabled' : ''}`}>
                  <input
                    type="checkbox"
                    checked=${!isBedrock && proxyProtocol}
                    disabled=${isBedrock}
                    onChange=${(e) => setProxyProtocol(e.target.checked)}
                  />
                  <span>
                    <strong>${t('external.checkout.proxyProtocol')}</strong>
                    <small>${isBedrock ? t('external.checkout.proxyProtocolBedrock') : t('external.checkout.proxyProtocolHint')}</small>
                  </span>
                </label>
              </section>

              <section class="mcsh-chk__step">
                <${StepHead} n=${6}>${t('external.checkout.region')}<//>
                <p class="mcsh-chk__hint">${t('external.checkout.regionHint')}</p>
                ${regions === null
                  ? html`<div class="mcsh-chk__locs"><${RegionsWait} /></div>`
                  : regionRows.length === 0
                    ? html`<p class="mcsh-alert mcsh-alert--error">${t('external.checkout.regionNone')}</p>`
                    : html`
                      <div class="mcsh-chk__locs">
                        ${regionRows.map((loc) => {
                          const on = String(regionId) === String(loc.id);
                          const code = locationFlagCode(loc);
                          const flag = flagSrc(code);
                          return html`
                            <button type="button" key=${loc.id} class=${`mcsh-chk__loc${on ? ' is-on' : ''}`} onClick=${() => setRegionId(String(loc.id))}>
                              <span class="mcsh-chk__flag" aria-hidden="true">
                                ${flag ? html`<img src=${flag} alt="" width="16" height="12" />` : code || loc.name || ''}
                              </span>
                              <span class="mcsh-chk__loc-body">
                                <span class="mcsh-chk__loc-name">${locationPlace(loc, currentLanguage()) || loc.code}</span>
                                <span class="mcsh-chk__loc-meta">${t('external.checkout.regionEdges', { count: loc.nodes || 0 })}</span>
                              </span>
                              ${on && html`<span class="mcsh-chk__pick"><${Icon} name="check-circle" size=${12} /></span>`}
                            </button>
                          `;
                        })}
                      </div>
                    `}
              </section>
            </div>
          </div>

          <aside class="mcsh-chk__side">
            <div class="mcsh-chk__panel">
              <div class="mcsh-chk__plan-head">
                <span class="mcsh-chk__plan-ico"><${Icon} name="globe" size=${18} /></span>
                <div>
                  <h3 class="mcsh-chk__plan-name">${product.name || t('external.title')}</h3>
                  <p class="mcsh-chk__plan-sub">${t('external.subtitle')}</p>
                </div>
              </div>
              <ul class="mcsh-chk__specs">
                <li>
                  <${Icon} name="link" size=${15} />
                  <span>${subdomain.trim() && suffix ? `${subdomain.trim()}${suffix}` : t('external.subdomain')}</span>
                </li>
                <li>
                  <${Icon} name="server" size=${15} />
                  <span>${backendValid ? hostPort(hostValue, portNumber) : t('external.checkout.backend')}</span>
                </li>
                <li>
                  <${Icon} name="shield" size=${15} />
                  <span>${t('checkout.ddosProtection')}</span>
                  <em>${t('checkout.included_label')}</em>
                </li>
                <li>
                  <${Icon} name="pin" size=${15} />
                  <span>${regionRows.find((r) => String(r.id) === String(regionId))?.name || t('external.checkout.region')}</span>
                </li>
              </ul>
            </div>

            <div class="mcsh-chk__panel">
              <h3 class="mcsh-chk__kicker">${t('checkout.orderSummary')}</h3>
              <${OrderSummaryRows} subtotalUsd=${priceUsd} coupon=${coupon} periodWord=${periodWord} />
              ${couponsOn && html`
                <div class="mcsh-chk__coupon">
                  ${coupon
                    ? html`
                      <p class="mcsh-chk__coupon-applied">
                        <${Icon} name="check-circle" size=${14} />
                        <span>${t('checkout.couponApplied', { code: coupon.code })}</span>
                        <button type="button" class="mcsh-btn mcsh-btn-quiet" onClick=${() => { setCoupon(null); setCouponCode(''); setCouponError(''); }}>${t('checkout.couponRemove')}</button>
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

              <label class="mcsh-chk__terms">
                <input type="checkbox" checked=${agreed} onChange=${(e) => setAgreed(e.target.checked)} />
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

              <${RecurringNotice} usd=${priceUsd} periodWord=${periodWord} />

              ${soldOut && html`<p class="mcsh-alert mcsh-alert--error">${t('checkout.outOfStockNotice', { defaultValue: 'This plan is out of stock. Pick another plan to continue.' })}</p>`}

              <button
                type="submit"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-chk__cta"
                disabled=${busy || !agreed || soldOut || !formReady}
              >
                ${busy
                  ? t('checkout.processing')
                  : !formReady
                    ? t('checkout.waitingToCreate', { defaultValue: 'Loading..' })
                    : html`<${Fragment}><${Icon} name="globe" size=${16} />${t('external.checkout.connectCta')}<//>`}
              </button>
              ${error && html`<p class="mcsh-alert mcsh-alert--error">${error}</p>`}
            </div>

            <div class="mcsh-chk__panel mcsh-chk__panel--tight">
              <h3 class="mcsh-chk__kicker">${t('checkout.whatsIncluded')}</h3>
              <ul class="mcsh-chk__included">
                <li>
                  <${Icon} name="check-circle" size=${12} />
                  <span>${baseDomain ? t('external.checkout.included.subdomain', { domain: baseDomain }) : t('external.subdomain')}</span>
                </li>
                ${INCLUDED.map((key) => html`
                  <li key=${key}>
                    <${Icon} name="check-circle" size=${12} />
                    <span>${t(`external.checkout.included.${key}`)}</span>
                  </li>
                `)}
              </ul>
            </div>

            <div class="mcsh-chk__panel mcsh-chk__panel--tight">
              <h3 class="mcsh-chk__kicker">${t('external.checkout.setupTitle')}</h3>
              <ul class="mcsh-ext-setup">
                <li>${t('external.checkout.setupNoSession')}</li>
                <li>${t('external.checkout.setupPaper')}</li>
                <li>${t('external.checkout.setupVelocity')}</li>
                <li>${t('external.checkout.setupFirewall')}</li>
              </ul>
            </div>
          </aside>
        </form>
      </div>
    </div>
  `;
}
