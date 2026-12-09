/**
 * The display currency control.
 *
 * `CurrencyPicker` is the header's menu: a trigger that shows the symbol and
 * the code and hangs a list under it, as the language menu beside it does.
 * With `sheet` it is a row that opens a bottom sheet, for the phone's menu
 * drawer. The field for a settings or pay page is `CurrencyField`
 * (`currency-field.js`), which keeps the page sheets of the public pages free
 * of its styles.
 *
 * Without `onChange` a pick is saved at once: in this browser for a guest, on
 * the account for a customer, and a refusal puts the old currency back and
 * says so. With `onChange` the control only reports the pick and the page
 * saves it with its other fields.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { currencyName, currencySymbol, pageLocale } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import { persistPreferredCurrency, useDisplayCurrency } from '../lib/display-currency.js';
import { useAnchoredBox } from './anchor.js';
import { DRAWER_MS, leavingClass, usePresence } from './presence.js';
import { Portal } from './portal.js';
import { useScrollLock } from './scroll-lock.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

/** Listed first whenever they are payable. */
export const PINNED_CURRENCIES = ['USD', 'EUR', 'GBP', 'HKD'];

export function describe(code) {
  const c = String(code || 'USD').toUpperCase();
  return { code: c, symbol: currencySymbol(c), name: currencyName(c) };
}

/**
 * What the header trigger shows before Intl has been asked: the code, and the
 * dollar sign for dollars, as the boot shell draws it. The first Intl
 * formatter costs a few milliseconds, and made in the render that mounts the
 * whole header it turns that render into a long task.
 */
function plain(code) {
  const c = String(code || 'USD').toUpperCase();
  return { code: c, symbol: c === 'USD' ? '$' : '', name: c };
}

let warmed = false;

/** False for the render that mounts the picker; true once an idle moment has passed. */
function useWarm() {
  const [warm, setWarm] = useState(warmed);
  useEffect(() => {
    if (warm) return undefined;
    const run = () => {
      warmed = true;
      setWarm(true);
    };
    if (typeof requestIdleCallback === 'function') {
      const handle = requestIdleCallback(run, { timeout: 500 });
      return () => cancelIdleCallback(handle);
    }
    const handle = setTimeout(run, 0);
    return () => clearTimeout(handle);
  }, [warm]);
  return warm;
}

/** Payable codes: the pinned ones first, then the rest by their name in the page's language. */
export function currencyOptions(codes) {
  const known = [...new Set((codes || []).map((c) => String(c).toUpperCase()))];
  const locale = pageLocale();
  const byName = (a, b) => {
    try {
      return a.name.localeCompare(b.name, locale);
    } catch {
      return a.name < b.name ? -1 : 1;
    }
  };
  const pinned = PINNED_CURRENCIES.filter((c) => known.includes(c)).map(describe);
  const rest = known.filter((c) => !PINNED_CURRENCIES.includes(c)).map(describe).sort(byName);
  return [...pinned, ...rest];
}

export function Options({ options, selected, onPick, rowClass }) {
  return options.map((o) => html`
    <button
      type="button"
      role="option"
      key=${o.code}
      aria-selected=${o.code === selected ? 'true' : 'false'}
      class=${`${rowClass}${o.code === selected ? ' is-active' : ''}`}
      onClick=${() => onPick(o.code)}
    >
      <span class="mcsh-cur__chip" aria-hidden="true">${o.symbol || o.code}</span>
      <span class="mcsh-cur__name">${o.name}</span>
      ${o.symbol && html`<span class="mcsh-cur__iso">${o.code}</span>`}
      <span class="mcsh-cur__check" aria-hidden="true">
        ${o.code === selected && html`<${Icon} name="check" size=${14} />`}
      </span>
    </button>
  `);
}

/**
 * What the picker and the field share: the currency shown, the list and when it
 * is open, the keys that move through it, and a pick, which is saved at once
 * or only reported to `onChange`. `sheet` is the phone's bottom sheet.
 * `placement` is `anchoredBox`'s options for a list placed on body from its
 * trigger, as the field's is.
 */
export function useCurrencyMenu({ value, onChange, onClose, disabled = false, sheet = false, placement }) {
  const t = useT('navigation');
  const { code, ready, rates } = useDisplayCurrency();
  const controlled = typeof onChange === 'function';
  const [pending, setPending] = useState('');
  const [open, setOpen] = useState(false);
  const pop = usePresence(open);
  const drawer = usePresence(open, DRAWER_MS);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const focusOnOpen = useRef(false);
  const box = useAnchoredBox(open && Boolean(placement), () => triggerRef.current, placement);
  useScrollLock(sheet && drawer.shown);

  const codes = rates.map((r) => r.quote_currency || r.code).filter(Boolean);
  // Naming twenty-five currencies is a few dozen formatters, which the header
  // does not need until a menu is opened.
  const listed = open || pop.shown || drawer.shown;
  const options = useMemo(() => (listed ? currencyOptions(['USD', ...codes]) : []), [listed, codes.join(',')]);
  const shown = (controlled ? value : pending) || code;
  const locked = disabled || !ready;

  function show() {
    if (locked) return;
    focusOnOpen.current = true;
    setOpen(true);
  }

  function hide(refocus = false) {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }

  function toggle() {
    if (open) hide(true);
    else show();
  }

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (triggerRef.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        hide(true);
      } else if (e.key === 'Tab' && !sheet) {
        // Not prevented: the browser tabs on from the trigger.
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, sheet]);

  useEffect(() => {
    if (!open || !focusOnOpen.current || !menuRef.current) return;
    focusOnOpen.current = false;
    const row = menuRef.current.querySelector('[aria-selected="true"]')
      || menuRef.current.querySelector('[role="option"]');
    row?.focus();
  }, [open, pop.shown, drawer.shown, box]);

  function onTriggerKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    if (!open) show();
  }

  function onMenuKey(e) {
    const rows = Array.from(menuRef.current?.querySelectorAll('[role="option"]') || []);
    if (!rows.length) return;
    const at = rows.indexOf(document.activeElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = (at + 1) % rows.length;
    else if (e.key === 'ArrowUp') next = at <= 0 ? rows.length - 1 : at - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = rows.length - 1;
    if (next < 0) return;
    e.preventDefault();
    rows[next].focus();
  }

  async function pick(next) {
    const wanted = String(next).toUpperCase();
    hide(true);
    if (wanted === shown || (!controlled && pending)) return;
    if (controlled) {
      onChange(wanted);
      return;
    }
    onClose?.();
    setPending(wanted);
    try {
      await persistPreferredCurrency(wanted);
    } catch {
      showToast(t('currency.updateFailed'), 'error');
    } finally {
      setPending('');
    }
  }

  return { t, shown, options, locked, open, pop, drawer, box, triggerRef, menuRef, show, hide, toggle, pick, onTriggerKey, onMenuKey };
}

