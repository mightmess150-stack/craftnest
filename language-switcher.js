/**
 * The language switcher that sits at the right-hand end of the navbar.
 *
 * Desktop is a disclosure hung off the trigger, the same `.mcsh-dd` shell as the
 * servers and account menus beside it; mobile is a bottom sheet. Each language
 * is a link to the same page at that language's address (`/de/products`;
 * English has no prefix). A plain click remembers the choice and loads the
 * page afresh, a modified click opens it as any link would. The page loads
 * afresh rather than re-rendering in place, as the original does: every string
 * on screen comes from the bundle being swapped, so re-rendering would be a
 * partial repaint of the whole document. A page with one address in every
 * language (the panel, sign in) reloads where it is.
 *
 * The menu used to be `position: fixed` at coordinates read off the trigger.
 * The header paints with `backdrop-filter`, which makes it the containing
 * block for fixed descendants, so those viewport coordinates were applied
 * from the header's own top edge and the menu opened a navbar's height below
 * the globe. Absolute against a relative wrapper cannot drift like that.
 *
 * `LanguagePicker` is the same menu as a form field, for the profile page.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { anchoredStyle, useAnchoredBox } from './anchor.js';
import { DRAWER_MS, leavingClass, usePresence } from './presence.js';
import { Portal } from './portal.js';
import { localeHref } from '../router.js';
import { useScrollLock } from './scroll-lock.js';
import {
  LANG_CODES,
  NATIVE_NAMES,
  SUPPORTED_LANGUAGES,
  rememberLanguage,
  currentLanguage,
  useT,
} from '../lib/i18n.js';

const html = htm.bind(h);
const tc = useT('common');

/** A click the browser should handle itself: a new tab, a new window, a download. */
function modified(e) {
  return Boolean(e && (e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey));
}

/**
 * A plain click on a language's link. The choice is stored first, then the
 * browser follows the link to that language's address: a new document, since
 * every string on screen comes from the bundle being swapped. A link to the
 * address already on screen (a page with one address, or the language already
 * shown) is handled here, because the browser would not reload for a click on
 * a link to its own address.
 */
function follow(code, e, afterPick) {
  if (modified(e)) return;
  rememberLanguage(code);
  const target = localeHref(code);
  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  // The menu stays put when the browser follows the link: closing it would
  // remove the link before the browser reads it.
  if (target !== here) return;
  e.preventDefault();
  afterPick?.();
  if (code !== currentLanguage()) window.location.reload();
}

/** One language as a real link to the page it names, in that language. */
function LanguageLink({ code, current, linkClass, onPick, onKeyDown }) {
  return html`
    <a
      href=${localeHref(code)}
      hreflang=${code}
      lang=${code}
      class=${`${linkClass}${code === current ? ' is-active' : ''}`}
      aria-current=${code === current ? 'true' : undefined}
      onClick=${(e) => follow(code, e, onPick)}
      onKeyDown=${onKeyDown}
    >
      <span class="mcsh-lang-code" aria-hidden="true">${LANG_CODES[code]}</span>
      <span>${NATIVE_NAMES[code]}</span>
      ${code === current
        && html`<span class="mcsh-lang-check"><${Icon} name="check" size=${14} /></span>`}
    </a>
  `;
}

/** Arrow keys, Home and End move between the links; Escape is the caller's. */
function moveAmongLinks(e, root) {
  const links = Array.from(root?.querySelectorAll('a[hreflang]') || []);
  if (!links.length) return;
  const at = links.indexOf(document.activeElement);
  let next = -1;
  if (e.key === 'ArrowDown') next = (at + 1) % links.length;
  else if (e.key === 'ArrowUp') next = at <= 0 ? links.length - 1 : at - 1;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = links.length - 1;
  if (next < 0) return;
  e.preventDefault();
  links[next].focus();
}

/** The profile field's rows: buttons in a listbox, which report a pick and change nothing else. */
function Rows({ current, onPick, rowClass }) {
  return SUPPORTED_LANGUAGES.map(
    (code) => html`
      <button
        type="button"
        key=${code}
        role="option"
        aria-selected=${String(code === current)}
        class=${`${rowClass}${code === current ? ' is-active' : ''}`}
        onClick=${() => onPick(code)}
      >
        <span class="mcsh-lang-code">${LANG_CODES[code]}</span>
        <span>${NATIVE_NAMES[code]}</span>
        ${code === current
          && html`<span class="mcsh-lang-check"><${Icon} name="check" size=${14} /></span>`}
      </button>
    `,
  );
}

