/**
 * Stripe's Payment Element and Express Checkout Element, mounted in the page.
 *
 * The appearance is the storefront's own dark surface rather than Stripe's
 * default light card: an embedded form that does not look like the page around
 * it reads as a third-party pop-in, which is the thing embedding is for.
 */
import { loadStripe } from './payment-sdks.js';

const APPEARANCE = {
  theme: 'night',
  variables: {
    colorPrimary: '#1ad76f',
    colorBackground: '#111111',
    colorText: '#f5f5f5',
    colorDanger: '#ef4444',
    borderRadius: '10px',
    fontFamily: 'Inter, system-ui, sans-serif',
  },
};

/**
 * The buttons the express row offers: Apple Pay, Google Pay and Link. `always`
 * is what makes Stripe show Apple Pay in Chrome, Edge, Firefox and Opera on a
 * desktop (a QR code the customer scans with an iPhone on iOS 18; with `auto`
 * it is Safari only) and Google Pay in Firefox and Safari. Link is a button
 * here and never part of the card form (`CARD_FORM_WALLETS`), where its sign-up
 * opened under the card and pushed the pay button out of view. Amazon Pay and
 * Klarna stay in the card form's own list. Stripe still shows nothing where
 * the device or browser cannot pay, and the row takes no space until it shows
 * a button. PayPal keeps its own buttons, so it is never here.
 */
export const EXPRESS_PAYMENT_METHODS = {
  applePay: 'always',
  googlePay: 'always',
  link: 'auto',
  amazonPay: 'never',
  klarna: 'never',
  paypal: 'never',
};

const EXPRESS_WALLETS = ['applePay', 'googlePay', 'link', 'amazonPay', 'klarna'];

/** The card form shows no wallet: Apple Pay, Google Pay and Link are buttons in the express row. */
const CARD_FORM_WALLETS = { applePay: 'never', googlePay: 'never', link: 'never' };

/**
 * The per-method saving rule for Elements that start without an intent. The
 * server saves by `payment_method_options[<type>][setup_future_usage]`, never
 * at the top of the intent, so a top-level `setupFutureUsage` here would hide
 * the methods that cannot be saved and Stripe would refuse the intent.
 */
export function savePaymentMethodOptions(quote) {
  const types = quote && Array.isArray(quote.save_types) ? quote.save_types : [];
  const options = {};
  for (const type of types) {
    if (typeof type === 'string' && /^[a-z0-9_]+$/.test(type)) {
      options[type] = { setup_future_usage: 'off_session' };
    }
  }
  return Object.keys(options).length ? options : undefined;
}

/** Stripe has a locale for every storefront language except Hindi and Ukrainian. */
const STRIPE_LOCALES = new Set(['ar', 'bg', 'cs', 'de', 'en', 'es', 'fr', 'id', 'it', 'nl', 'pl', 'pt', 'ro', 'ru', 'tr', 'vi']);

/** The Stripe `locale` for a storefront language, or `auto` (the browser's) when Stripe has none. */
export function stripeLocale(lang) {
  const code = String(lang || '').toLowerCase().split('-')[0];
  return STRIPE_LOCALES.has(code) ? code : 'auto';
}

/**
 * @param {object} opts
 * @param {string} opts.publishableKey
 * @param {string} opts.clientSecret
 * @param {HTMLElement} opts.mountEl
 * @returns {Promise<{stripe: object, elements: object, confirm: Function, unmount: Function}>}
 */
