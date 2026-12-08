/**
 * Object Storage for the MCServerHost client area: the product at
 * /object-storage, the customer's services at /account/object-storage, and
 * each service's panel at /account/object-storage/:id/:tab.
 *
 * The order goes through the storefront's order flow like any platform-linked
 * product. Everything after it reads the org portal's Object Storage API
 * (`portal/object-storage/...`), which has the shapes of the coritan.com
 * client API.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import { useResource } from '../lib/panel-resource.js';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { isLoggedIn } from '../auth.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { navigate } from '../router.js';
import { showToast } from '../components/toast.js';
import { PageSkeleton } from '../components/skeleton.js';
import { Alert, CopyValue, EmptyState, ErrorState, Field, StatusPill } from '../components/ui.js';
import { Select } from '../components/select.js';
import { Turnstile } from '../components/turnstile.js';
import { Card, CodeBlock, FreeList, RateList, problemText, regionId, useRegions, useServiceSummary } from '../components/object-storage-parts.js';
import { turnstileSiteKey, useBranding } from '../lib/branding.js';
import { bytes, cycleLabel, shortDate } from '../lib/format.js';
import { useDisplayCurrency } from '../lib/display-currency.js';
import { rowPrice } from '../lib/pricing.js';
import { getIdempotencyKey, rotateIdempotencyKey } from '../lib/ip-order-session.js';
import { beginCheckout, orderPlaced, productItem } from '../lib/tag-items.js';
import { buildTitle, setDocumentMeta } from '../lib/seo.js';
import {
  findOrderedService, firstBucketProblem, isObjectStorageProduct, isSettingUp, listCommand, pricingOf, storageApi, storageRead, termsOf,
} from '../lib/object-storage-api.js';
import { BucketsTab } from './object-storage-buckets.js';
import { KeysTab, UsageTab } from './object-storage-access.js';

const html = htm.bind(h);

const TABS = ['overview', 'buckets', 'keys', 'usage'];
const BASE = '/account/object-storage';

/** The product the brand sells: the storage category first, then the whole catalogue. */
async function findProduct() {
  const wanted = (data) => (data.products || data || []).find(isObjectStorageProduct);
  const first = wanted(await api.get('storefront/products?category=storage', { public: true }));
  if (first) return first;
  return wanted(await api.get('storefront/products?per_page=200', { public: true })) || null;
}

// ------------------------------------------------------------ the product

