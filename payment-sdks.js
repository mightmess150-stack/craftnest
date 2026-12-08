/**
 * Promise-cached loaders for the Stripe.js, PayPal and PayNow.js SDKs.
 *
 * Loaded only when an embed actually needs one, and cached so repeated mounts
 * reuse the same script and instance. The PayPal SDK is loaded under an
 * explicit `data-namespace` so a vault (tokenize) and a one-off (capture)
 * configuration can coexist in one SPA session instead of clobbering a shared
 * `window.paypal`.
 */

const STRIPE_SRC = 'https://js.stripe.com/v3/';
const PAYNOW_SRC = 'https://cdn.paynow.gg/paynow-js/bundle.js';

let _stripeScriptPromise = null;
const _stripeInstances = new Map();
const _paypalScriptPromises = new Map();
let _paynowScriptPromise = null;

function ensureStripeScript() {
  if (window.Stripe) return Promise.resolve();
  if (_stripeScriptPromise) return _stripeScriptPromise;
  _stripeScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${STRIPE_SRC}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Failed to load Stripe.js')));
      if (window.Stripe) resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = STRIPE_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      _stripeScriptPromise = null;
      reject(new Error('Failed to load Stripe.js'));
    };
    document.head.appendChild(s);
  });
  return _stripeScriptPromise;
}

/** A Stripe instance for this publishable key, cached per key. */
export async function loadStripe(publishableKey) {
  if (!publishableKey) throw new Error('Missing Stripe publishable key');
  await ensureStripeScript();
  if (!window.Stripe) throw new Error('Stripe.js failed to initialize');
  if (!_stripeInstances.has(publishableKey)) {
    _stripeInstances.set(publishableKey, window.Stripe(publishableKey));
  }
  return _stripeInstances.get(publishableKey);
}

/**
 * @param {object} opts
 * @param {string} opts.clientId    PayPal REST client id (public)
 * @param {string} [opts.currency]  3-letter code
 * @param {string} [opts.intent]    'capture' one-off, or 'tokenize' to vault
 * @param {boolean} [opts.vault]    save without purchase
 * @param {string} [opts.namespace] global to expose the SDK under
 */
export function loadPayPal({
  clientId,
  currency = 'USD',
  intent = 'capture',
  vault = false,
  namespace,
} = {}) {
  if (!clientId) return Promise.reject(new Error('Missing PayPal client id'));
  const ns = namespace || (vault ? 'paypalVault' : 'paypalCheckout');
  const cur = (currency || 'USD').toUpperCase();
  const key = `${clientId}|${cur}|${intent}|${vault ? 1 : 0}|${ns}`;

  if (_paypalScriptPromises.has(key)) return _paypalScriptPromises.get(key);

  const params = new URLSearchParams({
    'client-id': clientId,
    components: 'buttons',
    currency: cur,
    intent,
  });
  if (vault) params.set('vault', 'true');

  const p = new Promise((resolve, reject) => {
    if (window[ns] && window[ns].Buttons) {
      resolve(window[ns]);
      return;
    }
    const s = document.createElement('script');
    s.src = `https://www.paypal.com/sdk/js?${params.toString()}`;
    s.setAttribute('data-namespace', ns);
    s.async = true;
    s.onload = () => {
      if (window[ns] && window[ns].Buttons) resolve(window[ns]);
      else reject(new Error('PayPal SDK loaded without buttons'));
    };
    s.onerror = () => {
      _paypalScriptPromises.delete(key);
      reject(new Error('Failed to load PayPal SDK'));
    };
    document.head.appendChild(s);
  });

  _paypalScriptPromises.set(key, p);
  return p;
}

/** PayNow.js from the official CDN, resolving with `window.PayNow`. */
export async function loadPayNow(cdnUrl) {
  const src = cdnUrl || PAYNOW_SRC;
  if (window.PayNow && window.PayNow.checkout) return window.PayNow;
  if (_paynowScriptPromise) return _paynowScriptPromise;

  _paynowScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      existing.addEventListener('load', () => {
        if (window.PayNow) resolve(window.PayNow);
        else reject(new Error('PayNow.js loaded without PayNow global'));
      });
      existing.addEventListener('error', () => reject(new Error('Failed to load PayNow.js')));
      if (window.PayNow) resolve(window.PayNow);
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => {
      if (window.PayNow && window.PayNow.checkout) resolve(window.PayNow);
      else {
        _paynowScriptPromise = null;
        reject(new Error('PayNow.js loaded without checkout API'));
      }
    };
    s.onerror = () => {
      _paynowScriptPromise = null;
      reject(new Error('Failed to load PayNow.js'));
    };
    document.head.appendChild(s);
  });
  return _paynowScriptPromise;
}