/**
 * @param {{
 *   id?: string,
 *   className?: string,
 *   disabled?: boolean,
 *   sheet?: boolean,
 *   onClose?: () => void,
 *   value?: string,
 *   onChange?: (code: string) => void,
 * }} props
 */
export function CurrencyPicker({
  id = 'mcsh-currency',
  className = '',
  disabled = false,
  sheet = false,
  onClose,
  value,
  onChange,
}) {
  const tc = useT('common');
  const menu = useCurrencyMenu({ value, onChange, onClose, disabled, sheet });
  const { t, open, pop, drawer, locked, triggerRef, menuRef, hide } = menu;
  const warm = useWarm();
  const current = warm || sheet ? describe(menu.shown) : plain(menu.shown);
  const label = t('currency.trigger', { name: current.name, code: current.code });
  const list = html`<${Options} options=${menu.options} selected=${current.code} onPick=${menu.pick} rowClass="mcsh-cur__row" />`;

  if (sheet) {
    return html`
      <${Fragment}>
        <button
          type="button"
          id=${id}
          ref=${triggerRef}
          class=${`mcsh-cur-mobile ${className}`.trim()}
          disabled=${locked}
          aria-haspopup="dialog"
          aria-expanded=${open ? 'true' : 'false'}
          aria-label=${label}
          onClick=${menu.toggle}
        >
          <span class="mcsh-cur__chip" aria-hidden="true">${current.symbol || current.code}</span>
          <span class="mcsh-cur__name">${current.name}</span>
          ${current.symbol && html`<span class="mcsh-cur__iso">${current.code}</span>`}
          <${Icon} name="chevron-down" size=${16} class="mcsh-cur__chev" />
        </button>
        ${drawer.shown && html`
          <${Portal}>
            <${Fragment}>
              <div
                class=${leavingClass('mcsh-drawer-scrim', drawer.leaving)}
                style="z-index:100"
                onClick=${() => hide()}
              ></div>
              <div
                ref=${menuRef}
                class=${leavingClass('mcsh-cur-sheet', drawer.leaving)}
                role="dialog"
                aria-modal="true"
                aria-label=${t('currency.menuTitle')}
                onKeyDown=${menu.onMenuKey}
              >
                <div class="mcsh-cur-sheet__head">
                  <span>${t('currency.menuTitle')}</span>
                  <button type="button" class="mcsh-btn mcsh-btn-quiet" aria-label=${tc('actions.close')} onClick=${() => hide(true)}>
                    <${Icon} name="x" size=${18} />
                  </button>
                </div>
                <div class="mcsh-cur-sheet__list" role="listbox" aria-label=${t('currency.menuTitle')}>${list}</div>
              </div>
            <//>
          <//>
        `}
      <//>
    `;
  }

  return html`
    <div class=${`mcsh-cur${open ? ' is-open' : ''} ${className}`.trim()}>
      <button
        type="button"
        id=${id}
        ref=${triggerRef}
        class="mcsh-cur__trigger"
        disabled=${locked}
        aria-haspopup="listbox"
        aria-expanded=${open ? 'true' : 'false'}
        aria-controls=${open ? `${id}-list` : undefined}
        aria-label=${label}
        title=${warm ? current.name : undefined}
        onClick=${menu.toggle}
        onKeyDown=${menu.onTriggerKey}
      >
        ${current.symbol && html`<span class="mcsh-cur__sym" aria-hidden="true">${current.symbol}</span>`}
        <span class="mcsh-cur__code">${current.code}</span>
        <${Icon} name="chevron-down" size=${14} class="mcsh-cur__chev" />
      </button>
      ${pop.shown && html`
        <div ref=${menuRef} class=${leavingClass('mcsh-dd mcsh-dd--cur', pop.leaving)} onKeyDown=${menu.onMenuKey}>
          <p class="mcsh-dd__label">${t('currency.menuTitle')}</p>
          <div id=${`${id}-list`} class="mcsh-dd__list mcsh-cur__list" role="listbox" aria-label=${t('currency.menuTitle')}>${list}</div>
        </div>
      `}
    </div>
  `;
}
