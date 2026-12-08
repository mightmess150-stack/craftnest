/**
 * Email for the MCServerHost client area: plans at /email, services at
 * /account/mail, and the per-service panel at /account/mail/:id/:tab.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { isLoggedIn } from '../auth.js';
import { Icon } from '../lib/icons.js';
import { isolateLtr, useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { navigate } from '../router.js';
import { showToast } from '../components/toast.js';
import { PageSkeleton, SkeletonRows } from '../components/skeleton.js';
import { EmptyState, ErrorState, StatusPill, Field, Alert, CopyValue, Modal, Spinner, useConfirm } from '../components/ui.js';
import { OverlayCancel } from '../components/presence.js';
import { Select } from '../components/select.js';
import { cycleLabel, dateTime, relative, shortDate } from '../lib/format.js';
import { formatPrimary, useDisplayCurrency } from '../lib/display-currency.js';
import { rowPrice } from '../lib/pricing.js';
import { describeDevice, deviceIcon, deviceLabel } from '../lib/device.js';
import { getIdempotencyKey, rotateIdempotencyKey } from '../lib/ip-order-session.js';
import { buildTitle, setDocumentMeta } from '../lib/seo.js';
import { Turnstile } from '../components/turnstile.js';
import { turnstileSiteKey, useBranding } from '../lib/branding.js';
import { useResource } from '../lib/panel-resource.js';
import { beginCheckout, orderPlaced, productItem } from '../lib/tag-items.js';
import { mailApi, isMailProduct, isRelayProduct, isRelayAddon, relayPlanFacts, fmtBytes, nextTryTime, DEDICATED_IP_USD } from '../lib/mail-api.js';

const html = htm.bind(h);

const HOSTING_TABS = ['overview', 'domains', 'mailboxes', 'aliases', 'logs', 'reputation', 'plan'];
const RELAY_TABS = ['overview', 'domains', 'credentials', 'api', 'webhooks', 'suppressions', 'logs', 'reputation', 'plan'];

/** Relay plans are monthly only, so a card falls back to its monthly price whatever cycle the page selected. */
function priceFor(product, cycle) {
  const rows = product.pricing || [];
  return rows.find((r) => r.billing_cycle === cycle) || rows.find((r) => r.billing_cycle === 'monthly') || rows[0] || null;
}

function isFreePricing(pricing) {
  return Boolean(pricing) && Number(pricing.price) === 0;
}

function fmtDate(v) {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString();
}

function Secret({ label, value }) {
  if (!value) return null;
  return html`
    <${Alert} tone="warn">
      <strong>${label}</strong> (shown once) <${CopyValue} value=${value} />
    <//>
  `;
}

// ------------------------------------------------------------ plans page

export function EmailPlansPage() {
  const t = useT('account');
  useDisplayCurrency();
  const [products, setProducts] = useState(null);
  const [cycle, setCycle] = useState('monthly');
  const [busy, setBusy] = useState(null);
  const [domainBy, setDomainBy] = useState({});
  // The free relay is challenged like the free server; a paid order costs money.
  const [captcha, setCaptcha] = useState('');
  const branding = useBranding();
  const captchaRequired = Boolean(turnstileSiteKey(branding));

  useEffect(() => {
    api.get('storefront/products?category=email', { public: true }).then((d) => setProducts((d.products || d || []).filter((p) => isMailProduct(p) && !isRelayAddon(p)))).catch((err) => { showToast(formatApiError(err), 'error'); setProducts([]); });
  }, []);

  async function order(product) {
    if (!isLoggedIn()) {
      navigate(`/login?next=${encodeURIComponent('/email')}`);
      return;
    }
    const pricing = priceFor(product, cycle);
    if (!pricing) return;
    const free = isFreePricing(pricing);
    if (free && captchaRequired && !captcha) {
      showToast(t('mail.completeCheck', { defaultValue: 'Complete the check to continue' }), 'error');
      return;
    }
    setBusy(product.id);
    try {
      const params = new URLSearchParams({ org_product_id: String(product.id), org_pricing_id: String(pricing.id), hostname: (domainBy[product.id] || product.slug || 'mail').slice(0, 63) });
      const config = {};
      if (domainBy[product.id]) config.domain = domainBy[product.id].trim().toLowerCase();
      const items = [productItem(product, { price: Number(pricing.price), category: 'email' })];
      if (!free) beginCheckout({ items, value: Number(pricing.price), currency: pricing.currency });
      const res = await api.post(`storefront/order?${params.toString()}`, { config, accepted_terms: true, terms_url: '/legal/terms', turnstile_token: free ? captcha || undefined : undefined }, { idempotencyKey: getIdempotencyKey() });
      rotateIdempotencyKey();
      orderPlaced(res, { items, currency: pricing.currency, source: 'email' });
      if (res.requires_payment === false) {
        navigate(`/account/mail/${res.service_id}/overview`);
        return;
      }
      navigate(`/account/invoices/${res.invoice_id}`);
    } catch (err) {
      showToast(formatApiError(err) || 'Order failed', 'error');
    } finally {
      setBusy(null);
    }
  }

  const cycles = ['monthly', 'quarterly', 'annually'];
  return html`
    <div class="mcsh-acct mcsh-ips">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div class="mcsh-ips-hero">
          <div>
            <p class="mcsh-ips-kicker">${t('mail.kicker', { defaultValue: 'Email' })}</p>
            <h1 class="mcsh-ips-title">${t('mail.plansTitle', { defaultValue: 'Email hosting and SMTP relay' })}</h1>
            <p class="mcsh-ips-lede">${t('mail.plansLede', { defaultValue: 'Mailboxes on your own domain, plus an SMTP relay for your applications.' })}</p>
          </div>
        </div>
        <section class="mcsh-ips-card">
          <div class="mcsh-ips-field" style="margin:0">
            <span class="mcsh-ips-field__label">${t('mail.billingCycle', { defaultValue: 'Billing cycle' })}</span>
            <div style="display:flex;gap:.5rem;flex-wrap:wrap">
              ${cycles.map((c) => html`<button key=${c} type="button" class=${`mcsh-btn mcsh-btn--sm ${c === cycle ? 'mcsh-btn-accent' : 'mcsh-btn-ghost'}`} onClick=${() => setCycle(c)}>${cycleLabel(c)}</button>`)}
            </div>
          </div>
        </section>
        ${products === null ? html`<div><${PageSkeleton} shape="list" /></div>` : products.length === 0 ? html`<div><${EmptyState} title=${t('mail.noPlans', { defaultValue: 'Email plans are not available here yet.' })} /></div>` : products.map((p) => {
          const pricing = priceFor(p, cycle);
          const m = p.metadata || p.metadata_ || {};
          const relay = isRelayProduct(p);
          const free = isFreePricing(pricing);
          return html`
            <section key=${p.id} class="mcsh-ips-card">
              <div class="mcsh-ips-card__head"><${Icon} name=${relay ? 'zap' : 'mail'} size=${16} /><strong>${p.name}</strong></div>
              <p>${p.description || ''}</p>
              <p><strong>${!pricing ? '—' : free ? t('mail.free', { defaultValue: 'Free' }) : rowPrice(pricing)}</strong> ${pricing ? (free ? t('mail.noCard', { defaultValue: '· no card needed' }) : `/ ${cycleLabel(pricing.billing_cycle)}`) : ''}</p>
              <ul>
                ${relay ? relayPlanFacts(p, t).map((f) => html`<li key=${f}>${f}</li>`) : html`
                  <li>${m.mailboxes} ${t('mail.mailboxes', { defaultValue: 'mailboxes' })}</li>
                  <li>${isolateLtr(`${m.storage_gb_per_mailbox || 10} GB`)} ${t('mail.perMailbox', { defaultValue: 'per mailbox' })}</li>
                  <li>${m.domains || 1} ${t('mail.domains', { defaultValue: 'domain(s)' })}</li>
                `}
              </ul>
              <div class="mcsh-ips-field">
                <label class="mcsh-ips-field__label" for=${`mail-domain-${p.id}`}>${t('mail.yourDomainOptional', { defaultValue: 'Your domain (optional)' })}</label>
                <input id=${`mail-domain-${p.id}`} class="mcsh-input" placeholder="example.com" maxlength="253" value=${domainBy[p.id] || ''} onInput=${(e) => setDomainBy({ ...domainBy, [p.id]: e.target.value })} />
              </div>
              ${free && isLoggedIn() && html`<${Turnstile} onToken=${(tok) => setCaptcha(tok || '')} />`}
              <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy === p.id || !pricing || (free && isLoggedIn() && captchaRequired && !captcha)} onClick=${() => order(p)}>
                ${!isLoggedIn() ? t('mail.signInToOrder', { defaultValue: 'Sign in to order' }) : free ? t('mail.startFree', { defaultValue: 'Start free' }) : t('mail.order', { defaultValue: 'Order' })}
              </button>
            </section>
          `;
        })}
        <p class="mcsh-ips-lede">${t('mail.relayNote', { defaultValue: 'We bill relay plans monthly, and you can upgrade, downgrade or cancel at any time. Paid plans can send 12% past the monthly allowance before sending stops. The free plan stops at 3,000 emails. Every new relay starts with a small hourly limit, which rises as you build a clean sending history, or sooner if you ask. If you send more than a million emails a month, contact us for a custom plan.' })}</p>
      </div>
    </div>
  `;
}

// ------------------------------------------------------------- list page

