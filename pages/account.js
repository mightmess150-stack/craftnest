/**
 * The client area: the overview and AutoPay.
 * Invoices live in `invoices.js`; subscription detail in `subscriptions.js`;
 * profile settings in `profile.js`.
 *
 * `/account` is copied from the running www.mcserverhost.com page, not
 * invented: a green "Dashboard" eyebrow, three hero cards (forum profile,
 * wallet, monthly overview), then subscriptions + invoices on the left and
 * a vertical Quick Actions list on the right. The four-stat grid and the
 * six-button action row were ours and were wrong.
 *
 * Invoices live in `invoices.js`. The list and pay flow are large enough
 * that they load on their own rather than riding every account hop.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useT } from '../lib/i18n.js';
import { money, shortDate } from '../lib/format.js';
import { formatPrimary, useDisplayCurrency } from '../lib/display-currency.js';
import { getQuery, navigate, prefetchRoute } from '../router.js';
import { openWallet } from '../components/wallet-drawer.js';
import { leavingClass, usePresence } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import { useScrollLock } from '../components/scroll-lock.js';
import { showToast } from '../components/toast.js';
import { OPEN_TICKETS, needsYou } from '../lib/support-data.js';
import { useResource } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import { CREDIT, DEPOSITS, FORUM_PROFILE, INVOICES, ME, REFUNDS } from '../lib/account-data.js';
import { PageSkeleton } from '../components/skeleton.js';
import { ReferralPanel } from '../components/referral-panel.js';
import { Select } from '../components/select.js';
import {
  asList,
  billingCycle,
  creditDollars,
  cyclePerLabelKey,
  cyclePrice,
  displayName,
  invoiceAmount,
  invoiceDate,
  invoiceStatus,
  isActiveSubscription,
  isExternalService,
  isListedInvoice,
  isSubscription,
  isUnpaidInvoice,
  monthlyEquivalent,
  ramGb,
  serverIdOf,
  serviceStatus,
  statusTone,
} from '../lib/account.js';
import { useServices } from '../lib/use-services.js';
import { billingCycleKey, isStandaloneService, standaloneMonthly } from '../lib/priority-support.js';
import { addonKind, addonRowParts, isServerAddonService, nameKey } from '../lib/server-addons.js';
import { serviceName } from '../lib/service-state.js';

const html = htm.bind(h);

const STANDALONE_CYCLE = {
  monthly: 'priority.cycle.monthly',
  weekly: 'priority.cycle.weekly',
  quarterly: 'priority.cycle.quarterly',
  yearly: 'priority.cycle.yearly',
  one_time: 'priority.cycle.oneTime',
};

const STANDALONE_PER = {
  monthly: 'priority.per.monthly',
  weekly: 'priority.per.weekly',
  quarterly: 'priority.per.quarterly',
  yearly: 'priority.per.yearly',
  one_time: 'priority.per.oneTime',
};

const ADDON_ICON = { container_cpu: 'cpu', container_auto_backups: 'archive', server_management: 'wrench' };

/** A subscription's name: a service sold on its own by product name, an add-on with its server, a server by its plan. */
function subscriptionTitle(sub, t, ts, services = []) {
  if (isServerAddonService(sub)) {
    const tv = useT('server');
    const { name, server } = addonRowParts(sub, services, serviceName, (kind) => (nameKey(kind) ? tv(nameKey(kind)) : null));
    return server ? t('subscriptions.addonFor', { name, server }) : name;
  }
  if (isStandaloneService(sub)) return sub.product?.name || sub.product_name || ts('priority.title');
  return isExternalService(sub) ? t('subscriptions.externalServer') : t('subscriptions.ramPlan', { ram: ramGb(sub) });
}

function PageHeader({ title, subtitle, backLabel, backHref = '/account', actions }) {
  return html`
    <div class="mcsh-acct__head">
      ${backLabel
        && html`
            <a class="mcsh-acct-back" href=${backHref} onClick=${go(backHref)}>
              <${Icon} name="chevron-left" size=${16} />${backLabel}
            </a>
          `}
      <div class="mcsh-acct__head-row">
        <div>
          <h1 class="mcsh-h2">${title}</h1>
          ${subtitle && html`<p class="mcsh-muted mcsh-mt-sm">${subtitle}</p>`}
        </div>
        ${actions}
      </div>
    </div>
  `;
}

function Stat({ label, value, tone }) {
  return html`
    <div class="mcsh-stat-card">
      <p class="mcsh-stat-card__label">${label}</p>
      <p class=${`mcsh-stat-card__value${tone ? ` is-${tone}` : ''}`}>${value}</p>
    </div>
  `;
}

