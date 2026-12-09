/**
 * Hold the page still while something covers it.
 *
 * A scrim paints over the viewport but does not take the wheel: the page
 * underneath kept scrolling behind every dialog in the panel, so a customer
 * who spun through a long version list found the tab somewhere else once the
 * dialog closed. This turns `overflow` off on the body for as long as any
 * overlay holds the lock, and counts the holders so a confirmation opened
 * from inside a dialog does not free the page when it closes first.
 *
 * Panel routes reserve the scrollbar's gutter (`html.mcsh-panel-route`), so
 * the lock moves nothing there. The public pages do not, and losing the
 * scrollbar would slide the content sideways by its width. The lock gives that
 * width back as padding on the side the scrollbar sits (the end of the line,
 * which is the left on a right-to-left page) for as long as it holds.
 */
import { useEffect } from '../vendor/hooks.mjs';

let holders = 0;
let release = null;

/**
 * The width the page lays out in. Not `clientWidth`: with the gutter reserved
 * that reports the full viewport once `overflow` is hidden, while the layout
 * keeps the gutter, so padding added on that reading would move the page.
 */
function layoutWidth() {
  return document.documentElement.getBoundingClientRect().width;
}

export function lockScroll() {
  holders += 1;
  if (holders > 1 || typeof document === 'undefined' || !document.body) return;
  const { body } = document;
  const saved = { overflow: body.style.overflow, paddingInlineEnd: body.style.paddingInlineEnd };
  const before = layoutWidth();
  body.style.overflow = 'hidden';
  const gained = layoutWidth() - before;
  if (gained > 0) {
    const pad = parseFloat(getComputedStyle(body).paddingInlineEnd) || 0;
    body.style.paddingInlineEnd = `${pad + gained}px`;
  }
  release = () => {
    body.style.overflow = saved.overflow;
    body.style.paddingInlineEnd = saved.paddingInlineEnd;
  };
}

export function unlockScroll() {
  if (holders === 0) return;
  holders -= 1;
  if (holders > 0) return;
  release?.();
  release = null;
}

/** How many overlays hold the page right now; for tests and probes. */
export function scrollLockCount() {
  return holders;
}

/** Hold the lock while `active`. By default that is as long as the caller is mounted. */
export function useScrollLock(active = true) {
  useEffect(() => {
    if (!active) return undefined;
    lockScroll();
    return unlockScroll;
  }, [active]);
}