export function MailServicesPage() {
  const t = useT('account');
  // A list seen before draws at once (`lib/panel-resource.js`); a first visit
  // shows a table-sized placeholder after 300 ms.
  const read = useResource('mail:services', () => mailApi.services(), { words: (err) => formatApiError(err) || 'Could not load' });
  const items = read.data ? (read.data.items || []) : null;
  const error = items ? '' : read.error;

  useEffect(() => {
    setDocumentMeta({ title: buildTitle(t('mail.title', { defaultValue: 'Email services' })), robots: 'noindex' });
  }, []);

  if (error) return html`<div class="mcsh-acct"><div class="mcsh-wrap mcsh-acct-wrap"><${ErrorState} message=${error} onRetry=${read.reload} /></div></div>`;
  if (!items) {
    return html`
      <div class="mcsh-acct mcsh-ips" aria-busy="true">
        <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
          <a class="mcsh-acct-back" href="/account" onClick=${go('/account')}><${Icon} name="chevron-left" size=${16} /><span>${t('mail.backToAccount', { defaultValue: 'Back to Account' })}</span></a>
          <div class="mcsh-ips-hero">
            <div>
              <p class="mcsh-ips-kicker">${t('mail.kicker', { defaultValue: 'Email' })}</p>
              <h1 class="mcsh-ips-title">${t('mail.title', { defaultValue: 'Email services' })}</h1>
            </div>
            <a class="mcsh-btn mcsh-btn-accent" href="/email" onClick=${go('/email')}>${t('mail.orderEmail', { defaultValue: 'Order email' })}</a>
          </div>
          <div class="mcsh-skel mcsh-os-table--wait"></div>
        </div>
      </div>
    `;
  }

  return html`
    <div class="mcsh-acct mcsh-ips">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <a class="mcsh-acct-back" href="/account" onClick=${go('/account')}><${Icon} name="chevron-left" size=${16} /><span>${t('mail.backToAccount', { defaultValue: 'Back to Account' })}</span></a>
        <div class="mcsh-ips-hero">
          <div>
            <p class="mcsh-ips-kicker">${t('mail.kicker', { defaultValue: 'Email' })}</p>
            <h1 class="mcsh-ips-title">${t('mail.title', { defaultValue: 'Email services' })}</h1>
          </div>
          <a class="mcsh-btn mcsh-btn-accent" href="/email" onClick=${go('/email')}>${t('mail.orderEmail', { defaultValue: 'Order email' })}</a>
        </div>
        ${items.length === 0 ? html`<${EmptyState} icon="mail" title=${t('mail.none', { defaultValue: 'No email services yet' })} action=${html`<a class="mcsh-btn mcsh-btn-accent" href="/email" onClick=${go('/email')}>${t('mail.seePlans', { defaultValue: 'See plans' })}</a>`} />` : html`
          <div class="mcsh-table-wrap"><table class="mcsh-table">
            <thead><tr><th>${t('mail.service', { defaultValue: 'Service' })}</th><th>${t('mail.product', { defaultValue: 'Product' })}</th><th>${t('mail.status', { defaultValue: 'Status' })}</th><th></th></tr></thead>
            <tbody>${items.map((s) => html`
              <tr key=${s.service_id}><td>#${s.service_id}</td><td>${s.product_name}</td><td><${StatusPill} status=${s.tenant?.status || s.status} /></td>
                <td><a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${`/account/mail/${s.service_id}/overview`} onClick=${go(`/account/mail/${s.service_id}/overview`)}>${t('mail.manage', { defaultValue: 'Manage' })}</a></td></tr>`)}
            </tbody>
          </table></div>
        `}
      </div>
    </div>
  `;
}

// ------------------------------------------------------------ panel page

export function MailPanelPage({ id, tab: tabParam }) {
  const t = useT('account');
  const read = useResource(`mail:${id}`, () => mailApi.summary(id), { words: (err) => formatApiError(err) || 'Could not load' });
  const summary = read.data;
  const error = summary ? '' : read.error;
  const load = read.reload;
  const tabs = summary?.kind === 'relay' ? RELAY_TABS : HOSTING_TABS;
  const tab = tabs.includes(tabParam) ? tabParam : 'overview';

  useEffect(() => {
    if (summary) setDocumentMeta({ title: buildTitle(`${summary.kind === 'relay' ? 'SMTP Relay' : 'Mail Hosting'} #${id}`), robots: 'noindex' });
  }, [summary && summary.kind, id]);

  if (error) return html`<div class="mcsh-acct"><div class="mcsh-wrap mcsh-acct-wrap"><${ErrorState} message=${error} onRetry=${load} /></div></div>`;
  if (!summary) {
    return html`
      <div class="mcsh-acct mcsh-ips" aria-busy="true">
        <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
          <a class="mcsh-acct-back" href="/account/mail" onClick=${go('/account/mail')}><${Icon} name="chevron-left" size=${16} /><span>${t('mail.backToMail', { defaultValue: 'Back to Email Services' })}</span></a>
          <div class="mcsh-skel mcsh-os-body--wait"></div>
        </div>
      </div>
    `;
  }

  const relay = summary.kind === 'relay';
  const Tab = { overview: OverviewTab, domains: DomainsTab, mailboxes: MailboxesTab, aliases: AliasesTab, credentials: CredentialsTab, api: ApiKeysTab, webhooks: WebhooksTab, suppressions: SuppressionsTab, logs: LogsTab, reputation: ReputationTab, plan: PlanTab }[tab];
  const labels = { overview: 'Overview', domains: 'Domains', mailboxes: 'Mailboxes', aliases: 'Aliases', credentials: 'SMTP credentials', api: 'API keys', webhooks: 'Webhooks', suppressions: 'Suppressions', logs: 'Delivery log', reputation: 'Reputation', plan: 'Plan' };

  return html`
    <div class="mcsh-acct mcsh-ips">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <a class="mcsh-acct-back" href="/account/mail" onClick=${go('/account/mail')}><${Icon} name="chevron-left" size=${16} /><span>${t('mail.backToMail', { defaultValue: 'Back to Email Services' })}</span></a>
        <div class="mcsh-ips-hero mcsh-ips-hero--detail">
          <div>
            <p class="mcsh-ips-kicker">${relay ? 'SMTP Relay' : 'Mail Hosting'}</p>
            <h1 class="mcsh-ips-title">${t('mail.service', { defaultValue: 'Service' })} #${id}</h1>
          </div>
          <${StatusPill} status=${summary.sending_frozen ? 'suspended' : summary.status} label=${summary.sending_frozen ? t('mail.sendingPaused', { defaultValue: 'sending paused' }) : undefined} />
        </div>
        <div style="display:flex;gap:.4rem;flex-wrap:wrap;margin-bottom:1rem">
          ${tabs.map((k) => html`<a key=${k} class=${`mcsh-btn mcsh-btn--sm ${k === tab ? 'mcsh-btn-accent' : 'mcsh-btn-ghost'}`} href=${`/account/mail/${id}/${k}`} onClick=${go(`/account/mail/${id}/${k}`)}>${t(`mail.tabs.${k}`, { defaultValue: labels[k] })}</a>`)}
        </div>
        <${Tab} id=${id} summary=${summary} relay=${relay} reload=${load} t=${t} />
      </div>
    </div>
  `;
}

function Card({ icon, title, children }) {
  return html`<section class="mcsh-ips-card"><div class="mcsh-ips-card__head"><${Icon} name=${icon} size=${16} /><strong>${title}</strong></div>${children}</section>`;
}