export function ObjectStoragePlansPage() {
  const t = useT('account');
  useDisplayCurrency();
  const [product, setProduct] = useState(undefined);
  const [owned, setOwned] = useState(0);
  const [locationId, setLocationId] = useState('');
  const [bucket, setBucket] = useState('');
  const [busy, setBusy] = useState(false);
  const [captcha, setCaptcha] = useState('');
  const signedIn = isLoggedIn();
  const branding = useBranding();
  const regions = useRegions(signedIn);

  useEffect(() => {
    findProduct().then(setProduct).catch((err) => { showToast(formatApiError(err), 'error'); setProduct(null); });
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    storageApi.services().then((r) => setOwned((r.items || []).length)).catch(() => {});
  }, [signedIn]);

  useEffect(() => {
    if (regions && regions.length && locationId === '') setLocationId(String(regionId(regions[0])));
  }, [regions]);

  const pricing = pricingOf(product);
  const free = Boolean(pricing) && Number(pricing.price) === 0;
  const captchaRequired = free && signedIn && Boolean(turnstileSiteKey(branding));
  const typed = bucket.trim().toLowerCase();
  const problem = firstBucketProblem(typed);

  async function order() {
    if (!signedIn) {
      navigate(`/login?next=${encodeURIComponent('/object-storage')}`);
      return;
    }
    if (!product || !pricing || locationId === '' || problem) return;
    if (captchaRequired && !captcha) {
      showToast(t('objectStorage.completeCheck', { defaultValue: 'Complete the check to continue' }), 'error');
      return;
    }
    setBusy(true);
    try {
      const params = new URLSearchParams({ org_product_id: String(product.id), org_pricing_id: String(pricing.id), hostname: String(product.slug || 'object-storage').slice(0, 63) });
      const config = { location_id: Number(locationId) };
      if (typed) config.bucket_name = typed;
      const items = [productItem(product, { price: Number(pricing.price), category: 'object_storage' })];
      if (!free) beginCheckout({ items, value: Number(pricing.price), currency: pricing.currency });
      const res = await api.post(`storefront/order?${params.toString()}`, { config, accepted_terms: true, terms_url: '/tos', turnstile_token: captcha || undefined }, { idempotencyKey: getIdempotencyKey() });
      rotateIdempotencyKey();
      orderPlaced(res, { items, currency: pricing.currency, source: 'object_storage' });
      if (res.requires_payment === false) {
        showToast(t('objectStorage.order.done', { defaultValue: 'We are setting up your storage' }));
        const portalId = await findOrderedService(res.service_id);
        navigate(portalId ? `${BASE}/${portalId}/overview` : BASE);
        return;
      }
      navigate(`/account/invoices/${res.invoice_id}`);
    } catch (err) {
      showToast(formatApiError(err) || t('objectStorage.order.failed', { defaultValue: 'The order failed' }), 'error');
    } finally {
      setBusy(false);
    }
  }

  const terms = termsOf(product);
  const regionOptions = (regions || []).map((r) => ({ value: String(regionId(r)), label: `${r.name || r.code}${r.country_code ? ` (${r.country_code})` : ''}` }));

  return html`
    <div class="mcsh-acct mcsh-ips mcsh-os-page">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div class="mcsh-ips-hero">
          <div>
            <p class="mcsh-ips-kicker">${t('objectStorage.kicker', { defaultValue: 'Object Storage' })}</p>
            <h1 class="mcsh-ips-title">${t('objectStorage.plansTitle', { defaultValue: 'Object Storage' })}</h1>
            <p class="mcsh-ips-lede">${t('objectStorage.plansLede', { defaultValue: 'S3-compatible storage for backups, media and static files. Create buckets, issue access keys and manage files from your account.' })}</p>
          </div>
          ${owned > 0 && html`<a class="mcsh-btn mcsh-btn-ghost" href=${BASE} onClick=${go(BASE)}>${t('objectStorage.yourServices', { defaultValue: 'Your Object Storage' })}</a>`}
        </div>
        ${product === undefined ? html`<div><${PageSkeleton} shape="list" /></div>` : product === null ? html`
          <${EmptyState} icon="hard-drive" title=${t('objectStorage.notOnSale', { defaultValue: 'Object Storage is not available here yet.' })} />
        ` : html`
          <${Card} icon="receipt" title=${t('objectStorage.pricing.title', { defaultValue: 'What it costs' })}
            hint=${t('objectStorage.pricing.hint', { defaultValue: 'We add up what you store and request during the month, and show the total on your invoice.' })}>
            ${pricing && Number(pricing.price) > 0
              ? html`<p><strong>${rowPrice(pricing)}</strong> / ${cycleLabel(pricing.billing_cycle)} ${t('objectStorage.pricing.fee', { defaultValue: 'plan fee' })}</p>`
              : html`<p>${t('objectStorage.pricing.noFee', { defaultValue: 'No monthly fee. You pay for what you use.' })}</p>`}
            <${RateList} terms=${terms} />
            <${FreeList} terms=${terms} />
          <//>
          <${Card} icon="hard-drive" title=${t('objectStorage.order.title', { defaultValue: 'Create your storage' })}>
            ${signedIn ? html`
              <div class="mcsh-ips-field">
                <span class="mcsh-ips-field__label" id="mcsh-os-region-label">${t('objectStorage.order.region', { defaultValue: 'Region' })}</span>
                ${regions === null ? html`<div class="mcsh-quiet">${t('objectStorage.loading', { defaultValue: 'Loading…' })}</div>` : regions.length === 0 ? html`
                  <${Alert} tone="warn">${t('objectStorage.order.noRegions', { defaultValue: 'No region is available right now. Try again later.' })}<//>
                ` : html`
                  <${Select} value=${locationId} onChange=${(v) => setLocationId(String(v))} options=${regionOptions} aria-label=${t('objectStorage.order.region', { defaultValue: 'Region' })} />
                  <p class="mcsh-ips-field__hint">${t('objectStorage.order.regionHint', { defaultValue: 'Your buckets live in this region. You can add buckets in other regions later.' })}</p>
                `}
              </div>
            ` : html`<p class="mcsh-quiet">${t('objectStorage.order.signInRegions', { defaultValue: 'Sign in to choose a region.' })}</p>`}
            <${Field} label=${t('objectStorage.order.firstBucket', { defaultValue: 'First bucket (optional)' })} id="mcsh-os-first-bucket"
              error=${problemText(t, problem)} hint=${t('objectStorage.order.bucketHint', { defaultValue: 'Lowercase letters, digits, hyphens and dots. We add your account prefix to the front.' })}>
              <input id="mcsh-os-first-bucket" class="mcsh-input mcsh-mono" placeholder="assets" maxlength="48" autocomplete="off" spellcheck="false"
                aria-invalid=${problem ? 'true' : 'false'} value=${bucket} onInput=${(e) => setBucket(e.target.value)} />
            <//>
            ${captchaRequired && html`<${Turnstile} onToken=${(tok) => setCaptcha(tok || '')} />`}
            <p class="mcsh-ips-field__hint">
              ${t('objectStorage.order.terms', { defaultValue: 'By ordering you agree to the Terms of Service.' })}
              ${' '}<a href="/tos" onClick=${go('/tos')}>${t('objectStorage.order.readTerms', { defaultValue: 'Read the terms' })}</a>
            </p>
            <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy || !pricing || (signedIn && (locationId === '' || Boolean(problem) || (captchaRequired && !captcha)))} onClick=${order}>
              ${!signedIn ? t('objectStorage.order.signIn', { defaultValue: 'Sign in to order' }) : busy ? t('objectStorage.order.creating', { defaultValue: 'Creating…' }) : t('objectStorage.order.submit', { defaultValue: 'Create Object Storage' })}
            </button>
          <//>
        `}
      </div>
    </div>
  `;
}

