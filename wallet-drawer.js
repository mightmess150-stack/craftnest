/**
 * The wallet drawer.
 *
 * Coritan's rail is a permanent deposit address per chain family across eleven
 * networks, with every deposit credited to a USD balance rather than held as a
 * crypto balance the customer owns. That is why there is no swap tab: holding a
 * customer's crypto and exchanging it between assets is custody plus an
 * exchange service, which is a regulated business. Crediting USD for crypto
 * received in payment is not.
 *
 * What was here before was mostly navigation. Two of the three tabs were a
 * button that called `navigate('/account/billing')`, and that route re-opens
 * this drawer, so "Top Up" and "Cards" looped back to themselves. The only
 * working deposit path was crypto. Meanwhile the backend had every endpoint
 * needed: hosted and embedded top-up for each gateway, a saved-method charge,
 * and full payment-method CRUD.
 *
 * Now:
 *
 *   Deposit  an amount, then every rail the org has assigned to the currency
 *            (Stripe, PayPal, PayNow, a saved card, and crypto) through
 *            EmbeddedCheckout, the same component invoice pay uses.
 *   Cards    the saved methods, with default and remove, and an add form for
 *            each gateway that can vault.
 *   History  the real ledger, paged, with crypto deposits still confirming
 *            shown alongside since those are the ones a customer is waiting on.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { useDepositWatch } from '../lib/deposit-watch.js';
import { DepositStatus } from './deposit-status.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { useTranslationsReady } from '../lib/i18n-ready.js';
import { currencyPlaces, currencySymbol, gatewayLabel, money, relative } from '../lib/format.js';
import { displayToUsd, getCode, getRate, useDisplayCurrency, usdToDisplay } from '../lib/display-currency.js';
import { TOPUP_MAX_USD, TOPUP_MIN_USD, topupProblem } from '../lib/wallet.js';
import { CurrencyField } from './currency-field.js';
import { EmbeddedCheckout, quotedMoney, topupTarget } from './embedded-checkout.js';
import { PaymentMethodEmbed } from './payment-method-embed.js';
import { SavedMethodMark, savedMethodLabel } from './pay-marks.js';
import {
  TOPUP_MARK, confirmedState, gatewayFor, markedReturnUrl, pollUntil, readRedirectReturn, setupState,
  stripReturnParams,
} from '../lib/payment-return.js';
import { Portal } from './portal.js';
import { useScrollLock } from './scroll-lock.js';
import { Spinner, useConfirm } from './ui.js';
import { showToast } from './toast.js';

const html = htm.bind(h);
const t = useT('payment');
const tc = useT('common');

let _open = false;
const listeners = new Set();
// A tab asked for before the drawer has mounted.
let _tab = null;
const tabListeners = new Set();

/** Opens the drawer, on `tab` when it names one of its tabs. */
export function openWallet(tab) {
  if (TABS.some((item) => item.id === tab)) {
    _tab = tabListeners.size ? null : tab;
    for (const fn of tabListeners) fn(tab);
  }
  _open = true;
  for (const fn of listeners) fn(true);
}

function takeRequestedTab() {
  const tab = _tab || 'deposit';
  _tab = null;
  return tab;
}

export function closeWallet() {
  _open = false;
  for (const fn of listeners) fn(false);
}

function useWalletOpen() {
  const [open, setOpen] = useState(_open);
  useEffect(() => {
    listeners.add(setOpen);
    // An openWallet() between the first render and this effect only set _open.
    setOpen(_open);
    return () => listeners.delete(setOpen);
  }, []);
  return open;
}

const TABS = [
  { id: 'deposit', key: 'wallet.deposit', fallback: 'Deposit', icon: 'download' },
  { id: 'methods', key: 'wallet.methods', fallback: 'Methods', icon: 'credit-card' },
  { id: 'history', key: 'wallet.history', fallback: 'History', icon: 'clock' },
];

/** Amounts most people pick, in dollars, so the common case is one tap. */
const PRESETS = [10, 25, 50, 100];

/** The amount a top-up starts at, in dollars. */
const DEFAULT_TOPUP_USD = 25;