/** Ask for a higher hourly ceiling; a person reviews it within a few business hours. */
function LimitRequest({ id, summary, t, onDone }) {
  const limits = summary.limits || {};
  const rate = Number(summary.rate_per_hour) || 0;
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(String(limits.hourly_limit_next || rate * 2 || 1000));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      const res = await mailApi.requestLimitIncrease(id, { requested_per_hour: Number(wanted), reason });
      showToast(res.message || t('mail.limit.requested', { defaultValue: 'Requested' }));
      setOpen(false);
      onDone?.();
    } catch (err) {
      showToast(formatApiError(err) || 'Could not send the request', 'error');
    } finally {
      setBusy(false);
    }
  }
  if (!open) return html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => setOpen(true)}>${t('mail.limit.request', { defaultValue: 'Request a higher limit' })}</button>`;
  return html`
    <div class="mcsh-ips-field">
      <label class="mcsh-ips-field__label" for="mcsh-limit-wanted">${t('mail.limit.perHour', { defaultValue: 'Emails per hour' })}</label>
      <input id="mcsh-limit-wanted" class="mcsh-input" type="number" min="10" step="10" max="1000000" value=${wanted} onInput=${(e) => setWanted(e.target.value)} />
      <label class="mcsh-ips-field__label" for="mcsh-limit-reason">${t('mail.limit.reason', { defaultValue: 'What the relay sends and why the volume is going up' })}</label>
      <textarea id="mcsh-limit-reason" class="mcsh-input" rows="3" maxlength="2000" value=${reason} onInput=${(e) => setReason(e.target.value)}></textarea>
      <p>
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy || !(Number(wanted) > rate)} onClick=${submit}>${busy ? '…' : t('mail.limit.send', { defaultValue: 'Send request' })}</button>
        ${' '}<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => setOpen(false)}>${t('mail.planTab.cancel', { defaultValue: 'Cancel' })}</button>
      </p>
    </div>
  `;
}

/** Order the monthly dedicated-IP add-on for this relay through the storefront. */
function AddDedicatedIp({ id, summary, t }) {
  useDisplayCurrency();
  const limits = summary.limits || {};
  const price = formatPrimary(DEDICATED_IP_USD);
  const [busy, setBusy] = useState(false);
  const eligible = Boolean(limits.dedicated_ip_addon_eligible);
  async function order() {
    setBusy(true);
    try {
      const data = await api.get('storefront/products?category=email', { public: true });
      const addon = (data.products || data || []).find(isRelayAddon);
      const pricing = addon && (addon.pricing || []).find((p) => p.billing_cycle === 'monthly');
      if (!addon || !pricing) {
        showToast(t('mail.ip.notOnSale', { defaultValue: 'Dedicated IPs are not on sale here yet; ask support' }), 'error');
        return;
      }
      const params = new URLSearchParams({ org_product_id: String(addon.id), org_pricing_id: String(pricing.id), hostname: `relay-${id}-ip` });
      const res = await api.post(`storefront/order?${params.toString()}`, { config: { relay_service_id: Number(id) }, accepted_terms: true, terms_url: '/legal/terms' }, { idempotencyKey: getIdempotencyKey() });
      rotateIdempotencyKey();
      if (res.requires_payment === false) {
        showToast(t('mail.ip.assigning', { defaultValue: 'Your dedicated IP is being assigned' }));
        return;
      }
      navigate(`/account/invoices/${res.invoice_id}`);
    } catch (err) {
      showToast(formatApiError(err) || 'Order failed', 'error');
    } finally {
      setBusy(false);
    }
  }
  return html`
    <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy || !eligible} onClick=${order}
      title=${eligible ? t('mail.ip.addTitle', { defaultValue: 'One more dedicated address, {{price}} a month', price }) : t('mail.ip.tooSmall', { defaultValue: 'For relays sending {{n}} a month or more', n: Number(limits.dedicated_ip_min_monthly || 100000).toLocaleString() })}>
      ${t('mail.ip.add', { defaultValue: 'Add a dedicated IP · {{price}}/mo', price })}
    </button>
  `;
}

function OverviewTab({ summary, relay, t, id, reload }) {
  const hn = summary.hostnames || {};
  const c = summary.counts || {};
  const limits = summary.limits || {};
  const quota = Number(summary.quota_messages_month) || 0;
  const buffer = Number(summary.quota_buffer_pct) || 0;
  const allowance = Number(summary.monthly_allowance) || quota;
  const sent = Number(summary.month_to_date_sent) || 0;
  const stopped = relay && allowance > 0 && sent >= allowance;
  const overQuota = relay && !stopped && quota > 0 && sent >= quota;
  const nearQuota = relay && !overQuota && !stopped && quota > 0 && sent >= quota * 0.8;
  const n = (v) => Number(v || 0).toLocaleString();
  return html`
    <div>
      ${(stopped || overQuota || nearQuota) && html`
        <div class=${`mcsh-alert ${stopped ? 'mcsh-alert--error' : 'mcsh-alert--warn'}`}>
          <${Icon} name="alert-triangle" size=${16} />
          <div>
            <strong>${stopped ? t('mail.planTab.quotaStopped', { defaultValue: 'Sending has stopped for this month' }) : overQuota ? t('mail.planTab.quotaBuffer', { defaultValue: 'Monthly allowance used, now sending from the buffer' }) : t('mail.planTab.quotaNear', { defaultValue: 'Monthly allowance almost used' })}</strong>
            ${' '}${t('mail.planTab.quotaDetail', { defaultValue: '{{sent}} of {{quota}} emails this month.', sent: n(sent), quota: n(quota) })}
            ${buffer ? ` ${t('mail.planTab.bufferDetail', { defaultValue: '{{allowance}} with the {{pct}}% buffer.', allowance: n(allowance), pct: buffer })}` : ''}
            ${' '}${stopped ? t('mail.planTab.stoppedHint', { defaultValue: 'We refuse further emails until the next month starts or you upgrade the plan. An upgrade takes effect immediately.' }) : ''}
            ${' '}<a href=${`/account/mail/${id}/plan`} onClick=${go(`/account/mail/${id}/plan`)}>${t('mail.planTab.changePlan', { defaultValue: 'Change plan' })}</a>
          </div>
        </div>
      `}
      <${Card} icon="settings" title=${t('mail.connection', { defaultValue: 'Connection settings' })}>
        <${CopyValue} label="SMTP" value=${hn.smtp_host || '—'} />
        ${!relay && html`<${CopyValue} label="IMAP" value=${hn.imap_host || '—'} />`}
        ${!relay && hn.webmail_url && html`<p><a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${hn.webmail_url} target="_blank" rel="noopener">${t('mail.openWebmail', { defaultValue: 'Open webmail' })}</a></p>`}
        <p>${t('mail.ports', { defaultValue: 'SMTP on 587 (STARTTLS) or 465 (TLS); IMAP on 993. The username is the full address.' })}</p>
      <//>
      <${Card} icon="activity" title=${t('mail.plan', { defaultValue: 'Plan' })}>
        <ul>
          ${relay ? html`
            <li>${n(sent)} / ${quota ? n(quota) : t('mail.unlimited', { defaultValue: 'unlimited' })} ${t('mail.emailsThisMonth', { defaultValue: 'emails this month' })}${quota && buffer ? ` · ${t('mail.bufferNote', { defaultValue: '{{pct}}% buffer, {{allowance}} in all', pct: buffer, allowance: n(allowance) })}` : quota ? ` · ${t('mail.hardStopNote', { defaultValue: 'stops at the allowance' })}` : ''}</li>
            <li>${n(summary.rate_per_hour)} ${t('mail.perHour', { defaultValue: 'per hour' })} · ${limits.hourly_limit_source === 'staff' ? t('mail.limit.bySupport', { defaultValue: 'set by support' }) : limits.hourly_limit_source === 'auto' ? t('mail.limit.auto', { defaultValue: 'raised automatically' }) : t('mail.limit.start', { defaultValue: 'starting limit, rises with clean sending' })} <${LimitRequest} id=${id} summary=${summary} t=${t} onDone=${reload} /></li>
            <li>${summary.dedicated_ip ? (summary.dedicated_ips || []).map((i) => `${i.address}${i.addon_service_id ? ' (add-on)' : ''}`).join(', ') || t('mail.dedicatedAssigning', { defaultValue: 'dedicated IPs being assigned' }) : t('mail.sharedPoolShort', { defaultValue: 'shared IP pool' })} <${AddDedicatedIp} id=${id} summary=${summary} t=${t} /></li>
            <li>${c.relay_credential || 0} ${summary.quota_mailboxes ? `/ ${summary.quota_mailboxes}` : `· ${t('mail.unlimited', { defaultValue: 'unlimited' })}`} ${t('mail.credentials', { defaultValue: 'SMTP credentials' })}</li>
          ` : html`
            <li>${c.mailbox || 0} / ${summary.quota_mailboxes} ${t('mail.mailboxes', { defaultValue: 'mailboxes' })}</li>
            <li>${fmtBytes(summary.used_bytes)} / ${fmtBytes(summary.quota_storage_bytes)}</li>
          `}
          <li>${c.domains || 0} ${summary.quota_domains ? `/ ${summary.quota_domains}` : `· ${t('mail.unlimited', { defaultValue: 'unlimited' })}`} ${t('mail.domains', { defaultValue: 'domain(s)' })}</li>
        </ul>
      <//>
    </div>
  `;
}

function useList(fn, id) {
  const [items, setItems] = useState(null);
  const load = useCallback(() => fn(id).then((r) => setItems(r.items || [])).catch((err) => showToast(formatApiError(err), 'error')), [fn, id]);
  useEffect(() => { load(); }, [load]);
  return [items, load];
}

function DomainsTab({ id, reload, t, summary }) {
  const [items, load] = useList(mailApi.domains, id);
  const [domain, setDomain] = useState('');
  const [records, setRecords] = useState(null);

  async function add() {
    try {
      const res = await mailApi.addDomain(id, domain.trim());
      setDomain('');
      setRecords(res);
      load();
      reload();
    } catch (err) {
      showToast(formatApiError(err), 'error');
    }
  }

  return html`
    <div>
      <${Card} icon="globe" title=${t('mail.addDomain', { defaultValue: 'Add a domain' })}>
        <div class="mcsh-ips-field"><input class="mcsh-input" placeholder="example.com" maxlength="253" value=${domain} onInput=${(e) => setDomain(e.target.value)} /></div>
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!domain.trim()} onClick=${add}>${t('mail.add', { defaultValue: 'Add' })}</button>
      <//>
      ${items === null ? html`<div><${PageSkeleton} shape="list" /></div>` : items.length === 0 ? html`<div><${EmptyState} icon="globe" title=${t('mail.noDomains', { defaultValue: 'No domains yet' })} /></div>` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table">
          <thead><tr><th>Domain</th><th>Status</th><th>DMARC</th><th></th></tr></thead>
          <tbody>${items.map((d) => html`<tr key=${d.id}>
            <td>${d.domain}${d.status === 'verified' && d.receiving_verified === false && summary?.kind === 'hosting' ? html`<div class="mcsh-quiet mcsh-xs">${t('mail.dmarcTab.sendingOnly', { defaultValue: 'sending only (MX points elsewhere)' })}</div>` : ''}${(d.dkim_pending || []).length ? html`<div class="mcsh-quiet mcsh-xs">${t('mail.dmarcTab.dkimPending', { defaultValue: 'new DKIM keys pending publication' })}</div>` : ''}</td>
            <td><${StatusPill} status=${d.status === 'verified' ? 'active' : 'pending'} label=${d.status} /> <small>${['ownership', 'mx', 'spf', 'dkim', 'dmarc'].filter((k) => d.checks?.[k]).join(' · ')}</small></td>
            <td>
              <${Select} value=${d.dmarc_policy || 'none'} onChange=${(v) => mailApi.setDmarc(id, d.id, { stage: String(v), pinned: true }).then((r) => { setRecords({ ...r.domain, records: r.records }); load(); }).catch((err) => showToast(formatApiError(err), 'error'))} aria-label="DMARC" options=${[{ value: 'none', label: 'p=none' }, { value: 'quarantine', label: 'p=quarantine' }, { value: 'reject', label: 'p=reject' }]} />
              <div class="mcsh-quiet mcsh-xs">${d.dmarc_pinned ? html`${t('mail.dmarcTab.held', { defaultValue: 'held' })} · <a href="#" onClick=${(e) => { e.preventDefault(); mailApi.setDmarc(id, d.id, { pinned: false }).then(load).catch((err) => showToast(formatApiError(err), 'error')); }}>${t('mail.dmarcTab.release', { defaultValue: 'release' })}</a>` : t('mail.dmarcTab.automatic', { defaultValue: 'ramps automatically from reports' })}</div>
            </td>
            <td>
              <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.domainRecords(id, d.id).then((r) => setRecords({ ...r.domain, records: r.records })).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.records', { defaultValue: 'Records' })}</button>
              <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.verifyDomain(id, d.id).then(load).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.checkNow', { defaultValue: 'Check now' })}</button>
              <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.removeDomain(id, d.id).then(() => { load(); reload(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.remove', { defaultValue: 'Remove' })}</button>
            </td></tr>`)}</tbody>
        </table></div>
      `}
      <div>${records && html`
        <${Card} icon="file-text" title=${`DNS · ${records.domain}`}>
          <p>${records.verification_method === 'hosted' ? t('mail.recordsPublished', { defaultValue: 'Published into your zone automatically.' }) : t('mail.recordsExternal', { defaultValue: 'Add these at your DNS provider; we re-check every ten minutes.' })}</p>
          <div class="mcsh-table-wrap"><table class="mcsh-table"><thead><tr><th>Type</th><th>Name</th><th>Value</th></tr></thead>
            <tbody>${(records.records || []).map((r, i) => html`<tr key=${i}><td>${r.type}${r.state === 'pending' ? html` <small>${t('mail.dmarcTab.publishNow', { defaultValue: 'publish now' })}</small>` : r.state === 'retiring' ? html` <small>${t('mail.dmarcTab.keepWeek', { defaultValue: 'keep one more week' })}</small>` : ''}</td><td><code>${r.name}</code></td><td><code>${r.type === 'MX' ? `${r.priority} ` : ''}${r.type === 'SRV' ? `${r.priority} ${r.weight} ${r.port} ` : ''}${r.content}</code></td></tr>`)}</tbody></table></div>
        <//>
      `}</div>
    </div>
  `;
}