// ------------------------------------------------------------- list page

/** The services while their answer is out: the page's own words and a table at its size. */
function ServicesSkeleton({ t }) {
  return html`
    <div class="mcsh-acct mcsh-ips mcsh-os-page" key="wait" aria-busy="true">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div><a class="mcsh-acct-back" href="/account" onClick=${go('/account')}><${Icon} name="chevron-left" size=${16} /><span>${t('objectStorage.backToAccount', { defaultValue: 'Back to Account' })}</span></a></div>
        <div class="mcsh-ips-hero">
          <div>
            <p class="mcsh-ips-kicker">${t('objectStorage.kicker', { defaultValue: 'Object Storage' })}</p>
            <h1 class="mcsh-ips-title">${t('objectStorage.title', { defaultValue: 'Object Storage services' })}</h1>
          </div>
          <a class="mcsh-btn mcsh-btn-accent" href="/object-storage" onClick=${go('/object-storage')}>${t('objectStorage.orderNew', { defaultValue: 'Order Object Storage' })}</a>
        </div>
        <div class="mcsh-skel mcsh-os-table--wait"></div>
      </div>
    </div>
  `;
}

export function ObjectStorageServicesPage() {
  const t = useT('account');
  const read = useResource(storageRead.services.key, storageRead.services.load, {
    words: (err) => formatApiError(err) || 'Could not load',
  });
  const items = read.data ? (read.data.items || []) : null;
  const error = items ? '' : read.error;

  useEffect(() => {
    setDocumentMeta({ title: buildTitle(t('objectStorage.title', { defaultValue: 'Object Storage services' })), robots: 'noindex' });
  }, []);
  const waiting = Boolean(items) && items.some((s) => isSettingUp(s.status));
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(read.reload, 5000);
    return () => clearInterval(timer);
  }, [waiting]);

  if (error) return html`<div class="mcsh-acct mcsh-os-page"><div class="mcsh-wrap mcsh-acct-wrap"><${ErrorState} message=${error} onRetry=${read.reload} /></div></div>`;
  if (!items) return html`<${ServicesSkeleton} t=${t} />`;

  return html`
    <div class="mcsh-acct mcsh-ips mcsh-os-page" key="page">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div><a class="mcsh-acct-back" href="/account" onClick=${go('/account')}><${Icon} name="chevron-left" size=${16} /><span>${t('objectStorage.backToAccount', { defaultValue: 'Back to Account' })}</span></a></div>
        <div class="mcsh-ips-hero">
          <div>
            <p class="mcsh-ips-kicker">${t('objectStorage.kicker', { defaultValue: 'Object Storage' })}</p>
            <h1 class="mcsh-ips-title">${t('objectStorage.title', { defaultValue: 'Object Storage services' })}</h1>
          </div>
          <a class="mcsh-btn mcsh-btn-accent" href="/object-storage" onClick=${go('/object-storage')}>${t('objectStorage.orderNew', { defaultValue: 'Order Object Storage' })}</a>
        </div>
        <h2 class="mcsh-sr-only">${t('objectStorage.listHeading', { defaultValue: 'Your services' })}</h2>
        ${items.length === 0 ? html`
          <${EmptyState} icon="hard-drive" title=${t('objectStorage.none', { defaultValue: 'No Object Storage yet' })}
            action=${html`<a class="mcsh-btn mcsh-btn-accent" href="/object-storage" onClick=${go('/object-storage')}>${t('objectStorage.seeProduct', { defaultValue: 'See the product' })}</a>`}>
            ${t('objectStorage.noneHint', { defaultValue: 'Order storage to create buckets and access keys.' })}
          <//>
        ` : html`
          <div class="mcsh-table-wrap"><table class="mcsh-table mcsh-os-table">
            <thead><tr>
              <th>${t('objectStorage.col.service', { defaultValue: 'Service' })}</th>
              <th>${t('objectStorage.col.region', { defaultValue: 'Region' })}</th>
              <th>${t('objectStorage.col.status', { defaultValue: 'Status' })}</th>
              <th class="mcsh-os-num">${t('objectStorage.col.stored', { defaultValue: 'Stored' })}</th>
              <th class="mcsh-os-num">${t('objectStorage.col.buckets', { defaultValue: 'Buckets' })}</th>
              <th></th>
            </tr></thead>
            <tbody>${items.map((s) => html`
              <tr key=${s.service_id}>
                <td><a href=${`${BASE}/${s.service_id}/overview`} onClick=${go(`${BASE}/${s.service_id}/overview`)}>#${s.service_id}</a> <span class="mcsh-quiet mcsh-xs">${s.product_name || ''}</span></td>
                <td data-label=${t('objectStorage.col.region', { defaultValue: 'Region' })}>${String(s.region || '').toUpperCase() || '—'}</td>
                <td data-label=${t('objectStorage.col.status', { defaultValue: 'Status' })}><${StatusPill} status=${s.status} /></td>
                <td class="mcsh-os-num" data-label=${t('objectStorage.col.stored', { defaultValue: 'Stored' })}>${bytes(s.used_bytes)}</td>
                <td class="mcsh-os-num" data-label=${t('objectStorage.col.buckets', { defaultValue: 'Buckets' })}>${Number(s.bucket_count || 0).toLocaleString()}</td>
                <td class="mcsh-os-act"><a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${`${BASE}/${s.service_id}/overview`} onClick=${go(`${BASE}/${s.service_id}/overview`)}>${t('objectStorage.manage', { defaultValue: 'Manage' })}</a></td>
              </tr>`)}
            </tbody>
          </table></div>
        `}
      </div>
    </div>
  `;
}

