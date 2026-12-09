/**
 * The totals and the renewal notice on the order forms (a plan, the External
 * Server). Both forms show a price before any invoice exists, so the amounts
 * are in the display currency and the total carries the dollars it stands for
 * (docs/architecture/DISPLAY_CURRENCY.md). The dollar figures are what the
 * server charges against; the page computes no tax.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { formatDual, formatPrimary, useDisplayCurrency } from '../lib/display-currency.js';

const html = htm.bind(h);

/**
 * Subtotal, coupon discount, tax and total. `coupon` is the server's preview
 * (`discount`, `amount_after`, in dollars) or null.
 *
 * `lines` lists what the subtotal is made of, `{ key, label, usd }` each, above
 * it. `extrasUsd` is the part of `subtotalUsd` the coupon does not touch: the
 * preview covers the plan alone, so the total adds it back.
 */
export function OrderSummaryRows({ subtotalUsd, coupon, periodWord, lines = [], extrasUsd = 0 }) {
  const t = useT('products');
  useDisplayCurrency();
  const total = formatDual(coupon ? Number(coupon.amount_after) + (Number(extrasUsd) || 0) : subtotalUsd);
  return html`
    <dl class="mcsh-chk__rows">
      ${lines.map((line) => html`
        <div class="mcsh-chk__line" key=${line.key}>
          <dt>${line.label}</dt>
          <dd>${formatPrimary(line.usd)}</dd>
        </div>
      `)}
      <div>
        <dt>${t('checkout.subtotal')}</dt>
        <dd>${formatPrimary(subtotalUsd)}</dd>
      </div>
      ${coupon && html`
        <div class="mcsh-chk__discount">
          <dt>${t('checkout.discount')} <code>${coupon.code}</code></dt>
          <dd>−${formatPrimary(Number(coupon.discount))}</dd>
        </div>
      `}
      <div>
        <dt>${t('checkout.tax')}</dt>
        <dd>${formatPrimary(0)}</dd>
      </div>
      <div class="mcsh-chk__total">
        <dt>${t('checkout.total')}</dt>
        <dd>
          <strong>${total.primary}</strong>
          ${total.secondaryUsd && html`<small>${total.secondaryUsd}</small>`}
          <small>${t('checkout.perPeriod', { period: periodWord })}</small>
        </dd>
      </div>
    </dl>
  `;
}

/**
 * "You'll be billed X each period until you cancel." A price in another
 * currency leads with `≈`, because every renewal is converted on its day.
 */
export function RecurringNotice({ usd, periodWord }) {
  const t = useT('products');
  useDisplayCurrency();
  const { primary, secondaryUsd } = formatDual(usd);
  return html`
    <p class="mcsh-chk__notice">
      ${t('checkout.recurringBillingNotice', { amount: secondaryUsd ? `≈ ${primary}` : primary, period: periodWord })}
    </p>
  `;
}
