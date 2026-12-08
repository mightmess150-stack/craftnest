/**
 * The staff console's popovers: the overflow `Menu` (⋯) and the `HelpTip`
 * (?). Both are placed against the viewport rather than their parent and are
 * mounted on `document.body` through `Portal`, because a `.mcsh-stat` or a
 * `.mcsh-panel` with `backdrop-filter` traps `position: fixed` inside itself,
 * and a table's scroll box clips anything that opens from its last row.
 *
 * Placement is one function, `placePopover`: line the pop up with the anchor's
 * edge, shift it to stay inside the viewport, flip it above the anchor when
 * the room below runs out and there is more above. The pop is written as two
 * CSS custom properties (`--staff-pop-top`, `--staff-pop-left`) so a page's
 * "no inline style but a custom property" rule holds for the kit too.
 *
 * Pages import from `components/staff-ui.js`, which re-exports this module.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useId, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { prefetchRoute } from '../router.js';
import { Portal } from './portal.js';
import { Button, cx, go, iconNode } from './staff-controls.js';

const html = htm.bind(h);

/** Gap between a pop and the edge of the viewport, and between it and its anchor. */
const POP_MARGIN = 8;
const POP_GAP = 4;

/**
 * Where a popover goes against the viewport. `anchor` and `pop` are rects
 * (`{ left, right, top, bottom, width, height }` and `{ width, height }`).
 * `align` is which edge lines up with the anchor (left · right · center); the
 * pop is shifted to stay inside the viewport and flips above the anchor when
 * there is no room below and more room above. `maxHeight` is set when even
 * the roomier side cannot hold it, so the pop scrolls instead of overflowing.
 */
export function placePopover(anchor, pop, align = 'right') {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = align === 'left' ? anchor.left
    : align === 'center' ? anchor.left + anchor.width / 2 - pop.width / 2
      : anchor.right - pop.width;
  left = Math.max(POP_MARGIN, Math.min(left, vw - POP_MARGIN - pop.width));
  const below = vh - anchor.bottom - POP_GAP - POP_MARGIN;
  const above = anchor.top - POP_GAP - POP_MARGIN;
  const up = pop.height > below && above > below;
  const room = Math.max(96, up ? above : below);
  const maxHeight = pop.height > room ? room : undefined;
  const height = Math.min(pop.height, room);
  const top = up ? anchor.top - POP_GAP - height : anchor.bottom + POP_GAP;
  return { left: Math.round(left), top: Math.round(top), maxHeight, up };
}

/**
 * A pop's laid-out size. Measured while its entrance animation is still
 * scaling it, so a bounding rect would be a few percent short, which is
 * enough for a flipped menu to land on its trigger. `offsetWidth` ignores
 * transforms.
 */
export function popSize(el) {
  return { width: el.offsetWidth, height: el.offsetHeight };
}

/** The custom properties a placed pop carries; nothing until it is measured. */
function popVars(pos) {
  if (!pos) return undefined;
  return `--staff-pop-top:${pos.top}px;--staff-pop-left:${pos.left}px${pos.maxHeight ? `;--staff-pop-max:${pos.maxHeight}px` : ''}`;
}

const samePos = (a, b) => a && b && a.top === b.top && a.left === b.left && a.maxHeight === b.maxHeight && a.up === b.up;

/**
 * Whether a change of scroll position is the pop's own (a long menu scrolling
 * inside itself) or the page moving under the anchor, which closes it.
 */
function scrolledInside(e, el) {
  return e.type === 'scroll' && el && e.target !== document && e.target instanceof Node && el.contains(e.target);
}

const isExternal = (href) => /^(https?:)?\/\//i.test(href) || /^(mailto|tel):/i.test(href);

// --- Menu -------------------------------------------------------------------------

/**
 * Overflow actions behind one button.
 *
 *   items: [{ label, onClick, icon, danger, disabled, hint, href, title, separator, heading, checked, keepOpen }]
 *
 * `checked` (true or false) makes an item a checkbox row: a check before the
 * label when it is on, `aria-checked` for a screen reader. `keepOpen` leaves
 * the menu open after the click, for a list of switches such as a table's
 * columns.
 *
 * `trigger` replaces the default ⋯ button; `label` gives the default one
 * text and a chevron. The menu takes ArrowUp/ArrowDown (wrapping), Home/End,
 * Enter (the item's own click) and Escape; Tab closes it and leaves focus on
 * the trigger so the next Tab carries on from there. Focus goes back to the
 * trigger *before* an item's `onClick` runs, so a dialog the action opens
 * knows where to return focus afterwards. Outside click, a scroll anywhere
 * but inside the menu, and a resize close it.
 */