export async function mountStripePaymentElement({ publishableKey, clientSecret, mountEl }) {
  if (!mountEl) throw new Error('Missing Payment Element mount');
  if (!clientSecret) throw new Error('Missing PaymentIntent client secret');

  const stripe = await loadStripe(publishableKey);
  const elements = stripe.elements({ clientSecret, appearance: APPEARANCE });
  const paymentElement = elements.create('payment', {
    // Stripe's mandate line shows only when the intent saves the card.
    terms: { card: 'auto' },
    // A wallet appears once, in the express row. This form cannot save one.
    wallets: CARD_FORM_WALLETS,
  });
  mountEl.innerHTML = '';
  paymentElement.mount(mountEl);

  return {
    stripe,
    elements,
    /**
     * `if_required` keeps the customer here unless the method genuinely needs
     * a redirect (3DS, a bank app). `return_url` is where those come back to.
     */
    async confirm({ return_url } = {}) {
      const result = await stripe.confirmPayment({
        elements,
        confirmParams: return_url ? { return_url } : undefined,
        redirect: 'if_required',
      });
      if (result.error) {
        throw new Error(result.error.message || 'Payment failed');
      }
      return result;
    },
    unmount() {
      try { paymentElement.unmount(); } catch { /* ignore */ }
    },
  };
}

/**
 * The Payment Element in setup mode, for saving a method. It lists every
 * method the account can keep for later: cards, Link, bank debits, Cash App
 * Pay and the rest. `confirm` answers with the SetupIntent, whose `status` is
 * `succeeded`, `processing` or `requires_action`.
 *
 * @param {object} opts
 * @param {string} opts.publishableKey
 * @param {string} opts.clientSecret the SetupIntent's client secret
 * @param {HTMLElement} opts.mountEl
 * @param {string} [opts.locale]
 * @param {(complete: boolean) => void} [opts.onChange]
 */
export async function mountStripeSetupElement({ publishableKey, clientSecret, mountEl, locale = 'auto', onChange }) {
  if (!mountEl) throw new Error('Missing Payment Element mount');
  if (!clientSecret) throw new Error('Missing SetupIntent client secret');

  const stripe = await loadStripe(publishableKey);
  const elements = stripe.elements({ clientSecret, appearance: APPEARANCE, locale });
  const paymentElement = elements.create('payment', {
    wallets: CARD_FORM_WALLETS,
  });
  if (onChange) paymentElement.on('change', (event) => onChange(!!(event && event.complete)));
  mountEl.innerHTML = '';
  paymentElement.mount(mountEl);

  return {
    stripe,
    elements,
    /**
     * `if_required` keeps the customer here unless the method sends them to
     * their bank or an app; `return_url` is where those come back to.
     */
    async confirm({ return_url } = {}) {
      const result = await stripe.confirmSetup({
        elements,
        confirmParams: return_url ? { return_url } : undefined,
        redirect: 'if_required',
      });
      if (result.error) {
        throw new Error(result.error.message || 'Could not save the payment method');
      }
      return result;
    },
    unmount() {
      try { paymentElement.unmount(); } catch { /* ignore */ }
    },
  };
}

/** A pay-quote the row can start from: a key, a currency and a whole amount in minor units. */
export function usableQuote(quote) {
  return !!quote
    && typeof quote.publishable_key === 'string' && quote.publishable_key !== ''
    && typeof quote.currency === 'string' && quote.currency !== ''
    && Number.isInteger(quote.charge_amount) && quote.charge_amount > 0;
}

/** The fresh quote a pay-intent's 412 `amount_changed` carries, or null for any other failure. */
export function changedQuote(err) {
  const detail = err && err.status === 412 ? err.detail : null;
  if (!detail || detail.code !== 'amount_changed') return null;
  return usableQuote(detail.quote) ? detail.quote : null;
}

/** Whether two quotes charge the same: the amount, the currency and the USD it pays. */
export function sameQuote(a, b) {
  return !!a && !!b
    && a.charge_amount === b.charge_amount
    && String(a.currency || '').toLowerCase() === String(b.currency || '').toLowerCase()
    && String(a.base_amount ?? '') === String(b.base_amount ?? '');
}

function walletsIn(available) {
  return EXPRESS_WALLETS.filter((key) => !!(available && available[key]));
}

/**
 * What the wallet sheet shows. Apple Pay also gets the renewal, so Apple
 * issues a merchant token that keeps working when the customer changes phones.
 */
