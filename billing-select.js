/**
 * Billing as a compact select, not a second pill next to Budget / Performance.
 *
 * It keeps the labels PriceToggle already used (Weekly, Monthly and so on),
 * so the control changes and the copy does not. Its own module, so the server
 * panel can offer a free server the same choice without the marketing pages'
 * other pieces; `components/marketing.js` exports it too.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { periodSavingsBadge } from '../lib/catalog.js';
import { PERIODS, usePriceStore } from '../lib/pricing.js';
import { leavingClass, usePresence } from './presence.js';

const html = htm.bind(h);
const tc = useT('common');

export function BillingSelect({ products } = {}) {
  const { billingPeriod, setBillingPeriod } = usePriceStore();
  const [open, setOpen] = useState(false);
  const menu = usePresence(open);
  const current = PERIODS.find((period) => period.value === billingPeriod) || PERIODS[1];

  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(false);
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('click', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return html`
    <div class="mcsh-cycle">
      <button
        type="button"
        class="mcsh-cycle__btn"
        aria-haspopup="listbox"
        aria-expanded=${open ? 'true' : 'false'}
        aria-label=${`${tc('labels.billingPeriod')}: ${current.label}`}
        onClick=${(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <span>${current.label}</span>
        <${Icon} name="chevron-down" size=${14} />
      </button>
      ${menu.shown
        && html`
          <div class=${leavingClass('mcsh-cycle__menu', menu.leaving)} role="listbox">
            ${PERIODS.map(
              (period) => html`
                <button
                  type="button"
                  key=${period.value}
                  role="option"
                  aria-selected=${billingPeriod === period.value ? 'true' : 'false'}
                  class=${billingPeriod === period.value ? 'is-active' : ''}
                  onClick=${(e) => {
                    e.stopPropagation();
                    setBillingPeriod(period.value);
                    setOpen(false);
                  }}
                >
                  <span>${period.label}</span>
                  ${(() => {
                    const badge = periodSavingsBadge(products, period.value);
                    return badge && html`<em>${badge}</em>`;
                  })()}
                </button>
              `,
            )}
          </div>
        `}
    </div>
  `;
}
