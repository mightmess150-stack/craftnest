/**
 * In-page checkout for every gateway that supports one.
 *
 * This storefront used to send the customer to a hosted page for every card
 * payment: `window.location.href = res.checkout_url`. That loses the page, the
 * SPA state and the brand mid-purchase, and it makes the return trip guess
 * whether the payment landed. The backend already exposes an embedded path for
 * each gateway that has one, so the redirect is now only a fallback for the
 * cases that genuinely need it.
 *
 *   Card    One tab for both card forms. The pay quote (asked with
 *           `card_adapters`) names the one that takes the payment.
 *   Stripe  PaymentIntent + Payment Element, confirmed here. It lists every
 *           method the routed account shows for the currency and country.
 *           Redirects only if the method itself requires it (3DS, a bank, a
 *           wallet app), via `return_url`; the page reads the way back
 *           (lib/payment-return.js). An intent that answers `pending` has an
 *           earlier payment still processing: the message shows, nothing is
 *           charged and the invoice is watched.
 *   Square  The SDK draws the form, `tokenize()` returns a single-use token
 *           and one `square-pay` call charges it. There is no intent, and the
 *           script loads when the card tab opens, never with the page. When
 *           the quote switches on Google Pay, Apple Pay, Cash App Pay,
 *           Afterpay or a bank account, a "Pay with" row sits above the form
 *           (components/square-methods-row.js) and posts its token to the
 *           same `square-pay` call with the kind that made it.
 *   Wallets Apple Pay, Google Pay, Link, Amazon Pay and Klarna in a row above
 *           the tabs: Stripe's Express Checkout Element on a pay-quote, with the intent created after
 *           the customer approves (docs/architecture/STRIPE_PAYMENT_METHODS.md).
 *   PayPal  Buttons approve in the page; the server captures the order id.
 *   PayNow  PayNow.js iframe against a checkout token, `disableRedirect`.
 *
 * One component serves invoices and credit top-ups, because the two flows
 * differ only in the endpoints they call (see `invoiceTarget` and
 * `topupTarget`).
 *
 * The customer pays in the display currency (`currency`), while the amount due
 * and the wallet stay in `invoiceCurrency`. Every pay call carries the pay
 * currency and the server prices the charge. When the two differ, the embed
 * asks the pay quote for what will be charged and hands it to the page
 * (`onCharge`); the card intent then asks for exactly that amount, and a 412
 * means the rate moved, so the quote is taken again.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { currentLanguage, useT } from '../lib/i18n.js';
import { amountChangedQuote, buyerContact, createSquareCard, loadSquare, majorUnits } from '../lib/square-payments.js';
import { formatChargeDual, setCode } from '../lib/display-currency.js';
import { confirmedState, pollUntil, rememberGateway } from '../lib/payment-return.js';
import {
  mountStripeExpressCheckout,
  mountStripePaymentElement,
  sameQuote,
  stripeLocale,
  usableQuote,
} from '../lib/stripe-payment-element.js';
import { mountPayPalCaptureButtons } from '../lib/paypal-checkout-buttons.js';
import { mountPayNowCheckout } from '../lib/paynow-checkout.js';
import { beginSubmit, clearCheckout, endSubmit, persistCheckout } from '../lib/billing-guard.js';
import { currencyPlaces, money } from '../lib/format.js';
import { TOPUP_MAX_USD, TOPUP_MIN_USD } from '../lib/wallet.js';
import { MethodMark } from './pay-marks.js';
import { useSquareMethods } from './square-methods-row.js';
import { CryptoDeposit } from './crypto-deposit.js';
import { Spinner } from './ui.js';
import { loadStripe } from '../lib/payment-sdks.js';

function moneyDue(value, currency = 'USD') {
  return money(Number(value) || 0, currency);
}

const FIRST_INTERACTION = ['pointermove', 'pointerdown', 'touchstart', 'keydown', 'wheel'];
let firstInteraction = null;

/**
 * Resolves in an idle moment after the visitor's first move, touch, key or
 * wheel. The express row waits for it so that no page load fetches Stripe.js
 * for it. Not `scroll`, which a script fires, and not `focusin`, which
 * autofocus fires. A page reached by a click inside the app has had its
 * interaction already.
 */
function afterFirstInteraction() {
  if (!firstInteraction) {
    firstInteraction = new Promise((resolve) => {
      const go = () => {
        for (const type of FIRST_INTERACTION) window.removeEventListener(type, go, true);
        if (window.requestIdleCallback) window.requestIdleCallback(() => resolve(), { timeout: 2000 });
        else setTimeout(resolve, 200);
      };
      if (navigator.userActivation && navigator.userActivation.hasBeenActive) {
        go();
        return;
      }
      for (const type of FIRST_INTERACTION) {
        window.addEventListener(type, go, { capture: true, passive: true });
      }
    });
  }
  return firstInteraction;
}

/**
 * Wallet payments Stripe took that our API could not yet confirm, by what
 * they paid for. Until the page reloads the row is not offered for them
 * again, whichever amount the drawer shows: the webhook finishes each one.
 */
const receivedPayments = new Set();

/** A quote's `charge_amount`, which is in minor units, as money in the page's language. */
export function quotedMoney(quote) {
  const code = String(quote.currency || 'USD').toUpperCase();
  return money(quote.charge_amount / 10 ** currencyPlaces(code), code);
}

/**
 * What a quote charges, with the dollars it stands for beneath it: `{ primary,
 * secondaryUsd }` from the display layer. The server priced the charge, so the
 * browser never converts it again.
 */
export function quoteDual(quote) {
  const code = String(quote.currency || 'USD').toUpperCase();
  return formatChargeDual(Number(quote.base_amount), quote.charge_amount / 10 ** currencyPlaces(code), code);
}

/** A quote the page can show as what will be charged: a currency and a whole amount in minor units. */
function chargeable(quote) {
  return !!quote
    && typeof quote.currency === 'string' && quote.currency !== ''
    && Number.isInteger(quote.charge_amount) && quote.charge_amount > 0;
}

const NO_CHARGE = { key: '', quote: null, error: '', status: 0 };

/** The names of the local methods a quote can list in `local_methods`. A token without a name here is left out. */
const LOCAL_METHOD_NAMES = {
  ideal: 'iDEAL',
  bancontact: 'Bancontact',
  eps: 'EPS',
  p24: 'Przelewy24',
  blik: 'BLIK',
  twint: 'TWINT',
  swish: 'Swish',
  mobilepay: 'MobilePay',
  multibanco: 'Multibanco',
  mb_way: 'MB WAY',
  upi: 'UPI',
};