// ------------------------------------------------------------ panel page

/** A service's page while its answer is out: the back link, the title and the tab strip are real, the tab's body waits. */
function PanelSkeleton({ id, t }) {
  const tabLabels = {
    overview: t('objectStorage.tabs.overview', { defaultValue: 'Overview' }),
    buckets: t('objectStorage.tabs.buckets', { defaultValue: 'Buckets' }),
    keys: t('objectStorage.tabs.keys', { defaultValue: 'Access keys' }),
    usage: t('objectStorage.tabs.usage', { defaultValue: 'Usage' }),
  };
  return html`
    <div class="mcsh-acct mcsh-ips mcsh-os-page" key="wait" aria-busy="true">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div><a class="mcsh-acct-back" href=${BASE} onClick=${go(BASE)}><${Icon} name="chevron-left" size=${16} /><span>${t('objectStorage.backToList', { defaultValue: 'Back to Object Storage' })}</span></a></div>
        <div class="mcsh-ips-hero mcsh-ips-hero--detail">
          <div>
            <p class="mcsh-ips-kicker">${t('objectStorage.kicker', { defaultValue: 'Object Storage' })}</p>
            <h1 class="mcsh-ips-title">${t('objectStorage.service', { defaultValue: 'Service' })} #${id}</h1>
          </div>
        </div>
        <nav class="mcsh-os-tabs" aria-hidden="true">
          ${TABS.map((k) => html`<span key=${k} class="mcsh-btn mcsh-btn--sm mcsh-btn-ghost">${tabLabels[k]}</span>`)}
        </nav>
        <div class="mcsh-skel mcsh-os-body--wait"></div>
      </div>
    </div>
  `;
}