/**
 * The globe in the navbar. A disclosure: a button that shows and hides a list
 * of links, one per language, each a real link to this page in that language.
 */
export function LanguageSwitcher({ variant = 'desktop', onClose }) {
  const t = useT('navigation');
  const [open, setOpen] = useState(false);
  const pop = usePresence(open);
  const sheet = usePresence(open, DRAWER_MS);
  const current = currentLanguage();
  const trigger = useRef(null);
  const listNode = useRef(null);
  const listId = useRef(`mcsh-lang-list-${variant}`);
  // The desktop popover is a menu; only the phone's sheet covers the page.
  useScrollLock(variant === 'mobile' && sheet.shown);

  function close(refocus = false) {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return undefined;
    const outside = () => setOpen(false);
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close(true);
    };
    window.addEventListener('click', outside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', outside);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Opened from the keyboard, focus goes to the language on screen. A pointer
  // opens it without moving focus off the trigger.
  const focusOnOpen = useRef(false);
  useEffect(() => {
    if (!open || !focusOnOpen.current) return;
    const list = listNode.current;
    if (!list) return;
    focusOnOpen.current = false;
    (list.querySelector('a[aria-current="true"]') || list.querySelector('a[hreflang]'))?.focus();
  }, [open, pop.shown, sheet.shown]);

  function toggle(e) {
    e.stopPropagation();
    // A keyboard activation reports a click with no pointer coordinates.
    focusOnOpen.current = !open && e.detail === 0;
    setOpen((v) => !v);
  }

  function onTriggerKey(e) {
    if (e.key !== 'ArrowDown' || open) return;
    e.preventDefault();
    e.stopPropagation();
    focusOnOpen.current = true;
    setOpen(true);
  }

  function leave(e) {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
  }

  const links = (linkClass) => SUPPORTED_LANGUAGES.map(
    (code) => html`
      <li key=${code}>
        <${LanguageLink}
          code=${code}
          current=${current}
          linkClass=${linkClass}
          onPick=${() => { setOpen(false); onClose?.(); }}
          onKeyDown=${(e) => moveAmongLinks(e, listNode.current)}
        />
      </li>
    `,
  );

  if (variant === 'mobile') {
    return html`
      <${Fragment}>
        <button
          type="button"
          ref=${trigger}
          class="mcsh-lang-mobile"
          aria-expanded=${open ? 'true' : 'false'}
          aria-controls=${listId.current}
          onClick=${toggle}
          onKeyDown=${onTriggerKey}
        >
          <${Icon} name="globe" size=${18} />
          <span>${NATIVE_NAMES[current]}</span>
        </button>
        ${sheet.shown
          && html`
            <${Portal}>
            <${Fragment}>
              <div class=${leavingClass('mcsh-drawer-scrim', sheet.leaving)} style="z-index:100" onClick=${() => setOpen(false)}></div>
              <div
                class=${leavingClass('mcsh-lang-sheet', sheet.leaving)}
                role="dialog"
                aria-label=${t('language.label')}
                onClick=${(e) => e.stopPropagation()}
              >
                <div class="mcsh-lang-sheet__head">
                  <span>${t('language.label')}</span>
                  <button
                    type="button"
                    aria-label=${tc('actions.close')}
                    class="mcsh-btn mcsh-btn-quiet"
                    onClick=${() => close(true)}
                  >
                    <${Icon} name="x" size=${18} />
                  </button>
                </div>
                <ul class="mcsh-lang-links" id=${listId.current} ref=${listNode}>${links('mcsh-lang-row')}</ul>
              </div>
            <//>
            <//>
          `}
      <//>
    `;
  }

  return html`
    <div class="mcsh-lang-wrap" onfocusout=${leave}>
      <button
        type="button"
        ref=${trigger}
        class=${`mcsh-lang${open ? ' is-open' : ''}`}
        aria-label=${t('language.label')}
        aria-expanded=${open ? 'true' : 'false'}
        aria-controls=${listId.current}
        title=${NATIVE_NAMES[current]}
        onClick=${toggle}
        onKeyDown=${onTriggerKey}
      >
        <${Icon} name="globe" size=${18} />
      </button>
      ${pop.shown
        && html`
          <div
            class=${leavingClass('mcsh-dd mcsh-dd--lang', pop.leaving)}
            onClick=${(e) => e.stopPropagation()}
          >
            <p class="mcsh-dd__label">${t('language.label')}</p>
            <div class="mcsh-dd__list mcsh-dd--lang__list">
              <ul class="mcsh-lang-links" id=${listId.current} ref=${listNode}>${links('mcsh-lang-item')}</ul>
            </div>
          </div>
        `}
    </div>
  `;
}

/** The label plus the navbar's 24rem list, so the field caps where the globe's menu does. */
const PICKER_MAX_H = 26 * 16;
/**
 * Opens upward rather than show three rows of twelve: the field sits low on
 * the page once Edit has unfolded the form, and the listbox's 128px is a
 * scroll well, not a language list.
 */
const PICKER_PLACEMENT = { maxHeight: PICKER_MAX_H, minBelow: PICKER_MAX_H };

/**
 * The same menu as a form field: the profile's Language row.
 *
 * The trigger is the field: `.mcsh-prof-input`'s well with the code chip, the
 * native name and a chevron. It opens the navbar's `.mcsh-dd--lang` beneath
 * it, rows and all. It is a controlled component: it reports the pick through
 * `onChange` and changes nothing itself, because the form saves and then
 * reloads. The menu mounts on body and is placed from the trigger's rect,
 * since the profile cards hide overflow and would cut off a menu hung inside
 * them at the card's edge.
 */
export function LanguagePicker({ value, onChange, disabled = false }) {
  const t = useT('navigation');
  const [open, setOpen] = useState(false);
  const pop = usePresence(open);
  const btn = useRef(null);
  const menuNode = useRef(null);
  // Set when the menu is asked for, cleared once its active row has focus,
  // so re-measuring on scroll does not pull focus back to that row.
  const focusOnOpen = useRef(false);
  const box = useAnchoredBox(open, () => btn.current, PICKER_PLACEMENT);
  const current = SUPPORTED_LANGUAGES.includes(value) ? value : currentLanguage();

  function show() {
    if (disabled) return;
    focusOnOpen.current = true;
    setOpen(true);
  }

  function hide(refocus = false) {
    setOpen(false);
    if (refocus) btn.current?.focus();
  }

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (btn.current?.contains(e.target) || menuNode.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        hide(true);
      } else if (e.key === 'Tab') {
        // Not prevented: the browser tabs on from the trigger, which is where
        // focus would have gone had the menu, portalled to body, not existed.
        hide(true);
      }
    };
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !box || !focusOnOpen.current || !menuNode.current) return;
    focusOnOpen.current = false;
    const row = menuNode.current.querySelector('.mcsh-lang-item.is-active')
      || menuNode.current.querySelector('.mcsh-lang-item');
    row?.focus();
  }, [open, box]);

  function onTriggerKey(e) {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (open) hide(true);
      else show();
    }
  }

  function onMenuKey(e) {
    const rows = Array.from(menuNode.current?.querySelectorAll('.mcsh-lang-item') || []);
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

  function pick(code) {
    hide(true);
    onChange?.(code);
  }

  return html`
    <div class=${`mcsh-lang-field${open ? ' is-open' : ''}`}>
      <button
        type="button"
        ref=${btn}
        class="mcsh-lang-field__btn"
        disabled=${disabled}
        aria-haspopup="listbox"
        aria-expanded=${open ? 'true' : 'false'}
        onClick=${() => (open ? hide(true) : show())}
        onKeyDown=${onTriggerKey}
      >
        <span class="mcsh-lang-code" aria-hidden="true">${LANG_CODES[current]}</span>
        <span class="mcsh-lang-field__name">${NATIVE_NAMES[current]}</span>
        <${Icon} name="chevron-down" size=${16} class="mcsh-lang-field__chev" />
      </button>
      ${pop.shown && box
        && html`
          <${Portal}>
            <div
              ref=${menuNode}
              class=${leavingClass(
                `mcsh-dd mcsh-dd--lang is-fixed${box.top === 'auto' ? ' is-up' : ''}`,
                pop.leaving,
              )}
              role="listbox"
              aria-label=${t('language.label')}
              style=${anchoredStyle(box)}
              onKeyDown=${onMenuKey}
            >
              <p class="mcsh-dd__label">${t('language.label')}</p>
              <div class="mcsh-dd__list mcsh-dd--lang__list">
                <${Rows} current=${current} onPick=${pick} rowClass="mcsh-lang-item" role="option" />
              </div>
            </div>
          <//>
        `}
    </div>
  `;
}