function sheetFor(quote, expressPaymentType) {
  const sheet = {
    lineItems: [{ name: quote.label || quote.business_name || '', amount: quote.charge_amount }],
  };
  const renewal = quote.renewal;
  if (expressPaymentType === 'apple_pay' && renewal) {
    sheet.applePay = {
      recurringPaymentRequest: {
        paymentDescription: renewal.label,
        managementURL: window.location.origin + '/account/billing?tab=methods',
        regularBilling: {
          amount: renewal.amount,
          label: renewal.label,
          recurringPaymentIntervalUnit: renewal.interval_unit,
          recurringPaymentIntervalCount: renewal.interval_count,
        },
      },
    };
  }
  return sheet;
}

/**
 * Apple Pay and Google Pay in one row, on deferred-intent Elements.
 *
 * Nothing exists at Stripe until the customer approves in the wallet. The
 * Elements start from the quote, and the intent is created after
 * `elements.submit()` with the quote's amount as `expected_amount`, so an
 * amount that moved in between answers 412 and charges nothing.
 *
 * A sheet pays the copy of the quote it opened with, or nothing. The Elements
 * amount must match the intent being confirmed, so a quote that arrives while
 * a sheet is open or its payment runs waits until the sheet closes, and a
 * confirm for a quote the page no longer asks for fails the sheet.
 *
 * @param {object} opts
 * @param {object} opts.quote               a pay-quote answer
 * @param {HTMLElement} opts.mountEl
 * @param {string} [opts.locale]            see stripeLocale()
 * @param {string} [opts.returnUrl]         where a method that must leave the page comes back to
 * @param {(wallets: string[]) => void} opts.onAvailable   the wallets Stripe shows; [] for none
 * @param {(quote: object) => boolean} [opts.isCurrent]  false when the page no longer asks for this quote
 * @param {(open: boolean) => void} [opts.onSheet]   a sheet opened, or it closed and its payment, if any, ended
 * @param {() => boolean} [opts.begin]      false refuses the payment, because another is running
 * @param {() => void} [opts.end]
 * @param {(quote: object) => Promise<object>} opts.createIntent   the pay-intent for this quote
 * @param {(paid: {intent: object, paymentIntent: ?object, quote: object}) => (Promise<void>|void)} opts.onPaid
 *   Stripe took the payment for `quote`. It runs before `end`.
 * @param {(failure: {code: string, message?: string, quote?: object, error?: Error}) => void} opts.onFailed
 *   `code` is `busy`, `changed` (the page asked for another amount while the sheet was open),
 *   `declined` (Stripe's `message`), `amount_changed` (the new `quote`), `pending` (an earlier
 *   payment for this is still processing: the server's `message`, and nothing was charged) or `failed`.
 * @returns {Promise<{update: (quote: object) => void, unmount: () => void}>}
 */
