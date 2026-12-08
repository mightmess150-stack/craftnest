/**
 * The way back from a payment or a saved method that left the page.
 *
 * A bank, a wallet app or 3-D Secure sends the customer back to the page's
 * return address with `payment_intent`, `payment_intent_client_secret` and
 * `redirect_status` (a saved method sends `setup_intent` in the same way).
 * This module reads them, asks the server what became of the payment, and
 * removes them from the address so the secret is not left in the address bar.
 * It imports nothing from the brand's app, so more than one storefront can
 * share it: the page passes in the call that reaches its own API.
 */
const PAYMENT_KEYS = ['payment_intent', 'payment_intent_client_secret'];
const SETUP_KEYS = ['setup_intent', 'setup_intent_client_secret'];
const STATUS_KEY = 'redirect_status';

/** Marks a return address that belongs to a wallet top-up, so an invoice page does not claim it. */
export const TOPUP_MARK = 'wallet_topup';
/** Marks a return address that belongs to saving a payment method. */
export const SETUP_MARK = 'wallet_setup';

const MEMORY_KEY = 'pay_return_gateways';

function memory() {
  try {
    return JSON.parse(window.sessionStorage.getItem(MEMORY_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

/** Notes which payment account made an intent, because the confirm route needs the name and the address does not carry it. */
export function rememberGateway(intentId, gatewayName) {
  if (!intentId || !gatewayName) return;
  try {
    const next = memory();
    const keys = Object.keys(next);
    if (keys.length >= 20) delete next[keys[0]];
    next[intentId] = gatewayName;
    window.sessionStorage.setItem(MEMORY_KEY, JSON.stringify(next));
  } catch { /* a private window keeps nothing, and the page falls back to its own account */ }
}

export function gatewayFor(intentId) {
  return memory()[intentId] || '';
}

/** `paid`, `processing` or `failed` for Stripe's `redirect_status`. Anything but the first two is a failure. */
export function outcomeOf(status) {
  if (status === 'succeeded') return 'paid';
  if (status === 'processing') return 'processing';
  return 'failed';
}

/**
 * What the address says about a return, or null when the page was not reached that way.
 * @returns {null | {kind: 'payment' | 'setup', id: string, status: string, outcome: string, topup: boolean}}
 */
export function readRedirectReturn(search = window.location.search) {
  try {
    const params = new URLSearchParams(search);
    const status = params.get(STATUS_KEY) || '';
    const payment = params.get('payment_intent');
    if (payment) {
      return { kind: 'payment', id: payment, status, outcome: outcomeOf(status), topup: params.has(TOPUP_MARK) };
    }
    const setup = params.get('setup_intent');
    if (setup) {
      return { kind: 'setup', id: setup, status, outcome: outcomeOf(status), topup: false };
    }
  } catch { /* an address that does not parse is not a return */ }
  return null;
}

/** Takes the return's parameters out of the address, keeping every other one, without a history entry. */
export function stripReturnParams() {
  try {
    const url = new URL(window.location.href);
    const drop = [...PAYMENT_KEYS, ...SETUP_KEYS, STATUS_KEY, TOPUP_MARK, SETUP_MARK, 'paid', 'cancelled'];
    if (!drop.some((key) => url.searchParams.has(key))) return;
    drop.forEach((key) => url.searchParams.delete(key));
    const search = url.searchParams.toString();
    window.history.replaceState(window.history.state, '', `${url.pathname}${search ? `?${search}` : ''}${url.hash || ''}`);
  } catch { /* the address stays as it is */ }
}

/** This page's address with a mark added, for a return address that says what it was for. */
export function markedReturnUrl(mark) {
  const url = new URL(window.location.href);
  [...PAYMENT_KEYS, ...SETUP_KEYS, STATUS_KEY, TOPUP_MARK, SETUP_MARK].forEach((key) => url.searchParams.delete(key));
  url.searchParams.set(mark, '1');
  url.hash = '';
  return url.toString();
}

/**
 * Turns the confirm route's answer, or its refusal, into one of three states.
 *
 * `paid`: the invoice or credit is booked. `processing`: the payment is on its
 * way, so nothing is wrong and nothing is paid yet (the answer `pending`, the
 * 409 an older intent gets, a request that got no answer). `failed`: it did
 * not complete, with the server's sentence when it gave one.
 *
 * @param {() => Promise<object>} confirm the call to the confirm route
 * @param {(err: unknown) => string} [describe] turns a refusal into its sentence
 * @returns {Promise<{state: 'paid' | 'processing' | 'failed', message?: string, actionNeeded?: boolean}>}
 */
export async function confirmedState(confirm, describe = () => '') {
  try {
    const res = await confirm();
    const status = res && res.status;
    if (status === 'succeeded') return { state: 'paid' };
    if (status === 'requires_action') return { state: 'failed', actionNeeded: true };
    return { state: 'processing', message: (res && res.message) || '' };
  } catch (err) {
    const status = err && typeof err.status === 'number' ? err.status : 0;
    if (status === 409 || status === 0 || status >= 500) {
      return { state: 'processing', message: status === 409 ? describe(err) : '' };
    }
    return { state: 'failed', message: describe(err) };
  }
}

/** The state of a saved-method confirm answer: `succeeded`, `processing` or `requires_action`. An older answer has no `status` and is a saved method. */
export function setupState(res) {
  const status = res && res.status;
  if (status === 'processing') return { state: 'processing', message: res.message || '' };
  if (status === 'requires_action') {
    return { state: 'verify', message: res.message || '', url: res.next_action_url || '' };
  }
  return { state: 'saved' };
}

/**
 * Asks `step` for the state again, a few times, until it says `done`.
 * Used while a payment is processing: the webhook settles it, and the page only looks.
 */
export async function pollUntil(step, { tries = 8, wait = 1500, alive = () => true } = {}) {
  for (let i = 0; i < tries && alive(); i += 1) {
    try {
      if (await step()) return true;
    } catch { /* keep looking */ }
    await new Promise((resolve) => { setTimeout(resolve, wait); });
  }
  return false;
}
