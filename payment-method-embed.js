/**
 * Add a saved payment method, in the page.
 *
 * The wallet's Cards tab used to be a button that navigated to
 * `/account/billing`, which re-opened the wallet. So there was no way to add,
 * remove or even see a saved card from this storefront at all, despite the
 * backend having had the endpoints the whole time.
 *
 * The gateway accounts assigned to the pay currency decide which rails
 * appear, not a list here: `portal/payment-config` returns only accounts
 * whose adapter reports `supports_tokenization`. So PayNow and the on-chain
 * rail never show up, which is correct. Neither can vault anything, and a
 * crypto address is not a payment method you charge later.
 *
 * Both flows are the same three steps, which is worth naming because the
 * middle one is easy to skip:
 *
 *   1. `setup` on our side, for a client secret or a vault setup token
 *   2. the gateway's own confirmation, in the browser, where the card number
 *      lives so it never touches us
 *   3. `confirm` on our side, which is what actually stores the method
 *
 * Without step 3 the customer sees a successful card form and ends up with
 * nothing saved.
 *
 * One tab holds both card forms. The first usable card account in the API's
 * routing order draws it: Stripe's Payment Element in setup mode, which lists
 * every method the account can keep (cards, Link, bank debits, Cash App Pay),
 * or Square's card form when its account says it can keep cards
 * (`public_config.can_save_cards`). A Square card has no confirmation in the
 * browser: the form tokenizes, and `confirm` takes the token in
 * `callback_data`.
 *
 * `confirm` answers `status`: `succeeded` (saved), `processing` (the bank has
 * not confirmed yet, so nothing is saved and the webhook saves it later) or
 * `requires_action` (the bank must check the account first, with a link).
 * Both of the last two go to `onPending`, which keeps a notice on the page.
 * A method that sends the customer to their bank returns to the page with
 * `setup_intent` in the address, which the wallet drawer reads.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { currentLanguage, useT } from '../lib/i18n.js';
import { api, formatApiError } from '../api.js';
import { useDisplayCurrency } from '../lib/display-currency.js';
import { loadPayPal } from '../lib/payment-sdks.js';
import { SETUP_MARK, markedReturnUrl, rememberGateway, setupState } from '../lib/payment-return.js';
import { mountStripeSetupElement, stripeLocale } from '../lib/stripe-payment-element.js';
import { buyerContact, createSquareCard } from '../lib/square-payments.js';
import { MethodMark } from './pay-marks.js';
import { Spinner } from './ui.js';

const html = htm.bind(h);
const t = useT('payment');

function returnUrls() {
  const base = `${window.location.origin}${window.location.pathname}`;
  return { return_url: base, cancel_url: base };
}

function qs(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

/**
 * @param {object} props
 * @param {string} [props.currency]  the pay currency; the display currency when left out
 * @param {boolean} [props.setAsDefault]
 * @param {(message?: string) => void} props.onSaved
 * @param {(notice: {message: string, url?: string}) => void} [props.onPending]  the method is not saved yet: the bank has to confirm it, or check the account first
 * @param {(message: string) => void} [props.onError]
 */
