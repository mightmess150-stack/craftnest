/**
 * PayNow.js embedded checkout (iframe) for invoices and top-ups.
 *
 * Docs: https://docs.paynow.gg/paynow.js/checkouts
 */
import { loadPayNow } from './payment-sdks.js';

/**
 * PayNow.js refuses to render into anything smaller than this and reports
 * "Element must be at least 800x760px" inside the frame. The invoice sidebar is
 * a ~320px column, so asking for an inline render there produces that message
 * instead of a checkout.
 */
const PAYNOW_MIN_WIDTH = 800;
const PAYNOW_MIN_HEIGHT = 760;

function fitsInline(el) {
  try {
    const rect = el.getBoundingClientRect();
    if (rect.width >= PAYNOW_MIN_WIDTH) {
      // Height we can grant; width is the layout's to give.
      if (rect.height < PAYNOW_MIN_HEIGHT) {
        el.style.minHeight = `${PAYNOW_MIN_HEIGHT}px`;
      }
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * @param {object} opts
 * @param {string} opts.token           checkout session token from the API
 * @param {HTMLElement} [opts.mountEl]  mount target (`renderTo`)
 * @param {'auto'|'light'|'dark'} [opts.theme]
 * @param {boolean} [opts.disableRedirect]
 * @param {(ev: {orderId: string}) => void} [opts.onCompleted]
 * @param {() => void} [opts.onReady]
 * @param {() => void} [opts.onClosed]
 * @returns {Promise<{close: Function, unmount: Function}>}
 */
export async function mountPayNowCheckout({
  token,
  mountEl,
  theme = 'dark',
  disableRedirect = true,
  onCompleted,
  onReady,
  onClosed,
} = {}) {
  if (!token) throw new Error('Missing PayNow checkout token');

  const PayNow = await loadPayNow();
  if (!PayNow || !PayNow.checkout) throw new Error('PayNow.js failed to initialize');

  const handleReady = () => { if (typeof onReady === 'function') onReady(); };
  const handleCompleted = (ev) => {
    if (typeof onCompleted === 'function') onCompleted(ev || {});
  };
  const handleClosed = () => { if (typeof onClosed === 'function') onClosed(); };

  PayNow.checkout.on('ready', handleReady);
  PayNow.checkout.on('completed', handleCompleted);
  PayNow.checkout.on('closed', handleClosed);

  const openOpts = { token, theme, disableRedirect: !!disableRedirect };
  if (mountEl && fitsInline(mountEl)) {
    openOpts.renderTo = { element: mountEl };
  }
  // Otherwise no `renderTo`: PayNow.js draws its own overlay on this page. It
  // is still embedded, since the customer never leaves the page, but it does
  // not sit inside the column.

  PayNow.checkout.open(openOpts);

  const cleanup = () => {
    try { PayNow.checkout.off('ready', handleReady); } catch { /* ignore */ }
    try { PayNow.checkout.off('completed', handleCompleted); } catch { /* ignore */ }
    try { PayNow.checkout.off('closed', handleClosed); } catch { /* ignore */ }
  };

  return {
    close() {
      try { PayNow.checkout.close(); } catch { /* ignore */ }
      cleanup();
    },
    unmount() {
      try { PayNow.checkout.close(); } catch { /* ignore */ }
      cleanup();
      if (mountEl) {
        try { mountEl.innerHTML = ''; } catch { /* ignore */ }
      }
    },
  };
}