function useVerifiedDomains(id) {
  const [domains, setDomains] = useState([]);
  useEffect(() => { mailApi.domains(id).then((r) => setDomains((r.items || []).filter((d) => d.status !== 'disabled'))).catch(() => {}); }, [id]);
  return domains;
}

function DomainSelect({ domains, value, onChange }) {
  return html`<${Select} value=${value} onChange=${(v) => onChange(String(v))} options=${domains.map((d) => ({ value: String(d.id), label: d.domain }))} aria-label="Domain" />`;
}

/**
 * The browsers signed in to the webmail as one mailbox, each with an End, and
 * one sign-out for all of them. Resetting the password, changing two-factor
 * login or disabling the mailbox ends them too. The question before ending is
 * asked inside the dialog, as the profile page asks before signing devices
 * out: a `useConfirm` question opened from a `Modal` renders beneath it.
 */
function WebmailSessionsModal({ id, mailbox, onClose, t }) {
  const tc = useT('common');
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [asking, setAsking] = useState(null);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef(null);
  const load = useCallback(
    () => mailApi.webmailSessions(id, mailbox.id)
      .then((r) => { setItems(r?.items || []); setError(null); })
      .catch((err) => setError(formatApiError(err))),
    [id, mailbox.id],
  );
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (asking) cancelRef.current?.focus(); }, [asking]);
  const retry = () => { setError(null); setItems(null); load(); };

  const names = {
    computer: t('profile_page.deviceComputer', { defaultValue: 'Computer' }),
    phone: t('profile_page.devicePhone', { defaultValue: 'Phone' }),
    tablet: t('profile_page.deviceTablet', { defaultValue: 'Tablet' }),
    unknown: t('profile_page.unknownDevice', { defaultValue: 'Unknown device' }),
  };
  const askEnd = (s, device) => setAsking({
    title: t('mail.sessions.endTitle', { defaultValue: 'End this webmail session?' }),
    body: t('mail.sessions.endBody', { defaultValue: 'This signs {{device}} out of the webmail. It has to sign in again.', device: s.ip ? `${device} · ${s.ip}` : device }),
    confirmLabel: t('mail.sessions.endConfirm', { defaultValue: 'End session' }),
    run: () => mailApi.endWebmailSession(id, mailbox.id, s.id),
    done: t('mail.sessions.ended', { defaultValue: '{{device}} signed out of the webmail', device }),
  });
  const askEndAll = () => setAsking({
    title: t('mail.sessions.endAllTitle', { defaultValue: 'Sign out everywhere?' }),
    body: t('mail.sessions.endAllBody', { defaultValue: 'This signs out every browser signed in to the webmail as {{address}}. Mail apps that use the password or an app password keep working.', address: mailbox.address }),
    confirmLabel: t('mail.sessions.endAll', { defaultValue: 'Sign out everywhere' }),
    run: () => mailApi.endWebmailSessions(id, mailbox.id),
    done: t('mail.sessions.endedAll', { defaultValue: '{{address}} is signed out of the webmail everywhere', address: mailbox.address }),
  });
  const answer = async () => {
    setBusy(true);
    try {
      await asking.run();
      showToast(asking.done);
      setAsking(null);
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
      load();
    }
  };

  const footer = html`
    <${OverlayCancel} class="mcsh-btn mcsh-btn-ghost">${tc('actions.close', { defaultValue: 'Close' })}<//>
    <button type="button" class="mcsh-btn mcsh-btn-danger" disabled=${busy || Boolean(asking) || !items?.length} onClick=${askEndAll}>
      <${Icon} name="log-out" size=${14} />
      ${t('mail.sessions.endAll', { defaultValue: 'Sign out everywhere' })}
    </button>
  `;
  return html`
    <${Modal} title=${t('mail.sessions.title', { defaultValue: 'Webmail sessions' })} onClose=${onClose} footer=${footer}>
      <div class="mcsh-stack">
        <p>${t('mail.sessions.lede', { defaultValue: 'Browsers signed in to the webmail as {{address}}. Resetting the password, changing two-factor login or disabling the mailbox signs it out everywhere too.', address: mailbox.address })}</p>
        ${asking && html`
          <div class="mcsh-prof-warn" role="group" aria-label=${asking.title}>
            <div class="mcsh-stack">
              <div>
                <div class="mcsh-prof-warn-title">${asking.title}</div>
                <p>${asking.body}</p>
              </div>
              <div class="mcsh-prof-nopass-actions">
                <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" ref=${cancelRef} disabled=${busy} onClick=${() => setAsking(null)}>${tc('actions.cancel', { defaultValue: 'Cancel' })}</button>
                <button type="button" class="mcsh-btn mcsh-btn-danger mcsh-btn--sm" disabled=${busy} onClick=${answer}>
                  ${busy ? html`<${Spinner} size=${14} />` : asking.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        `}
        ${error
          ? html`<${ErrorState} message=${error} onRetry=${retry} />`
          : items === null
            ? html`<${SkeletonRows} rows=${2} height="3.75rem" panel=${false} />`
            : items.length === 0
              ? html`<${EmptyState} icon="monitor" title=${t('mail.sessions.empty', { defaultValue: 'No one is signed in to the webmail' })}>${t('mail.sessions.emptyBody', { defaultValue: 'A browser that signs in with this mailbox\'s address and password shows up here.' })}<//>`
              : html`
                <ul class="mcsh-prof-sessions">
                  ${items.map((s) => {
                    const device = describeDevice(s.user_agent);
                    const label = deviceLabel(device, names);
                    return html`
                      <li key=${s.id} class="mcsh-prof-session">
                        <span class="mcsh-prof-session__mark"><${Icon} name=${deviceIcon(device)} size=${16} /></span>
                        <span class="mcsh-prof-session__main mcsh-list-row__main">
                          <span class="mcsh-prof-session__title" title=${s.user_agent || undefined}>${label}</span>
                          <span class="mcsh-prof-session__meta">
                            ${s.ip && html`<code class="mcsh-prof-mono mcsh-prof-mono--sm">${s.ip}</code> · `}
                            <span title=${dateTime(s.last_used_at)}>${t('mail.sessions.lastUsed', { defaultValue: 'last used {{when}}', when: relative(s.last_used_at) })}</span>
                            ${' · '}
                            <span title=${dateTime(s.created_at)}>${t('mail.sessions.started', { defaultValue: 'started {{when}}', when: shortDate(s.created_at) })}</span>
                          </span>
                        </span>
                        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy || Boolean(asking)} onClick=${() => askEnd(s, label)}>${t('mail.sessions.end', { defaultValue: 'End' })}</button>
                      </li>
                    `;
                  })}
                </ul>
              `}
      </div>
    <//>
  `;
}

/** Providers that sign in on their own page rather than with a password here. */
const SIGN_INS = [
  { id: 'google', value: 'oauth:google', key: 'mail.import.signInGoogle', label: 'Gmail: sign in with Google', name: 'Google' },
  { id: 'microsoft', value: 'oauth:microsoft', key: 'mail.import.signInMicrosoft', label: 'Microsoft 365 or Outlook.com: sign in with Microsoft', name: 'Microsoft' },
];

/** This page, to come back to after a sign-in, without the last one's outcome. */
function importReturnPath() {
  const url = new URL(window.location.href);
  url.searchParams.delete('import');
  url.searchParams.delete('import_error');
  return `${url.pathname}${url.search}`;
}

/** Mail brought into a mailbox from another server or a file; it runs on the server. */
function ImportMailModal({ id, mailbox, onClose, t }) {
  const tc = useT('common');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [form, setForm] = useState({ preset: '', host: '', username: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState(null);
  const [progress, setProgress] = useState(null);
  const load = useCallback(() => mailApi.imports(id, mailbox.id).then((r) => { setData(r); setError(null); }).catch((err) => setError(formatApiError(err))), [id, mailbox.id]);
  useEffect(() => { load(); }, [load]);
  const under = (data?.items || []).some((j) => j.status === 'queued' || j.status === 'running');
  useEffect(() => {
    if (!under) return undefined;
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [under, load]);
  const presets = data?.presets || [];
  const signIns = SIGN_INS.filter((s) => data?.oauth?.[s.id]);
  // A sign-in comes first when one is set up; the choice is the person's once they make one.
  const chosen = form.preset || signIns[0]?.value || 'other';
  const signIn = signIns.find((s) => s.value === chosen);
  const preset = presets.find((p) => p.id === chosen) || {};
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const ready = signIn || (form.username.trim() && form.password && (preset.host || form.host.trim()));
  const start = async () => {
    setBusy(true);
    if (signIn) {
      try {
        const { url } = await mailApi.signInImport(id, mailbox.id, { provider: signIn.id, return_path: importReturnPath() });
        window.location.assign(url);
      } catch (err) {
        showToast(formatApiError(err), 'error');
        setBusy(false);
      }
      return;
    }
    try {
      await mailApi.startImport(id, mailbox.id, { preset: chosen, host: preset.host ? null : form.host.trim(), username: form.username.trim(), password: form.password });
      set({ password: '' });
      showToast(t('mail.import.started', { defaultValue: 'The import into {{address}} has started', address: mailbox.address }));
      load();
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    const body = new FormData();
    body.append('file', file);
    setProgress(0);
    try {
      await mailApi.uploadImport(id, mailbox.id, body, (e) => setProgress(e.pct || 0));
      setFile(null);
      showToast(t('mail.import.uploaded', { defaultValue: '{{name}} is uploaded. Its mail is on its way in.', name: file.name }));
      load();
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setProgress(null);
    }
  };
  const act = (job, action) => mailApi.steerImport(id, mailbox.id, job.id, action).then(load).catch((err) => showToast(formatApiError(err), 'error'));
  const presetLabel = (p) => (p.id === 'other' ? t('mail.import.otherServer', { defaultValue: p.name })
    : p.id === 'gmail' ? t('mail.import.gmailAppPassword', { defaultValue: p.name }) : p.name);
  const providerHint = signIn
    ? t('mail.import.signInNote', { defaultValue: "You sign in on {{provider}}'s own page and come back here. No password is asked for or kept.", provider: signIn.name })
    : preset.id ? t(`mail.import.presetHelp.${preset.id}`, { defaultValue: preset.help || '' }) : '';
  const jobLine = (job) => [
    t(`mail.import.status.${job.status}`, { defaultValue: job.status }),
    t('mail.import.imported', { defaultValue: '{{count}} imported', count: Number(job.imported || 0).toLocaleString() }),
    job.duplicates ? t('mail.import.duplicates', { defaultValue: '{{count}} already there', count: Number(job.duplicates).toLocaleString() }) : null,
    job.status === 'running' && job.next_try_at ? t('mail.migrate.goesOnAt', { defaultValue: 'Goes on at {{time}}', time: nextTryTime(job.next_try_at) }) : null,
  ].filter(Boolean).join(' · ') + (job.error ? `. ${job.error}` : '');
  const footer = html`<${OverlayCancel} class="mcsh-btn mcsh-btn-ghost">${tc('actions.close', { defaultValue: 'Close' })}<//>`;
  return html`
    <${Modal} title=${t('mail.import.title', { defaultValue: 'Bring mail in' })} onClose=${onClose} footer=${footer}>
      <div class="mcsh-stack">
        <p>${t('mail.import.lede', { defaultValue: 'Into {{address}}: from another mail server, folder by folder with its flags and dates (nothing there changes, and the password is forgotten once it ends), or from a file: an mbox, an .eml, a zip or tar of mail, or a cPanel backup.', address: mailbox.address })}</p>
        <${Field} id="mcsh-import-preset" label=${t('mail.import.provider', { defaultValue: 'Provider' })} hint=${providerHint}>
          <${Select} id="mcsh-import-preset" value=${chosen} onChange=${(v) => set({ preset: v })}
            options=${[...signIns.map((s) => ({ value: s.value, label: t(s.key, { defaultValue: s.label }) })), ...presets.map((p) => ({ value: p.id, label: presetLabel(p) }))]} />
        <//>
        ${!signIn && !preset.host && html`<${Field} id="mcsh-import-host" label=${t('mail.import.server', { defaultValue: 'Server' })} hint=${t('mail.import.serverHint', { defaultValue: 'IMAP over TLS, port 993' })}>
          <input id="mcsh-import-host" class="mcsh-input" maxlength="253" value=${form.host} onInput=${(e) => set({ host: e.target.value })} placeholder=${preset.host_hint || 'imap.example.com'} autocomplete="off" />
        <//>`}
        ${!signIn && html`
          <${Field} id="mcsh-import-user" label=${t('mail.import.username', { defaultValue: 'Username' })}>
            <input id="mcsh-import-user" class="mcsh-input" maxlength="254" value=${form.username} onInput=${(e) => set({ username: e.target.value })} autocomplete="off" />
          <//>
          <${Field} id="mcsh-import-pw" label=${t('mail.import.password', { defaultValue: 'Password' })} hint=${t('mail.import.passwordHint', { defaultValue: 'Used only for this import' })}>
            <input id="mcsh-import-pw" class="mcsh-input" type="password" maxlength="512" value=${form.password} onInput=${(e) => set({ password: e.target.value })} autocomplete="new-password" />
          <//>`}
        <div><button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy || !ready} onClick=${start}>${busy ? html`<${Spinner} size=${14} />` : signIn ? t('mail.import.continueWith', { defaultValue: 'Continue with {{provider}}', provider: signIn.name }) : t('mail.import.start', { defaultValue: 'Import from the server' })}</button></div>
        <${Field} id="mcsh-import-file" label=${t('mail.import.file', { defaultValue: 'Or a file' })}>
          <input id="mcsh-import-file" class="mcsh-input" type="file" accept=".mbox,.mbx,.eml,.zip,.tar,.gz,.tgz,.bz2,.xz" onChange=${(e) => setFile(e.target.files?.[0] || null)} />
        <//>
        <div><button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${!file || progress !== null} onClick=${send}>${progress !== null ? `${progress}%` : t('mail.import.upload', { defaultValue: 'Upload and import' })}</button></div>
        ${error ? html`<${ErrorState} message=${error} onRetry=${load} />`
          : data === null ? html`<${SkeletonRows} rows=${2} height="3rem" panel=${false} />`
            : data.items.length === 0 ? html`<p class="mcsh-quiet">${t('mail.import.none', { defaultValue: 'No imports into this mailbox yet.' })}</p>`
              : html`<ul class="mcsh-prof-sessions">${data.items.map((job) => html`
                <li key=${job.id} class="mcsh-prof-session">
                  <span class="mcsh-prof-session__mark"><${Icon} name=${job.kind === 'imap' ? 'server' : 'archive'} size=${16} /></span>
                  <span class="mcsh-prof-session__main mcsh-list-row__main">
                    <span class="mcsh-prof-session__title">${job.kind === 'imap' ? t('mail.import.from', { defaultValue: '{{username}} on {{host}}', username: job.source.username, host: job.source.host }) : job.source.name}</span>
                    <span class="mcsh-prof-session__meta">${jobLine(job)}</span>
                  </span>
                  ${job.status === 'paused' && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => act(job, 'resume')}>${t('mail.import.resume', { defaultValue: 'Resume' })}</button>`}
                  ${['queued', 'running'].includes(job.status) && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => act(job, 'pause')}>${t('mail.import.pause', { defaultValue: 'Pause' })}</button>`}
                  ${['queued', 'running', 'paused'].includes(job.status) && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => act(job, 'cancel')}>${t('mail.import.cancel', { defaultValue: 'Cancel' })}</button>`}
                </li>`)}</ul>`}
      </div>
    <//>
  `;
}

