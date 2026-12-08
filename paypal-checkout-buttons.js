/**
 * PayPal one-off (capture) Buttons, rendered in the page.
 *
 * The order is created server-side, approved by the buttons without leaving the
 * page, and captured server-side from the order id the buttons hand back.
 */
import { loadPayPal } from './payment-sdks.js';

/**
 * @param {object} opts
 * @param {HTMLElement} opts.mountEl
 * @param {string} opts.clientId
 * @param {string} opts.currency
 * @param {string} [opts.namespace]
 * @param {() => Promise<string>} opts.createOrder resolves to a PayPal order id
 * @param {(data: {orderID: string}) => Promise<void>} opts.onApprove
 * @param {(err: Error) => void} [opts.onError]
 * @param {() => void} [opts.onIneligible]
 * @param {AbortSignal} [opts.signal] a newer mount replaces this one: its buttons leave at once
 * @returns {Promise<() => void>} cleanup
 */
export async function mountPayPalCaptureButtons({
  mountEl,
  clientId,
  currency,
  namespace = 'paypalCheckout',
  createOrder,
  onApprove,
  onError,
  onIneligible,
  signal,
}) {
  if (!mountEl) throw new Error('Missing PayPal mount element');
  const paypal = await loadPayPal({
    clientId,
    currency,
    intent: 'capture',
    namespace,
  });
  const buttons = paypal.Buttons({
    style: { layout: 'vertical', shape: 'rect', label: 'pay' },
    createOrder: async () => createOrder(),
    onApprove: async (data) => {
      await onApprove({ orderID: (data && data.orderID) || '' });
    },
    onError: (err) => {
      if (onError) {
        onError(err instanceof Error ? err : new Error(String((err && err.message) || err)));
      }
    },
  });
  if (signal && signal.aborted) return () => {};
  if (buttons.isEligible && !buttons.isEligible()) {
    if (onIneligible) onIneligible();
    return () => {};
  }
  // Each mount draws into a box of its own, so one that is replaced while it
  // renders (a change of currency) takes its buttons with it instead of
  // leaving them stacked above the new ones.
  const host = document.createElement('div');
  mountEl.appendChild(host);
  const close = () => {
    if (buttons && buttons.close) {
      try { buttons.close(); } catch { /* ignore */ }
    }
    host.remove();
  };
  if (signal) signal.addEventListener('abort', close, { once: true });
  await buttons.render(host);
  return close;
}