export function Menu({
  items = [], trigger, label, align = 'right', size = 'sm', variant = 'quiet', icon = 'more-horizontal',
  disabled = false, ariaLabel, class: cls = '',
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const rootRef = useRef(null);
  const menuRef = useRef(null);
  const openedByKey = useRef(false);
  const id = useId();

  const place = useCallback(() => {
    const root = rootRef.current;
    const menu = menuRef.current;
    if (!root || !menu) return;
    const anchor = (root.firstElementChild || root).getBoundingClientRect();
    const next = placePopover(anchor, popSize(menu), align);
    setPos((prev) => (samePos(prev, next) ? prev : next));
  }, [align]);

  const focusItem = (which) => {
    const list = Array.from(menuRef.current?.querySelectorAll('[role^="menuitem"]:not([disabled]):not([aria-disabled="true"])') || []);
    if (!list.length) return;
    const at = list.indexOf(document.activeElement);
    let next;
    if (which === 'first') next = 0;
    else if (which === 'last') next = list.length - 1;
    else if (which === 'next') next = at < 0 ? 0 : (at + 1) % list.length;
    else next = at <= 0 ? list.length - 1 : at - 1;
    list[next].focus();
  };

  const focusTrigger = () => {
    const el = rootRef.current?.querySelector('button, a[href], [tabindex]');
    if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
  };

  const close = (restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) focusTrigger();
  };

  const toggle = (e) => {
    if (disabled) return;
    // A click with `detail === 0` came from the keyboard (Enter or Space on the trigger).
    openedByKey.current = Boolean(e && (e.detail === 0 || e.key));
    setOpen((v) => !v);
  };

  useEffect(() => {
    if (!open) return undefined;
    setPos(null);
    place();
    // Focus waits a tick: until `place()` has landed, the list is still
    // `is-measuring` (visibility: hidden) and a hidden element refuses focus,
    // which left a mouse-opened menu with focus on its trigger.
    const focusIn = setTimeout(() => {
      if (openedByKey.current) focusItem('first');
      else menuRef.current?.focus({ preventScroll: true });
    }, 0);
    const onDoc = (e) => {
      if (rootRef.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onMove = (e) => {
      if (scrolledInside(e, menuRef.current)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('touchstart', onDoc, { passive: true });
    window.addEventListener('resize', onMove);
    document.addEventListener('scroll', onMove, true);
    return () => {
      clearTimeout(focusIn);
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('touchstart', onDoc);
      window.removeEventListener('resize', onMove);
      document.removeEventListener('scroll', onMove, true);
    };
  }, [open, place]);

  // The menu lives on `document.body`, so its keys do not bubble to the root
  // in the DOM: the same handler sits on both. Escape stops here, so a dialog
  // holding the menu does not close with it.
  const onKey = (e) => {
    if (!open) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !disabled) {
        e.preventDefault();
        openedByKey.current = true;
        setOpen(true);
      }
      return;
    }
    switch (e.key) {
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(); break;
      case 'ArrowDown': e.preventDefault(); focusItem('next'); break;
      case 'ArrowUp': e.preventDefault(); focusItem('prev'); break;
      case 'Home': e.preventDefault(); focusItem('first'); break;
      case 'End': e.preventDefault(); focusItem('last'); break;
      case 'Tab': e.preventDefault(); close(); break;
      default:
    }
  };

  // Role gating leaves holes; a separator with nothing on one side is noise.
  const visible = items.filter(Boolean).filter((item, i, all) => {
    if (!item.separator) return true;
    const before = all.slice(0, i).some((x) => x && !x.separator && !x.heading);
    const after = all.slice(i + 1).find((x) => x && !x.separator);
    return before && Boolean(after) && !(all[i - 1] && all[i - 1].separator);
  });
  if (!visible.some((item) => !item.separator && !item.heading)) return null;
  const name = label || ariaLabel || 'More actions';
  return html`
    <span class=${cx('mcsh-staff-menu', cls)} ref=${rootRef} onKeyDown=${onKey}>
      ${trigger
        ? html`<span class="mcsh-staff-menu__trigger" onClick=${toggle}>${trigger}</span>`
        : html`<${Button} size=${size} variant=${variant} icon=${icon} iconOnly=${!label} iconRight=${label ? 'chevron-down' : undefined}
            label=${name} onClick=${toggle} disabled=${disabled} aria-haspopup="menu" aria-expanded=${open ? 'true' : 'false'}
            aria-controls=${open ? id : undefined}>${label}<//>`}
      ${open && html`
        <${Portal}>
          <div ref=${menuRef} id=${id} class=${cx('mcsh-staff-pop', 'mcsh-staff-menu__list', pos?.up && 'is-up', !pos && 'is-measuring')}
            role="menu" tabindex="-1" aria-label=${name} data-staff-popover style=${popVars(pos)} onKeyDown=${onKey}>
            ${visible.map((item, i) => {
              if (item.separator) return html`<div key=${i} class="mcsh-staff-menu__sep" role="separator"></div>`;
              if (item.heading) return html`<div key=${i} class="mcsh-staff-menu__label">${item.heading}</div>`;
              const isCheck = item.checked === true || item.checked === false;
              const inner = html`
                ${isCheck ? (item.checked ? iconNode('check', 14) : html`<span class="mcsh-staff-menu__blank" aria-hidden="true"></span>`) : iconNode(item.icon, 14)}
                <span class="mcsh-staff-menu__text">
                  <span class="mcsh-staff-menu__name">${item.label}</span>
                  ${item.hint && html`<span class="mcsh-staff-menu__hint">${item.hint}</span>`}
                </span>
              `;
              const itemCls = cx('mcsh-staff-menu__item', item.danger && 'is-danger');
              if (item.href && !item.disabled) {
                const ext = isExternal(item.href);
                return html`
                  <a key=${i} href=${item.href} class=${itemCls} role="menuitem" title=${item.title}
                    target=${ext ? '_blank' : undefined} rel=${ext ? 'noopener' : undefined}
                    onMouseEnter=${ext ? undefined : () => prefetchRoute(item.href)}
                    onClick=${(e) => { close(false); item.onClick?.(e); if (!ext && !e.defaultPrevented) go(item.href)(e); }}>${inner}</a>
                `;
              }
              return html`
                <button key=${i} type="button" class=${cx(itemCls, isCheck && item.checked && 'is-checked')} role=${isCheck ? 'menuitemcheckbox' : 'menuitem'}
                  aria-checked=${isCheck ? (item.checked ? 'true' : 'false') : undefined} disabled=${item.disabled} title=${item.title}
                  onClick=${() => { if (!item.keepOpen) close(); item.onClick?.(); }}>${inner}</button>
              `;
            })}
          </div>
        <//>
      `}
    </span>
  `;
}

// --- HelpTip ------------------------------------------------------------------------

/**
 * The `?` that holds an explanation longer than one sentence. Opens on hover
 * and on keyboard focus, pins on click, closes on Escape, outside click,
 * scroll and resize. Placed against the viewport so neither a table's scroll
 * box nor the edge of a phone cuts it off. `side` is which edge of the pop
 * lines up with the button: center (default), left or right.
 */
export function HelpTip({ text, children, side = 'center', label = 'More information', class: cls = '' }) {
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState(null);
  const rootRef = useRef(null);
  const popRef = useRef(null);
  const leaveTimer = useRef(0);
  const id = useId();
  const open = hover || pinned;

  // The pop is not a DOM child of the button, so hovering across the gap
  // between them would close it; the leave waits long enough to arrive.
  const enter = () => { clearTimeout(leaveTimer.current); setHover(true); };
  const leave = () => {
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => setHover(false), 140);
  };
  useEffect(() => () => clearTimeout(leaveTimer.current), []);

  useEffect(() => {
    if (!open) { setPos(null); return undefined; }
    const place = () => {
      const btn = rootRef.current?.firstElementChild;
      const pop = popRef.current;
      if (!btn || !pop) return;
      const next = placePopover(btn.getBoundingClientRect(), popSize(pop), side === 'right' ? 'right' : side === 'left' ? 'left' : 'center');
      setPos((prev) => (samePos(prev, next) ? prev : next));
    };
    place();
    const shut = () => { setPinned(false); setHover(false); };
    const onDoc = (e) => {
      if (rootRef.current?.contains(e.target) || popRef.current?.contains(e.target)) return;
      shut();
    };
    const onMove = (e) => {
      if (scrolledInside(e, popRef.current)) return;
      shut();
    };
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('resize', onMove);
    document.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('resize', onMove);
      document.removeEventListener('scroll', onMove, true);
    };
  }, [open, side]);

  const onKey = (e) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setPinned(false);
      setHover(false);
    }
  };
  // Keyboard focus shows the tip; a mouse click focuses too, but then toggles
  // the pin itself, so only a focus that shows a ring opens it here.
  const onFocus = (e) => { if (e.target.matches(':focus-visible')) setHover(true); };

  return html`
    <span class=${cx('mcsh-staff-help', cls)} ref=${rootRef} onMouseEnter=${enter} onMouseLeave=${leave} onKeyDown=${onKey}>
      <button type="button" class=${cx('mcsh-staff-help__btn', open && 'is-open')} aria-label=${label} aria-expanded=${open ? 'true' : 'false'}
        aria-describedby=${open ? id : undefined} onFocus=${onFocus} onBlur=${() => setHover(false)}
        onClick=${(e) => { e.stopPropagation(); setPinned((v) => !v); if (pinned) setHover(false); }}>?</button>
      ${open && html`
        <${Portal}>
          <span ref=${popRef} id=${id} role="tooltip" data-staff-popover
            class=${cx('mcsh-staff-pop', 'mcsh-staff-help__pop', pos?.up && 'is-up', !pos && 'is-measuring')}
            style=${popVars(pos)} onMouseEnter=${enter} onMouseLeave=${leave}>${text || children}</span>
        <//>
      `}
    </span>
  `;
}

export { html };
