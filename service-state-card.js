/**
 * What a service is doing, when there is no control panel to send you to.
 *
 * This replaces a "Server Not Found" page, which said the server did not
 * exist or the customer could not view it. It showed for a server the
 * customer had ordered minutes earlier and definitely owned.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useT } from '../lib/i18n.js';
import { formatPrimary, useDisplayCurrency } from '../lib/display-currency.js';
import { planIconUrl } from '../lib/catalog.js';
import { serviceState, toneClass } from '../lib/service-state.js';

const html = htm.bind(h);

/** The fallback mark, for a product with no sprite of its own. */
const ICONS = {
  awaiting_payment: 'wallet',
  queued: 'clock',
  provisioning: 'clock',
  active_no_panel: 'clock',
  suspended_payment: 'alert-triangle',
  suspended_other: 'alert-triangle',
  ending: 'clock',
  deleting: 'trash',
  terminated: 'server',
  failed: 'alert-triangle',
  active: 'server',
};

const CYCLE_WORD = {
  weekly: 'week',
  monthly: 'month',
  quarterly: 'quarter',
  yearly: 'year',
  annually: 'year',
};

export function ServiceStateCard({ service, name }) {
  const t = useT('account');
  useDisplayCurrency();
  const state = serviceState(service, t);
  // A row with no billing id offers support in the subscription's place,
  // and one "Contact support" is enough.
  const actions = state.actions.filter(
    (action, index, all) => all.findIndex((other) => other.key === action.key) === index,
  );
  const title = name
    || service?.product_name
    || service?.plan_name
    || t('account:serviceState.thisServer', { defaultValue: 'Your server' });

  // The plan's own sprite, the same one the product card and the plan picker
  // use. A generic grey server glyph for a plan called Pig is a waste of an
  // illustration the catalogue already carries.
  const iconName = service?.product?.metadata?.icon;
  const sprite = iconName ? planIconUrl(iconName) : null;

  const price = Number(service?.amount || 0);
  const cycle = CYCLE_WORD[String(service?.billing_cycle || '').toLowerCase()];
  const facts = [
    service?.plan_name && {
      key: 'plan',
      label: t('account:serviceState.factPlan', { defaultValue: 'Plan' }),
      value: service.plan_name,
    },
    price > 0 && {
      key: 'price',
      label: t('account:serviceState.factPrice', { defaultValue: 'Price' }),
      value: cycle ? `${formatPrimary(price)} / ${cycle}` : formatPrimary(price),
    },
    service?.open_invoice_id && {
      key: 'invoice',
      label: t('account:serviceState.factInvoice', { defaultValue: 'Invoice' }),
      value: `#${service.open_invoice_id}`,
    },
  ].filter(Boolean);

  return html`
    <div class="mcsh-svcstate">
      <div class=${`mcsh-svcstate__card ${toneClass(state.tone)}`}>
        <div class="mcsh-svcstate__head">
          <span class=${`mcsh-svcstate__mark${sprite ? ' has-sprite' : ''}`}>
            ${sprite
              ? html`<img src=${sprite} alt="" width="72" height="72" loading="lazy" />`
              : html`<${Icon} name=${ICONS[state.key] || 'server'} size=${28} />`}
          </span>
          <div class="mcsh-svcstate__id">
            <p class="mcsh-svcstate__name">${title}</p>
            <span class=${`mcsh-svcstate__pill ${toneClass(state.tone)}`}>${state.label}</span>
          </div>
        </div>

        <h1 class="mcsh-svcstate__headline">${state.headline}</h1>
        ${state.detail && html`<p class="mcsh-svcstate__detail">${state.detail}</p>`}

        ${facts.length > 0 && html`
          <dl class="mcsh-svcstate__facts">
            ${facts.map((fact) => html`
              <div key=${fact.key}>
                <dt>${fact.label}</dt>
                <dd>${fact.value}</dd>
              </div>
            `)}
          </dl>
        `}

        ${actions.length > 0 && html`
          <div class="mcsh-svcstate__actions">
            ${actions.map((action) => html`
              <a
                key=${action.key}
                class=${action.kind === 'primary'
                  ? 'mcsh-btn mcsh-btn-accent'
                  : 'mcsh-btn mcsh-btn-ghost'}
                href=${action.href}
                onClick=${go(action.href)}
              >${action.label}</a>
            `)}
          </div>
        `}

        <a class="mcsh-svcstate__back" href="/servers" onClick=${go('/servers')}>
          <${Icon} name="chevron-left" size=${14} />
          ${t('account:serviceState.backToServers', { defaultValue: 'Back to your servers' })}
        </a>
      </div>
    </div>
  `;
}