/** The webmail's sign-in with the mailbox's address filled in, or null when the service has no webmail. */
function webmailLink(summary, address) {
  const base = String(summary?.hostnames?.webmail_url || '').replace(/\/+$/, '');
  return base && address ? `${base}/?address=${encodeURIComponent(address)}` : null;
}

/** The move from cPanel, fetched when the Mailboxes tab opens so the plans page, which loads this file too, never pays for it. */
function useMigrationScreens(t) {
  const [screens, setScreens] = useState(null);
  useEffect(() => {
    let alive = true;
    import('./mail-migrate.js')
      .then((mod) => { if (alive) setScreens(mod); })
      .catch(() => { if (alive) showToast(t('mail.migrate.loadFailed', { defaultValue: 'We could not load the move from cPanel. Reload the page to try again.' }), 'error'); });
    return () => { alive = false; };
  }, []);
  return screens;
}

function MailboxesTab({ id, summary, reload, t }) {
  const { confirm, modal: confirmModal } = useConfirm();
  const [items, load] = useList(mailApi.mailboxes, id);
  const domains = useVerifiedDomains(id).filter((d) => d.status === 'verified');
  const [local, setLocal] = useState('');
  const [domainId, setDomainId] = useState('');
  const [secret, setSecret] = useState(null);
  const [sessionsFor, setSessionsFor] = useState(null);
  const [importFor, setImportFor] = useState(null);
  const screens = useMigrationScreens(t);
  const [moving, setMoving] = useState(false);
  const [moved, setMoved] = useState(0);
  useEffect(() => { if (!domainId && domains[0]) setDomainId(String(domains[0].id)); }, [domains, domainId]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('import') && !params.has('import_error')) return;
    if (params.get('import') === 'started') showToast(t('mail.import.signedIn', { defaultValue: 'Signed in. The import has started, and goes on with this page closed.' }));
    else showToast(params.get('import_error') || t('mail.import.signInFailed', { defaultValue: 'The sign-in did not go through' }), 'error');
    navigate(importReturnPath(), { replace: true });
  }, []);

  return html`
    <div>
      ${domains.length === 0 ? html`<div><${Alert} tone="info">${t('mail.verifyFirst', { defaultValue: 'Verify a domain before creating mailboxes.' })}<//></div>` : html`
        <${Card} icon="user" title=${t('mail.createMailbox', { defaultValue: 'Create mailbox' })}>
          <div class="mcsh-ips-field"><input class="mcsh-input" placeholder="name" maxlength="64" value=${local} onInput=${(e) => setLocal(e.target.value)} /></div>
          <div class="mcsh-ips-field"><${DomainSelect} domains=${domains} value=${domainId} onChange=${setDomainId} /></div>
          <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!local} onClick=${() => mailApi.createMailbox(id, { domain_id: Number(domainId), local_part: local }).then((r) => { setSecret({ label: t('mail.passwordFor', { defaultValue: 'Password for {{address}}', address: r.address }), value: r.password }); setLocal(''); load(); reload(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.create', { defaultValue: 'Create' })}</button>
        <//>
      `}
      ${confirmModal}
      ${sessionsFor && html`<${WebmailSessionsModal} id=${id} mailbox=${sessionsFor} onClose=${() => setSessionsFor(null)} t=${t} />`}
      ${importFor && html`<${ImportMailModal} id=${id} mailbox=${importFor} onClose=${() => setImportFor(null)} t=${t} />`}
      ${screens && moving && html`<${screens.MoveFromCpanelModal} id=${id} onClose=${() => setMoving(false)} onStarted=${() => { load(); reload(); setMoved((n) => n + 1); }} />`}
      <${Secret} label=${secret?.label} value=${secret?.value} />
      <div class="mcsh-mail-move">
        <p>${t('mail.migrate.openLede', { defaultValue: 'Bring the mailboxes on a cPanel account here at once, with their mail and forwarders.' })}</p>
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${!screens} onClick=${() => setMoving(true)}><${Icon} name="server" size=${14} />${t('mail.migrate.open', { defaultValue: 'Move from cPanel…' })}</button>
      </div>
      ${screens && html`<${screens.MailMigrations} id=${id} seq=${moved} />`}
      ${items === null ? html`<div><${PageSkeleton} shape="list" /></div>` : items.length === 0 ? html`<div><${EmptyState} icon="mail" title=${t('mail.noMailboxes', { defaultValue: 'No mailboxes yet' })} /></div>` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table"><thead><tr><th>Address</th><th>Quota</th><th></th></tr></thead>
          <tbody>${items.map((a) => html`<tr key=${a.id}><td>${a.address}${a.totp_enabled ? html` <small class="mcsh-quiet">2FA</small>` : ''}${a.app_passwords ? html` <small class="mcsh-quiet">${t('mail.security.appCount', { defaultValue: '{{count}} app', count: a.app_passwords })}</small>` : ''}</td><td>${fmtBytes(a.quota_bytes)}</td><td>
            ${a.status !== 'disabled' && webmailLink(summary, a.address) && html`<a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${webmailLink(summary, a.address)} target="_blank" rel="noopener">${t('mail.openWebmail', { defaultValue: 'Open webmail' })}</a>`}
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" title=${t('mail.sessions.resetNote', { defaultValue: 'Resetting the password signs this mailbox out of the webmail everywhere.' })} onClick=${() => mailApi.resetPassword(id, a.id).then((r) => { setSecret({ label: t('mail.newPasswordFor', { defaultValue: 'New password for {{address}}', address: r.address }), value: r.password }); showToast(t('mail.sessions.endedAll', { defaultValue: '{{address}} is signed out of the webmail everywhere', address: r.address })); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.resetPassword', { defaultValue: 'Reset password' })}</button>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.createAppPassword(id, a.id, 'mail client').then((r) => { setSecret({ label: t('mail.security.appPasswordFor', { defaultValue: 'App password for {{address}}', address: r.address }), value: r.secret || t('mail.security.noSecret', { defaultValue: 'We could not get the secret. Delete this entry and try again.' }) }); load(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.security.appPassword', { defaultValue: 'App password' })}</button>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => setSessionsFor(a)}>${t('mail.sessions.title', { defaultValue: 'Webmail sessions' })}</button>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => setImportFor(a)}>${t('mail.import.title', { defaultValue: 'Bring mail in' })}</button>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${async () => { if (a.totp_enabled) { const ok = await confirm({ title: t('mail.security.disableTotpTitle', { defaultValue: 'Turn off two-factor login' }), body: t('mail.security.disableTotpBody', { defaultValue: 'Turn off two-factor login for {{address}}?', address: a.address }), confirmLabel: t('mail.security.turnOff', { defaultValue: 'Turn off' }), danger: true }); if (!ok) return; mailApi.disableTotp(id, a.id).then(load).catch((err) => showToast(formatApiError(err), 'error')); } else { mailApi.enableTotp(id, a.id).then((r) => { setSecret({ label: t('mail.security.totpFor', { defaultValue: 'Two-factor secret for {{address}}. Add it to an authenticator app now. We show it only once.', address: r.address }), value: r.otpauth_uri }); load(); }).catch((err) => showToast(formatApiError(err), 'error')); } }}>${a.totp_enabled ? t('mail.security.totpOff', { defaultValue: 'Turn off 2FA' }) : t('mail.security.totpOn', { defaultValue: 'Turn on 2FA' })}</button>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${async () => { const ok = await confirm({ title: t('mail.deleteMailboxTitle', { defaultValue: 'Delete mailbox' }), body: t('mail.deleteMailboxBody', { defaultValue: 'Delete {{address}} and all of its mail? This cannot be undone.', address: a.address }), confirmLabel: t('mail.delete', { defaultValue: 'Delete' }), danger: true }); if (!ok) return; mailApi.deleteMailbox(id, a.id).then(() => { load(); reload(); }).catch((err) => showToast(formatApiError(err), 'error')); }}>${t('mail.delete', { defaultValue: 'Delete' })}</button>
          </td></tr>`)}</tbody></table></div>
      `}
    </div>
  `;
}

function AliasesTab({ id, reload, t }) {
  const [items, load] = useList(mailApi.aliases, id);
  const domains = useVerifiedDomains(id).filter((d) => d.status === 'verified');
  const [local, setLocal] = useState('');
  const [targets, setTargets] = useState('');
  const [domainId, setDomainId] = useState('');
  useEffect(() => { if (!domainId && domains[0]) setDomainId(String(domains[0].id)); }, [domains, domainId]);
  return html`
    <div>
      <div>${domains.length > 0 && html`
        <${Card} icon="arrow-right" title=${t('mail.createAlias', { defaultValue: 'Create alias' })}>
          <div class="mcsh-ips-field"><input class="mcsh-input" placeholder="sales or *" maxlength="64" value=${local} onInput=${(e) => setLocal(e.target.value)} /></div>
          <div class="mcsh-ips-field"><${DomainSelect} domains=${domains} value=${domainId} onChange=${setDomainId} /></div>
          <div class="mcsh-ips-field"><input class="mcsh-input" placeholder="alice@example.com, bob@example.com" maxlength="16384" value=${targets} onInput=${(e) => setTargets(e.target.value)} /></div>
          <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!local || !targets} onClick=${() => mailApi.createAlias(id, { domain_id: Number(domainId), local_part: local, targets: targets.split(/[,\s]+/).filter(Boolean) }).then(() => { setLocal(''); setTargets(''); load(); reload(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.create', { defaultValue: 'Create' })}</button>
        <//>
      `}</div>
      ${items === null ? html`<div><${PageSkeleton} shape="list" /></div>` : items.length === 0 ? html`<div><${EmptyState} icon="arrow-right" title=${t('mail.noAliases', { defaultValue: 'No aliases' })} /></div>` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table"><thead><tr><th>Alias</th><th>Delivers to</th><th></th></tr></thead>
          <tbody>${items.map((a) => html`<tr key=${a.id}><td>${a.address}</td><td>${(a.targets || []).join(', ')}</td><td><button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.deleteAlias(id, a.id).then(() => { load(); reload(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.delete', { defaultValue: 'Delete' })}</button></td></tr>`)}</tbody></table></div>
      `}
    </div>
  `;
}

function CredentialsTab({ id, summary, reload, t }) {
  const [data, setData] = useState(null);
  const load = useCallback(() => mailApi.credentials(id).then(setData).catch((err) => showToast(formatApiError(err), 'error')), [id]);
  useEffect(() => { load(); }, [load]);
  const domains = useVerifiedDomains(id);
  const [label, setLabel] = useState('');
  const [domainId, setDomainId] = useState('');
  const [secret, setSecret] = useState(null);
  useEffect(() => { if (!domainId && domains[0]) setDomainId(String(domains[0].id)); }, [domains, domainId]);
  const items = data?.items;
  return html`
    <div>
      <${Card} icon="settings" title=${t('mail.serverSettings', { defaultValue: 'Server settings' })}>
        <${CopyValue} label="Host" value=${data?.smtp?.smtp_host || summary.hostnames?.smtp_host || '—'} />
        <p>${t('mail.smtpHint', { defaultValue: 'Port 587 (STARTTLS) or 465 (TLS). The username is the credential address; From must be on a verified domain.' })}</p>
      <//>
      <div>${domains.length > 0 && html`
        <${Card} icon="lock" title=${t('mail.createCredential', { defaultValue: 'Create SMTP credential' })}>
          <div class="mcsh-ips-field"><input class="mcsh-input" placeholder="production app" maxlength="100" value=${label} onInput=${(e) => setLabel(e.target.value)} /></div>
          <div class="mcsh-ips-field"><${DomainSelect} domains=${domains} value=${domainId} onChange=${setDomainId} /></div>
          <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" onClick=${() => mailApi.createCredential(id, { domain_id: Number(domainId), label: label || 'default' }).then((r) => { setSecret({ label: t('mail.smtpPasswordFor', { defaultValue: 'SMTP password for {{address}}', address: r.address }), value: r.password }); setLabel(''); load(); reload(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.create', { defaultValue: 'Create' })}</button>
        <//>
      `}</div>
      <${Secret} label=${secret?.label} value=${secret?.value} />
      ${items == null ? html`<div><${PageSkeleton} shape="list" /></div>` : items.length === 0 ? html`<div><${EmptyState} icon="lock" title=${t('mail.noCredentials', { defaultValue: 'No SMTP credentials' })} /></div>` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table"><thead><tr><th>Username</th><th>Label</th><th></th></tr></thead>
          <tbody>${items.map((a) => html`<tr key=${a.id}><td>${a.address}</td><td>${a.display_name || '—'}</td><td>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.rotateCredential(id, a.id).then((r) => setSecret({ label: t('mail.newSmtpPasswordFor', { defaultValue: 'New SMTP password for {{address}}', address: r.address }), value: r.password })).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.rotate', { defaultValue: 'Rotate' })}</button>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.deleteCredential(id, a.id).then(() => { load(); reload(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.delete', { defaultValue: 'Delete' })}</button>
          </td></tr>`)}</tbody></table></div>
      `}
    </div>
  `;
}

function ApiKeysTab({ id, t }) {
  const [items, load] = useList(mailApi.apiKeys, id);
  const [label, setLabel] = useState('');
  const [secret, setSecret] = useState(null);
  return html`
    <div>
      <${Card} icon="code" title=${t('mail.sendApi', { defaultValue: 'Send over HTTPS' })}>
        <pre><code>POST /api/v1/mail/send
X-Api-Key: mk_…
{"from":"no-reply@your-domain","to":["someone@example.com"],"subject":"Hi","text":"Hello"}</code></pre>
        <div class="mcsh-ips-field"><input class="mcsh-input" placeholder="billing service" maxlength="100" value=${label} onInput=${(e) => setLabel(e.target.value)} /></div>
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" onClick=${() => mailApi.createApiKey(id, label || 'default').then((r) => { setSecret({ label: t('mail.apiKeyLabel', { defaultValue: 'API key "{{label}}"', label: r.label }), value: r.key }); setLabel(''); load(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.createApiKey', { defaultValue: 'Create API key' })}</button>
      <//>
      <${Secret} label=${secret?.label} value=${secret?.value} />
      ${items === null ? html`<div><${PageSkeleton} shape="list" /></div>` : items.length === 0 ? html`<div><${EmptyState} icon="lock" title=${t('mail.noApiKeys', { defaultValue: 'No API keys' })} /></div>` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table"><thead><tr><th>Key</th><th>Label</th><th>Last used</th><th></th></tr></thead>
          <tbody>${items.map((k) => html`<tr key=${k.id}><td><code>${k.key_prefix}…</code></td><td>${k.label}</td><td>${fmtDate(k.last_used_at)}</td><td><button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.revokeApiKey(id, k.id).then(load).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.revoke', { defaultValue: 'Revoke' })}</button></td></tr>`)}</tbody></table></div>
      `}
    </div>
  `;
}

function WebhooksTab({ id, t }) {
  const [items, load] = useList(mailApi.webhooks, id);
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState(null);
  return html`
    <div>
      <${Card} icon="link" title=${t('mail.addWebhook', { defaultValue: 'Add webhook' })}>
        <p>${t('mail.webhookHint', { defaultValue: 'We POST JSON events (accepted, delivered, deferred, bounced, complaint) signed with X-Mail-Signature (HMAC-SHA256).' })}</p>
        <div class="mcsh-ips-field"><input class="mcsh-input" placeholder="https://app.example.com/hooks/mail" maxlength="1024" value=${url} onInput=${(e) => setUrl(e.target.value)} /></div>
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!url.startsWith('https://')} onClick=${() => mailApi.createWebhook(id, { url, events: [] }).then((r) => { setSecret({ label: t('mail.webhookSecret', { defaultValue: 'Webhook signing secret' }), value: r.secret }); setUrl(''); load(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.add', { defaultValue: 'Add' })}</button>
      <//>
      <${Secret} label=${secret?.label} value=${secret?.value} />
      ${items === null ? html`<div><${PageSkeleton} shape="list" /></div>` : items.length === 0 ? html`<div><${EmptyState} icon="link" title=${t('mail.noWebhooks', { defaultValue: 'No webhooks' })} /></div>` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table"><thead><tr><th>URL</th><th>Status</th><th></th></tr></thead>
          <tbody>${items.map((w) => html`<tr key=${w.id}><td><code>${w.url}</code></td><td>${w.enabled ? (w.last_status || 'enabled') : 'disabled'}</td><td><button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.deleteWebhook(id, w.id).then(load).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.remove', { defaultValue: 'Remove' })}</button></td></tr>`)}</tbody></table></div>
      `}
    </div>
  `;
}

function SuppressionsTab({ id, t }) {
  const [items, load] = useList(mailApi.suppressions, id);
  const [address, setAddress] = useState('');
  return html`
    <div>
      <${Card} icon="ban" title=${t('mail.suppressions', { defaultValue: 'Suppression list' })}>
        <p>${t('mail.suppressionHint', { defaultValue: 'This service never sends mail to these addresses again. We add hard bounces and complaints automatically.' })}</p>
        <div class="mcsh-ips-field"><input class="mcsh-input" placeholder="someone@example.com" maxlength="320" value=${address} onInput=${(e) => setAddress(e.target.value)} /></div>
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!address.includes('@')} onClick=${() => mailApi.addSuppression(id, address).then(() => { setAddress(''); load(); }).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.suppress', { defaultValue: 'Suppress' })}</button>
      <//>
      ${items === null ? html`<div><${PageSkeleton} shape="list" /></div>` : items.length === 0 ? html`<div><${EmptyState} icon="ban" title=${t('mail.noSuppressions', { defaultValue: 'Suppression list is empty' })} /></div>` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table"><thead><tr><th>Address</th><th>Reason</th><th></th></tr></thead>
          <tbody>${items.map((s) => html`<tr key=${s.id}><td>${s.address}</td><td>${s.reason}</td><td><button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => mailApi.removeSuppression(id, s.id).then(load).catch((err) => showToast(formatApiError(err), 'error'))}>${t('mail.remove', { defaultValue: 'Remove' })}</button></td></tr>`)}</tbody></table></div>
      `}
    </div>
  `;
}

function LogsTab({ id, t }) {
  const [data, setData] = useState(null);
  const [category, setCategory] = useState('');
  const load = useCallback(() => mailApi.events(id, { category, hours: 168, limit: 200 }).then(setData).catch((err) => showToast(formatApiError(err), 'error')), [id, category]);
  useEffect(() => { load(); }, [load]);
  return html`
    <div>
      <div class="mcsh-ips-field">
        <${Select} value=${category} onChange=${(v) => setCategory(String(v))} aria-label="Event type" options=${[
          { value: '', label: t('mail.allEvents', { defaultValue: 'All events, last 7 days' }) },
          { value: 'delivered', label: t('mail.tabsDelivered', { defaultValue: 'Delivered' }) },
          { value: 'deferred', label: t('mail.deferred', { defaultValue: 'Deferred' }) },
          { value: 'bounced', label: t('mail.bounced', { defaultValue: 'Bounced' }) },
          { value: 'complaint', label: t('mail.complaints', { defaultValue: 'Complaints' }) },
        ]} />
      </div>
      ${!data ? html`<div><${PageSkeleton} shape="list" /></div>` : data.items.length === 0 ? html`<div><${EmptyState} icon="mail" title=${t('mail.noEvents', { defaultValue: 'No events in this window' })} /></div>` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table"><thead><tr><th>When</th><th>Event</th><th>To</th><th>Response</th></tr></thead>
          <tbody>${data.items.map((e) => html`<tr key=${e.id}><td>${fmtDate(e.occurred_at)}</td><td><${StatusPill} status=${e.category === 'delivered' ? 'active' : e.category === 'bounced' ? 'failed' : 'pending'} label=${e.category} /></td><td>${e.recipient || '—'}</td><td><code>${e.response || e.remote_host || '—'}</code></td></tr>`)}</tbody></table></div>
      `}
    </div>
  `;
}