/**
 * A converted amount rounded to a figure someone would type: straight from the
 * rate a ladder reads 23.00 euros or 3,874 yen, which look like mistakes.
 */
export function niceAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  let step = 100;
  if (n < 100) step = 5;
  else if (n < 1000) step = 10;
  else if (n < 10000) step = 50;
  return Math.max(step, Math.round(n / step) * step);
}

/** The preset amounts in `code`: the dollar ladder converted and rounded, each shown once. */
export function topupPresets(code) {
  const seen = new Set();
  const out = [];
  for (const usd of PRESETS) {
    const amount = code === 'USD' ? usd : niceAmount(usdToDisplay(usd, code));
    if (amount > 0 && !seen.has(amount)) {
      seen.add(amount);
      out.push(amount);
    }
  }
  return out;
}

/**
 * The smallest and largest top-up in `code`, rounded inward so that each of
 * them is itself above or below the limit in dollars.
 */
export function topupBounds(code) {
  const rate = getRate(code) || 1;
  const factor = 10 ** (code === 'USD' ? 2 : currencyPlaces(code));
  return {
    min: Math.ceil(TOPUP_MIN_USD * rate * factor - 1e-9) / factor,
    max: Math.floor(TOPUP_MAX_USD * rate * factor + 1e-9) / factor,
  };
}

/** Why `raw`, typed in `code`, cannot be topped up (a key under `wallet.`), or null. */
function amountProblemOf(raw, code) {
  const text = String(raw ?? '').trim();
  if (!text) return 'amountMissing';
  if (!Number.isFinite(Number(text))) return 'amountInvalid';
  return topupProblem(String(displayToUsd(text, code)));
}

const PAGE_SIZE = 25;

/** Whether the card or PayPal took this payment in a currency other than the dollars it booked. */
function chargedElsewhere(tx) {
  return tx.charge_amount != null && !!tx.charge_currency
    && String(tx.charge_currency).toUpperCase() !== String(tx.currency || 'USD').toUpperCase();
}

function txLabel(tx) {
  // The API field is `transaction_type`. This read `tx.type` before, which is
  // never set, so every row's label rendered as an empty string.
  const kind = String(tx.transaction_type || tx.type || '').replace(/_/g, ' ');
  return tx.description || kind || 'Transaction';
}

/**
 * Whether this row put money into the balance or took it out.
 *
 * Decided by type, not by the sign of `amount`. Every one of these is stored
 * as a positive number, even a `payment` of 12.99, which is money leaving. So
 * reading the sign shows an invoice payment as a credit, in green, with a plus
 * in front of it.
 */
function isCredit(tx) {
  const kind = String(tx.transaction_type || tx.type || '');
  if (kind === 'credit_add') return true;
  if (kind === 'refund' || tx.is_refund) return true;
  if (kind === 'payment' || kind === 'credit_deduct') return false;
  // An unrecognised type falls back to the sign, which is the best guess
  // available and at least right for anything stored signed.
  return Number(tx.amount) >= 0;
}