export function PaymentMethodEmbed({
  currency,
  setAsDefault = true,
  onSaved,
  onPending,
  onError,
}) {
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [squareReady, setSquareReady] = useState(false);
  const [squareLoadError, setSquareLoadError] = useState('');
  const [squareAttempt, setSquareAttempt] = useState(0);

  const cardMountRef = useRef(null);
  const squareCtlRef = useRef(null);
  const squareSaveRef = useRef(null);
  const savingRef = useRef(false);
  const buyerRef = useRef(buyerContact(null));
  const paypalMountRef = useRef(null);
  const stripeCtlRef = useRef(null);
  const stripeSetupRef = useRef(null);
  const [stripeReady, setStripeReady] = useState(false);
  const setupTokenRef = useRef('');

  const display = useDisplayCurrency();
  const cur = (currency || display.code || 'USD').toUpperCase();

  const fail = useCallback((message) => {
    setError(message);
    if (onError) onError(message);
  }, [onError]);
  const failRef = useRef(fail);
  failRef.current = fail;
  const pendingRef = useRef(onPending);
  pendingRef.current = onPending;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.get('portal/payment-config', { query: { currency: cur, card_adapters: 'stripe,square' } })
      .then((d) => alive && setConfig(d))
      .catch((e) => alive && fail(formatApiError(e)))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [cur, fail]);

  const accounts = useMemo(() => (config && config.accounts) || [], [config]);
  const cardAccount = useMemo(() => accounts.find(
    (a) => (a.adapter === 'stripe' && a.public_config && a.public_config.publishable_key)
      || (a.adapter === 'square' && a.public_config && a.public_config.can_save_cards === true
        && a.public_config.application_id && a.public_config.location_id),
  ), [accounts]);
  const onSquare = !!cardAccount && cardAccount.adapter === 'square';
  const stripeAccount = onSquare ? undefined : cardAccount;
  const paypalAccount = useMemo(() => accounts.find(
    (a) => a.adapter === 'paypal' && a.public_config && a.public_config.client_id,
  ), [accounts]);

  useEffect(() => {
    if (loading || tab) return;
    if (cardAccount) setTab('card');
    else if (paypalAccount) setTab('paypal');
  }, [loading, tab, cardAccount, paypalAccount]);

  // --- Square card ---------------------------------------------------------
  useEffect(() => {
    setSquareReady(false);
    setSquareLoadError('');
    const container = cardMountRef.current;
    if (loading || tab !== 'card' || !onSquare || !container) return undefined;
    let alive = true;
    const pub = cardAccount.public_config;
    createSquareCard({
      applicationId: pub.application_id,
      locationId: pub.location_id,
      container,
      sandbox: !!pub.sandbox,
      onSubmit: () => squareSaveRef.current && squareSaveRef.current(),
    })
      .then((ctl) => {
        if (!alive) {
          ctl.destroy();
          return;
        }
        squareCtlRef.current = ctl;
        setSquareReady(true);
      })
      .catch((e) => { if (alive) setSquareLoadError(e.message || t('methodEmbed.couldNotLoadCardForm')); });
    api.get('auth/me')
      .then((me) => { if (alive && me) buyerRef.current = buyerContact(me); })
      .catch(() => {});
    return () => {
      alive = false;
      if (squareCtlRef.current) {
        squareCtlRef.current.destroy();
        squareCtlRef.current = null;
      }
      container.innerHTML = '';
    };
  }, [loading, tab, onSquare, cardAccount, squareAttempt]);

  // --- Stripe Payment Element, setup mode ---------------------------------
  // The SetupIntent is made when the tab opens, because the element is drawn
  // from its client secret and shows the methods that intent can keep.
  useEffect(() => {
    let cancelled = false;
    let ctl = null;
    setStripeReady(false);
    const mountEl = cardMountRef.current;
    if (loading || tab !== 'card' || !stripeAccount || !mountEl) return undefined;

    (async () => {
      try {
        const setup = await api.post(`portal/payment-methods/setup?${qs({
          ...returnUrls(), gateway_name: stripeAccount.name, currency: cur,
        })}`, {});
        if (cancelled) return;
        if (!setup || !setup.client_secret) throw new Error(t('methodEmbed.couldNotSaveCard'));
        rememberGateway(setup.session_id, stripeAccount.name);
        ctl = await mountStripeSetupElement({
          publishableKey: stripeAccount.public_config.publishable_key,
          clientSecret: setup.client_secret,
          mountEl,
          locale: stripeLocale(currentLanguage()),
        });
        if (cancelled) {
          ctl.unmount();
          return;
        }
        stripeSetupRef.current = setup;
        stripeCtlRef.current = ctl;
        setStripeReady(true);
      } catch (e) {
        if (!cancelled) failRef.current(formatApiError(e) || t('methodEmbed.couldNotLoadCardForm'));
      }
    })();

    return () => {
      cancelled = true;
      if (ctl) ctl.unmount();
      stripeCtlRef.current = null;
      stripeSetupRef.current = null;
      mountEl.innerHTML = '';
    };
  }, [loading, tab, stripeAccount, cur]);

  const saveSquareCard = useCallback(async () => {
    const ctl = squareCtlRef.current;
    if (!ctl || !cardAccount || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const urls = returnUrls();
      const setup = await api.post(`portal/payment-methods/setup?${qs({
        ...urls, gateway_name: cardAccount.name, currency: cur,
      })}`, {});
      if (setup && setup.requires_redirect) throw new Error(t('methodEmbed.couldNotSaveCard'));
      let tokens;
      try {
        tokens = await ctl.tokenize({ intent: 'STORE', billing: buyerRef.current.billing });
      } catch (e) {
        setError(e.message || t('methodEmbed.cardCouldNotBeVerified'));
        return;
      }
      const { contact } = buyerRef.current;
      const name = [contact.given_name, contact.family_name].filter(Boolean).join(' ');
      await api.post(`portal/payment-methods/confirm?${qs({
        gateway_name: cardAccount.name,
        session_id: (setup && setup.session_id) || 'square',
        set_as_default: setAsDefault ? 'true' : 'false',
        currency: cur,
      })}`, {
        source_id: tokens.token,
        verification_token: tokens.verificationToken,
        cardholder_name: name || undefined,
        billing: Object.keys(contact).length ? contact : undefined,
      });
      if (onSaved) onSaved(t('methodEmbed.cardSaved'));
    } catch (e) {
      fail(formatApiError(e) || t('methodEmbed.couldNotSaveCard'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [cardAccount, cur, setAsDefault, onSaved, fail]);
  squareSaveRef.current = saveSquareCard;

  const saveStripe = useCallback(async () => {
    const ctl = stripeCtlRef.current;
    const setup = stripeSetupRef.current;
    if (!ctl || !setup || !stripeAccount || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      try {
        await ctl.confirm({ return_url: markedReturnUrl(SETUP_MARK) });
      } catch (e) {
        // A declined or unverifiable method is the customer's to fix, so it
        // stays in the form rather than becoming a toast that hides the field.
        setError(e.message || t('methodEmbed.cardCouldNotBeVerified'));
        return;
      }
      // The step that actually stores it. Skipping it leaves a verified method
      // at the payment account and nothing on our side.
      const res = await api.post(`portal/payment-methods/confirm?${qs({
        gateway_name: stripeAccount.name,
        session_id: setup.session_id,
        set_as_default: setAsDefault ? 'true' : 'false',
        currency: cur,
      })}`, {});
      const outcome = setupState(res);
      if (outcome.state === 'processing') {
        const note = { message: t('methodEmbed.setupProcessing') };
        if (pendingRef.current) pendingRef.current(note);
        else if (onSaved) onSaved(note.message);
      } else if (outcome.state === 'verify') {
        const note = { message: outcome.message || t('methodEmbed.setupVerify'), url: outcome.url };
        if (pendingRef.current) pendingRef.current(note);
        else if (onSaved) onSaved(note.message);
      } else if (onSaved) {
        onSaved(t('methodEmbed.saved'));
      }
    } catch (e) {
      fail(formatApiError(e) || t('methodEmbed.couldNotSaveCard'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [stripeAccount, cur, setAsDefault, onSaved, fail]);

  // --- PayPal vault -------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    let buttons = null;
    if (loading || tab !== 'paypal' || !paypalAccount) return undefined;

    (async () => {
      try {
        const paypal = await loadPayPal({
          clientId: paypalAccount.public_config.client_id,
          currency: cur,
          intent: 'tokenize',
          vault: true,
          namespace: 'paypalVault',
        });
        if (cancelled || !paypalMountRef.current) return;
        buttons = paypal.Buttons({
          style: { layout: 'vertical', shape: 'rect', label: 'paypal' },
          createVaultSetupToken: async () => {
            const setup = await api.post(`portal/payment-methods/setup?${qs({
              ...returnUrls(), gateway_name: paypalAccount.name, currency: cur,
            })}`, {});
            setupTokenRef.current = setup.session_id;
            return setup.session_id;
          },
          onApprove: async () => {
            try {
              await api.post(`portal/payment-methods/confirm?${qs({
                gateway_name: paypalAccount.name,
                session_id: setupTokenRef.current,
                set_as_default: setAsDefault ? 'true' : 'false',
                currency: cur,
              })}`, {});
              if (onSaved) onSaved(t('methodEmbed.paypalLinked'));
            } catch (e) {
              fail(formatApiError(e) || t('methodEmbed.couldNotLinkPaypal'));
            }
          },
          onError: (e) => fail((e && e.message) || t('methodEmbed.paypalReportedError')),
        });
        if (buttons.isEligible && !buttons.isEligible()) {
          fail(t('methodEmbed.paypalNotAvailable'));
          return;
        }
        buttons.render(paypalMountRef.current);
      } catch (e) {
        if (!cancelled) fail(formatApiError(e) || t('methodEmbed.couldNotLoadPaypal'));
      }
    })();

    return () => {
      cancelled = true;
      if (buttons && buttons.close) {
        try { buttons.close(); } catch { /* already gone */ }
      }
    };
  }, [loading, tab, paypalAccount, cur, setAsDefault, onSaved, fail]);

  if (loading) {
    return html`<div class="mcsh-wallet__loading"><${Spinner} size=${22} /></div>`;
  }

  // Said plainly rather than shown as an empty panel. No gateway assigned to
  // this currency can vault a method. That comes from our configuration and
  // is nothing the customer did.
  if (!cardAccount && !paypalAccount) {
    return html`
      <div class="mcsh-wallet__empty">
        <p>${t('methodEmbed.nothingForCurrency', { currency: cur })}</p>
        <p class="mcsh-quiet mcsh-xs">
          ${t('methodEmbed.payEachInvoice')}
        </p>
      </div>
    `;
  }

  const tabs = [
    cardAccount && { id: 'card', label: t('methodEmbed.tabCard'), mark: 'card' },
    paypalAccount && { id: 'paypal', label: 'PayPal', mark: 'paypal' },
  ].filter(Boolean);

  return html`
    <${Fragment}>
      ${tabs.length > 1 && html`
        <div class="mcsh-wallet__rail" role="tablist">
          ${tabs.map((item) => html`
            <button
              type="button"
              key=${item.id}
              role="tab"
              aria-selected=${tab === item.id ? 'true' : 'false'}
              class=${`mcsh-wallet__rail-btn${tab === item.id ? ' is-active' : ''}`}
              onClick=${() => { setError(''); setTab(item.id); }}
            >
              <${MethodMark} id=${item.mark} />
              ${item.label}
            </button>
          `)}
        </div>
      `}

      ${tab === 'card' && onSquare && html`
        <div class="mcsh-wallet__form">
          <div class="mcsh-wallet__cardfield mcsh-wallet__cardfield--square">
            ${!squareReady && !squareLoadError && html`<div class="mcsh-wallet__cardwait" role="status"><${Spinner} size=${18} /></div>`}
            <div ref=${cardMountRef}></div>
          </div>
          ${squareLoadError && html`
            <p class="mcsh-wallet__error" role="alert">${t('square.couldNotOpen')}. ${squareLoadError}</p>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--block" onClick=${() => setSquareAttempt((n) => n + 1)}>${t('wallet.tryAgain')}</button>
          `}
          <button
            type="button"
            class="mcsh-btn mcsh-btn-accent mcsh-btn--block"
            disabled=${saving || !squareReady}
            onClick=${saveSquareCard}
          >${saving ? 'Saving…' : 'Save card'}</button>
          <p class="mcsh-quiet mcsh-xs">${t('square.saveNote')}</p>
        </div>
      `}

      ${tab === 'card' && stripeAccount && html`
        <div class="mcsh-wallet__form">
          <div class="mcsh-wallet__cardfield mcsh-wallet__cardfield--element">
            ${!stripeReady && !error && html`<div class="mcsh-wallet__cardwait" role="status"><${Spinner} size=${18} /></div>`}
            <div ref=${cardMountRef}></div>
          </div>
          <button
            type="button"
            class="mcsh-btn mcsh-btn-accent mcsh-btn--block"
            disabled=${saving || !stripeReady}
            onClick=${saveStripe}
          >${saving ? t('methodEmbed.saving') : t('methodEmbed.saveButton')}</button>
          <p class="mcsh-quiet mcsh-xs">${t('methodEmbed.saveNote')}</p>
        </div>
      `}

      ${tab === 'paypal' && paypalAccount && html`
        <div class="mcsh-wallet__form">
          <div ref=${paypalMountRef}></div>
          <p class="mcsh-quiet mcsh-xs">
            ${t('methodEmbed.linkingSavesPaypal')}
          </p>
        </div>
      `}

      ${error && html`<p class="mcsh-wallet__error">${error}</p>`}
    <//>
  `;
}

export default PaymentMethodEmbed;