export function ObjectStoragePanelPage({ id, tab: tabParam }) {
  const t = useT('account');
  const { summary, error, reload } = useServiceSummary(id);
  const tab = TABS.includes(tabParam) ? tabParam : 'overview';

  useEffect(() => {
    if (summary) setDocumentMeta({ title: buildTitle(`${t('objectStorage.kicker', { defaultValue: 'Object Storage' })} #${id}`), robots: 'noindex' });
  }, [summary && summary.service_id]);

  if (error && !summary) return html`<div class="mcsh-acct mcsh-os-page"><div class="mcsh-wrap mcsh-acct-wrap"><${ErrorState} message=${error} onRetry=${reload} /></div></div>`;
  if (!summary) return html`<${PanelSkeleton} id=${id} t=${t} />`;

  const labels = {
    overview: t('objectStorage.tabs.overview', { defaultValue: 'Overview' }),
    buckets: t('objectStorage.tabs.buckets', { defaultValue: 'Buckets' }),
    keys: t('objectStorage.tabs.keys', { defaultValue: 'Access keys' }),
    usage: t('objectStorage.tabs.usage', { defaultValue: 'Usage' }),
  };
  const Tab = { overview: OverviewTab, buckets: BucketsTab, keys: KeysTab, usage: UsageTab }[tab];
  const suspended = String(summary.status).toLowerCase() === 'suspended';

  return html`
    <div class="mcsh-acct mcsh-ips mcsh-os-page" key="page">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div><a class="mcsh-acct-back" href=${BASE} onClick=${go(BASE)}><${Icon} name="chevron-left" size=${16} /><span>${t('objectStorage.backToList', { defaultValue: 'Back to Object Storage' })}</span></a></div>
        <div class="mcsh-ips-hero mcsh-ips-hero--detail">
          <div>
            <p class="mcsh-ips-kicker">${t('objectStorage.kicker', { defaultValue: 'Object Storage' })}</p>
            <h1 class="mcsh-ips-title">${t('objectStorage.service', { defaultValue: 'Service' })} #${id}</h1>
          </div>
          <${StatusPill} status=${summary.status} />
        </div>
        ${isSettingUp(summary.status) && html`<${Alert} tone="info">${t('objectStorage.settingUp', { defaultValue: 'We are setting up this service. This page updates by itself.' })}<//>`}
        ${suspended && html`<${Alert} tone="warn">${t('objectStorage.suspended', { defaultValue: 'This service is suspended. We keep your files, and the access keys are turned off.' })}<//>`}
        <h2 class="mcsh-sr-only">${labels[tab]}</h2>
        <nav class="mcsh-os-tabs" aria-label=${t('objectStorage.sections', { defaultValue: 'Sections' })}>
          ${TABS.map((k) => html`<a key=${k} class=${`mcsh-btn mcsh-btn--sm ${k === tab ? 'mcsh-btn-accent' : 'mcsh-btn-ghost'}`} href=${`${BASE}/${id}/${k}`} aria-current=${k === tab ? 'page' : null} onClick=${go(`${BASE}/${id}/${k}`)}>${labels[k]}</a>`)}
        </nav>
        <${Tab} id=${id} summary=${summary} reload=${reload} />
      </div>
    </div>
  `;
}

function Stat({ label, value }) {
  return html`<div class="mcsh-stat-card"><p class="mcsh-stat-card__label">${label}</p><p class="mcsh-stat-card__value">${value}</p></div>`;
}

function OverviewTab({ id, summary }) {
  const t = useT('account');
  useDisplayCurrency();
  const endpoint = summary.endpoints?.[0]?.endpoint || summary.endpoint || '';
  const terms = termsOf(summary);
  const n = (v) => Number(v || 0).toLocaleString();
  return html`
    <div>
      <div class="mcsh-stat-grid mcsh-os-stats">
        <${Stat} label=${t('objectStorage.stat.stored', { defaultValue: 'Stored' })} value=${bytes(summary.used_bytes)} />
        <${Stat} label=${t('objectStorage.stat.objects', { defaultValue: 'Objects' })} value=${n(summary.object_count)} />
        <${Stat} label=${t('objectStorage.stat.buckets', { defaultValue: 'Buckets' })} value=${n(summary.bucket_count)} />
        <${Stat} label=${t('objectStorage.stat.keys', { defaultValue: 'Access keys' })} value=${n(summary.key_count)} />
      </div>
      <${Card} icon="settings" title=${t('objectStorage.overview.connect', { defaultValue: 'Connection' })}
        hint=${t('objectStorage.overview.pathStyle', { defaultValue: 'Clients need path-style addressing, so the bucket name follows the endpoint in the URL.' })}>
        <dl class="mcsh-os-facts">
          <div><dt>${t('objectStorage.overview.endpoint', { defaultValue: 'Endpoint' })}</dt><dd>${endpoint ? html`<${CopyValue} value=${endpoint} label=${t('objectStorage.overview.endpoint', { defaultValue: 'Endpoint' })} />` : '—'}</dd></div>
          <div><dt>${t('objectStorage.overview.region', { defaultValue: 'Region' })}</dt><dd>${String(summary.region || '').toUpperCase() || '—'}</dd></div>
          <div><dt>${t('objectStorage.overview.prefix', { defaultValue: 'Bucket name prefix' })}</dt><dd>${summary.bucket_prefix ? html`<${CopyValue} value=${summary.bucket_prefix} label=${t('objectStorage.overview.prefix', { defaultValue: 'Bucket name prefix' })} />` : '—'}</dd></div>
        </dl>
        <p class="mcsh-ips-card__hint">${t('objectStorage.overview.prefixHint', { defaultValue: 'Every bucket name starts with this prefix.' })}</p>
        <p class="mcsh-ips-card__hint">${t('objectStorage.overview.tryIt', { defaultValue: 'After you create an access key, try it with the AWS CLI:' })}</p>
        <${CodeBlock} code=${listCommand(endpoint)} label=${t('objectStorage.overview.cliLabel', { defaultValue: 'AWS CLI command' })} />
      <//>
      ${terms && html`
        <${Card} icon="receipt" title=${t('objectStorage.overview.costTitle', { defaultValue: 'What you pay' })}
          hint=${t('objectStorage.overview.costHint', { defaultValue: 'We bill what you use each month, at these rates.' })}>
          <${RateList} terms=${terms} />
          <${FreeList} terms=${terms} />
        <//>
      `}
      <${Card} icon="hard-drive" title=${t('objectStorage.overview.service', { defaultValue: 'Service' })}>
        <dl class="mcsh-os-facts">
          ${summary.product_name && html`<div><dt>${t('objectStorage.overview.plan', { defaultValue: 'Plan' })}</dt><dd>${summary.product_name}</dd></div>`}
          ${summary.billing_cycle && html`<div><dt>${t('objectStorage.overview.billing', { defaultValue: 'Billing' })}</dt><dd>${cycleLabel(summary.billing_cycle)}</dd></div>`}
          ${summary.next_due_date && html`<div><dt>${t('objectStorage.overview.next', { defaultValue: 'Next invoice' })}</dt><dd>${shortDate(summary.next_due_date)}</dd></div>`}
          ${summary.created_at && html`<div><dt>${t('objectStorage.overview.since', { defaultValue: 'Since' })}</dt><dd>${shortDate(summary.created_at)}</dd></div>`}
          ${summary.max_buckets != null && html`<div><dt>${t('objectStorage.overview.bucketLimit', { defaultValue: 'Bucket limit' })}</dt><dd>${n(summary.max_buckets)}</dd></div>`}
        </dl>
        <p class="mcsh-ips-card__hint">${t('objectStorage.overview.measured', { defaultValue: 'We measure storage every hour.' })}</p>
      <//>
    </div>
  `;
}
