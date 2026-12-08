/**
 * Resuming a payment the customer finished off-site.
 * Shared contract with Minehost: same query keys, same cleanup.
 */
const TRIGGER_KEYS = ['paid', 'cancelled', 'payment_intent', 'redirect_status'];
const CLEANUP_KEYS = [
  ...TRIGGER_KEYS,
  'payment_intent_client_secret',
  'amount',
  'currency',
];

export function clearPaymentQuery() {
  try {
    const url = new URL(window.location.href);
    if (!TRIGGER_KEYS.some((k) => url.searchParams.has(k))) return;
    CLEANUP_KEYS.forEach((k) => url.searchParams.delete(k));
    window.history.replaceState({}, '', `${url.pathname}${url.hash || ''}`);
  } catch { /* ignore */ }
}

export function readStripeReturn() {
  try {
    const params = new URLSearchParams(window.location.search);
    const paymentIntentId = params.get('payment_intent');
    if (!paymentIntentId) return null;
    const status = params.get('redirect_status') || '';
    const settled = status === 'succeeded' || status === 'processing' || params.get('paid') === '1';
    return settled ? { paymentIntentId, status } : null;
  } catch {
    return null;
  }
}

export function isCancelledReturn() {
  try {
    return new URLSearchParams(window.location.search).get('cancelled') === '1';
  } catch {
    return false;
  }
}

export function isBarePaidReturn() {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('paid') === '1' && !params.get('payment_intent');
  } catch {
    return false;
  }
}
