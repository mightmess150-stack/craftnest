/**
 * `/support/priority`: what Priority Support is, what it costs and how to get
 * it. Anyone can read it. Ordering needs an account, and a visitor who is not
 * signed in is sent to log in and brought back here.
 *
 * The page has four faces for a signed-in customer: the offer (a customer on
 * the standard tier), the invoice still to pay, the active service, and a note
 * that this brand does not sell it. `chat/support-tier` says which. A visitor
 * who is not signed in reads the price list from the public catalogue.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { isLoggedIn } from '../auth.js';
import { navigate } from '../router.js';
import { go } from '../lib/nav.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { shortDate } from '../lib/format.js';
import { useDisplayCurrency } from '../lib/display-currency.js';
import { rowPrice } from '../lib/pricing.js';
import { useResource } from '../lib/panel-resource.js';
import { beginCheckout, orderPlaced, productItem } from '../lib/tag-items.js';
import { showToast } from '../components/toast.js';
import { DISCORD_URL } from '../components/layout.js';
import { SupportBody, SupportHero, SupportShell } from '../components/support-parts.js';
import { formatMinutes, resetSupportTier, useSupportTier } from '../lib/support-data.js';
import {
  billingCycleKey,
  findPriorityProduct,
  isPriorityTier,
  offerCycles,
  offerFromProduct,
  orderBody,
  serviceStage,
  tierTargets,
} from '../lib/priority-support.js';

const html = htm.bind(h);
const t = useT('support');

const PAGE_PATH = '/support/priority';
const LOGIN_HREF = `/login?next=${PAGE_PATH}`;

const CYCLE_LABEL = {
  monthly: 'priority.cycle.monthly',
  quarterly: 'priority.cycle.quarterly',
  yearly: 'priority.cycle.yearly',
};

const CYCLE_PRICE = {
  monthly: 'priority.price.monthly',
  quarterly: 'priority.price.quarterly',
  yearly: 'priority.price.yearly',
};

const loadPublicProducts = () => api
  .get('storefront/products?category=support', { public: true })
  .then((data) => ({ product: findPriorityProduct(data) }));

function Benefits({ targets }) {
  const items = [
    { icon: 'message-square', title: t('priority.benefitQueue'), body: t('priority.benefitQueueBody') },
    targets.priority && {
      icon: 'check-circle',
      title: t('priority.benefitReply', { time: formatMinutes(targets.priority) }),
      body: t('priority.benefitReplyBody'),
    },
    { icon: 'shield-check', title: t('priority.benefitPriorities'), body: t('priority.benefitPrioritiesBody') },
    { icon: 'hard-drive', title: t('priority.benefitServers'), body: t('priority.benefitServersBody') },
    { icon: 'ban', title: t('priority.benefitCancel'), body: t('priority.benefitCancelBody') },
  ].filter(Boolean);
  return html`
    <section class="mcsh-panel mcsh-prio-benefits" aria-labelledby="prio-benefits-title">
      <h2 id="prio-benefits-title" class="mcsh-sup-section-title">${t('priority.whatYouGet')}</h2>
      <ul class="mcsh-prio-list">
        ${items.map((item) => html`
          <li key=${item.title} class="mcsh-prio-item">
            <span class="mcsh-prio-item-icon" aria-hidden="true"><${Icon} name=${item.icon} size=${18} /></span>
            <div>
              <h3 class="mcsh-prio-item-title">${item.title}</h3>
              <p class="mcsh-muted">${item.body}</p>
            </div>
          </li>
        `)}
      </ul>
    </section>
  `;
}

function Facts({ rows }) {
  return html`
    <dl class="mcsh-prio-facts">
      ${rows.map(([label, value]) => html`
        <div key=${label}><dt>${label}</dt><dd>${value}</dd></div>
      `)}
    </dl>
  `;
}

function CardShell({ title, status, children }) {
  return html`
    <section class="mcsh-panel mcsh-prio-card" aria-labelledby="prio-card-title">
      <div class="mcsh-prio-card-head">
        <h2 id="prio-card-title" class="mcsh-sup-section-title">${title}</h2>
        ${status}
      </div>
      ${children}
    </section>
  `;
}

function OfferCard({ offer, loggedIn, targets }) {
  useDisplayCurrency();
  const rows = offerCycles(offer);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const cycle = rows.some((row) => row.cycle === picked) ? picked : rows[0]?.cycle || '';
  const row = rows.find((r) => r.cycle === cycle) || null;

  async function order() {
    if (!loggedIn) {
      navigate(LOGIN_HREF);
      return;
    }
    if (!row || busy) return;
    setBusy(true);
    try {
      const priced = { id: offer.org_product_id, name: offer.name };
      const items = [productItem(priced, { price: Number(row.price), category: 'priority_support' })];
      beginCheckout({ items, value: Number(row.price), currency: row.currency });
      const placed = await api.post('storefront/order', orderBody(offer, row));
      orderPlaced(placed, { items, currency: row.currency, source: 'priority_support' });
      resetSupportTier();
      const invoiceId = placed?.invoice_id || placed?.invoice?.id;
      if (invoiceId) {
        navigate(`/account/invoices/${invoiceId}`);
        return;
      }
      showToast(t('priority.ordered'), 'ok');
      navigate('/account');
    } catch (err) {
      showToast(formatApiError(err) || t('priority.orderFailed'), 'error');
      setBusy(false);
    }
  }

  return html`
    <${CardShell} title=${offer.name || t('priority.title')}>
      ${offer.description && html`<p class="mcsh-muted">${offer.description}</p>`}
      <div class="mcsh-prio-cycles" role="group" aria-label=${t('priority.chooseCycle')}>
        ${rows.map((r) => html`
          <button
            key=${r.cycle}
            type="button"
            aria-pressed=${cycle === r.cycle ? 'true' : 'false'}
            class=${`mcsh-prio-cycle${cycle === r.cycle ? ' is-selected' : ''}`}
            onClick=${() => setPicked(r.cycle)}
          >
            <span class="mcsh-prio-cycle-name">${t(CYCLE_LABEL[r.cycle])}</span>
            <span class="mcsh-prio-cycle-price">${t(CYCLE_PRICE[r.cycle], { price: rowPrice(r) })}</span>
          </button>
        `)}
      </div>
      <button
        type="button"
        class="mcsh-btn mcsh-btn-accent mcsh-prio-order"
        disabled=${busy || !row}
        onClick=${order}
      >${busy ? t('priority.ordering') : loggedIn ? t('priority.getIt') : t('priority.logInToOrder')}</button>
      <p class="mcsh-muted mcsh-sup-hint">
        ${loggedIn ? t('priority.orderNote') : t('priority.signedOutNote')}
      </p>
      ${targets.standard && html`
        <p class="mcsh-muted mcsh-sup-hint">${t('priority.standardNote', { time: formatMinutes(targets.standard) })}</p>
      `}
    <//>
  `;
}

function ServiceCard({ service, stage, targets }) {
  useDisplayCurrency();
  const cycleName = service?.billing_cycle ? CYCLE_LABEL[billingCycleKey(service.billing_cycle)] : undefined;
  const price = service?.amount != null && Number.isFinite(Number(service.amount))
    ? rowPrice({ price: service.amount, currency: service.currency || 'USD' })
    : '—';
  const href = service?.id ? `/account/subscriptions/${service.id}` : '/account';
  const date = service?.next_due_date ? shortDate(service.next_due_date) : '';

  if (stage === 'pending' || stage === 'suspended') {
    return html`
      <${CardShell} title=${t(stage === 'pending' ? 'priority.pendingTitle' : 'priority.suspendedTitle')}>
        <p class="mcsh-muted">${t(stage === 'pending' ? 'priority.pendingBody' : 'priority.suspendedBody')}</p>
        <a class="mcsh-btn mcsh-btn-accent mcsh-prio-order" href="/account/invoices" onClick=${go('/account/invoices')}>
          ${t('priority.viewInvoices')}
        </a>
      <//>
    `;
  }

  const facts = [
    cycleName && [t('priority.factPlan'), t(cycleName)],
    [t('priority.factPrice'), price],
    date && [stage === 'ending' ? t('priority.factEnds') : t('priority.factRenews'), date],
    targets.priority && [t('priority.factTarget'), formatMinutes(targets.priority)],
  ].filter(Boolean);

  return html`
    <${CardShell}
      title=${t('priority.activeTitle')}
      status=${html`<span class="mcsh-tstatus mcsh-tstatus--open">${stage === 'ending' ? t('priority.ending') : t('priority.active')}</span>`}
    >
      <p class="mcsh-muted">${stage === 'ending' && date ? t('priority.endingBody', { date }) : t('priority.activeBody')}</p>
      <${Facts} rows=${facts} />
      <a class="mcsh-btn mcsh-btn-ghost mcsh-prio-order" href=${href} onClick=${go(href)}>${t('priority.manage')}</a>
    <//>
  `;
}

function NotSoldCard() {
  return html`
    <${CardShell} title=${t('priority.notSoldTitle')}>
      <p class="mcsh-muted">${t('priority.notSoldBody')}</p>
      <a class="mcsh-btn mcsh-btn-ghost mcsh-prio-order" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
        ${t('hub.joinDiscord')}
      </a>
    <//>
  `;
}

function CardSkeleton() {
  return html`<div class="mcsh-sup-skel mcsh-prio-skel" aria-hidden="true"></div>`;
}

export function PrioritySupportPage() {
  const loggedIn = isLoggedIn();
  const { tier, ready } = useSupportTier({ enabled: loggedIn });
  const catalogue = useResource(
    loggedIn ? 'priority-support:none' : 'priority-support:catalogue',
    loggedIn ? () => Promise.resolve(null) : loadPublicProducts,
    { words: () => '' },
  );
  const targets = tierTargets(tier);
  const stage = serviceStage(tier?.service);
  const publicOffer = !loggedIn ? offerFromProduct(catalogue.data?.product) : null;
  const offer = loggedIn ? tier?.offer : publicOffer;
  const waiting = loggedIn ? !ready : catalogue.data == null && !catalogue.error;

  let card;
  if (waiting) card = html`<${CardSkeleton} />`;
  else if (loggedIn && (isPriorityTier(tier) || stage !== 'none')) card = html`<${ServiceCard} service=${tier?.service} stage=${stage === 'none' ? 'active' : stage} targets=${targets} />`;
  else if (offer && offerCycles(offer).length) card = html`<${OfferCard} offer=${offer} loggedIn=${loggedIn} targets=${targets} />`;
  else if (!loggedIn) card = html`<${LoginCard} />`;
  else card = html`<${NotSoldCard} />`;

  return html`
    <${SupportShell} className="mcsh-fade-in mcsh-prio-page">
      <${SupportHero}
        compact=${true}
        back=${{ href: '/support', label: t('priority.backToSupport') }}
        title=${t('priority.title')}
        lede=${t('priority.lede')}
      />
      <${SupportBody}>
        <div class="mcsh-prio-grid">
          <${Benefits} targets=${targets} />
          <div class="mcsh-prio-side">${card}</div>
        </div>
      <//>
    <//>
  `;
}

function LoginCard() {
  return html`
    <${CardShell} title=${t('priority.title')}>
      <p class="mcsh-muted">${t('priority.loginBody')}</p>
      <a class="mcsh-btn mcsh-btn-accent mcsh-prio-order" href=${LOGIN_HREF} onClick=${go(LOGIN_HREF)}>
        ${t('priority.logInToOrder')}
      </a>
    <//>
  `;
}
