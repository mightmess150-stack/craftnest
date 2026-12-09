/**
 * Fixed placement for a menu portalled to body.
 *
 * A menu hung inside its trigger's card is cut off by any ancestor that hides
 * overflow (the profile cards do), and `position: fixed` is trapped by any
 * ancestor with a transform or filter. So the listbox and the language field
 * mount their menus on body through `Portal` and place them from the
 * trigger's rect: under it, or over it when the viewport leaves less than
 * 128px below, measured again on every resize and scroll because a fixed box
 * does not follow its trigger on its own.
 */
import { useLayoutEffect, useState } from '../vendor/hooks.mjs';

const GAP = 6;

/**
 * `maxHeight` caps the menu. `minBelow` is how much room under the trigger
 * counts as enough: short of it, and with more room above, the menu opens
 * upward. The listbox makes do with 128px and scrolls; a menu that would
 * rather show all of itself passes its own height.
 */
export function anchoredBox(trigger, { maxHeight = 256, minBelow = 128 } = {}) {
  const r = trigger.getBoundingClientRect();
  const maxH = Math.min(maxHeight, window.innerHeight - 16);
  const below = window.innerHeight - r.bottom - GAP;
  const openUp = below < minBelow && r.top > below;
  return {
    left: r.left,
    width: r.width,
    maxHeight: openUp ? Math.min(maxH, r.top - GAP - 8) : Math.min(maxH, Math.max(96, below - 8)),
    top: openUp ? 'auto' : r.bottom + GAP,
    bottom: openUp ? window.innerHeight - r.top + GAP : 'auto',
  };
}

/** The inline style that puts a menu in `box`. */
export function anchoredStyle(box) {
  return [
    box.top === 'auto' ? 'top:auto' : `top:${box.top}px`,
    box.bottom === 'auto' ? 'bottom:auto' : `bottom:${box.bottom}px`,
    `left:${box.left}px`,
    `width:${box.width}px`,
    `max-height:${box.maxHeight}px`,
  ].join(';');
}

/**
 * Where the menu sits while `open`; null until first measured, and kept after
 * closing so the menu holds its place through its leave animation. `anchor`
 * returns the trigger element and is called at measure time, so a getter
 * that reads a ref is fine. `opts` are `anchoredBox`'s.
 */
export function useAnchoredBox(open, anchor, opts) {
  const [box, setBox] = useState(null);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const el = anchor();
      if (el) setBox(anchoredBox(el, opts));
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  return box;
}