function EmptyState({ icon, title, body, action }) {
  return html`
    <div class="mcsh-empty">
      <span class="mcsh-empty__icon"><${Icon} name=${icon} size=${24} /></span>
      <h3>${title}</h3>
      <p>${body}</p>
      ${action}
    </div>
  `;
}

const QUICK_LINKS = [
  { href: '/account/invoices', key: 'viewInvoices', icon: 'file-text' },
  // Auto-pay had a label written for it and no link: the page existed and the
  // hub was the one place it was not reachable from.
  { href: '/account/auto-pay', key: 'autoPay', icon: 'refresh-cw' },
  { href: '/servers?tab=networking', key: 'floatingIps', icon: 'globe' },
  { href: '/account/mail', key: 'email', icon: 'mail' },
  { href: '/account/object-storage', key: 'objectStorage', icon: 'hard-drive' },
  { href: '/support', key: 'supportTickets', icon: 'life-buoy' },
  { href: '/products', key: 'browsePlans', icon: 'zap' },
  { href: '/servers', key: 'myServers', icon: 'server' },
  { href: '/account/profile', key: 'accountSettings', icon: 'settings' },
];

function Pulse({ class: className }) {
  return html`<div class=${`mcsh-skel mcsh-ca-pulse ${className || ''}`}></div>`;
}

function RowSkeleton({ rows = 3 }) {
  return html`
    <div class="mcsh-ca-skel">
      ${Array.from({ length: rows }, (_, i) => html`
        <div class="mcsh-ca-skel-row" key=${i}>
          <${Pulse} class="mcsh-ca-pulse--icon" />
          <div class="mcsh-ca-skel-copy">
            <${Pulse} class="mcsh-ca-pulse--title" />
            <${Pulse} class="mcsh-ca-pulse--meta" />
          </div>
          <${Pulse} class="mcsh-ca-pulse--value" />
        </div>
      `)}
    </div>
  `;
}

/** A read that has answered, one way or the other: the page does not wait for it any longer. */
const known = (read) => read.data != null || Boolean(read.error);

/** What a failed read says: the page treats it as an empty answer. */
const READ = { words: () => 'failed' };

/**
 * The longest the dashboard holds its first paint for every card to have an
 * answer. A slow read then draws its own card as a placeholder, and the card
 * fills in when it lands.
 */
const GATE_MS = 2500;

/**
 * The profile card's body comes from its own module, loaded after the first
 * paint: it draws with the forum's avatar and role badge, which bring the
 * forum's composer with them. The profile read starts with the page, so the
 * module and the answer arrive together. `failed` is a module that did not load.
 */
function useForumProfileCard() {
  const [card, setCard] = useState({ View: null, failed: false });
  useEffect(() => {
    let alive = true;
    import('../components/forum-profile-card.js')
      .then((m) => alive && setCard({ View: m.ForumProfileCard, failed: false }))
      .catch(() => alive && setCard({ View: null, failed: true }));
    return () => { alive = false; };
  }, []);
  return card;
}

/**
 * The dashboard's forum profile card. `read` is the member's own profile
 * (`FORUM_PROFILE`). A brand with no forum, or a read that failed, leaves the
 * card saying there is no profile, with no button to a page that is not there.
 */
function ForumProfile({ read, waiting }) {
  const t = useT('account');
  const { View, failed } = useForumProfileCard();
  const profile = read.data?.profile;
  const missing = !waiting && (failed || (read.data == null && Boolean(read.error)) || (read.data != null && !profile?.handle));
  const loading = !missing && (waiting || read.data == null || !View);

  if (missing) {
    return html`
      <section class="mcsh-ca-card mcsh-ca-profile is-empty">
        <div class="mcsh-ca-profile__empty">
          <span class="mcsh-ca-profile__empty-icon"><${Icon} name="user" size=${40} /></span>
          <p>${t('profile.noForumProfile')}</p>
        </div>
      </section>
    `;
  }

  return html`
    <section class="mcsh-ca-card mcsh-ca-profile" aria-busy=${loading ? 'true' : undefined}>
      <div class="mcsh-ca-card__label">
        <span class="mcsh-ca-card__glyph"><${Icon} name="user" size=${16} /></span>
        <h2>${t('profile.forumTitle')}</h2>
      </div>
      ${loading
        ? html`
            <div class="mcsh-ca-profile__who">
              <${Pulse} class="mcsh-ca-pulse--avatar" />
              <div class="mcsh-ca-profile__id">
                <${Pulse} class="mcsh-ca-pulse--title" />
                <${Pulse} class="mcsh-ca-pulse--meta" />
              </div>
            </div>
            <${Pulse} class="mcsh-ca-pulse--stats" />
          `
        : html`<${View} profile=${profile} />`}
    </section>
  `;
}