export async function mountStripeExpressCheckout({
  quote,
  mountEl,
  locale = 'auto',
  returnUrl,
  onAvailable,
  isCurrent,
  onSheet,
  begin,
  end,
  createIntent,
  onPaid,
  onFailed,
}) {
  if (!mountEl) throw new Error('Missing Express Checkout mount');
  if (!usableQuote(quote)) throw new Error('Unusable pay quote');

  const stripe = await loadStripe(quote.publishable_key);
  const elements = stripe.elements({
    mode: 'payment',
    amount: quote.charge_amount,
    currency: quote.currency.toLowerCase(),
    paymentMethodOptions: quote.save_method ? savePaymentMethodOptions(quote) : undefined,
    paymentMethodConfiguration: quote.payment_method_configuration || undefined,
    appearance: APPEARANCE,
    locale,
  });
  const element = elements.create('expressCheckout', {
    paymentMethods: EXPRESS_PAYMENT_METHODS,
    buttonType: { applePay: 'plain', googlePay: 'plain' },
    buttonTheme: { applePay: 'white', googlePay: 'white' },
    buttonHeight: 44,
    ...(quote.business_name ? { business: { name: quote.business_name } } : {}),
  });

  let live = true;
  let current = quote;
  // The copy the open sheet shows, which its confirm pays.
  let sheet = null;
  let paying = false;
  // The newest quote that came while a sheet was open or its payment ran.
  let pending = null;

  const moveTo = (next) => {
    const same = next.charge_amount === current.charge_amount
      && next.currency.toLowerCase() === current.currency.toLowerCase();
    current = next;
    if (!same) elements.update({ amount: next.charge_amount, currency: next.currency.toLowerCase() });
  };
  const closeSheet = () => {
    const wasOpen = !!sheet;
    sheet = null;
    if (pending && !paying) {
      const next = pending;
      pending = null;
      if (live) moveTo(next);
    }
    if (wasOpen && live && onSheet) onSheet(false);
  };
  const report = (available) => {
    if (live && onAvailable) onAvailable(walletsIn(available));
  };
  const tell = (failure) => {
    if (live && onFailed) onFailed(failure);
  };

  element.on('ready', (event) => report(event && event.availablePaymentMethods));
  element.on('availablepaymentmethodschange', (event) => report(event && event.paymentMethods));
  element.on('loaderror', () => report(null));

  // Stripe refuses a `resolve` that comes later than a second after the click.
  element.on('click', (event) => {
    const copy = { ...current };
    event.resolve(sheetFor(copy, event.expressPaymentType));
    sheet = copy;
    if (live && onSheet) onSheet(true);
  });

  element.on('cancel', () => {
    if (!paying) closeSheet();
  });

  element.on('confirm', async (event) => {
    const copy = sheet;
    const refuse = () => {
      try { event.paymentFailed({ reason: 'fail' }); } catch { /* the sheet has closed */ }
    };
    if (!live) {
      refuse();
      return;
    }
    if (paying) {
      refuse();
      closeSheet();
      tell({ code: 'busy' });
      return;
    }
    if (!copy) {
      refuse();
      tell({ code: 'failed' });
      return;
    }
    if ((pending && !sameQuote(pending, copy)) || (isCurrent && !isCurrent(copy))) {
      refuse();
      closeSheet();
      tell({ code: 'changed', quote: current });
      return;
    }
    if (begin && !begin()) {
      refuse();
      closeSheet();
      tell({ code: 'busy' });
      return;
    }
    paying = true;
    let paid = null;
    let failure = null;
    try {
      const submitted = await elements.submit();
      if (submitted && submitted.error) {
        failure = { code: 'declined', message: submitted.error.message };
      } else {
        const intent = await createIntent(copy);
        if (intent && intent.status === 'succeeded') {
          paid = { intent, paymentIntent: null, quote: copy };
        } else if (intent && intent.status === 'pending') {
          failure = { code: 'pending', message: intent.message || '' };
        } else {
          const result = await stripe.confirmPayment({
            elements,
            clientSecret: intent.client_secret,
            confirmParams: { return_url: returnUrl },
            redirect: 'if_required',
          });
          if (result.error) failure = { code: 'declined', message: result.error.message };
          else paid = { intent, paymentIntent: result.paymentIntent || null, quote: copy };
        }
      }
    } catch (err) {
      const fresh = changedQuote(err);
      if (fresh) {
        if (!pending || sameQuote(pending, copy)) pending = fresh;
        failure = { code: 'amount_changed' };
      } else {
        failure = { code: 'failed', error: err };
      }
    }
    if (failure) refuse();
    try {
      // The money is taken, so this runs even when the row has gone.
      if (paid && onPaid) await onPaid(paid);
    } finally {
      paying = false;
      // A sheet opened while this payment ran stays open for its own confirm.
      if (!sheet || sheet === copy) closeSheet();
      if (end) end();
    }
    if (failure) tell(failure.code === 'amount_changed' ? { ...failure, quote: current } : failure);
  });

  mountEl.innerHTML = '';
  element.mount(mountEl);

  return {
    /** A fresh quote on the same account: the amount moves, the buttons stay. */
    update(next) {
      if (!live || !usableQuote(next)) return;
      if (sheet || paying) pending = next;
      else moveTo(next);
    },
    unmount() {
      live = false;
      try { element.destroy(); } catch { /* ignore */ }
    },
  };
}