/** The health items about the customer's own setup and sending; the tab shows no other. */
const HEALTH_ITEMS = ['domains', 'spf_dkim', 'dmarc', 'mx', 'rates', 'tls', 'frozen', 'review'];

function ReputationTab({ id, t, summary }) {
  const [data, setData] = useState(null);
  const load = useCallback(() => mailApi.reputation(id).then(setData).catch((err) => showToast(formatApiError(err), 'error')), [id]);
  useEffect(() => { load(); }, [load]);
  if (!data) return html`<div class="mcsh-quiet">${t('mail.loading', { defaultValue: 'Loading…' })}</div>`;
  const health = data.health || { score: 0, grade: 'poor', items: [] };
  const items = (health.items || []).filter((it) => HEALTH_ITEMS.includes(it.key));
  const limits = data.thresholds || {};
  const tone = data.verdict === 'freeze' ? 'error' : data.verdict === 'review' ? 'warn' : 'info';
  const verdict = t(`mail.reputation.verdict.${data.verdict}`, { defaultValue: '', days: data.window_days });
  const pauses = (freeze) => (freeze != null ? html` <span class="mcsh-quiet">(${t('mail.reputation.pausesAt', { defaultValue: 'sending pauses at {{freeze}}%', freeze })})</span>` : '');
  const pass = t('mail.reputation.pass', { defaultValue: 'pass' });
  const missing = t('mail.reputation.missing', { defaultValue: 'missing' });
  return html`
    <div>
      <${Card} icon="activity" title=${t('mail.health.title', { defaultValue: 'Inbox health' })}>
        <div class=${`mcsh-alert mcsh-alert--${health.score >= 75 ? 'info' : 'warn'}`}><strong>${health.score}/100</strong> · ${t(`mail.health.grade.${health.grade}`, { defaultValue: health.grade })}. ${t('mail.health.lede', { defaultValue: 'The checks a mail tester runs, kept up to date from your domains and your sending.' })}</div>
        <ul class="mcsh-mail-health">
          ${items.map((it) => html`<li key=${it.key} class=${`is-${it.status}`}><strong>${t(`mail.health.items.${it.key}`, { defaultValue: it.key })}</strong> <span>${it.detail}</span></li>`)}
        </ul>
        ${summary?.kind === 'relay' && html`
          <div class="mcsh-ips-field" style="margin-top:0.75rem">
            <label class="mcsh-label">${t('mail.health.category', { defaultValue: 'Default message category' })}</label>
            <${Select} value=${data.default_category || 'transactional'} onChange=${(v) => mailApi.setCategory(id, String(v)).then(load).catch((err) => showToast(formatApiError(err), 'error'))} aria-label="Category" options=${[{ value: 'transactional', label: t('mail.health.transactional', { defaultValue: 'Transactional (receipts, alerts)' }) }, { value: 'marketing', label: t('mail.health.marketing', { defaultValue: 'Marketing (newsletters) with one-click unsubscribe' }) }]} />
            <p class="mcsh-quiet mcsh-xs">${t('mail.health.categoryHint', { defaultValue: 'Gmail and Yahoo require one-click unsubscribe on bulk mail. Per message, set category on the send API or the X-Mail-Category header over SMTP.' })}</p>
          </div>
        `}
      <//>
      <${Card} icon="shield" title=${t('mail.reputation.title', { defaultValue: 'Sender reputation, last {{days}} days', days: data.window_days })}>
        ${verdict && html`<div class=${`mcsh-alert mcsh-alert--${tone}`}>${verdict}${data.note ? html` <span class="mcsh-quiet">(${data.note})</span>` : ''}</div>`}
        <ul>
          <li>${Number(data.sent).toLocaleString()} ${t('mail.reputation.sent', { defaultValue: 'sent' })}</li>
          <li>${t('mail.reputation.bounceRate', { defaultValue: 'Bounce rate' })}: ${data.bounce_pct}%${pauses(limits.bounce_freeze_pct)}</li>
          <li>${t('mail.reputation.complaintRate', { defaultValue: 'Complaint rate' })}: ${data.complaint_pct}%${pauses(limits.complaint_freeze_pct)}</li>
        </ul>
      <//>
      <${Card} icon="globe" title=${t('mail.reputation.authentication', { defaultValue: 'Authentication per domain' })}>
        <div class="mcsh-table-wrap"><table class="mcsh-table">
          <thead><tr><th>${t('mail.reputation.domain', { defaultValue: 'Domain' })}</th><th>SPF</th><th>DKIM</th><th>DMARC</th><th>MTA-STS</th></tr></thead>
          <tbody>
            ${data.domains.map((d) => html`<tr key=${d.domain}><td>${d.domain}</td><td>${d.checks.spf ? pass : missing}</td><td>${d.checks.dkim ? pass : missing}</td><td>${d.checks.dmarc ? `p=${d.dmarc_policy || 'none'}` : missing}</td><td>${d.mta_sts_mode || 'testing'}</td></tr>`)}
          </tbody>
        </table></div>
      <//>
      <${Card} icon="inbox" title=${t('mail.reputation.reports', { defaultValue: 'Reports from receivers' })}>
        <p class="mcsh-quiet">${t('mail.reputation.reportsHint', { defaultValue: 'DMARC aggregate and TLS-RPT reports mailbox providers send about your domain. They arrive daily once mail flows.' })}</p>
        ${data.reports.length === 0 ? html`<p class="mcsh-quiet">${t('mail.reputation.noReports', { defaultValue: 'No reports received yet.' })}</p>` : html`
          <div class="mcsh-table-wrap"><table class="mcsh-table">
            <thead><tr><th>${t('mail.reputation.received', { defaultValue: 'Received' })}</th><th>${t('mail.reputation.type', { defaultValue: 'Type' })}</th><th>${t('mail.reputation.domain', { defaultValue: 'Domain' })}</th><th>${t('mail.reputation.reporter', { defaultValue: 'Reporter' })}</th><th>${t('mail.reputation.passed', { defaultValue: 'Passed' })}</th><th>${t('mail.reputation.failed', { defaultValue: 'Failed' })}</th></tr></thead>
            <tbody>
              ${data.reports.map((r) => html`<tr key=${r.id}><td>${fmtDate(r.received_at)}</td><td>${r.type.toUpperCase()}</td><td>${r.domain}</td><td>${r.reporter || '—'}</td><td>${r.passed}</td><td>${r.failed}</td></tr>`)}
            </tbody>
          </table></div>
        `}
      <//>
    </div>
  `;
}