export function AccountPage() {
  const t = useT('account');
  const ts = useT('support');
  // Renewal prices show in the display currency; invoices, refunds and the
  // wallet stay in the dollars they are kept in.
  useDisplayCurrency();
  const [autoPayOpen, setAutoPayOpen] = useState(false);
  const meRead = useResource(ME.key, ME.load, READ);
  const creditRead = useResource(CREDIT.key, CREDIT.load, READ);
  const depositsRead = useResource(DEPOSITS.key, DEPOSITS.load, READ);
  const invoicesRead = useResource(INVOICES.key, INVOICES.load, READ);
  const refundsRead = useResource(REFUNDS.key, REFUNDS.load, READ);
  const ticketsRead = useResource(OPEN_TICKETS.key, OPEN_TICKETS.load, READ);
  // Not one of the reads the first paint waits for: the profile card draws its
  // own placeholder, so a slow forum never holds the wallet and the invoices back.
  const forumRead = useResource(FORUM_PROFILE.key, FORUM_PROFILE.load, READ);
  // The same list the navbar and `/servers` read, so a subscription cancelled
  // in one place is gone from all three.
  const { items, loading: servicesLoading } = useServices();
  const services = items || [];

  // The page draws once, with every card's answer in it: a payment alert that
  // arrives later would push the three cards under it down. A page seen before
  // has all of it in the cache and draws at once; a first visit shows the
  // placeholder page (after 300 ms) and swaps to the real one in one step.
  const settled = [meRead, creditRead, depositsRead, invoicesRead, refundsRead, ticketsRead].every(known)
    && (items != null || !servicesLoading);
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    if (settled) return undefined;
    const timer = setTimeout(() => setGaveUp(true), GATE_MS);
    return () => clearTimeout(timer);
  }, [settled]);
  const waiting = !settled && !gaveUp;

  useGlide();

  useEffect(() => {
    const q = getQuery();
    if (q.autopay === 'success') {
      showToast(t('autoPay.title'), 'success');
      navigate('/account', { replace: true });
    }
  }, []);

  // Ready before it is opened: once the dashboard has drawn, the pages its
  // links lead to load their modules while the customer reads.
  useEffect(() => {
    if (waiting) return undefined;
    const warmLinks = () => ['/account/invoices', '/account/profile', '/support'].forEach(prefetchRoute);
    const id = typeof requestIdleCallback === 'function' ? requestIdleCallback(warmLinks, { timeout: 2000 }) : setTimeout(warmLinks, 800);
    return () => (typeof cancelIdleCallback === 'function' && typeof id === 'number' ? cancelIdleCallback(id) : clearTimeout(id));
  }, [waiting]);

  const me = waiting ? null : (meRead.data || (meRead.error ? {} : null));
  const invoices = waiting ? [] : (invoicesRead.data || []);
  const credit = waiting ? null : (creditRead.data || (creditRead.error ? {} : null));
  const confirming = waiting ? [] : (depositsRead.data || []);
  const refunds = waiting ? [] : (refundsRead.data || []).filter((r) => r.status === 'pending' || r.status === 'failed');
  const tickets = waiting ? null : (ticketsRead.data || (ticketsRead.error ? [] : null));
  const walletLoading = waiting || credit == null;
  const invLoading = waiting || (invoicesRead.data == null && !invoicesRead.error);
  const subsLoading = waiting || (items == null && servicesLoading);

  const subscriptions = useMemo(() => services.filter(isSubscription), [services]);
  const active = useMemo(() => services.filter(isActiveSubscription), [services]);
  const unpaid = useMemo(() => invoices.filter(isUnpaidInvoice), [invoices]);
  const listedInvoices = useMemo(() => invoices.filter(isListedInvoice), [invoices]);
  const currency = invoices[0]?.currency || 'USD';
  const creditBal = creditDollars(credit, me);
  const walletCurrency = credit?.credit_currency || me?.credit_currency || 'USD';
  const recurring = active.reduce((n, s) => n + (isStandaloneService(s) || isServerAddonService(s) ? standaloneMonthly(s) : monthlyEquivalent(s)), 0);
  const unpaidTotal = unpaid.reduce((n, i) => n + invoiceAmount(i), 0);

  return html`
    <div class="mcsh-acct mcsh-ca" key=${waiting ? 'wait' : 'page'} aria-busy=${waiting ? 'true' : undefined}>
      <div class="mcsh-wrap mcsh-acct-wrap">
        <header class="mcsh-ca-head">
          <div>
            <p class="mcsh-ca-eyebrow">${t('dashboard.label')}</p>
            <h1 class="mcsh-ca-title">
              ${waiting
                ? html`<${Pulse} class="mcsh-ca-pulse--hello" />`
                : t('dashboard.welcomeBack', { username: displayName(me) })}
            </h1>
          </div>
          <a class="mcsh-ca-settings" href="/account/profile" onClick=${go('/account/profile')}>
            <${Icon} name="settings" size=${16} />
            <span>${t('dashboard.settings')}</span>
          </a>
        </header>

        ${unpaid.length > 0
          && html`
            <div class="mcsh-ca-unpaid">
              <div class="mcsh-ca-unpaid__icon">
                <${Icon} name="alert-triangle" size=${20} />
              </div>
              <div class="mcsh-ca-unpaid__body">
                <h3>${t('dashboard.paymentRequired')}</h3>
                <p>${t('dashboard.unpaidInvoicesText', { count: unpaid.length, total: money(unpaidTotal, currency) })}</p>
                <a class="mcsh-ca-unpaid__btn" href="/account/invoices" onClick=${go('/account/invoices')}>
                  ${t('dashboard.viewUnpaidInvoices')}
                  <${Icon} name="arrow-right" size=${16} />
                </a>
              </div>
            </div>
          `}

        <div class="mcsh-ca-heroes">
          <${ForumProfile} read=${forumRead} waiting=${waiting} />

          <section class="mcsh-ca-card mcsh-ca-wallet">
            <div class="mcsh-ca-wallet__top">
              <div class="mcsh-ca-card__label">
                <span class="mcsh-ca-card__glyph"><${Icon} name="wallet" size=${16} /></span>
                <h2>${t('wallet.title')}</h2>
              </div>
              <button type="button" class="mcsh-ca-wallet__manage" onClick=${openWallet}>
                ${t('wallet.manage')}
                <${Icon} name="chevron-right" size=${12} />
              </button>
            </div>
            <p class="mcsh-ca-wallet__kicker">${t('wallet.totalBalance')}</p>
            ${walletLoading
              ? html`<${Pulse} class="mcsh-ca-pulse--total" />`
              : html`<p class="mcsh-ca-wallet__total">${money(creditBal, walletCurrency)}</p>`}
            <div class="mcsh-ca-wallet__split">
              <div class="mcsh-ca-wallet__chip">
                <span><${Icon} name="credit-card" size=${12} />${t('wallet.credit')}</span>
                ${walletLoading ? html`<${Pulse} class="mcsh-ca-pulse--chip" />` : html`<strong>${money(creditBal, walletCurrency)}</strong>`}
              </div>
              ${confirming.length > 0 && html`
                <div class="mcsh-ca-wallet__chip">
                  <span><${Icon} name="clock" size=${12} />${t('wallet.confirming', {
                    defaultValue: 'Confirming',
                  })}</span>
                  <strong>${confirming.length}</strong>
                </div>
              `}
            </div>
            <div class="mcsh-ca-wallet__actions">
              <button type="button" class="mcsh-ca-wallet__add" onClick=${openWallet}>
                <${Icon} name="wallet" size=${16} />
                <span>${t('wallet.addFunds')}</span>
              </button>
              <button type="button" class="mcsh-ca-wallet-autopay" onClick=${() => setAutoPayOpen(true)}>
                <${Icon} name="refresh-cw" size=${16} />
                <span>${t('autoPay.title')}</span>
              </button>
            </div>
          </section>

          <section class="mcsh-ca-card mcsh-ca-overview">
            <div class="mcsh-ca-card__label">
              <span class="mcsh-ca-card__glyph"><${Icon} name="activity" size=${16} /></span>
              <h2>${t('overview.title')}</h2>
            </div>
            <dl class="mcsh-ca-overview__list">
              <div>
                <dt>${t('overview.recurringCosts')}</dt>
                <dd>${subsLoading ? html`<${Pulse} class="mcsh-ca-pulse--dd" />` : formatPrimary(recurring)}</dd>
              </div>
              <div>
                <dt>${t('overview.activePlans')}</dt>
                <dd>${subsLoading ? html`<${Pulse} class="mcsh-ca-pulse--dd" />` : active.length}</dd>
              </div>
              <div>
                <dt>${t('overview.unpaidInvoices')}</dt>
                <dd class=${unpaid.length ? 'is-bad' : 'is-ok'}>
                  ${invLoading ? html`<${Pulse} class="mcsh-ca-pulse--dd" />` : unpaid.length}
                </dd>
              </div>
            </dl>
            <a class="mcsh-ca-card__cta" href="/account/invoices" onClick=${go('/account/invoices')}>
              <${Icon} name="file-text" size=${16} />
              <span>${t('overview.viewInvoices')}</span>
            </a>
          </section>
        </div>

        <div class="mcsh-ca-body">
          <div class="mcsh-ca-main">
            <section class="mcsh-ca-panel">
              <header class="mcsh-ca-panel__head">
                <div class="mcsh-ca-panel__title">
                  <span class="mcsh-ca-card__glyph mcsh-ca-card__glyph--sm"><${Icon} name="server" size=${16} /></span>
                  <h2>${t('subscriptions.title')}</h2>
                  ${subscriptions.length > 0
                    && html`<span class="mcsh-ca-count">${subscriptions.length}</span>`}
                </div>
              </header>
              ${subsLoading
                ? html`<${RowSkeleton} rows=${3} />`
                : subscriptions.length === 0
                  ? html`
                      <div class="mcsh-ca-blank">
                        <span class="mcsh-ca-blank__icon"><${Icon} name="server" size=${40} /></span>
                        <h3>${t('subscriptions.noSubscriptions')}</h3>
                        <p>${t('subscriptions.noSubscriptionsDesc')}</p>
                        <a class="mcsh-btn mcsh-btn-accent" href="/products" onClick=${go('/products')}>
                          <${Icon} name="zap" size=${16} />
                          ${t('subscriptions.browsePlans')}
                        </a>
                      </div>
                    `
                  : html`
                      <div class="mcsh-ca-rows">
                        ${subscriptions.map((sub) => {
                          const href = `/account/subscriptions/${sub.id}`;
                          const status = serviceStatus(sub);
                          const addon = isServerAddonService(sub);
                          const standalone = isStandaloneService(sub) || addon;
                          const cycle = billingCycle(sub);
                          const title = subscriptionTitle(sub, t, ts, services);
                          const pill = status === 'unpaid' ? t('subscriptions.pending') : status;
                          const cycleWord = standalone ? ts(STANDALONE_CYCLE[billingCycleKey(cycle)]) : cycle;
                          const per = standalone
                            ? (billingCycleKey(cycle) === 'one_time' ? '' : ts(STANDALONE_PER[billingCycleKey(cycle)]))
                            : t(cyclePerLabelKey(cycle));
                          return html`
                            <a class="mcsh-ca-row" key=${sub.id} href=${href} onClick=${go(href)}>
                              <span class=${`mcsh-ca-row__icon is-${statusTone(status)}`}>
                                <${Icon} name=${addon ? (ADDON_ICON[addonKind(sub)] || 'plus-circle') : standalone ? 'life-buoy' : 'server'} size=${16} />
                              </span>
                              <span class="mcsh-ca-row__main">
                                <span class="mcsh-ca-row__title">
                                  ${title}
                                  <span class=${`mcsh-ca-pill is-${statusTone(status)}`}>${pill}</span>
                                </span>
                                <span class="mcsh-ca-row__meta">
                                  ${cycleWord} ${t('subscriptions.billing')} · ${standalone
                                    ? t('subscriptionDetail.subscriptionNumber', { id: sub.id })
                                    : `${t('subscriptions.server')} #${serverIdOf(sub)}`}
                                </span>
                              </span>
                              <span class="mcsh-ca-row__aside">
                                <span class="mcsh-ca-row__value">${formatPrimary(cyclePrice(sub))}</span>
                                <span class="mcsh-ca-row__cycle">${per}</span>
                              </span>
                              <${Icon} name="chevron-right" size=${16} class="mcsh-ca-row__chev" />
                            </a>
                          `;
                        })}
                      </div>
                    `}
            </section>

            <section class="mcsh-ca-panel">
              <header class="mcsh-ca-panel__head">
                <div class="mcsh-ca-panel__title">
                  <span class="mcsh-ca-card__glyph mcsh-ca-card__glyph--sm"><${Icon} name="file-text" size=${16} /></span>
                  <h2>${t('invoices.recentTitle')}</h2>
                </div>
                <a class="mcsh-ca-panel__more" href="/account/invoices" onClick=${go('/account/invoices')}>
                  ${t('invoices.viewAll')}
                  <${Icon} name="chevron-right" size=${14} />
                </a>
              </header>
              ${invLoading
                ? html`<${RowSkeleton} rows=${5} />`
                : listedInvoices.length === 0
                  ? html`
                      <div class="mcsh-ca-blank">
                        <span class="mcsh-ca-blank__icon"><${Icon} name="file-text" size=${40} /></span>
                        <h3>${t('invoices.noInvoices')}</h3>
                        <p>${t('invoices.noInvoicesDesc')}</p>
                      </div>
                    `
                  : html`
                      <div class="mcsh-ca-rows">
                        ${listedInvoices.slice(0, 5).map((invoice) => {
                          const href = `/account/invoices/${invoice.id}`;
                          const status = invoiceStatus(invoice);
                          return html`
                            <a class="mcsh-ca-row" key=${invoice.id} href=${href} onClick=${go(href)}>
                              <span class=${`mcsh-ca-row__icon is-${statusTone(status)}`}>
                                <${Icon} name="file-text" size=${16} />
                              </span>
                              <span class="mcsh-ca-row__main">
                                <span class="mcsh-ca-row__title">
                                  ${t('invoices.invoiceNumber', { id: invoice.id })}
                                  <span class=${`mcsh-ca-pill is-${statusTone(status)}`}>${status}</span>
                                </span>
                                <span class="mcsh-ca-row__meta">${invoiceDate(invoice.created_at)}</span>
                              </span>
                              <span class="mcsh-ca-row__aside">
                                <span class="mcsh-ca-row__value">${money(invoiceAmount(invoice), invoice.currency || currency)}</span>
                              </span>
                              <${Icon} name="chevron-right" size=${16} class="mcsh-ca-row__chev" />
                            </a>
                          `;
                        })}
                      </div>
                    `}
            </section>
          </div>

          <aside class="mcsh-ca-side">
            ${/* Support belonged here. The hub listed every subscription and
                 every invoice and said nothing about an open ticket, so the
                 one thing waiting on a reply was the one thing you had to go
                 looking for. */ ''}
            <section class="mcsh-ca-card mcsh-ca-support">
              <div class="mcsh-ca-support__head">
                <h3>${t('support.title', { defaultValue: 'Support' })}</h3>
                <a class="mcsh-link mcsh-sm" href="/support" onClick=${go('/support')}>
                  ${t('support.viewAll', { defaultValue: 'All tickets' })}
                </a>
              </div>
              ${tickets === null
                ? html`<${Pulse} class="mcsh-ca-pulse--support" />`
                : tickets.length === 0
                  ? html`
                      <p class="mcsh-muted mcsh-sm">
                        ${t('support.none', {
                          defaultValue: 'No open tickets. Staff answer account and billing questions here.',
                        })}
                      </p>
                      <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-mt-sm" href="/support" onClick=${go('/support')}>
                        ${t('support.open', { defaultValue: 'Open a ticket' })}
                      </a>
                    `
                  : html`
                      <div class="mcsh-ca-support__list">
                        ${tickets.slice(0, 3).map((ticket) => html`
                          <a
                            class="mcsh-ca-support__row"
                            key=${ticket.id}
                            href=${`/support/${ticket.id}`}
                            onClick=${go(`/support/${ticket.id}`)}
                          >
                            <span class="mcsh-ca-support__subject">
                              ${ticket.subject || t('support.untitled', { defaultValue: 'Ticket' })}
                            </span>
                            <span class="mcsh-ca-support__meta">
                              #${ticket.id}
                              ${needsYou(ticket)
                                ? html`<span class="mcsh-ca-support__flag">${t('support.needsYou', { defaultValue: 'Needs you' })}</span>`
                                : null}
                            </span>
                          </a>
                        `)}
                      </div>
                    `}
            </section>

            ${refunds.length > 0 && html`
              <section class="mcsh-ca-card mcsh-ca-refunds">
                <div class="mcsh-ca-support__head">
                  <h3>${t('refunds.cardTitle')}</h3>
                  <a class="mcsh-link mcsh-sm" href="/refund-policy" onClick=${go('/refund-policy')}>${t('refunds.policyLink')}</a>
                </div>
                <div class="mcsh-ca-rows">
                  ${refunds.map((r) => {
                    const href = `/account/invoices/${r.invoice_id}`;
                    return html`
                      <a class="mcsh-ca-row" key=${r.id} href=${href} onClick=${go(href)}>
                        <span class=${`mcsh-ca-row__icon is-${r.status === 'failed' ? 'cancelled' : 'unpaid'}`}>
                          <${Icon} name="rotate-cw" size=${16} />
                        </span>
                        <span class="mcsh-ca-row__main">
                          <span class="mcsh-ca-row__title">
                            ${r.invoice_number || t('invoices.invoiceNumber', { id: r.invoice_id })}
                            <span class=${`mcsh-ca-pill is-${r.status === 'failed' ? 'cancelled' : 'unpaid'}`}>${t(`refunds.status.${r.status}`)}</span>
                          </span>
                          <span class="mcsh-ca-row__meta">${t('refunds.requestedOn', { date: invoiceDate(r.created_at) })}</span>
                        </span>
                        <span class="mcsh-ca-row__aside">
                          <span class="mcsh-ca-row__value">${money(Number(r.amount), r.currency || 'USD')}</span>
                        </span>
                        <${Icon} name="chevron-right" size=${16} class="mcsh-ca-row__chev" />
                      </a>
                    `;
                  })}
                </div>
              </section>
            `}

            <section class="mcsh-ca-card mcsh-ca-quick">
              <h3>${t('quickActions.title')}</h3>
              <button type="button" class="mcsh-ca-quick__item" onClick=${openWallet}>
                <span>
                  <span class="mcsh-ca-quick__glyph"><${Icon} name="wallet" size=${14} /></span>
                  ${t('quickActions.addFunds')}
                </span>
                <${Icon} name="chevron-right" size=${16} />
              </button>
              ${QUICK_LINKS.map((item) => html`
                <a class="mcsh-ca-quick__item" key=${item.href} href=${item.href} onClick=${go(item.href)}>
                  <span>
                    <span class="mcsh-ca-quick__glyph"><${Icon} name=${item.icon} size=${14} /></span>
                    ${t(`quickActions.${item.key}`)}
                  </span>
                  <${Icon} name="chevron-right" size=${16} />
                </a>
              `)}
            </section>

            ${!waiting && html`<${ReferralPanel} />`}
          </aside>
        </div>
      </div>
      <${AutoPayModal}
        open=${autoPayOpen}
        onClose=${() => setAutoPayOpen(false)}
        subscriptions=${subscriptions}
      />
    </div>
  `;
}

/**
 * The live account page opens Auto-Pay as a modal, not a route. Coritan has
 * no PayNow schedule object, so the list is empty and setup/create explain
 * themselves rather than inventing a checkout.
 */
function AutoPayModal({ open, onClose, subscriptions }) {
  const t = useT('account');
  const ts = useT('support');
  useDisplayCurrency();
  const [view, setView] = useState('list');
  const [name, setName] = useState('Automatic Top-Up');
  const [amount, setAmount] = useState('10');
  const [interval, setInterval] = useState('1');
  const [scale, setScale] = useState('month');

  useEffect(() => {
    if (open) {
      setView('list');
      setName('Automatic Top-Up');
      setAmount('10');
      setInterval('1');
      setScale('month');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const overlay = usePresence(open);
  useScrollLock(overlay.shown);
  if (!overlay.shown) return null;

  const eligible = (subscriptions || []).filter((s) => {
    const status = serviceStatus(s);
    return status === 'active' || status === 'unpaid';
  });

  function back() {
    setView('list');
  }

  return html`
    <${Portal}>
    <div
      class=${leavingClass('mcsh-ca-ap', overlay.leaving)}
      onClick=${(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div class="mcsh-ca-ap__panel" role="dialog" aria-modal="true" aria-labelledby="mcsh-ca-ap-title">
        <header class="mcsh-ca-ap__head">
          <div class="mcsh-ca-ap__head-main">
            ${view !== 'list'
              && html`
                <button type="button" class="mcsh-ca-ap__back" onClick=${back} aria-label=${t('autoPay.backToAutoPay')}>
                  <${Icon} name="arrow-left" size=${16} />
                </button>
              `}
            <span class="mcsh-ca-card__glyph"><${Icon} name="refresh-cw" size=${16} /></span>
            <div>
              <h3 id="mcsh-ca-ap-title">${t('autoPay.title')}</h3>
              <p>${t('autoPay.subtitle')}</p>
            </div>
          </div>
          <button type="button" class="mcsh-ca-ap__close" onClick=${onClose} aria-label=${t('common:actions.close')}>
            <${Icon} name="x" size=${20} />
          </button>
        </header>
        <div class="mcsh-ca-ap__body">
          ${view === 'list'
            && html`
              <div class="mcsh-ca-ap__empty">
                <span class="mcsh-ca-blank__icon"><${Icon} name="refresh-cw" size=${28} /></span>
                <p class="mcsh-ca-ap__empty-title">${t('autoPay.noServerAutoPay')}</p>
                <p>${t('autoPay.noServerAutoPayDesc')}</p>
              </div>
              <div class="mcsh-ca-ap__actions">
                <button type="button" class="mcsh-ca-ap__tile" onClick=${() => setView('setup')}>
                  <span class="mcsh-ca-card__glyph"><${Icon} name="refresh-cw" size=${16} /></span>
                  <span>${t('autoPay.setupAutoPay')}</span>
                </button>
                <button type="button" class="mcsh-ca-ap__tile" onClick=${() => setView('create')}>
                  <span class="mcsh-ca-card__glyph is-info"><${Icon} name="clock" size=${16} /></span>
                  <span>${t('autoPay.createSchedule')}</span>
                </button>
              </div>
              <p class="mcsh-ca-ap__notice">${t('autoPay.cancelNotice')}</p>
            `}
          ${view === 'setup'
            && html`
              <p class="mcsh-ca-ap__lead">${t('autoPay.selectSubscription')}</p>
              ${eligible.length === 0
                ? html`<p class="mcsh-ca-ap__muted">${t('autoPay.noEligibleSubscriptions')}</p>`
                : eligible.map((sub) => html`
                    <button
                      type="button"
                      class="mcsh-ca-ap__choice"
                      key=${sub.id}
                      onClick=${() => showToast(t('autoPay.failedSetup'), 'error')}
                    >
                      <span class="mcsh-ca-card__glyph"><${Icon} name="refresh-cw" size=${16} /></span>
                      <span>
                        <strong>${subscriptionTitle(sub, t, ts)}</strong>
                        <em>${formatPrimary(cyclePrice(sub))} · ${billingCycle(sub)}</em>
                      </span>
                    </button>
                  `)}
            `}
          ${view === 'create'
            && html`
              <p class="mcsh-ca-ap__lead">${t('autoPay.createScheduleDesc')}</p>
              <label class="mcsh-field">
                <span class="mcsh-field__label">${t('autoPay.scheduleName')}</span>
                <input class="mcsh-input" type="text" maxlength="120" value=${name} onInput=${(e) => setName(e.target.value)} />
              </label>
              <label class="mcsh-field">
                <span class="mcsh-field__label">${t('autoPay.amount')}</span>
                <input class="mcsh-input" type="number" min="0.5" max="10000" step="0.5" value=${amount} onInput=${(e) => setAmount(e.target.value)} />
                <span class="mcsh-field__hint">${t('autoPay.amountRange', { min: money(0.5, 'USD'), max: money(10000, 'USD') })}</span>
              </label>
              <div class="mcsh-field-pair">
                <label class="mcsh-field">
                  <span class="mcsh-field__label">${t('autoPay.billingInterval')}</span>
                  <input class="mcsh-input" type="number" min="1" max="365" value=${interval} onInput=${(e) => setInterval(e.target.value)} />
                </label>
                <label class="mcsh-field">
                  <span class="mcsh-field__label">${t('autoPay.billingInterval')}</span>
                  <${Select}
                    value=${scale}
                    options=${[
                      { value: 'week', label: t('subscriptionDetail.cycleWeekly') },
                      { value: 'month', label: t('subscriptionDetail.cycleMonthly') },
                      { value: 'year', label: t('subscriptionDetail.cycleYearly') },
                    ]}
                    onChange=${setScale}
                  />
                </label>
              </div>
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent"
                onClick=${() => showToast(t('autoPay.failedCreateSchedule'), 'error')}
              >
                ${t('autoPay.continueToCheckout')}
              </button>
            `}
        </div>
      </div>
    </div>
    <//>
  `;
}

/**
 * AutoPay.
 *
 * The live site listed PayNow schedules here. On this platform auto-pay is the
 * saved payment method (renewals draw from it, and from account credit), so
 * the page explains that and points at the payment methods.
 */
export function AutoPayPage() {
  const t = useT('account');
  // Auto-pay on this platform is the saved payment method: renewals are
  // charged to the default card or PayPal account, or taken from the balance,
  // with no separate schedule to set up. The live site's PayNow schedules
  // were not carried over, so this page points at the one place that matters.
  const manage = (e) => {
    e?.preventDefault?.();
    openWallet('methods');
    navigate('/account');
  };
  return html`
    <div class="mcsh-acct">
      <div class="mcsh-wrap mcsh-acct-wrap">
        <${PageHeader}
          title=${t('autoPay.title')}
          subtitle=${t('autoPay.subtitle')}
          backLabel=${t('autoPay.backToAccount')}
        />

        <section class="mcsh-acct__section">
          <${EmptyState}
            icon="credit-card"
            title=${t('autoPay.savedMethodsTitle')}
            body=${t('autoPay.savedMethodsDesc')}
            action=${html`
              <a class="mcsh-btn mcsh-btn-accent" href="/account/billing" onClick=${manage}>
                <${Icon} name="credit-card" size=${16} />
                ${t('autoPay.managePaymentMethods')}
              </a>
            `}
          />
        </section>
      </div>
    </div>
  `;
}

export function AutoPayDetailPage({ paynowSubId }) {
  const t = useT('account');
  return html`
    <div class="mcsh-acct">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <${PageHeader} title=${t('autoPay.details')} backLabel=${t('autoPay.backToAutoPay')} backHref="/account/auto-pay" />
        <${EmptyState} icon="refresh-cw" title=${t('autoPay.noSchedules')} body=${t('autoPay.noSchedulesDesc')} />
      </div>
    </div>
  `;
}

/**
 * Top-up lives in the wallet drawer, so `/account/billing` opens it, on the
 * tab `?tab=` names (Apple Pay links to `?tab=methods`).
 */
export function BillingRedirect() {
  useEffect(() => {
    openWallet(getQuery().tab);
    navigate('/account', { replace: true });
  }, []);
  return html`<div class="mcsh-page"><${PageSkeleton} shape="list" /></div>`;
}

/**
 * The live site had a subscriptions list page here; the account hub is that
 * list now. A bookmark or an old link is sent there rather than left on a URL
 * that renders the hub under a different address.
 */
export function SubscriptionsRedirect() {
  useEffect(() => {
    navigate('/account', { replace: true });
  }, []);
  return html`<div class="mcsh-page"><${PageSkeleton} shape="list" /></div>`;
}
