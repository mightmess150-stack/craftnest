/**
 * Mount overlay chrome on document.body.
 *
 * `position: fixed` is trapped by any ancestor with `transform`, `filter`,
 * or `backdrop-filter`. Dashboard panels use `backdrop-filter`, which is why
 * a "Plan Change Quote" dialog was painting inside the Server Plan card
 * instead of covering the viewport. Every modal, drawer, and lightbox goes
 * through here so that cannot happen again.
 */
import { createPortal } from '../vendor/compat.mjs';

export function Portal({ children }) {
  if (typeof document === 'undefined' || !document.body) return children;
  return createPortal(children, document.body);
}
