/**
 * The "Pay with" row for a Square quote: Google Pay, Apple Pay, Cash App Pay,
 * Afterpay and a bank account (ACH), built by `lib/square-methods.js`.
 *
 * One hook serves every place the card form is drawn. It reads the quote's
 * `public` flags and amount, builds the methods in a row above the card form,
 * and hands every token to the page, which posts it to `square-pay` with the
 * kind. The page draws two vnodes:
 *
 *   `top`     the wallet buttons and the "or pay by card" divider, above the form
 *   `bottom`  the bank option, under the card's Pay button
 *
 * Both are `null` when no flag is on or nothing could be built, so a quote
 * whose flags are all false draws the card form exactly as before and the
 * SDK is not asked for anything beyond the card form. The methods are built
 * when `active` turns true, destroyed when it turns false or the page unmounts,
 * and built again (the old ones destroyed first) when the amount or a flag
 * changes. A method the buyer's browser or the seller cannot take is not drawn
 * and says nothing.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { createSquareMethods } from '../lib/square-methods.js';

const html = htm.bind(h);

const FLAG_KEYS = ['google_pay', 'apple_pay', 'ach', 'cash_app_pay', 'afterpay'];

/** The slots the SDK draws its own buttons into, in the order they sit in the row. */
const SLOTS = [
  { kind: 'google_pay', slot: 'google_pay', name: 'google-pay' },
  { kind: 'cash_app', slot: 'cash_app', name: 'cash-app' },
  { kind: 'afterpay', slot: 'afterpay', name: 'afterpay' },
];

const APPLE_MARK = 'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701';

function attemptId() {
  const random = Math.random().toString(36).slice(2, 10);
  return `sq-${Date.now().toString(36)}-${random}`;
}

/** Whether a quote's flags ask for any method, and the signature that tells a rebuild is needed. */
function flagsOf(quote) {
  const pub = (quote && quote.public) || {};
  const on = FLAG_KEYS.filter((key) => pub[key] === true);
  return { on, flags: pub, key: on.join(',') };
}

/**
 * @param {object} props
 * @param {object|null} props.quote       the Square quote (`public`, `charge_amount`, `currency`)
 * @param {boolean} props.active          the card form is open and wanted
 * @param {boolean} props.disabled        the page holds a payment: the row ignores clicks
 * @param {(sandbox: boolean) => Promise<object>} props.loadSquare  the surface's SDK loader
 * @param {(payload: {kind: string, token: string}) => void} props.onToken  once per tokenization
 * @param {() => void} [props.onStart]    a sheet opened: the page clears its old sentences
 * @returns {{ top: object|null, bottom: object|null, locked: boolean, report: (kind: string, sentence: string) => void, clear: () => void }}
 */