export function WalletDrawer() {
  const t = useT('payment');
  const ta = useT('account');
  const { confirm, modal: confirmModal } = useConfirm();
  // What a top-up is typed and paid in follows the display currency; the
  // balance and every credit amount stay in dollars.
  const { code: payCode } = useDisplayCurrency();
  const ready = useTranslationsReady();
  const open = useWalletOpen();
  useScrollLock(open);
  const [tab, setTab] = useState(takeRequestedTab);
  useEffect(() => {
    tabListeners.add(setTab);
    if (_tab) setTab(takeRequestedTab());
    return () => tabListeners.delete(setTab);
  }, []);

  const [credit, setCredit] = useState(null);
  const [transactions, setTransactions] = useState(null);
  const [txPage, setTxPage] = useState(0);
  const [txMore, setTxMore] = useState(false);
  const [txBusy, setTxBusy] = useState(false);

  const [methods, setMethods] = useState(null);
  const [methodBusy, setMethodBusy] = useState(0);
  const [addingMethod, setAddingMethod] = useState(false);

  const [amount, setAmount] = useState(() => {
    const code = getCode();
    return String(code === 'USD' ? DEFAULT_TOPUP_USD : niceAmount(usdToDisplay(DEFAULT_TOPUP_USD, code)));
  });
  const [checkoutFor, setCheckoutFor] = useState(null);
  const [paymentHeld, setPaymentHeld] = useState(false);
  const [charge, setCharge] = useState(null);
  // A calm word about a payment or a saved method that is not finished: `{ tone: 'wait' | 'ok' | 'bad', text, url? }`.
  const [notice, setNotice] = useState(null);
  const sheetOpenRef = useRef(false);
  const onPaymentState = useCallback(({ sheet, held }) => {
    sheetOpenRef.current = sheet;
    setPaymentHeld(held);
  }, []);

  // The wallet is in dollars: `credit_currency` says so, and `currency` is the
  // customer's pay currency, which labels no balance.
  const currency = String(credit?.credit_currency || 'USD').toUpperCase();
  const creditNumber = Number(credit?.balance ?? credit?.credit_balance ?? 0);
  const creditUsd = Number.isFinite(creditNumber) ? creditNumber : 0;

  // A new currency carries the amount over by value, so 25 dollars becomes
  // about 25 euros' worth rather than 25 yen.
  const shownCode = useRef(payCode);
  useEffect(() => {
    const previous = shownCode.current;
    if (previous === payCode) return;
    shownCode.current = payCode;
    const carried = usdToDisplay(displayToUsd(amount, previous), payCode);
    setAmount(String(carried > 0 ? niceAmount(carried) : topupPresets(payCode)[0] || DEFAULT_TOPUP_USD));
    setCheckoutFor(null);
  }, [payCode]);

  const loadCredit = useCallback(() => api
    .get('portal/credit')
    .then(setCredit)
    .catch(() => setCredit({})), []);

  const loadMethods = useCallback(() => api
    .get('portal/payment-methods')
    .then((d) => setMethods(Array.isArray(d) ? d : d?.items || []))
    .catch(() => setMethods([])), []);

  const loadTransactions = useCallback((page) => {
    setTxBusy(true);
    return api
      .get('portal/transactions', {
        query: { limit: PAGE_SIZE, offset: page * PAGE_SIZE },
      })
      .then((d) => {
        const rows = Array.isArray(d) ? d : d?.items || [];
        setTransactions((current) => (
          page === 0 ? rows : [...(current || []), ...rows]
        ));
        // The endpoint returns a bare list with no total, so a full page is
        // the only signal that there may be more.
        setTxMore(rows.length === PAGE_SIZE);
        setTxPage(page);
      })
      .catch(() => page === 0 && setTransactions([]))
      .finally(() => setTxBusy(false));
  }, []);

  // Crypto deposits, watched rather than merely displayed.
  //
  // This polled `portal/crypto/deposits` only once something was *already*
  // confirming, which is the wrong half of the wait. The anxious part is before
  // the first sighting: sent, waiting, nothing on screen. The shared watcher
  // asks the platform to check the chain while the drawer is open, and the same
  // hook runs on the invoice page so both behave identically.
  const watch = useDepositWatch({
    active: open,
    onCredited: () => { loadCredit(); loadTransactions(0); },
  });
  const confirming = watch.confirming;

  useEffect(() => {
    if (!open) return undefined;
    loadCredit();
    loadMethods();
    loadTransactions(0);
    return undefined;
  }, [open, loadCredit, loadMethods, loadTransactions]);


  useEffect(() => {
    const onKey = (e) => {
      // Escape closes an open currency list first, and the drawer on the next press.
      if (e.key === 'Escape' && !document.querySelector('.mcsh-dd--cur')) closeWallet();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The amount is typed in the pay currency. The credit it buys, and the
  // amount every pay call carries, is in dollars.
  const amountUsd = displayToUsd(amount, payCode);
  const amountProblem = amountProblemOf(amount, payCode);
  const amountValid = amountProblem == null;
  const converted = payCode !== 'USD';
  const bounds = topupBounds(payCode);
  const presets = topupPresets(payCode);
  const checkoutTarget = useMemo(() => topupTarget(amountUsd), [amountUsd]);
  // The server's quote of the charge, once the payment form is open.
  const quoted = checkoutFor === amountUsd && charge && charge.quote ? charge.quote : null;

  // An open wallet sheet keeps its row, so the row can refuse the amount the
  // sheet shows and say why.
  const changeAmount = (value) => {
    setAmount(value);
    setCheckoutFor((shown) => (shown != null && sheetOpenRef.current ? displayToUsd(value, payCode) : null));
  };

  const defaultMethod = useMemo(
    () => (methods || []).find((m) => m.is_default),
    [methods],
  );

  const settle = useCallback(async (message, outcome) => {
    setCheckoutFor(null);
    await loadCredit();
    await loadTransactions(0);
    if (outcome && outcome.pending) {
      setNotice({ tone: 'wait', text: message || t('status.onItsWayTopup') });
      return;
    }
    showToast(message || t('wallet.topUpDone', { defaultValue: 'Balance updated' }), 'success');
  }, [loadCredit, loadTransactions, t]);

  // The way back from a bank, a wallet app or 3-D Secure: a top-up arrives with
  // `payment_intent` and our own mark, a saved method with `setup_intent`. An
  // invoice's return belongs to the invoice page, which reads its own.
  useEffect(() => {
    const back = readRedirectReturn();
    if (!back || (back.kind === 'payment' && !back.topup)) return undefined;
    let alive = true;
    stripReturnParams();
    openWallet(back.kind === 'setup' ? 'methods' : 'deposit');
    const say = (tone, text, url) => { if (alive) setNotice({ tone, text, url }); };
    const stripeAccountName = async () => {
      const known = gatewayFor(back.id);
      if (known) return known;
      try {
        const config = await api.get('portal/payment-config', { query: { currency: getCode(), card_adapters: 'stripe,square' } });
        const account = ((config && config.accounts) || []).find((a) => a.adapter === 'stripe' || String(a.name || '').startsWith('stripe'));
        return account ? account.name : '';
      } catch {
        return '';
      }
    };
    const balance = async () => {
      const now = await api.get('portal/credit');
      if (alive) setCredit(now);
      return Number(now?.balance ?? now?.credit_balance ?? 0);
    };
    (async () => {
      if (back.outcome === 'failed') {
        say('bad', back.kind === 'setup' ? t('methodEmbed.couldNotSaveCard') : t('status.failed'));
        return;
      }
      say('wait', t('status.checking'));
      const gateway = await stripeAccountName();
      if (back.kind === 'setup') {
        try {
          const existing = await api.get('portal/payment-methods');
          const none = (Array.isArray(existing) ? existing : existing?.items || []).length === 0;
          const res = await api.post(
            `portal/payment-methods/confirm?gateway_name=${encodeURIComponent(gateway)}`
            + `&session_id=${encodeURIComponent(back.id)}&set_as_default=${none ? 'true' : 'false'}&currency=${encodeURIComponent(getCode())}`,
            {},
          );
          const outcome = setupState(res);
          if (outcome.state === 'processing') say('wait', t('methodEmbed.setupProcessing'));
          else if (outcome.state === 'verify') say('wait', outcome.message || t('methodEmbed.setupVerify'), outcome.url);
          else say('ok', t('methodEmbed.saved'));
          loadMethods();
        } catch (e) {
          say('bad', formatApiError(e) || t('methodEmbed.couldNotSaveCard'));
        }
        return;
      }
      let before = 0;
      try { before = await balance(); } catch { /* the balance is read again below */ }
      const outcome = gateway
        ? await confirmedState(
          () => api.post('portal/credit/topup/confirm-payment', null, {
            query: { gateway_name: gateway, payment_intent_id: back.id },
          }),
          formatApiError,
        )
        : { state: 'processing', message: '' };
      if (outcome.state === 'failed') {
        say('bad', outcome.actionNeeded ? t('status.actionNeeded') : (outcome.message || t('status.failed')));
        return;
      }
      const grew = async () => {
        const now = await balance();
        return now > before;
      };
      let credited = false;
      try { credited = await grew(); } catch { /* looked at again below */ }
      loadTransactions(0);
      if (credited || outcome.state === 'paid') {
        say('ok', t('status.paidTopup'));
        return;
      }
      say('wait', outcome.message || t('status.onItsWayTopup'));
      if (await pollUntil(grew, { tries: 10, wait: 3000, alive: () => alive })) {
        loadTransactions(0);
        say('ok', t('status.paidTopup'));
      }
    })();
    return () => { alive = false; };
  }, []);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) setNotice(null);
    wasOpen.current = open;
  }, [open]);

  // A saved method is charged only after the customer agrees to the amount and the card. One click
  // used to charge it at once, with $25 filled in and, for a dollar customer, no amount on the
  // button, and "I pressed it by mistake" tickets followed (MCServerHost 1899, 2147, 2156, 2175).
  const askToCharge = async (method) => {
    if (!amountValid) return;
    const amountText = money(Number(amount), payCode);
    const ok = await confirm({
      title: t('wallet.confirmChargeTitle', { amount: amountText }),
      body: t('wallet.confirmChargeBody', {
        amount: amountText,
        method: savedMethodLabel(method, t('wallet.savedMethod')),
      }),
      confirmLabel: t('wallet.confirmChargeYes', { amount: amountText }),
    });
    if (ok) await chargeSaved(method);
  };

  const chargeSaved = useCallback(async (method) => {
    if (!amountValid) return;
    setMethodBusy(method.id);
    setNotice(null);
    try {
      const res = await api.post('portal/credit/topup/charge', null, {
        query: {
          amount: amountUsd,
          payment_method_id: method.id,
          currency: payCode,
        },
      });
      if (res && res.status === 'pending') {
        // A bank debit takes days, and the credit arrives by itself when it clears.
        await loadCredit();
        await loadTransactions(0);
        setNotice({ tone: 'wait', text: res.message || t('status.onItsWayTopup') });
        return;
      }
      if (res && res.status === 'requires_action') {
        setNotice({ tone: 'wait', text: res.message || t('status.actionNeeded') });
        return;
      }
      // The server prices the charge in the pay currency, so the typed amount
      // is what it takes, give or take a rounding.
      await settle(converted
        ? ta('payCurrency.savedDone', { charged: money(Number(amount), payCode), credit: money(amountUsd, currency) })
        : t('wallet.amountAdded', { amount: money(amountUsd, currency) }));
    } catch (e) {
      const words = formatApiError(e) || t('wallet.chargeDidNotGoThrough');
      // A refusal before any charge (another currency, an earlier top-up still on its way) is for the customer to read, not an error.
      if (e && (e.status === 400 || e.status === 409)) setNotice({ tone: 'wait', text: words });
      else showToast(words, 'error');
    } finally {
      setMethodBusy(0);
    }
  }, [amountValid, amountUsd, amount, payCode, converted, currency, settle, loadCredit, loadTransactions]);

  const removeMethod = useCallback(async (method) => {
    setMethodBusy(method.id);
    try {
      await api.delete(`portal/payment-methods/${method.id}`);
      await loadMethods();
      showToast(t('wallet.paymentMethodRemoved'), 'success');
    } catch (e) {
      showToast(formatApiError(e) || t('wallet.couldNotRemoveMethod'), 'error');
    } finally {
      setMethodBusy(0);
    }
  }, [loadMethods]);

  const makeDefault = useCallback(async (method) => {
    setMethodBusy(method.id);
    try {
      await api.put(`portal/payment-methods/${method.id}/default`, {});
      await loadMethods();
    } catch (e) {
      showToast(formatApiError(e) || t('wallet.couldNotSetDefault'), 'error');
    } finally {
      setMethodBusy(0);
    }
  }, [loadMethods]);

  const depositForm = html`
    <${Fragment}>
      <div class="mcsh-wallet__amount">
        <span class="mcsh-wallet__label">${t('wallet.amount')}</span>
        <div class="mcsh-wallet__presets">
          ${presets.map((value) => html`
            <button
              type="button"
              key=${value}
              class=${`mcsh-wallet__preset${
                Number(amount) === value ? ' is-active' : ''}`}
              disabled=${paymentHeld}
              onClick=${() => changeAmount(String(value))}
            >${money(value, payCode)}</button>
          `)}
        </div>
        <div class="mcsh-wallet__amountrow" style="display:flex;align-items:stretch;gap:0.5rem">
          <div class="mcsh-wallet__amountbox" style="flex:1;min-width:0">
            <span aria-hidden="true">${currencySymbol(payCode) || payCode}</span>
            <input
              type="number"
              min=${bounds.min}
              max=${bounds.max}
              step=${currencyPlaces(payCode) === 0 ? '1' : '0.01'}
              inputmode=${currencyPlaces(payCode) === 0 ? 'numeric' : 'decimal'}
              value=${amount}
              aria-label=${t('wallet.amount')}
              disabled=${paymentHeld}
              onInput=${(e) => changeAmount(e.target.value)}
            />
          </div>
          <${CurrencyField} id="wallet-pay-currency" disabled=${paymentHeld} />
        </div>
      </div>

      ${defaultMethod && html`
        <button
          type="button"
          class="mcsh-wallet__saved"
          disabled=${!amountValid || methodBusy === defaultMethod.id || paymentHeld}
          onClick=${() => askToCharge(defaultMethod)}
        >
          <${Icon} name="zap" size=${14} />
          <span>
            ${methodBusy === defaultMethod.id
              ? 'Charging…'
              : converted && amountValid
                ? ta('payCurrency.chargeSaved', {
                  method: savedMethodLabel(defaultMethod, t('wallet.savedMethod')),
                  amount: money(Number(amount), payCode),
                })
                : t('wallet.chargeMethod', { method: savedMethodLabel(defaultMethod, t('wallet.savedMethod')) })}
          </span>
        </button>
      `}

      ${converted && amountValid && html`
        <p class="mcsh-quiet mcsh-xs" role="status">
          ${ta(quoted ? 'payCurrency.topupLine' : 'payCurrency.topupLineAbout', {
            credit: money(quoted ? Number(quoted.base_amount) : amountUsd, currency),
            charged: quoted ? quotedMoney(quoted) : money(Number(amount), payCode),
          })}
        </p>
      `}

      ${!amountValid
        ? html`
            <p class="mcsh-quiet mcsh-sm">
              ${t(`wallet.${amountProblem}`, { min: money(bounds.min, payCode), max: money(bounds.max, payCode) })}
            </p>
          `
        : checkoutFor === amountUsd
          ? html`
              <${EmbeddedCheckout}
                target=${checkoutTarget}
                currency=${payCode}
                onCharge=${setCharge}
                amountUsd=${amountUsd}
                returnUrl=${markedReturnUrl(TOPUP_MARK)}
                onSettled=${settle}
                onEscape=${closeWallet}
                waitForInteraction=${false}
                active=${open}
                otherPaying=${methodBusy !== 0}
                onPaymentState=${onPaymentState}
              />
            `
          : html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--block"
                onClick=${() => setCheckoutFor(amountUsd)}
              >
                ${t('wallet.topUp')} ${money(Number(amount), payCode)}
              </button>
              <p class="mcsh-quiet mcsh-xs">
                ${t('wallet.topUpRails', {
                  defaultValue: 'Pay by card, bank payment, Apple Pay, Google Pay, PayPal, PayNow or crypto. You see the ways that fit your currency and country.',
                })}
              </p>
            `}
    <//>
  `;

  // The saved card's button stands above the top-up button, so the form waits
  // for the cards: one that arrived afterwards would push the rest down.
  const depositTab = open && methods === null
    ? html`<div class="mcsh-wallet__loading"><${Spinner} size=${22} /></div>`
    : depositForm;

  const methodsTab = html`
    <${Fragment}>
      ${methods === null
        ? html`<div class="mcsh-wallet__loading"><${Spinner} size=${22} /></div>`
        : methods.length === 0
          ? html`
              <div class="mcsh-wallet__empty">
                <${Icon} name="credit-card" size=${26} />
                <p>${t('wallet.noMethods', { defaultValue: 'No saved payment methods' })}</p>
                <p class="mcsh-quiet mcsh-xs">
                  ${t('wallet.saveOneHint')}
                </p>
              </div>
            `
          : html`
              <div class="mcsh-wallet__list">
                ${methods.map((method) => html`
                  <div class="mcsh-wallet__method" key=${method.id}>
                    <${SavedMethodMark} method=${method} />
                    <div class="mcsh-wallet__method-main">
                      <strong>${savedMethodLabel(method, gatewayLabel(method.gateway_name))}</strong>
                      ${(method.expires_month && method.expires_year) || method.is_default ? html`
                        <span class="mcsh-quiet mcsh-xs">
                          ${[
                            method.expires_month && method.expires_year
                              ? t('savedMethods.expires', { month: method.expires_month, year: method.expires_year })
                              : '',
                            method.is_default ? t('savedMethods.default') : '',
                          ].filter(Boolean).join(' · ')}
                        </span>
                      ` : null}
                    </div>
                    <div class="mcsh-wallet__method-acts">
                      ${!method.is_default && html`
                        <button
                          type="button"
                          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                          disabled=${methodBusy === method.id}
                          onClick=${() => makeDefault(method)}
                        >${t('savedMethods.default')}</button>
                      `}
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-wallet__method-remove"
                        disabled=${methodBusy === method.id}
                        onClick=${() => removeMethod(method)}
                        aria-label=${t('wallet.removeMethod', { method: savedMethodLabel(method, t('wallet.paymentMethod')) })}
                      ><${Icon} name="trash" size=${14} /></button>
                    </div>
                  </div>
                `)}
              </div>
            `}

      ${addingMethod
        ? html`
            <${PaymentMethodEmbed}
              currency=${payCode}
              setAsDefault=${(methods || []).length === 0}
              onSaved=${async (message) => {
                setAddingMethod(false);
                await loadMethods();
                showToast(message || t('methodEmbed.saved'), 'success');
              }}
              onPending=${(note) => {
                setAddingMethod(false);
                setNotice({ tone: 'wait', text: note.message, url: note.url });
                setTimeout(loadMethods, 15000);
              }}
            />
          `
        : html`
            <button
              type="button"
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--block"
              onClick=${() => setAddingMethod(true)}
            >
              <${Icon} name="plus" size=${14} />
              ${t('wallet.addMethod', { defaultValue: 'Add a payment method' })}
            </button>
          `}
    <//>
  `;

  const historyTab = html`
    <${Fragment}>
      ${/* Always present, so an empty history reads as "we are looking" rather
            than as "your payment is not here". */ ''}
      <${DepositStatus} watch=${watch} compact=${true} />

      ${/* One card for both, so a confirming deposit reads as the top of the
            same list rather than a stray row above it. */ ''}
      ${(confirming.length > 0 || (transactions || []).length > 0) && html`
        <div class="mcsh-wallet__list">
          ${confirming.map((d) => html`
            <div class="mcsh-wallet__tx is-pending" key=${`pending-${d.id}`}>
              <span style="flex:1;min-width:0">
                <span style="display:block">
                  ${d.amount} ${d.asset} · ${d.network_name}
                </span>
                <span class="mcsh-quiet mcsh-xs">
                  ${d.status === 'held' && d.hold_reason
                    ? d.hold_reason
                    : `Confirming ${d.confirmations}/${d.required_confirmations}`}
                </span>
              </span>
              <${Icon} name="clock" size=${14} />
            </div>
          `)}
          ${(transactions || []).map((tx) => html`
            <div class="mcsh-wallet__tx" key=${tx.id}>
              <span style="flex:1;min-width:0">
                <span style="display:block">${txLabel(tx)}</span>
                <span class="mcsh-quiet mcsh-xs">
                  ${relative(tx.created_at)}
                  ${tx.gateway ? ` · ${gatewayLabel(tx.gateway)}` : ''}
                  ${chargedElsewhere(tx) ? ` · ${ta('payCurrency.charged', { amount: money(tx.charge_amount, tx.charge_currency) })}` : ''}
                </span>
              </span>
              <strong class=${isCredit(tx) ? 'is-credit' : ''}>
                ${isCredit(tx) ? '+' : '−'}${money(
                  Math.abs(Number(tx.amount) || 0),
                  tx.currency || currency,
                )}
              </strong>
            </div>
          `)}
        </div>
      `}

      ${transactions === null
        && html`<div class="mcsh-wallet__loading"><${Spinner} size=${22} /></div>`}

      ${transactions !== null && transactions.length === 0 && confirming.length === 0
        && html`
          <div class="mcsh-wallet__empty">
            <${Icon} name="clock" size=${26} />
            <p>${t('wallet.noTransactions')}</p>
            <p class="mcsh-quiet mcsh-xs">${t('wallet.activityHere')}</p>
          </div>
        `}

      ${txMore && html`
        <button
          type="button"
          class="mcsh-btn mcsh-btn-ghost mcsh-btn--block"
          disabled=${txBusy}
          onClick=${() => loadTransactions(txPage + 1)}
        >${txBusy ? 'Loading…' : 'Show more'}</button>
      `}
    <//>
  `;

  // Closed until asked for, so nothing is lost by waiting for `payment`.
  if (!ready) return null;

  return html`
    <${Portal}>
    <${Fragment}>
      ${confirmModal}
      <div
        class=${`mcsh-wallet-scrim${open ? ' is-open' : ''}`}
        onClick=${closeWallet}
        aria-hidden=${open ? 'false' : 'true'}
      ></div>
      <aside
        class=${`mcsh-wallet${open ? ' is-open' : ''}`}
        aria-hidden=${open ? 'false' : 'true'}
        inert=${!open}
        aria-label=${t('wallet.title')}
      >
        <header class="mcsh-wallet__head">
          <span class="mcsh-wallet__mark"><${Icon} name="wallet" size=${16} /></span>
          <div class="mcsh-wallet__titles">
            <h2>${t('wallet.title')}</h2>
            <p>${t('wallet.subtitle')}</p>
          </div>
          <button type="button" aria-label=${tc('actions.close')} onClick=${closeWallet}>
            <${Icon} name="x" size=${18} />
          </button>
        </header>

        <div class="mcsh-wallet__balance">
          <p class="mcsh-wallet__label">${t('wallet.totalBalance')}</p>
          <p class="mcsh-wallet__total">
            ${credit === null ? '—' : money(creditUsd, currency)}
          </p>
          ${/* Always drawn, unseen when nothing is confirming: a payment found after the drawer opened would push the tabs down. */ ''}
          <p class=${`mcsh-wallet__incoming${confirming.length > 0 ? '' : ' is-idle'}`} aria-hidden=${confirming.length > 0 ? undefined : 'true'}>
            <${Icon} name="clock" size=${12} />
            ${confirming.length === 1
              ? '1 payment confirming'
              : `${confirming.length || 2} payments confirming`}
          </p>
        </div>

        <nav class="mcsh-wallet__tabs">
          ${TABS.map((item) => html`
            <button
              type="button"
              key=${item.id}
              class=${tab === item.id ? 'is-active' : ''}
              onClick=${() => setTab(item.id)}
            >
              <${Icon} name=${item.icon} size=${14} />
              ${t(item.key, { defaultValue: item.fallback })}
            </button>
          `)}
        </nav>

        <div class="mcsh-wallet__body">
          ${notice && html`
            <div class=${`mcsh-pay-return mcsh-pay-return--${notice.tone}`} role=${notice.tone === 'bad' ? 'alert' : 'status'}>
              <p>${notice.text}</p>
              ${!!notice.url && html`<a href=${notice.url} target="_blank" rel="noopener noreferrer">${t('methodEmbed.setupVerifyLink')}</a>`}
            </div>
          `}
          ${tab === 'deposit' && depositTab}
          ${tab === 'methods' && methodsTab}
          ${tab === 'history' && historyTab}
        </div>
      </aside>
    <//>
    <//>
  `;
}
