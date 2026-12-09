/**
 * The display currency as a field, for a settings or pay page: the trigger is
 * the field and the list opens under it on body, as the language field's does.
 *
 * It is a module of its own so that the header's picker, which every public
 * page imports, carries none of the field's styles in the page sheets
 * (`app/core/page_stylesheets.py`). Only signed-in screens mount it.
 *
 * Without `onChange` a pick is saved at once, as the picker's is. With it the
 * field only reports the pick and the page saves it with its other fields.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { anchoredStyle } from './anchor.js';
import { Options, describe, useCurrencyMenu } from './currency-picker.js';
import { leavingClass } from './presence.js';
import { Portal } from './portal.js';

const html = htm.bind(h);

/** The list is as tall as the language field's. */
const MAX_H = 26 * 16;
const PLACEMENT = { maxHeight: MAX_H, minBelow: MAX_H };

/**
 * @param {{
 *   id?: string,
 *   className?: string,
 *   disabled?: boolean,
 *   value?: string,
 *   onChange?: (code: string) => void,
 * }} props
 */
export function CurrencyField({ id = 'mcsh-currency', className = '', disabled = false, value, onChange }) {
  const menu = useCurrencyMenu({ value, onChange, disabled, placement: PLACEMENT });
  const { t, open, pop, box, triggerRef, menuRef } = menu;
  const current = describe(menu.shown);
  const label = t('currency.trigger', { name: current.name, code: current.code });

  return html`
    <div class=${`mcsh-cur-field${open ? ' is-open' : ''} ${className}`.trim()}>
      <button
        type="button"
        id=${id}
        ref=${triggerRef}
        class="mcsh-cur-field__btn"
        disabled=${menu.locked}
        aria-haspopup="listbox"
        aria-expanded=${open ? 'true' : 'false'}
        aria-label=${label}
        onClick=${menu.toggle}
        onKeyDown=${menu.onTriggerKey}
      >
        <span class="mcsh-cur__chip" aria-hidden="true">${current.symbol || current.code}</span>
        <span class="mcsh-cur__name">${current.name}</span>
        ${current.symbol && html`<span class="mcsh-cur__iso">${current.code}</span>`}
        <${Icon} name="chevron-down" size=${16} class="mcsh-cur__chev" />
      </button>
      ${pop.shown && box && html`
        <${Portal}>
          <div
            ref=${menuRef}
            class=${leavingClass(`mcsh-dd mcsh-dd--cur mcsh-cur-field__menu is-fixed${box.top === 'auto' ? ' is-up' : ''}`, pop.leaving)}
            style=${anchoredStyle(box)}
            onKeyDown=${menu.onMenuKey}
          >
            <p class="mcsh-dd__label">${t('currency.menuTitle')}</p>
            <div class="mcsh-dd__list mcsh-cur__list" role="listbox" aria-label=${t('currency.menuTitle')}>
              <${Options} options=${menu.options} selected=${current.code} onPick=${menu.pick} rowClass="mcsh-cur__row" />
            </div>
          </div>
        <//>
      `}
    </div>
  `;
}