export function useSquareMethods({ quote, active, disabled, loadSquare, onToken, onStart }) {
  const t = useT('payment');
  const { on, flags, key: flagKey } = flagsOf(quote);
  const amountMinor = quote ? Number(quote.charge_amount) : 0;
  const sandbox = !!(flags && flags.sandbox);
  const applicationId = flags && flags.application_id;
  const locationId = flags && flags.location_id;
  const usd = !!quote && String(quote.currency || '').toUpperCase() === 'USD';
  const wanted = active && usd && on.length > 0 && amountMinor > 0 && !!applicationId && !!locationId;

  const [built, setBuilt] = useState(null);
  const [busyCount, setBusyCount] = useState(0);
  const [problem, setProblem] = useState({ kind: '', text: '' });
  const [holder, setHolder] = useState('');
  const hostRef = useRef(null);
  const ctlRef = useRef(null);
  const busyKinds = useRef(new Set());
  const tokenRef = useRef(onToken);
  tokenRef.current = onToken;
  const startRef = useRef(onStart);
  startRef.current = onStart;
  const loadRef = useRef(loadSquare);
  loadRef.current = loadSquare;
  const holderRef = useRef(null);

  useEffect(() => {
    setBuilt(null);
    setProblem({ kind: '', text: '' });
    busyKinds.current = new Set();
    setBusyCount(0);
    const host = hostRef.current;
    if (!wanted || !host) return undefined;
    let cancelled = false;
    let ctl = null;
    // Each build draws into slots of its own, so a build that finishes after
    // the next one started can only empty what it drew.
    const slots = {};
    for (const entry of SLOTS) {
      const el = document.createElement('div');
      el.className = `mcsh-sqm__slot mcsh-sqm__slot--${entry.name}`;
      el.dataset.slot = entry.kind;
      host.appendChild(el);
      slots[entry.slot] = el;
    }
    createSquareMethods({
      loadSquare: () => loadRef.current(sandbox),
      applicationId,
      locationId,
      flags,
      amountMinor,
      containers: slots,
      redirectUrl: window.location.href,
      referenceId: attemptId(),
      onToken: (payload) => { if (!cancelled && tokenRef.current) tokenRef.current(payload); },
      onError: (kind, sentence) => { if (!cancelled) setProblem({ kind, text: sentence }); },
      onBusy: (kind, busy) => {
        if (cancelled) return;
        if (busy) {
          busyKinds.current.add(kind);
          setProblem({ kind: '', text: '' });
          if (startRef.current) startRef.current();
        } else {
          busyKinds.current.delete(kind);
        }
        setBusyCount(busyKinds.current.size);
      },
    }).then((methods) => {
      if (cancelled) {
        methods.destroy();
        return;
      }
      ctl = methods;
      ctlRef.current = methods;
      for (const entry of SLOTS) {
        if (!methods.kinds.has(entry.kind)) slots[entry.slot].remove();
      }
      const buttons = host.children.length + (methods.kinds.has('apple_pay') ? 1 : 0);
      if (buttons % 2 === 1 && host.lastElementChild) host.lastElementChild.classList.add('mcsh-sqm__slot--wide');
      setBuilt([...methods.kinds]);
    });
    return () => {
      cancelled = true;
      if (ctl) ctl.destroy();
      if (ctlRef.current === ctl) ctlRef.current = null;
      for (const el of Object.values(slots)) el.remove();
    };
  }, [wanted, flagKey, amountMinor, applicationId, locationId, sandbox]);

  const locked = busyCount > 0;

  const payWithApple = useCallback(() => {
    const ctl = ctlRef.current;
    if (ctl) ctl.tokenizeApplePay();
  }, []);

  const payFromBank = useCallback(() => {
    const ctl = ctlRef.current;
    if (!ctl) return;
    const name = holder.trim();
    if (!name) {
      setProblem({ kind: 'ach', text: t('squareMethods.holderRequired') });
      if (holderRef.current) holderRef.current.focus();
      return;
    }
    ctl.tokenizeAch({ accountHolderName: name });
  }, [holder, t]);

  const report = useCallback((kind, sentence) => setProblem({ kind, text: sentence }), []);
  const clear = useCallback(() => setProblem({ kind: '', text: '' }), []);

  if (!wanted) {
    return { top: null, bottom: null, locked: false, report, clear };
  }

  const has = (kind) => !!built && built.includes(kind);
  const settled = built !== null;
  const empty = settled && built.length === 0;
  const rowProblem = problem.text && problem.kind !== 'ach' ? problem.text : '';
  const bankProblem = problem.text && problem.kind === 'ach' ? problem.text : '';
  const inert = disabled || locked;
  const walletSlots = SLOTS.filter((entry) => has(entry.kind)).length;

  const top = empty ? null : html`
    <div class=${settled ? 'mcsh-sqm' : 'mcsh-sqm is-building'} data-square-methods="row">
      <p class="mcsh-sqm__label" id="mcsh-sqm-label">${t('squareMethods.payWith')}</p>
      <div class="mcsh-sqm__buttons" role="group" aria-labelledby="mcsh-sqm-label" inert=${inert}>
        ${has('apple_pay') && html`
          <button
            type="button"
            class=${walletSlots === 0 ? 'mcsh-sqm__apple mcsh-sqm__slot--wide' : 'mcsh-sqm__apple'}
            data-square-method="apple_pay"
            aria-label=${t('express.payWith', { method: t('gateway.applePay') })}
            onClick=${payWithApple}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d=${APPLE_MARK} /></svg>
            <span>${t('squareMethods.applePayWord')}</span>
          </button>
        `}
        <div ref=${hostRef} class="mcsh-sqm__host"></div>
      </div>
      ${rowProblem && html`<p class="mcsh-invd-error mcsh-sqm__error" role="alert">${rowProblem}</p>`}
      ${settled && html`<p class="mcsh-express__or mcsh-sqm__or">${t('squareMethods.orCard')}</p>`}
    </div>
  `;

  const bottom = has('ach') ? html`
    <div class="mcsh-sqm-bank" data-square-methods="bank" inert=${inert}>
      <label class="mcsh-sqm-bank__field">
        <span class="mcsh-quiet mcsh-xs">${t('squareMethods.holder')}</span>
        <input
          ref=${holderRef}
          type="text"
          class="mcsh-input"
          autocomplete="name"
          maxlength="100"
          value=${holder}
          onInput=${(event) => setHolder(event.currentTarget.value)}
        />
      </label>
      <button type="button" class="mcsh-sqm-bank__button" data-square-method="ach" onClick=${payFromBank}>
        ${t('squareMethods.bank')}
      </button>
      ${bankProblem && html`<p class="mcsh-invd-error mcsh-sqm__error" role="alert">${bankProblem}</p>`}
    </div>
  ` : null;

  return { top, bottom, locked, report, clear };
}
