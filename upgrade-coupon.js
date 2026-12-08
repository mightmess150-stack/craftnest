/**
 * The coupon code a server's upgrade starts with: the one a campaign or email
 * link brought (`lib/coupon-link.js`), offered until the customer removes it or
 * an upgrade uses it. `CODES` says the plan change's quote has a code field.
 *
 * MineSMP sells no coupons, and its copy of the panel replaces this module with
 * an adapter that offers no code (`scripts/minesmp/panel_shims/`).
 */
import { couponToOffer, dismissLinkedCoupon, forgetLinkedCoupon } from './coupon-link.js';

export const CODES = true;

export function offeredCode() {
  return couponToOffer('');
}

export function dismissCode() {
  dismissLinkedCoupon();
}

export function usedCode(code) {
  forgetLinkedCoupon(code);
}