/** The names to print for a `local_methods` list, in the list's order. */
export function localMethodNames(tokens) {
  const seen = new Set();
  const names = [];
  for (const token of Array.isArray(tokens) ? tokens : []) {
    const name = LOCAL_METHOD_NAMES[String(token || '').toLowerCase()];
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

function joinNames(names) {
  try {
    return new Intl.ListFormat(currentLanguage(), { style: 'long', type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}

function expressMessage(tp, failure) {
  if (failure.code === 'amount_changed') {
    return tp('express.amountChanged', { amount: quotedMoney(failure.quote) });
  }
  if (failure.code === 'changed') return tp('express.changedWhileOpen');
  if (failure.code === 'declined' && failure.message) return failure.message;
  if (failure.code === 'busy') return tp('express.busy');
  if (failure.code === 'pending') return failure.message || tp('status.earlierPending');
  return tp('express.failed');
}

const html = htm.bind(h);

/** The card forms this storefront can draw, sent to the quote and payment-config routes so the API may answer with Square. */
const CARD_ADAPTERS = 'stripe,square';

/** One tab, two card forms: `stripe` until a quote names Square. */
const STRIPE_RAIL = { kind: 'stripe' };
const NO_CARD_RAIL = { kind: 'none' };

/** A second tab or a double click can ask while the first request still runs; the API answers 409 and Retry-After. One retry finds it settled. */
async function retryOnceIfInFlight(call) {
  try {
    return await call();
  } catch (err) {
    if (!err || err.status !== 409) throw err;
    await new Promise((resolve) => { setTimeout(resolve, (Number(err.retryAfter) || 1) * 1000); });
    return call();
  }
}

/** A quote that names Square and carries what the form draws from. */
function usableSquareQuote(quote) {
  const pub = quote && quote.public;
  return !!quote && quote.adapter === 'square'
    && !!pub && !!pub.application_id && !!pub.location_id
    && Number.isInteger(quote.charge_amount) && quote.charge_amount > 0
    && typeof quote.currency === 'string' && quote.currency !== '';
}

/**
 * What a payment pane shows while its provider is still arriving.
 *
 * Stripe's element, PayPal's SDK and PayNow's iframe each take a moment to
 * arrive after the tab opens. The pane used to stay empty for that whole
 * time, and it looked the same as a method that was broken.
 */
function EmbedPending({ label }) {
  return html`
    <div class="mcsh-embed-pending" role="status" aria-live="polite">
      <${Spinner} size=${18} />
      <span>${label}</span>
    </div>
  `;
}

/** Endpoints for paying one invoice. */
export function invoiceTarget(invoiceId) {
  const base = `portal/invoices/${invoiceId}`;
  return {
    key: `invoice:${invoiceId}`,
    invoiceId,
    payQuote: `${base}/pay-quote`,
    payIntent: `${base}/pay-intent`,
    squarePay: `${base}/square-pay`,
    checkout: `${base}/checkout`,
    paypalCapture: `${base}/paypal-capture`,
    confirmPayment: `${base}/confirm-payment`,
    poll: async () => {
      const inv = await api.get(base);
      const remaining = inv.amount_remaining != null
        ? Number(inv.amount_remaining)
        : Number(inv.total || 0) - Number(inv.amount_paid || 0);
      return { settled: inv.status === 'paid' || remaining <= 0, data: inv };
    },
  };
}

/** Endpoints for adding credit to the wallet. */
export function topupTarget(amount) {
  const base = 'portal/credit/topup';
  return {
    key: `topup:${amount}`,
    amount,
    payQuote: `${base}/pay-quote`,
    payIntent: `${base}/pay-intent`,
    squarePay: `${base}/square-pay`,
    checkout: `${base}/checkout`,
    paypalCapture: `${base}/paypal-capture`,
    confirmPayment: `${base}/confirm-payment`,
    poll: async () => {
      const credit = await api.get('portal/credit');
      return { settled: false, data: credit };
    },
  };
}

function accountsOf(config) {
  return (config && config.accounts) || [];
}

function findStripe(config) {
  return accountsOf(config).find(
    (a) => (a.adapter === 'stripe' || String(a.name || '').startsWith('stripe'))
      && a.public_config && a.public_config.publishable_key,
  );
}

/** A Square account with what the card form needs to draw. */
function findSquare(config) {
  return accountsOf(config).find(
    (a) => a.adapter === 'square'
      && a.public_config && a.public_config.application_id && a.public_config.location_id,
  );
}

function findPayPal(config) {
  return accountsOf(config).find(
    (a) => (a.adapter === 'paypal' || String(a.name || '').startsWith('paypal'))
      && a.public_config && a.public_config.client_id,
  );
}

function findPayNow(config) {
  return accountsOf(config).find(
    (a) => a.adapter === 'paynow' || String(a.name || '').startsWith('paynow'),
  );
}

function findOnchain(config) {
  return accountsOf(config).find(
    (a) => a.adapter === 'onchain'
      && a.public_config
      && (a.public_config.families || []).length > 0,
  );
}

/**
 * @param {object} props
 * @param {object} props.target        invoiceTarget() or topupTarget()
 * @param {string} [props.currency]    what the customer pays in: the display
 *   currency. Every pay call carries it, and the server prices the charge.
 * @param {string} [props.invoiceCurrency]  what the amount due is in (the
 *   wallet row says it in this currency). A pay currency that differs from it
 *   makes the embed ask the quote for what will be charged.
 * @param {(state: {converted: boolean, pending: boolean, quote: object|null,
 *   error: string}) => void} [props.onCharge]  the quote of what will be
 *   charged in the pay currency, for the page to show beside the amount due
 * @param {string} props.returnUrl     where a redirecting method comes back to
 * @param {string} [props.cancelUrl]
 * @param {(msg: string, outcome?: {savedMethod: boolean}) => void} props.onSettled
 * @param {(msg: string) => void} [props.onError]  every failure except a
 *   wallet row's, which the row shows itself
 * @param {() => void} [props.onAmountChanged]  the server answered that the
 *   amount changed, so the page should load it again
 * @param {boolean} [props.waitForInteraction]  hold the wallet row until the
 *   visitor first interacts: true on a page, false in a drawer that the
 *   customer has already opened to pay
 * @param {string} [props.orLine]  in the list layout, the words between the
 *   wallet row and the list ("or pay another way")
 * @param {boolean} [props.orAlways]  show `orLine` even when no wallet shows,
 *   because the page has one-press ways above the embed
 * @param {() => void} [props.onEscape]  Escape pressed inside Square's card
 *   frame, which a key handler on the page never sees: a drawer closes itself
 * @param {boolean} [props.active]  false while the drawer that holds this is
 *   shut: Square's card form is taken down then and drawn again on opening
 *   (Stripe's element stays, as it always has)
 * @param {boolean} [props.settling]  a payment for this is already being
 *   processed, so the wallet row stays hidden
 * @param {boolean} [props.otherPaying]  a way to pay outside this embed is
 *   running, such as the drawer's saved method, so the wallet row waits
 * @param {(state: {sheet: boolean, held: boolean}) => void} [props.onPaymentState]
 *   `sheet` while a wallet sheet is open; `held` while a payment from here
 *   runs or finishes, when the page must not change the amount
 * @param {(method: string) => void} [props.onMethod]  the visitor chose a way
 *   to pay (a tab, or a wallet sheet or button): `card`, `paypal`, `crypto`,
 *   `balance`, `paynow` or `express`
 * @param {'tiles'|'list'} [props.layout]  `tiles` (the drawer's): a grid of
 *   ways to pay with the chosen one's pane under it. `list` (the invoice's):
 *   one row a way, a radio and a line of what it is, the chosen row's pane
 *   open under it, and the wallet row above the list without its own "or"
 * @param {boolean} [props.collapsed]  in `list`, open no way until the
 *   visitor picks one, because the page offers a faster one above
 */
export function EmbeddedCheckout({
  target,
  currency = 'USD',
  invoiceCurrency = 'USD',
  onCharge,
  amountUsd,
  returnUrl,
  cancelUrl,
  onSettled,
  onError,
  onAmountChanged,
  onEscape,
  wallet,
  waitForInteraction = true,
  orLine = '',
  orAlways = false,
  active = true,
  settling = false,
  otherPaying = false,
  onPaymentState,
  onMethod,
  layout = 'tiles',
  collapsed = false,
}) {
  const t = useT('account');
  const tp = useT('payment');
  const receivedKey = target.invoiceId != null ? target.key : 'topup';
  const [config, setConfig] = useState(null);
  const [configError, setConfigError] = useState('');
  const [tab, setTab] = useState('');
  // Once the customer has opened or closed a way to pay, the embed never picks one for them.
  const chosenRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [stripeReady, setStripeReady] = useState(false);
  // `null` while the pay quote is asked, then `STRIPE_RAIL`, `NO_CARD_RAIL` or
  // `{ kind: 'square', quote }`.
  const [cardRail, setCardRail] = useState(null);
  const [squareReady, setSquareReady] = useState(false);
  const [squareLoadError, setSquareLoadError] = useState('');
  const [squareError, setSquareError] = useState('');
  const [squareNotice, setSquareNotice] = useState('');
  const [squareAttempt, setSquareAttempt] = useState(0);
  // A bank debit or wallet payment Square has not finished: nothing more is offered while it settles.
  const [squareHeld, setSquareHeld] = useState(false);
  // A provider's SDK, its network round trip and its iframe all happen after
  // the tab is already showing, so without these the pane is a blank rectangle
  // for as long as that takes and nothing says anything is coming.
  const [paypalReady, setPaypalReady] = useState(false);
  const [paynowReady, setPaynowReady] = useState(false);
  const [localError, setLocalError] = useState('');
  const [cryptoAvailable, setCryptoAvailable] = useState(false);
  const [interacted, setInteracted] = useState(!waitForInteraction);
  // `{ key, quote }`, where `key` names the amount and account it was asked for.
  const [quoted, setQuoted] = useState(null);
  const [expressWallets, setExpressWallets] = useState([]);
  const [expressBusy, setExpressBusy] = useState(false);
  const [expressError, setExpressError] = useState('');
  // A calm word from the express row: an earlier payment still processing.
  const [expressNotice, setExpressNotice] = useState('');
  // A calm word under the card form: a payment on its way, an earlier one still processing, or a refusal to read.
  const [cardNotice, setCardNotice] = useState('');
  // What our API said about a payment it could not confirm yet, for the row that says it was received.
  const [receivedNote, setReceivedNote] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  // `other` after a card, PayPal or PayNow payment; `wallet` while a wallet
  // payment is confirmed; `received` when Stripe took it and we could not
  // confirm it yet.
  const [finishing, setFinishing] = useState(() => (receivedPayments.has(receivedKey) ? 'received' : null));
  // A new intent for the card form, once the amount it was made for has gone.
  const [cardEpoch, setCardEpoch] = useState(0);

  const expressMountRef = useRef(null);
  const expressRowRef = useRef(null);
  const expressStatusRef = useRef(null);
  const focusStatusRef = useRef(false);
  const expressCtlRef = useRef(null);
  const expressQuoteRef = useRef(null);
  const expressRef = useRef(null);
  const expressLockRef = useRef('');
  const paymentStateRef = useRef(onPaymentState);
  paymentStateRef.current = onPaymentState;
  const methodRef = useRef(onMethod);
  methodRef.current = onMethod;
  const stripeMountRef = useRef(null);
  const paypalMountRef = useRef(null);
  const paynowMountRef = useRef(null);
  const stripeCtlRef = useRef(null);
  const squareMountRef = useRef(null);
  const squareCtlRef = useRef(null);
  const squareQuoteRef = useRef(null);
  const squarePayRef = useRef(null);
  const squarePayMethodRef = useRef(null);
  const onEscapeRef = useRef(null);
  onEscapeRef.current = onEscape;
  const buyerRef = useRef({ email: undefined, billing: {} });
  const paynowCtlRef = useRef(null);
  const paypalOrderRef = useRef('');

  const fail = useCallback((message) => {
    setLocalError(message);
    if (onError) onError(message);
  }, [onError]);

  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    api
      .get('portal/payment-config', { query: { currency, card_adapters: CARD_ADAPTERS } })
      .then((data) => {
        if (!alive) return;
        setConfigError('');
        setConfig(data);
      })
      .catch((err) => alive && setConfigError(formatApiError(err)));
    return () => { alive = false; };
  }, [currency]);

  // What will be charged, when the customer pays in a currency other than the
  // one the amount is in. The server converts at the rate it publishes and
  // names the charge in minor units; the page shows that and never converts
  // again. A pay currency that is the amount's own needs no quote here.
  const payCode = String(currency || 'USD').toUpperCase();
  const converted = payCode !== String(invoiceCurrency || 'USD').toUpperCase();
  const topupAsked = target.amount != null ? Number(target.amount) : null;
  const chargeAsked = converted && !!target.payQuote
    && (topupAsked == null || (topupAsked >= TOPUP_MIN_USD && topupAsked <= TOPUP_MAX_USD));
  const chargeKey = [target.payQuote, topupAsked, payCode].join('|');
  const [charge, setCharge] = useState(NO_CHARGE);
  const [chargeAttempt, setChargeAttempt] = useState(0);
  const settledCharge = chargeAsked && charge.key === chargeKey ? charge : NO_CHARGE;
  const chargeQuote = settledCharge.quote;
  const chargeError = settledCharge.error;
  const chargeProblem = settledCharge.status;
  const chargePending = chargeAsked && !chargeQuote && !chargeError;
  const chargeKeyRef = useRef('');
  chargeKeyRef.current = chargeKey;
  const onChargeRef = useRef(onCharge);
  onChargeRef.current = onCharge;

  useEffect(() => {
    if (!chargeAsked) {
      setCharge(NO_CHARGE);
      return undefined;
    }
    let alive = true;
    setCharge({ key: chargeKey, quote: null, error: '', status: 0 });
    api
      .get(target.payQuote, {
        query: {
          currency: payCode,
          card_adapters: CARD_ADAPTERS,
          ...(topupAsked != null ? { amount: topupAsked } : {}),
        },
      })
      .then((next) => {
        if (!alive) return;
        setCharge(chargeable(next)
          ? { key: chargeKey, quote: next, error: '', status: 0 }
          : { key: chargeKey, quote: null, error: t('invoiceDetail.failedPayInvoice'), status: 0 });
      })
      .catch((err) => {
        if (alive) {
          setCharge({
            key: chargeKey, quote: null, status: Number(err && err.status) || 0,
            error: formatApiError(err) || t('invoiceDetail.failedPayInvoice'),
          });
        }
      });
    return () => { alive = false; };
  }, [chargeAsked, chargeKey, chargeAttempt]);

  /** A 412 carried a new quote: it is what will be charged now. */
  const adoptCharge = useCallback((fresh) => {
    if (!chargeable(fresh) || String(fresh.currency).toUpperCase() !== payCode) return;
    setCharge({ key: chargeKeyRef.current, quote: fresh, error: '', status: 0 });
  }, [payCode]);

  useEffect(() => {
    if (onChargeRef.current) {
      onChargeRef.current({
        converted,
        pending: chargePending,
        quote: chargeQuote,
        error: chargeError,
      });
    }
  }, [converted, chargePending, chargeQuote, chargeError]);
  useEffect(() => () => {
    if (onChargeRef.current) onChargeRef.current({ converted: false, pending: false, quote: null, error: '' });
  }, []);

  const stripeAccount = useMemo(() => findStripe(config), [config]);
  const squareAccount = useMemo(() => findSquare(config), [config]);
  // Stripe.js loads as soon as an account offers it, with every form still
  // closed: the wallet row and the card form then start from a warm script.
  useEffect(() => {
    const key = stripeAccount && stripeAccount.public_config && stripeAccount.public_config.publishable_key;
    if (key) loadStripe(key).catch(() => { /* the form that needs it says so */ });
  }, [stripeAccount]);
  const cardAvailable = !!stripeAccount || !!squareAccount;
  const paypalAccount = useMemo(() => findPayPal(config), [config]);
  const paynowAccount = useMemo(() => findPayNow(config), [config]);
  const onchainAccount = useMemo(() => findOnchain(config), [config]);

  useEffect(() => {
    let alive = true;
    api.get('portal/crypto/assets')
      .then((d) => alive && setCryptoAvailable((d?.assets || []).length > 0))
      .catch(() => alive && setCryptoAvailable(false));
    return () => { alive = false; };
  }, []);

  // Wallet first when it already covers the invoice, because that is the
  // shortest path. Otherwise card, then PayPal. PayNow opens a checkout the
  // moment its tab is selected, so it must not be the landing tab. Only pick
  // once config is in; after that a click owns the tab.
  useEffect(() => {
    if (!config || tab || chosenRef.current) return;
    if (layout === 'list' && collapsed) return;
    if (wallet && wallet.canPay) setTab('balance');
    else if (cardAvailable) setTab('card');
    else if (paypalAccount) setTab('paypal');
    else if (onchainAccount || cryptoAvailable) setTab('crypto');
    else if (paynowAccount) setTab('paynow');
  }, [
    config, tab, cardAvailable, paypalAccount, paynowAccount, onchainAccount,
    cryptoAvailable, wallet && wallet.canPay, layout, collapsed,
  ]);

  const checkoutQuery = useCallback((gatewayName) => ({
    currency,
    gateway_name: gatewayName,
    return_url: returnUrl,
    cancel_url: cancelUrl || returnUrl,
    ...(target.amount != null ? { amount: target.amount } : {}),
  }), [currency, returnUrl, cancelUrl, target]);

  /**
   * Keep enough to finish this payment if the page is lost. Only invoices have
   * somewhere to put it; a top-up has no invoice id to key on.
   */
  const remember = useCallback((record) => {
    if (target.invoiceId == null) return;
    persistCheckout({ invoiceId: target.invoiceId, currency, ...record });
  }, [target, currency]);

  // The webhook is the authority. Poll briefly so the customer sees the
  // result now rather than on their next navigation, but do not treat a slow
  // webhook as a failure.
  const pollSettled = useCallback(async () => {
    for (let i = 0; i < 8; i += 1) {
      try {
        const { settled } = await target.poll();
        if (settled) return true;
      } catch { /* keep waiting */ }
      await new Promise((r) => setTimeout(r, 600));
    }
    return false;
  }, [target]);

  const settle = useCallback(async (message) => {
    setFinishing((now) => now || 'other');
    const settled = await pollSettled();
    if (target.invoiceId != null) clearCheckout(target.invoiceId);
    try {
      if (onSettled) await onSettled(message || '');
    } catch { /* ignore */ }
    if (settled) setFinishing(null);
  }, [target, onSettled, pollSettled]);

  /** An earlier payment for this invoice is still processing: the page looks for its result and says nothing is wrong. A top-up has no invoice to look at, so the balance refreshes when the drawer next opens. */
  const watchEarlier = useCallback(async () => {
    if (target.invoiceId == null) return;
    const done = await pollUntil(async () => {
      const { settled } = await target.poll();
      return settled;
    }, { tries: 10, wait: 3000, alive: () => aliveRef.current });
    if (done && aliveRef.current && onSettled) {
      try { await onSettled(''); } catch { /* ignore */ }
    }
  }, [target, onSettled]);

  // --- Stripe Express Checkout: Apple Pay, Google Pay, Link, Amazon Pay, Klarna --
  useEffect(() => {
    if (!waitForInteraction) {
      setInteracted(true);
      return undefined;
    }
    let alive = true;
    afterFirstInteraction().then(() => { if (alive) setInteracted(true); });
    return () => { alive = false; };
  }, [waitForInteraction]);

  const topupUsd = target.amount != null ? Number(target.amount) : null;
  const expressWanted = interacted
    && !!target.payQuote
    && !!stripeAccount
    && !settling
    && !finishing
    && (topupUsd == null || (topupUsd >= TOPUP_MIN_USD && topupUsd <= TOPUP_MAX_USD));
  // A top-up's intent takes no country; an invoice's quote and intent both get the same one.
  const quoteCountry = target.invoiceId != null && config ? config.country || undefined : undefined;
  const quoteKey = [
    target.payQuote, topupUsd, currency, stripeAccount && stripeAccount.name, quoteCountry,
  ].join('|');

  // Keyed on what the quote is for rather than on `target`, which the drawer
  // builds afresh on every render.
  useEffect(() => {
    if (!expressWanted) return undefined;
    let alive = true;
    api
      .get(target.payQuote, {
        query: {
          currency,
          gateway_name: stripeAccount.name,
          country: quoteCountry,
          ...(target.amount != null ? { amount: target.amount } : {}),
        },
      })
      .then((next) => { if (alive) setQuoted(usableQuote(next) ? { key: quoteKey, quote: next } : null); })
      .catch(() => { if (alive) setQuoted(null); });
    return () => { alive = false; };
  }, [expressWanted, quoteKey]);

  const expressQuote = quoted ? quoted.quote : null;
  expressQuoteRef.current = expressQuote;
  // A new key, configuration or saving rule needs new Elements; anything else
  // is an `update` of the ones already mounted.
  const expressAccount = expressQuote
    ? [
      expressQuote.publishable_key,
      expressQuote.payment_method_configuration || '',
      expressQuote.save_method ? 'save' : 'once',
    ].join('|')
    : '';

  const otherInFlight = busy || otherPaying || !!(wallet && wallet.busy);
  const gatewayOf = (copy) => copy.gateway_name || (stripeAccount && stripeAccount.name);

  /** Tells our API about a payment Stripe took: `paid`, `processing` (with its message) or `failed`. */
  const confirmWallet = ({ intent, paymentIntent, quote: copy }) => confirmedState(
    () => api.post(target.confirmPayment, null, {
      query: {
        gateway_name: gatewayOf(copy),
        payment_intent_id: (paymentIntent && paymentIntent.id) || intent.gateway_reference,
        currency: copy.currency,
        ...(target.amount != null ? { amount: copy.base_amount } : {}),
      },
    }),
    formatApiError,
  );

  const finishWallet = async (paid) => {
    setFinishing('wallet');
    setReceivedNote('');
    const outcome = await confirmWallet(paid);
    const confirmed = outcome.state === 'paid';
    const hold = () => {
      receivedPayments.add(receivedKey);
      setReceivedNote(outcome.state === 'processing' ? outcome.message || '' : '');
      setFinishing('received');
    };
    // Stripe has the money, and its webhook confirms it, so a payment we could not confirm is on its way.
    if (!confirmed) hold();
    // A top-up's poll never settles, so only its confirmation can.
    const settled = target.invoiceId == null ? confirmed : await pollSettled();
    if (!settled) {
      hold();
      return;
    }
    receivedPayments.delete(receivedKey);
    if (target.invoiceId != null) clearCheckout(target.invoiceId);
    try {
      if (onSettled) await onSettled('');
    } catch { /* ignore */ }
    setFinishing(null);
  };

  expressRef.current = {
    isCurrent: (copy) => !!quoted
      && quoted.key === quoteKey
      && sameQuote(quoted.quote, copy),
    onSheet: (open) => {
      setSheetOpen(open);
      if (open) {
        setExpressError('');
        setExpressNotice('');
      }
    },
    begin: () => {
      if (settling || finishing || otherInFlight) return false;
      const lock = `checkout:${target.key}`;
      if (!beginSubmit(lock)) return false;
      if (methodRef.current) methodRef.current('express');
      expressLockRef.current = lock;
      setExpressBusy(true);
      setExpressError('');
      setExpressNotice('');
      setLocalError('');
      return true;
    },
    end: () => {
      setExpressBusy(false);
      if (expressLockRef.current) endSubmit(expressLockRef.current);
      expressLockRef.current = '';
    },
    createIntent: async (copy) => {
      const gatewayName = gatewayOf(copy);
      const intent = await api.post(target.payIntent, null, {
        query: {
          currency: copy.currency,
          gateway_name: gatewayName,
          save_method: !!copy.save_method,
          expected_amount: copy.charge_amount,
          country: quoteCountry,
          ...(target.amount != null ? { amount: copy.base_amount } : {}),
        },
      });
      if (intent && intent.gateway_reference) {
        remember({ gatewayName, gatewayReference: intent.gateway_reference });
        rememberGateway(intent.gateway_reference, gatewayName);
      }
      return intent;
    },
    onPaid: async (paid) => {
      const row = expressRowRef.current;
      focusStatusRef.current = !!row && row.contains(document.activeElement);
      await finishWallet(paid);
    },
    onFailed: (failure) => {
      if (failure.code === 'amount_changed') {
        setQuoted((prev) => (prev ? { key: prev.key, quote: failure.quote } : prev));
        adoptCharge(failure.quote);
        setCardEpoch((n) => n + 1);
        if (onAmountChanged) onAmountChanged();
      }
      if (failure.code === 'pending') {
        setExpressNotice(expressMessage(tp, failure));
        watchEarlier();
        return;
      }
      setExpressError(expressMessage(tp, failure));
    },
  };

  useEffect(() => {
    setExpressWallets([]);
    if (!expressAccount || !expressMountRef.current) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const ctl = await mountStripeExpressCheckout({
          quote: expressQuoteRef.current,
          mountEl: expressMountRef.current,
          locale: stripeLocale(currentLanguage()),
          returnUrl,
          onAvailable: (list) => { if (!cancelled) setExpressWallets(list); },
          isCurrent: (copy) => expressRef.current.isCurrent(copy),
          onSheet: (open) => expressRef.current.onSheet(open),
          begin: () => expressRef.current.begin(),
          end: () => expressRef.current.end(),
          createIntent: (copy) => expressRef.current.createIntent(copy),
          onPaid: (paid) => expressRef.current.onPaid(paid),
          onFailed: (failure) => expressRef.current.onFailed(failure),
        });
        if (cancelled) {
          ctl.unmount();
          return;
        }
        expressCtlRef.current = ctl;
        // The quote may have moved while Stripe.js was loading.
        if (expressQuoteRef.current) ctl.update(expressQuoteRef.current);
      } catch {
        if (!cancelled) setExpressWallets([]);
      }
    })();
    return () => {
      cancelled = true;
      setSheetOpen(false);
      if (expressCtlRef.current) {
        expressCtlRef.current.unmount();
        expressCtlRef.current = null;
      }
    };
  }, [expressAccount]);

  useEffect(() => {
    if (expressQuote && expressCtlRef.current) expressCtlRef.current.update(expressQuote);
  }, [expressQuote]);

  const expressShown = expressWanted
    && !!quoted && quoted.key === quoteKey
    && expressWallets.length > 0;
  const walletFinishing = finishing === 'wallet' || finishing === 'received';
  const walletHeld = expressBusy || walletFinishing;
  const held = busy || expressBusy || !!finishing;

  useEffect(() => {
    if (paymentStateRef.current) paymentStateRef.current({ sheet: sheetOpen, held });
  }, [sheetOpen, held]);
  useEffect(() => () => {
    if (paymentStateRef.current) paymentStateRef.current({ sheet: false, held: false });
  }, []);

  // The wallet button that had focus is hidden while the payment is
  // confirmed, so focus moves to what replaced it.
  useEffect(() => {
    if (!walletFinishing || !focusStatusRef.current || !expressStatusRef.current) return;
    focusStatusRef.current = false;
    expressStatusRef.current.focus();
  }, [walletFinishing]);

  // --- Which card form: the pay quote names the account ---------------------
  // Asked when the card tab opens, with the adapters this page can draw. A
  // page whose payment-config lists no Square account skips the question and
  // runs the Stripe path as it always did, and a quote that fails does too.
  useEffect(() => {
    setCardRail(null);
    if (tab !== 'card' || !cardAvailable) return undefined;
    if (!squareAccount) {
      setCardRail(STRIPE_RAIL);
      return undefined;
    }
    let alive = true;
    const otherwise = stripeAccount ? STRIPE_RAIL : NO_CARD_RAIL;
    api
      .get(target.payQuote, {
        query: {
          currency,
          country: quoteCountry,
          card_adapters: CARD_ADAPTERS,
          ...(target.amount != null ? { amount: target.amount } : {}),
        },
      })
      .then((next) => {
        if (!alive) return;
        if (usableSquareQuote(next)) {
          setCardRail({ kind: 'square', quote: next });
          return;
        }
        setCardRail(otherwise);
        if (otherwise === NO_CARD_RAIL) fail(t('invoiceDetail.failedPayInvoice'));
      })
      .catch((err) => {
        if (!alive) return;
        setCardRail(otherwise);
        if (otherwise === NO_CARD_RAIL) fail(formatApiError(err) || t('invoiceDetail.failedPayInvoice'));
      });
    return () => { alive = false; };
  }, [tab, cardAvailable, squareAccount, stripeAccount, currency, quoteCountry, target, fail, cardEpoch]);

  // --- Square card form ------------------------------------------------------
  const squareQuote = cardRail && cardRail.kind === 'square' ? cardRail.quote : null;
  squareQuoteRef.current = squareQuote;
  const squarePublic = squareQuote ? { ...(squareAccount && squareAccount.public_config), ...squareQuote.public } : null;
  const squareApp = squarePublic && squarePublic.application_id;
  const squareLocation = squarePublic && squarePublic.location_id;
  const squareSandbox = !!(squarePublic && squarePublic.sandbox);
  // A payment in flight keeps its form until it answers, even when the drawer is shut.
  const squareWanted = active || busy;

  useEffect(() => {
    setSquareReady(false);
    setSquareLoadError('');
    setSquareError('');
    setSquareNotice('');
    setSquareHeld(false);
    const container = squareMountRef.current;
    if (tab !== 'card' || !squareApp || !squareWanted || !container) return undefined;
    let alive = true;
    createSquareCard({
      applicationId: squareApp,
      locationId: squareLocation,
      container,
      sandbox: squareSandbox,
      onSubmit: () => squarePayRef.current && squarePayRef.current(),
      onEscape: () => onEscapeRef.current && onEscapeRef.current(),
    })
      .then((ctl) => {
        if (!alive) {
          ctl.destroy();
          return;
        }
        squareCtlRef.current = ctl;
        setSquareReady(true);
      })
      .catch((err) => { if (alive) setSquareLoadError(err.message || tp('square.connection')); });
    // The contact only improves the card check, so a failed read costs nothing.
    api.get('auth/me')
      .then((me) => {
        if (alive && me) buyerRef.current = buyerContact(me);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (squareCtlRef.current) {
        squareCtlRef.current.destroy();
        squareCtlRef.current = null;
      }
      container.innerHTML = '';
    };
  }, [tab, squareApp, squareLocation, squareSandbox, squareWanted, squareAttempt]);

  // The "Pay with" row above the card form: drawn only for a quote whose flags switch a method on.
  const squareMethods = useSquareMethods({
    quote: squareQuote,
    active: tab === 'card' && squareWanted && !!squareQuote,
    disabled: otherInFlight || walletHeld || squareHeld,
    loadSquare: (sandbox) => loadSquare({ sandbox }),
    onToken: (payload) => squarePayMethodRef.current && squarePayMethodRef.current(payload),
    onStart: () => { setSquareError(''); setSquareNotice(''); },
  });

  // --- Stripe Payment Element ---------------------------------------------
  useEffect(() => {
    let cancelled = false;
    setStripeReady(false);
    setCardNotice('');
    if (stripeCtlRef.current) {
      try { stripeCtlRef.current.unmount(); } catch { /* ignore */ }
      stripeCtlRef.current = null;
    }
    if (tab !== 'card' || !stripeAccount || cardRail !== STRIPE_RAIL || !stripeMountRef.current) return undefined;
    // In another currency the intent charges the amount the customer was shown,
    // so it waits for that quote and asks for it by name.
    if (chargeAsked && !chargeQuote) return undefined;

    (async () => {
      try {
        const intent = await api.post(target.payIntent, null, {
          query: {
            currency,
            gateway_name: stripeAccount.name,
            ...(chargeQuote ? { expected_amount: chargeQuote.charge_amount } : {}),
            ...(target.amount != null ? { amount: target.amount } : {}),
          },
        });
        if (cancelled) return;
        // An earlier payment is still processing: the server made no second
        // one, so there is no form to draw and nothing to pay.
        if (intent && intent.status === 'pending') {
          setCardNotice(intent.message || tp('status.earlierPending'));
          watchEarlier();
          return;
        }
        // 3DS and bank-app methods leave the page even from an embed, so the
        // return trip needs to know what to resume.
        remember({
          gatewayName: stripeAccount.name,
          gatewayReference: intent.gateway_reference,
        });
        rememberGateway(intent.gateway_reference, stripeAccount.name);
        const ctl = await mountStripePaymentElement({
          publishableKey: stripeAccount.public_config.publishable_key,
          clientSecret: intent.client_secret,
          mountEl: stripeMountRef.current,
        });
        if (cancelled) {
          ctl.unmount();
          return;
        }
        stripeCtlRef.current = ctl;
        setStripeReady(true);
      } catch (err) {
        if (cancelled) return;
        const fresh = amountChangedQuote(err);
        if (fresh) {
          adoptCharge(fresh);
          if (onAmountChanged) onAmountChanged();
          fail(tp('express.amountChanged', { amount: quotedMoney(fresh) }));
        } else if (err && err.status === 400) {
          // A refusal to read, such as a currency this account cannot take: the way out is another method.
          setCardNotice(formatApiError(err) || t('invoiceDetail.failedPayInvoice'));
        } else {
          fail(formatApiError(err) || t('invoiceDetail.failedPayInvoice'));
        }
      }
    })();

    return () => {
      cancelled = true;
      if (stripeCtlRef.current) {
        try { stripeCtlRef.current.unmount(); } catch { /* ignore */ }
        stripeCtlRef.current = null;
      }
    };
  }, [
    tab, stripeAccount, cardRail, currency, target, fail, remember, cardEpoch,
    chargeAsked, chargeQuote && chargeQuote.charge_amount,
  ]);

  async function payWithCard() {
    if (!stripeCtlRef.current) return;
    // A second click is a second charge attempt on the same intent.
    if (!beginSubmit(`checkout:${target.key}`)) return;
    if (methodRef.current) methodRef.current('card');
    setBusy(true);
    setLocalError('');
    setExpressError('');
    try {
      const result = await stripeCtlRef.current.confirm({ return_url: returnUrl });
      const intentState = result && result.paymentIntent ? result.paymentIntent.status : '';
      if (intentState === 'processing') {
        // A bank debit that has not cleared: paid later, by the webhook, and not a failure.
        if (target.invoiceId != null) {
          setCardNotice(tp('status.onItsWay'));
          watchEarlier();
        } else {
          const message = tp('status.onItsWayTopup');
          setCardNotice(message);
          if (onSettled) await onSettled(message, { pending: true });
        }
      } else {
        await settle();
      }
    } catch (err) {
      fail(err.message || t('invoiceDetail.failedPayInvoice'));
    } finally {
      setBusy(false);
      endSubmit(`checkout:${target.key}`);
    }
  }

  /** Square charged the token and the invoice is settled, so there is nothing to wait for. */
  const finishSquare = async (message, outcome) => {
    setFinishing((now) => now || 'other');
    if (target.invoiceId != null) clearCheckout(target.invoiceId);
    try {
      if (onSettled) await onSettled(message || '', outcome);
    } catch { /* ignore */ }
    setFinishing(null);
  };

  /** The card form's own press: read the card, then charge what it made. */
  async function payWithSquare() {
    const ctl = squareCtlRef.current;
    const quote = squareQuoteRef.current;
    if (!ctl || !quote || squareHeld || squareMethods.locked) return;
    await chargeSquare('card', async () => {
      const keep = !!(quote.public && quote.public.can_save_cards) && !!quote.save_method;
      const { token, verificationToken } = await ctl.tokenize({
        amount: majorUnits(quote.charge_amount, quote.currency),
        currency: quote.currency,
        billing: buyerRef.current.billing,
        intent: keep ? 'CHARGE_AND_STORE' : 'CHARGE',
      });
      return { token, verificationToken, keep };
    });
  }

  /** A token from the "Pay with" row: Google Pay, Apple Pay, Cash App Pay, Afterpay or a bank account. */
  async function payWithSquareMethod({ kind, token, verificationToken }) {
    if (!squareQuoteRef.current || squareHeld) return;
    await chargeSquare(kind, async () => ({ token, verificationToken, keep: false }));
  }

  /** One `square-pay` call for any way of paying; `obtain` answers the token. */
  async function chargeSquare(kind, obtain) {
    const quote = squareQuoteRef.current;
    const say = (sentence) => {
      if (kind === 'card') setSquareError(sentence);
      else squareMethods.report(kind, sentence);
    };
    // A second click is a second token, so it waits for the first answer.
    if (!beginSubmit(`checkout:${target.key}`)) {
      if (kind !== 'card') say(tp('express.busy'));
      return;
    }
    setBusy(true);
    setLocalError('');
    setExpressError('');
    setSquareError('');
    setSquareNotice('');
    try {
      const { token, verificationToken, keep } = await obtain();
      const buyer = buyerRef.current;
      const res = await retryOnceIfInFlight(() => api.post(
        target.squarePay,
        {
          gateway_name: quote.gateway_name,
          source_id: token,
          source_kind: kind,
          expected_amount: quote.charge_amount,
          save_method: keep,
          verification_token: verificationToken,
          buyer_email: buyer.email,
          currency: quote.currency,
          ...(target.amount != null ? { amount_usd: String(target.amount) } : {}),
        },
        target.amount != null ? { query: { amount: target.amount } } : undefined,
      ));
      const outcome = { savedMethod: !!(res && res.saved_method) };
      const label = kind !== 'card' && res && res.method && res.method.label ? String(res.method.label) : '';
      if (res && res.status === 'succeeded') {
        if (!label) {
          await finishSquare('', outcome);
        } else if (target.invoiceId != null) {
          await finishSquare('', { ...outcome, paidWith: tp('squareMethods.paidWith', { method: label }) });
        } else {
          await finishSquare(tp('squareMethods.paidWithTopup', { method: label }), outcome);
        }
      } else if (res && res.status === 'pending' && kind !== 'card') {
        // A bank debit takes days and any other way is unknown: both are held, never paid twice.
        const message = res.message || (kind === 'ach' ? tp('squareMethods.bankPending') : tp('square.pending'));
        setSquareNotice(message);
        setSquareHeld(true);
        if (target.invoiceId != null) {
          try { if (onSettled) await onSettled(message, { ...outcome, pending: true }); } catch { /* the watch below reads it again */ }
          watchEarlier();
        } else {
          await finishSquare(message, { ...outcome, pending: true });
        }
      } else if (res && res.status === 'pending') {
        const message = res.message || tp('square.pending');
        setSquareNotice(message);
        // A top-up has nothing to poll for: the drawer shows the balance the webhook later moves.
        if (target.invoiceId != null) await settle(message);
        else await finishSquare(message, outcome);
      } else {
        say((res && res.message) || (kind === 'card' ? tp('square.declined') : tp('express.failed')));
      }
    } catch (err) {
      const fresh = amountChangedQuote(err);
      if (fresh) {
        setCardRail((now) => (now && now.kind === 'square' ? { ...now, quote: { ...now.quote, ...fresh } } : now));
        adoptCharge(fresh);
        if (onAmountChanged) onAmountChanged();
        say(tp('express.amountChanged', { amount: quotedMoney(fresh) }));
      } else if (err && err.status === 409) {
        say(tp('express.busy'));
      } else if (err && typeof err.status === 'number' && (err.status === 0 || err.status >= 500)) {
        say(tp('square.outcomeUnknown'));
      } else {
        say(formatApiError(err) || (kind === 'card' ? tp('square.declined') : tp('express.failed')));
      }
    } finally {
      setBusy(false);
      endSubmit(`checkout:${target.key}`);
    }
  }

  squarePayRef.current = payWithSquare;
  squarePayMethodRef.current = payWithSquareMethod;

  // --- PayPal Buttons ------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    let cleanup = null;
    setPaypalReady(false);
    if (tab !== 'paypal' || !paypalAccount || !paypalMountRef.current) return undefined;
    const replaced = new AbortController();

    (async () => {
      try {
        cleanup = await mountPayPalCaptureButtons({
          mountEl: paypalMountRef.current,
          signal: replaced.signal,
          clientId: paypalAccount.public_config.client_id,
          currency,
          createOrder: async () => {
            if (methodRef.current) methodRef.current('paypal');
            const res = await api.post(target.checkout, null, {
              query: checkoutQuery(paypalAccount.name),
            });
            paypalOrderRef.current = res.session_id;
            // PayPal can redirect instead of using the inline popup, notably on
            // mobile, so capture needs to survive losing the page.
            remember({ orderId: res.session_id, gatewayName: paypalAccount.name });
            return res.session_id;
          },
          onApprove: async ({ orderID }) => {
            const orderId = orderID || paypalOrderRef.current;
            try {
              await api.post(target.paypalCapture, null, {
                query: {
                  order_id: orderId,
                  gateway_name: paypalAccount.name,
                  currency,
                },
              });
              await settle();
            } catch (err) {
              fail(formatApiError(err) || t('invoiceDetail.failedPayInvoice'));
            }
          },
          onError: (err) => fail((err && err.message) || t('invoiceDetail.failedPayInvoice')),
          onIneligible: () => fail(t('invoiceDetail.failedPayInvoice')),
        });
        if (cancelled && cleanup) cleanup();
        else if (!cancelled) setPaypalReady(true);
      } catch (err) {
        if (!cancelled) fail(formatApiError(err) || t('invoiceDetail.failedPayInvoice'));
      }
    })();

    return () => {
      cancelled = true;
      replaced.abort();
      if (cleanup) cleanup();
    };
  }, [tab, paypalAccount, currency, target, checkoutQuery, settle, fail, remember]);

  // --- PayNow.js iframe ----------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    if (paynowCtlRef.current) {
      try { paynowCtlRef.current.unmount(); } catch { /* ignore */ }
      paynowCtlRef.current = null;
    }
    setPaynowReady(false);
    if (tab !== 'paynow' || !paynowAccount || !paynowMountRef.current) return undefined;

    (async () => {
      try {
        const res = await api.post(target.checkout, null, {
          query: checkoutQuery(paynowAccount.name),
        });
        if (cancelled) return;
        if (!res.token) {
          // No embed token, so this one genuinely has to leave the page.
          if (res.checkout_url) {
            window.location.href = res.checkout_url;
            return;
          }
          throw new Error('PayNow checkout returned no embed token');
        }
        const ctl = await mountPayNowCheckout({
          token: res.token,
          mountEl: paynowMountRef.current,
          onCompleted: async ({ orderId }) => {
            try {
              if (orderId) {
                await api.post(target.confirmPayment, null, {
                  query: {
                    gateway_name: paynowAccount.name,
                    payment_intent_id: orderId,
                    currency,
                  },
                });
              }
              await settle();
            } catch {
              // The webhook may still settle it; poll rather than alarming.
              await settle();
            }
          },
        });
        if (cancelled) {
          ctl.unmount();
          return;
        }
        paynowCtlRef.current = ctl;
        setPaynowReady(true);
      } catch (err) {
        if (!cancelled) fail(formatApiError(err) || t('invoiceDetail.failedPayInvoice'));
      }
    })();

    return () => {
      cancelled = true;
      if (paynowCtlRef.current) {
        try { paynowCtlRef.current.unmount(); } catch { /* ignore */ }
        paynowCtlRef.current = null;
      }
    };
  }, [tab, paynowAccount, currency, target, checkoutQuery, settle, fail]);

  // A currency we cannot take, or one nothing here can charge: the server's
  // own sentence, and the way out is the amount's currency.
  const problem = configError || chargeError;
  if (problem) {
    const baseCode = String(invoiceCurrency || 'USD').toUpperCase();
    const transient = !configError && chargeProblem !== 400 && chargeProblem !== 503;
    return html`
      <div class="mcsh-embed-problem" role="alert">
        <p class="mcsh-invd-error">${problem}</p>
        ${converted && html`
          <button
            type="button"
            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
            onClick=${() => setCode(baseCode)}
          >${t('invoiceDetail.payInBase', { currency: baseCode })}</button>
        `}
        ${converted && transient && html`
          <button
            type="button"
            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
            onClick=${() => setChargeAttempt((n) => n + 1)}
          >${t('common:actions.tryAgain')}</button>
        `}
      </div>
    `;
  }
  if (!config) {
    return html`<div class="mcsh-invd-pay-boot"><${Spinner} size=${20} /></div>`;
  }

  const showCrypto = !!onchainAccount || cryptoAvailable;
  const tabs = [
    cardAvailable && {
      id: 'card',
      label: t('invoiceDetail.cardTab'),
      title: t('invoiceDetail.ways.card'),
      sub: t('invoiceDetail.ways.cardSub'),
    },
    paypalAccount && {
      id: 'paypal',
      label: t('invoiceDetail.paypalTab'),
      title: t('invoiceDetail.ways.paypal'),
      sub: t('invoiceDetail.ways.paypalSub'),
    },
    showCrypto && {
      id: 'crypto',
      label: t('invoiceDetail.cryptoTab'),
      title: t('invoiceDetail.ways.crypto'),
      sub: t('invoiceDetail.ways.cryptoSub'),
    },
    wallet && wallet.canPay && {
      id: 'balance',
      label: t('invoiceDetail.walletTab'),
      title: t('invoiceDetail.walletTab'),
      sub: '',
    },
    paynowAccount && {
      id: 'paynow',
      label: t('invoiceDetail.moreTab'),
      title: t('invoiceDetail.ways.more'),
      sub: t('invoiceDetail.ways.moreSub'),
    },
  ].filter(Boolean);

  if (!tabs.length) {
    return html`<p class="mcsh-invd-error">${t('invoiceDetail.failedPayInvoice')}</p>`;
  }

  const onSquare = !!squareQuote;
  const onNoCard = cardRail === NO_CARD_RAIL;
  const cardReady = onSquare ? squareReady : stripeReady;
  const squareKeeps = onSquare && !!(squareQuote.public && squareQuote.public.can_save_cards) && !!squareQuote.save_method;
  const walletNames = {
    applePay: tp('gateway.applePay'),
    googlePay: tp('gateway.googlePay'),
    link: tp('gateway.link'),
    amazonPay: tp('gateway.amazonPay'),
    klarna: tp('gateway.klarna'),
  };
  const onlyApproved = expressWallets.every((w) => w === 'applePay' || w === 'googlePay');
  let expressLabel = tp('express.payWithAny');
  if (expressWallets.length === 1) expressLabel = tp('express.payWith', { method: walletNames[expressWallets[0]] });
  else if (onlyApproved) expressLabel = tp('express.payWithEither', { first: walletNames.applePay, second: walletNames.googlePay });
  // The quote names the methods its own account can show; before it arrives, or when it names none, the account's list stands.
  const fromQuote = localMethodNames(expressQuote && expressQuote.local_methods);
  const localNames = fromQuote.length ? fromQuote : localMethodNames(stripeAccount && stripeAccount.local_methods);
  // An inert row drops the focus of the wallet button that was pressed, so
  // only another way to pay in flight makes it inert.
  let expressClass = 'mcsh-express is-waiting';
  if (walletFinishing) expressClass = 'mcsh-express is-finishing';
  else if (expressShown) expressClass = expressBusy || otherInFlight ? 'mcsh-express is-busy' : 'mcsh-express';
  const expressInert = !walletFinishing && (!expressShown || otherInFlight);
  const rowShown = !!expressQuote || walletFinishing;
  const embedClass = ['mcsh-embed', rowShown && 'mcsh-embed--express', walletHeld && 'is-held']
    .filter(Boolean).join(' ');

  // Stripe holds the mount from the first quote on, so the row stays in
  // the tree and `is-waiting` takes it out of the flow and out of sight
  // until Stripe reports a wallet.
  const expressRow = rowShown && html`
    <div class=${expressClass} inert=${expressInert} ref=${expressRowRef}>
      <div
        ref=${expressMountRef}
        class="mcsh-express__mount"
        role="region"
        aria-label=${expressLabel}
      ></div>
      ${walletFinishing
        ? html`
            <div class="mcsh-express__status" ref=${expressStatusRef} tabindex="-1">
              ${finishing === 'received'
                ? html`<p class="mcsh-embed-pending mcsh-express__received" role="status">${receivedNote || tp('express.received')}</p>`
                : html`<${EmbedPending} label=${t('invoiceDetail.processing')} />`}
            </div>
          `
        : html`
            ${expressError && html`<p class="mcsh-invd-error mcsh-express__error" role="alert">${expressError}</p>`}
            ${!!expressNotice && html`<p class="mcsh-embed-note mcsh-express__error" role="status">${expressNotice}</p>`}
            <p class="mcsh-express__or">${tp('express.or')}</p>
          `}
    </div>
  `;

  // Every pane is drawn once and stays in the tree, whichever way it is laid
  // out, because a provider holds a ref to its mount.
  const panes = {
    balance: wallet && wallet.canPay && html`
        <div class=${tab === 'balance' ? 'mcsh-embed-pane' : 'mcsh-embed-pane is-hidden'} inert=${walletHeld}>
          <div class="mcsh-embed-wallet">
            <button
              type="button"
              class="mcsh-pn-cta"
              disabled=${wallet.busy}
              onClick=${wallet.onPay}
            >
              ${wallet.busy
                ? t('invoiceDetail.processing')
                : t('invoiceDetail.payFromWallet', { amount: moneyDue(wallet.due, invoiceCurrency) })}
            </button>
          </div>
        </div>
      `,
    card: html`
      <div class=${tab === 'card' ? 'mcsh-embed-pane' : 'mcsh-embed-pane is-hidden'} inert=${walletHeld}>
        ${tab === 'card' && onSquare && squareMethods.top}
        ${tab === 'card' && !onSquare && !onNoCard && !stripeReady && !cardNotice && html`<${EmbedPending} label=${t('invoiceDetail.loadingCard', { defaultValue: 'Loading secure card form…' })} />`}
        <div class=${onSquare ? 'mcsh-embed-square' : 'mcsh-embed-square is-off'}>
          ${tab === 'card' && onSquare && !squareReady && !squareLoadError && html`<${EmbedPending} label=${t('invoiceDetail.loadingCard', { defaultValue: 'Loading secure card form…' })} />`}
          <div ref=${squareMountRef} class="mcsh-embed-mount mcsh-embed-mount--square"></div>
        </div>
        <div ref=${stripeMountRef} class=${onSquare ? 'mcsh-embed-mount is-off' : 'mcsh-embed-mount'}></div>
        ${tab === 'card' && !onSquare && !onNoCard && !!cardNotice && html`<p class="mcsh-embed-note" role="status">${cardNotice}</p>`}
        ${tab === 'card' && !onSquare && !onNoCard && !cardNotice && localNames.length > 0 && html`
          <p class="mcsh-quiet mcsh-xs mcsh-embed-local">${localNames.length === 1
            ? tp('local.one', { method: localNames[0] })
            : tp('local.many', { methods: joinNames(localNames) })}</p>
        `}
        ${tab === 'card' && onSquare && squareLoadError && html`
          <div class="mcsh-embed-load-error" role="alert">
            <p class="mcsh-invd-error">${tp('square.couldNotOpen')}. ${squareLoadError}</p>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => setSquareAttempt((n) => n + 1)}>${t('common:actions.tryAgain')}</button>
          </div>
        `}
        ${tab === 'card' && onSquare && squareKeeps && html`<p class="mcsh-quiet mcsh-xs mcsh-embed-terms">${tp('square.renewalTerms')}</p>`}
        ${tab === 'card' && onSquare && squareError && html`<p class="mcsh-invd-error" role="alert">${squareError}</p>`}
        ${tab === 'card' && onSquare && squareNotice && html`<p class="mcsh-embed-note" role="status">${squareNotice}</p>`}
        ${tab === 'card' && !onNoCard && !(cardNotice && !onSquare)
          && html`
            <button
              type="button"
              class="mcsh-pn-cta"
              disabled=${!cardReady || busy || walletHeld || (onSquare && (squareHeld || squareMethods.locked))}
              onClick=${onSquare ? payWithSquare : payWithCard}
            >
              ${busy
                ? html`<${Spinner} size=${14} />${t('invoiceDetail.processing')}`
                : chargeQuote
                  ? t('invoiceDetail.payAmount', { amount: quotedMoney(chargeQuote) })
                  : t('invoices.payNow')}
            </button>
          `}
        ${tab === 'card' && onSquare && squareMethods.bottom}
      </div>
    `,
    paypal: html`
      <div class=${tab === 'paypal' ? 'mcsh-embed-pane' : 'mcsh-embed-pane is-hidden'} inert=${walletHeld}>
        ${tab === 'paypal' && !paypalReady && html`<${EmbedPending} label=${t('invoiceDetail.loadingPaypal', { defaultValue: 'Loading PayPal…' })} />`}
        <div ref=${paypalMountRef} class="mcsh-embed-mount"></div>
      </div>
    `,
    paynow: html`
      <div class=${tab === 'paynow' ? 'mcsh-embed-pane' : 'mcsh-embed-pane is-hidden'} inert=${walletHeld}>
        ${tab === 'paynow' && !paynowReady && html`<${EmbedPending} label=${t('invoiceDetail.loadingCheckout', { defaultValue: 'Loading checkout…' })} />`}
        <div ref=${paynowMountRef} class="mcsh-embed-mount mcsh-embed-mount--frame"></div>
      </div>
    `,
    crypto: html`
      <div class=${tab === 'crypto' ? 'mcsh-embed-pane' : 'mcsh-embed-pane is-hidden'} inert=${walletHeld}>
        <${CryptoDeposit} compact=${true} usdAmount=${amountUsd}
          invoiceId=${target.invoiceId} />
      </div>
    `,
  };
  const PANE_ORDER = ['balance', 'card', 'paypal', 'paynow', 'crypto'];

  const pick = (id) => {
    setLocalError('');
    chosenRef.current = true;
    // In the list a second press on the open way to pay closes it again.
    if (layout === 'list' && tab === id) {
      setTab('');
      return;
    }
    setTab(id);
    if (methodRef.current) methodRef.current(id);
  };

  if (layout === 'list') {
    const listed = new Set(tabs.map((entry) => entry.id));
    // A pane no row offers still holds its mount, out of sight.
    const unlisted = PANE_ORDER.filter((id) => !listed.has(id)).map((id) => panes[id]);
    return html`
      <div class=${`${embedClass} mcsh-embed--list`}>
        ${expressRow}
        ${orLine && (orAlways || expressShown) && html`<p class="mcsh-bl-or">${orLine}</p>`}

        ${localError && html`<p class="mcsh-invd-error" role="alert">${localError}</p>`}

        <div class="mcsh-bl-methods" role="radiogroup" aria-label=${t('invoiceDetail.ways.label')}>
          ${tabs.map((entry) => html`
            <div key=${entry.id} class=${tab === entry.id ? 'mcsh-bl-method-item is-on' : 'mcsh-bl-method-item'}>
              <button
                type="button"
                role="radio"
                aria-checked=${tab === entry.id ? 'true' : 'false'}
                class="mcsh-bl-method"
                data-tab=${entry.id}
                disabled=${walletHeld}
                onClick=${() => pick(entry.id)}
              >
                <span class="mcsh-bl-radio" aria-hidden="true"></span>
                <span class="mcsh-bl-method-mark"><${MethodMark} id=${entry.id} /></span>
                <span class="mcsh-bl-method-copy">
                  <span class="mcsh-bl-method-title">${entry.title}</span>
                  ${entry.sub && html`<span class="mcsh-bl-method-sub">${entry.sub}</span>`}
                </span>
              </button>
              ${panes[entry.id]}
            </div>
          `)}
        </div>
        <div hidden>${unlisted}</div>
      </div>
    `;
  }

  return html`
    <div class=${embedClass}>
      ${expressRow}

      ${tabs.length > 1
        && html`
          <div class="mcsh-payway mcsh-embed-tabs" role="tablist">
            ${tabs.map((entry) => html`
              <button
                key=${entry.id}
                type="button"
                role="tab"
                aria-selected=${tab === entry.id ? 'true' : 'false'}
                class=${tab === entry.id ? 'mcsh-payway__tile mcsh-embed-tab is-on' : 'mcsh-payway__tile mcsh-embed-tab'}
                data-tab=${entry.id}
                disabled=${walletHeld}
                onClick=${() => pick(entry.id)}
              >
                <${MethodMark} id=${entry.id} />
                <span>${entry.label}</span>
              </button>
            `)}
          </div>
        `}

      ${localError && html`<p class="mcsh-invd-error" role="alert">${localError}</p>`}

      ${PANE_ORDER.map((id) => panes[id])}
    </div>
  `;
}