function PlanTab({ id, summary, reload, t }) {
  useDisplayCurrency();
  const [plans, setPlans] = useState(null);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const orgServiceId = summary.org_service_id;
  useEffect(() => {
    if (!orgServiceId) { setPlans([]); return; }
    mailApi.planOptions(orgServiceId).then((r) => setPlans(r.pricing || r.plans || r || [])).catch((err) => { showToast(formatApiError(err), 'error'); setPlans([]); });
  }, [orgServiceId]);
  const next = (plans || []).find((p) => String(p.id) === String(picked));

  async function change() {
    if (!next) return;
    setBusy(true);
    try {
      const res = await mailApi.changePlan(orgServiceId, next.id, `mail-plan:${orgServiceId}:${next.id}`);
      setConfirming(false);
      const invoiceId = res?.invoice_id || res?.org_invoice_id;
      if (invoiceId) {
        showToast(t('mail.planTab.invoiceCreated', { defaultValue: 'Pay the new invoice to apply the plan change' }));
        navigate(`/account/invoices/${invoiceId}`);
        return;
      }
      showToast(res?.message || t('mail.planTab.changed', { defaultValue: 'Plan changed' }));
      reload();
    } catch (err) {
      const invoiceId = err?.detail?.invoice_id;
      if (invoiceId) {
        showToast(t('mail.planTab.pendingInvoice', { defaultValue: 'A plan change is already awaiting payment' }));
        navigate(`/account/invoices/${invoiceId}`);
        return;
      }
      showToast(formatApiError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (plans === null) return html`<div class="mcsh-quiet">${t('mail.loading', { defaultValue: 'Loading…' })}</div>`;
  return html`
    <div>
      <${Card} icon="credit-card" title=${t('mail.planTab.title', { defaultValue: 'Plan' })}>
        ${!orgServiceId && html`<p class="mcsh-quiet">${t('mail.planTab.billingPage', { defaultValue: 'Change this service\'s plan from your billing page.' })}</p>`}
        ${orgServiceId && plans.length === 0 && html`<p class="mcsh-quiet">${t('mail.planTab.noOptions', { defaultValue: 'No other sizes are offered on this billing cycle.' })}</p>`}
        ${plans.length > 0 && html`
          <p class="mcsh-quiet">${t('mail.planTab.hint', { defaultValue: 'Upgrades take effect as soon as you pay the invoice, and the new quotas apply right away. You cannot downgrade below what you already use.' })}</p>
          <div class="mcsh-stack">
            ${plans.map((p) => html`
              <label key=${p.id} class=${`mcsh-choice${p.current ? ' is-current' : ''}${String(picked) === String(p.id) ? ' is-on' : ''}`}>
                <input type="radio" name="mail-plan" value=${p.id} disabled=${p.current || busy} checked=${String(picked) === String(p.id)} onChange=${() => setPicked(String(p.id))} />
                <span><strong>${p.product_name}</strong>${p.name && p.name !== p.product_name ? ` · ${p.name}` : ''}${p.current ? ` (${t('mail.planTab.current', { defaultValue: 'current' })})` : ''}</span>
                <span class="mcsh-quiet">${rowPrice(p)} / ${p.billing_cycle}</span>
              </label>
            `)}
          </div>
          <div class="mcsh-actions" style="margin-top:0.75rem">
            <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!next || busy} onClick=${() => setConfirming(true)}>${t('mail.planTab.changeTo', { defaultValue: 'Change to {{name}}', name: next ? next.product_name : '…' })}</button>
          </div>
          ${confirming && next && html`
            <div class="mcsh-alert mcsh-alert--info">
              <div>
                <strong>${t('mail.planTab.confirmTitle', { defaultValue: 'Change to {{name}}?', name: next.product_name })}</strong>
                <p>${t('mail.planTab.confirmBody', { defaultValue: '{{price}} per {{cycle}}. If a payment is due, we take you to the invoice, and the change applies once you pay it.', price: rowPrice(next), cycle: next.billing_cycle })}</p>
                <p><button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy} onClick=${change}>${t('mail.planTab.confirm', { defaultValue: 'Confirm' })}</button> <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => setConfirming(false)}>${t('mail.planTab.cancel', { defaultValue: 'Cancel' })}</button></p>
              </div>
            </div>
          `}
        `}
      <//>
    </div>
  `;
}
