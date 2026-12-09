/**
 * The plan card and the tier switch above it.
 *
 * One card renders every step of the ladder, free included, so the free plan
 * sits in the same row as the paid ones rather than in a box of its own. It is
 * the entry point to the same product.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { Icon } from '../lib/icons.js';
import { cycleSuffix } from '../lib/format.js';
import { useDisplayCurrency } from '../lib/display-currency.js';
import { rowPrice } from '../lib/pricing.js';
import {
  isProductOutOfStock,
  loadExternalServerProduct,
  loadPlans,
  planIconUrl,
  priceFor,
  productFor,
  purchaseHref,
  specsOf,
  storageLine,
  TIERS,
} from '../lib/catalog.js';
import { go } from '../lib/nav.js';
import { api } from '../api.js';
import { peek, useResource, warm } from '../lib/panel-resource.js';

const html = htm.bind(h);
const t = useT('products');

const PLANS_KEY = 'catalog:plans';
const EXTERNAL_KEY = 'catalog:external';

/**
 * The plan catalogue, as one read for every page that sells a plan (home,
 * products, a plan's purchase page, the free server). A page opened a second
 * time draws the plans at once and asks again in the background, so no plan
 * card is ever replaced by a placeholder for a catalogue the visitor has
 * already seen.
 */
export const PLANS = {
  key: PLANS_KEY,
  load: () => loadPlans({ force: Boolean(peek(PLANS_KEY)) }),
};

/**
 * The External Server product, wrapped so that "this brand sells none" (null)
 * is an answer a page can tell from "not asked yet".
 */
export const EXTERNAL = {
  key: EXTERNAL_KEY,
  load: () => loadExternalServerProduct({ force: Boolean(peek(EXTERNAL_KEY)) }).then((product) => ({ product })),
};

/** A set of name suggestions lasts for the session unless the visitor asks for more. */
export const NAMES = {
  key: 'checkout:names',
  load: () => api.post('storefront/gameproxy/name-suggestions', null, { query: { count: 5 } }),
};
export const NAMES_TTL_MS = 30 * 60 * 1000;

export const suggestionsOf = (res) => (Array.isArray(res?.suggestions) ? res.suggestions : []);

/** Ask ahead for the catalogue, for a link that is about to open a page that sells a plan. */
export function warmPlans() {
  warm(PLANS.key, PLANS.load);
  warm(EXTERNAL.key, EXTERNAL.load);
}

/** `plans` is null until the first answer, and `[]` when the catalogue could not be read. */
export function usePlans() {
  const read = useResource(PLANS.key, PLANS.load, { words: () => 'failed' });
  return { plans: read.data || (read.error ? [] : null), reload: read.reload };
}

/** `product` is undefined until the first answer, then the product or null when this brand sells none. */
export function useExternalProduct() {
  const read = useResource(EXTERNAL.key, EXTERNAL.load, { words: () => 'failed' });
  return read.data ? read.data.product : (read.error ? null : undefined);
}

export function TierToggle({ value, onChange }) {
  return html`
    <div class="mcsh-tier-toggle" role="tablist" aria-label=${t('planCard.hardwareTier')}>
      ${TIERS.map(
        (tier) => html`
          <button
            type="button"
            role="tab"
            key=${tier.code}
            aria-selected=${value === tier.code ? 'true' : 'false'}
            class=${value === tier.code ? 'is-active' : ''}
            title=${t(`planCard.tierShort.${tier.code}`)}
            onClick=${() => onChange(tier.code)}
          >
            ${tier.label}
          </button>
        `,
      )}
    </div>
  `;
}

function Spec({ children }) {
  return html`
    <li class="mcsh-plan__spec">
      <span class="mcsh-plan__tick"><${Icon} name="check" size=${10} /></span>
      <span>${children}</span>
    </li>
  `;
}

export function PlanCard({ step, tier, cycle = 'monthly' }) {
  useDisplayCurrency();
  const product = productFor(step, tier);
  if (!product) return null;

  const specs = specsOf(product);
  const price = priceFor(product, cycle);
  const isFree = specs.free_tier;
  const href = purchaseHref(product);
  const soldOut = isProductOutOfStock(product);

  return html`
    <article id=${`plan-${step.key}`} class=${`mcsh-plan${step.most_popular ? ' is-popular' : ''}${soldOut ? ' is-oos' : ''}`}>
      ${step.most_popular && html`<span class="mcsh-plan__badge">${t('planCard.mostPopular')}</span>`}

      <div class="mcsh-plan__icon">
        <img src=${planIconUrl(product?.metadata?.icon || step.icon)} alt="" loading="lazy" width="96" height="96" />
      </div>

      <h3 class="mcsh-plan__name">
        <span translate=${isFree ? undefined : 'no'}>${isFree ? t('planCard.free') : product.name || step.name}</span>
        ${soldOut && html`<span class="mcsh-plan__oos">${t('planCard.outOfStock')}</span>`}
      </h3>
      <p class="mcsh-plan__meta">
        ${isFree
          ? t('planCard.sleepsWhenEmpty')
          : `${t('planCard.ramGb', { ram: specs.ram_gb })} · ${t('checkout.cpuSpec', { cpu: specs.vcpu * 100 })}`}
      </p>

      <div class="mcsh-plan__price">
        ${isFree
          ? html`<span class="mcsh-plan__amount">${t('planCard.free')}</span>`
          : html`
              <span class="mcsh-plan__amount">
                ${price ? rowPrice(price) : '—'}
              </span>
              <span class="mcsh-plan__cycle">${cycleSuffix(cycle)}</span>
            `}
      </div>

      <ul class="mcsh-plan__specs">
        <${Spec}>${t('plans.ramGb', { amount: specs.ram_gb })}<//>
        <${Spec}>${t('checkout.cpuSpec', { cpu: specs.vcpu * 100 })}<//>
        <${Spec}>${storageLine(specs.disk_gb, specs.storage_label)}<//>
        ${specs.ideal_players && html`<${Spec}>${t('planCard.aroundPlayers', { count: specs.ideal_players })}<//>`}
        ${specs.hardware_labels
          .slice(0, 2)
          .map((label) => html`<${Spec}>${label}<//>`)}
        ${isFree && html`<${Spec}>${t('planCard.noCardNoAds')}<//>`}
      </ul>

      <div class="mcsh-plan__cta">
        ${soldOut
          ? html`<span class="mcsh-btn mcsh-btn-ghost mcsh-btn--block" aria-disabled="true">${t('planCard.soldOut')}</span>`
          : html`
              <a
                class=${`mcsh-btn mcsh-btn--block ${
                  step.most_popular || isFree ? 'mcsh-btn-accent' : 'mcsh-btn-ghost'
                }`}
                href=${href}
                onClick=${go(href)}
              >
                ${isFree ? t('planCard.createFreeServer') : t('planCard.choosePlan')}
                <${Icon} name="arrow-right" size=${14} />
              </a>
            `}
      </div>
    </article>
  `;
}

export function PlanGrid({ steps, tier, cycle, limit }) {
  const shown = limit ? steps.slice(0, limit) : steps;
  return html`
    <div class="mcsh-grid mcsh-grid--4">
      ${shown.map((step) => html`<${PlanCard} key=${step.key} step=${step} tier=${tier} cycle=${cycle} />`)}
    </div>
  `;
}
