/**
 * The add-on sheet: every placement that sells a server add-on (the CPU chip,
 * the plan line, the Snapshots row, the Management banner, the offers inside
 * the confirm dialogs) opens this one dialog. It prices the order first, asks
 * for the billing period when the server is on the free plan (its add-ons bill
 * on their own), places the order and hands the customer to the invoice.
 *
 * `useAddonActions` is the other half of the same answer: cancel and keep for
 * an add-on the server holds, with the confirmation that names it and the day
 * it ends.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { money, shortDate } from '../lib/format.js';
import { MoneyDual, MoneyPrimary, formatPrimary, useDisplayCurrency } from '../lib/display-currency.js';
import { watchServices } from '../lib/services-store.js';
import { navigate } from '../router.js';
import { PanelDialog } from './panel-dialog.js';
import { Spinner, useConfirm } from './ui.js';
import { showToast } from './toast.js';
import { markAddonsStale, refreshAddons } from '../lib/use-server-addons.js';
import {
  KIND_MANAGEMENT,
  addonsPath,
  addonCycle,
  addsKey,
  appliesKey,
  cancelBody,
  clampQuantity,
  cycleChoices,
  defaultPeriod,
  invoiceTarget,
  isPerUnit,
  isRateLimited,
  nameKey,
  orderBody,
  perKey,
  picksCycle,
  previewPath,
  priceForPeriod,
  reasonKey,
  retryAfterSeconds,
} from '../lib/server-addons.js';

const html = htm.bind(h);

const KIND_ICON = {
  container_cpu: 'cpu',
  container_auto_backups: 'archive',
  server_management: 'wrench',
};

/** An amount in the brand's currency: dollars through the display currency, anything else as it is. */
export function priceText(amount, currency) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return '—';
  return String(currency || 'USD').toUpperCase() === 'USD' ? formatPrimary(value) : money(value, currency);
}

function Price({ amount, currency, dual = false }) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return html`<span>—</span>`;
  if (String(currency || 'USD').toUpperCase() !== 'USD') return html`<span>${money(value, currency)}</span>`;
  return dual ? html`<${MoneyDual} usd=${value} />` : html`<${MoneyPrimary} usd=${value} />`;
}

/** How long the sheet waits after the last change before it asks for a price. */
export const PREVIEW_DEBOUNCE_MS = 300;

/** How long to wait, in the customer's words. */
function waitText(tt, seconds) {
  if (seconds == null) return tt('serverAddons.sheet.waitFew');
  if (seconds <= 2) return tt('serverAddons.sheet.waitMoment');
  if (seconds < 90) return tt('serverAddons.sheet.waitSeconds', { count: seconds });
  return tt('serverAddons.sheet.waitMinutes', { count: Math.ceil(seconds / 60) });
}

/** The sentence for a refused preview or order: the API's reason, the rate limit with when to try again, or its own words. */
function failureText(tt, err, fallbackKey) {
  if (isRateLimited(err)) return tt('serverAddons.sheet.rateLimited', { wait: waitText(tt, retryAfterSeconds(err)) });
  const key = reasonKey(err?.detail?.reason);
  return key ? tt(key) : (formatApiError(err) || tt(fallbackKey));
}

/** What the customer calls an offer: our name for its kind, else the store's product name. */
export function addonName(tt, offer) {
  const key = nameKey(offer?.kind);
  return key ? tt(key) : String(offer?.name || '');
}

/** Cancel and keep for an add-on, with the confirmation that names it and the day it ends. */
export function useAddonActions({ uuid, onDone } = {}) {
  const tt = useT('server');
  const { confirm, modal } = useConfirm();
  const [busyId, setBusyId] = useState(null);

  async function cancel({ id, name, due, pending }) {
    const date = due ? shortDate(due) : '';
    const body = pending
      ? tt('upgrades.cancelDialog.pendingBody', { name })
      : date
        ? tt('upgrades.cancelDialog.body', { name, date })
        : tt('upgrades.cancelDialog.bodyNoDate', { name });
    const ok = await confirm({
      title: tt('upgrades.cancelDialog.title', { name }),
      body,
      confirmLabel: pending ? tt('upgrades.cancelDialog.confirmOrder') : tt('upgrades.cancelDialog.confirm'),
      cancelLabel: tt('upgrades.cancelDialog.keepIt'),
      danger: true,
    });
    if (!ok) return false;
    setBusyId(id);
    try {
      await api.post(`portal/services/${id}/cancel`, cancelBody());
      showToast(pending ? tt('upgrades.toast.orderCancelled', { name }) : tt('upgrades.toast.cancelled', { name, date }), 'ok');
      await refreshAddons(uuid);
      onDone?.();
      return true;
    } catch (err) {
      showToast(formatApiError(err) || tt('upgrades.toast.cancelFailed'), 'error');
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function keep({ id, name }) {
    setBusyId(id);
    try {
      await api.post(`portal/services/${id}/keep`, {});
      showToast(tt('upgrades.toast.kept', { name }), 'ok');
      await refreshAddons(uuid);
      onDone?.();
      return true;
    } catch (err) {
      showToast(formatApiError(err) || tt('upgrades.toast.keepFailed'), 'error');
      return false;
    } finally {
      setBusyId(null);
    }
  }

  return { modal, cancel, keep, busyId };
}

function ManagementScope({ tt }) {
  return html`
    <div class="mcsh-up-scope">
      <p class="mcsh-up-scope__title">${tt('upgrades.scope.title')}</p>
      <p>${tt('upgrades.scope.does')}</p>
      <p>${tt('upgrades.scope.doesNot')}</p>
      <p>${tt('upgrades.scope.decline')}</p>
    </div>
  `;
}

function Fact({ label, children, strong = false }) {
  return html`
    <div class=${strong ? 'mcsh-up-fact mcsh-up-fact--strong' : 'mcsh-up-fact'}>
      <dt>${label}</dt>
      <dd>${children}</dd>
    </div>
  `;
}

function Stepper({ value, max, onChange, label, moreLabel, lessLabel }) {
  return html`
    <div class="mcsh-up-step" role="group" aria-label=${label}>
      <button
        type="button"
        class="mcsh-up-step__btn"
        aria-label=${lessLabel}
        disabled=${value <= 1}
        onClick=${() => onChange(value - 1)}
      ><${Icon} name="minus" size=${14} /></button>
      <output class="mcsh-up-step__value" aria-live="polite">${value}</output>
      <button
        type="button"
        class="mcsh-up-step__btn"
        aria-label=${moreLabel}
        disabled=${value >= max}
        onClick=${() => onChange(value + 1)}
      ><${Icon} name="plus" size=${14} /></button>
    </div>
  `;
}

function PeriodPicker({ offer, value, onChange, disabled }) {
  const tt = useT('server');
  const choices = cycleChoices(offer);
  return html`
    <fieldset class="mcsh-as-period" disabled=${disabled}>
      <legend class="mcsh-as-period__legend">${tt('serverAddons.sheet.period')}</legend>
      ${choices.map((row) => html`
        <label key=${row.period} class=${`mcsh-as-period__opt${row.period === value ? ' is-on' : ''}`}>
          <input
            type="radio"
            name="mcsh-as-period"
            value=${row.period}
            checked=${row.period === value}
            onChange=${() => onChange(row.period)}
          />
          <span>${priceText(row.amount, row.currency)} ${tt(perKey(row.cycle))}</span>
        </label>
      `)}
    </fieldset>
  `;
}

/**
 * The order sheet for one offer. `quantity` is where the stepper starts; an
 * offer sold one at a time shows no stepper. `onChanged` runs when the API
 * says the offer moved (409 or 422), so the placements behind it read it again.
 */
export function AddonSheet({ uuid, offer, quantity: start = 1, onClose, onChanged }) {
  const tt = useT('server');
  useDisplayCurrency();
  const [quantity, setQuantity] = useState(() => clampQuantity(start, offer.max || 1));
  const [period, setPeriod] = useState(() => defaultPeriod(offer));
  const [state, setState] = useState({ loading: true, preview: null, error: '' });
  const [ordering, setOrdering] = useState(false);
  const asked = useRef(0);
  const alive = useRef(true);
  const choosing = picksCycle(offer);
  const stepper = isPerUnit(offer) && offer.max > 1;
  const name = addonName(tt, offer);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The preview and the order share a budget of calls per server, so a quote is
  // asked for once the customer stops stepping, and kept for the sheet's life.
  const quotes = useRef(new Map());
  const first = useRef(true);
  useEffect(() => {
    const key = `${offer.kind}:${quantity}:${period || ''}`;
    const known = quotes.current.get(key);
    if (known) {
      asked.current += 1;
      setState({ loading: false, preview: known, error: '' });
      return undefined;
    }
    const mine = asked.current + 1;
    asked.current = mine;
    setState((now) => ({ ...now, loading: true, error: '' }));
    const wait = first.current ? 0 : PREVIEW_DEBOUNCE_MS;
    first.current = false;
    const timer = setTimeout(() => {
      api.post(previewPath(uuid), orderBody(offer.kind, quantity, period))
        .then((preview) => {
          quotes.current.set(key, preview);
          if (alive.current && asked.current === mine) setState({ loading: false, preview, error: '' });
        })
        .catch((err) => {
          if (!alive.current || asked.current !== mine) return;
          setState({ loading: false, preview: null, error: failureText(tt, err, 'upgrades.dialog.previewFailed') });
          if (err?.status === 409 || err?.status === 422) onChanged?.();
        });
    }, wait);
    return () => clearTimeout(timer);
  }, [uuid, offer.kind, quantity, period]);

  const { loading, preview, error } = state;

  async function order() {
    if (ordering || !preview) return;
    setOrdering(true);
    try {
      const res = await api.post(addonsPath(uuid), orderBody(offer.kind, quantity, period));
      markAddonsStale(uuid);
      watchServices();
      const target = invoiceTarget(res);
      if (target && res?.requires_payment !== false) {
        navigate(target);
        return;
      }
      showToast(tt('upgrades.toast.added', { name }), 'ok');
      await refreshAddons(uuid);
      onClose();
    } catch (err) {
      setState((now) => ({ ...now, error: failureText(tt, err, 'upgrades.dialog.orderFailed') }));
      if (err?.status === 409 || err?.status === 422) onChanged?.();
    } finally {
      setOrdering(false);
    }
  }

  const row = priceForPeriod(offer, period);
  const addsPhrase = addsKey(offer.kind);
  const addedUnits = preview?.quantity || quantity;
  const adds = addsPhrase ? tt(addsPhrase, { count: addedUnits, extra: addedUnits * 100 }) : preview?.adds || offer.adds;
  const cycle = preview ? addonCycle(preview.billing_cycle) : row?.cycle || offer.cycle;
  const currency = preview?.currency || row?.currency || offer.currency;
  const renews = preview?.renews_at ? shortDate(preview.renews_at) : '';
  const own = (preview?.billing || offer.billing) === 'own';
  const proratedDays = preview && preview.days_remaining != null;

  return html`
    <${PanelDialog}
      title=${tt('upgrades.dialog.title', { name })}
      mark=${html`<span class="mcsh-up-mark"><${Icon} name=${KIND_ICON[offer.kind] || 'plus-circle'} size=${20} /></span>`}
      busy=${ordering}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose} disabled=${ordering}>
          ${tt('upgrades.dialog.cancel')}
        </button>
        <button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${order} disabled=${loading || ordering || !preview}>
          ${ordering ? html`<${Spinner} size=${14} />` : null}
          ${ordering ? tt('upgrades.dialog.ordering') : tt('upgrades.dialog.confirm')}
        </button>
      `}
    >
      <div class="mcsh-up-dialog mcsh-as" aria-busy=${loading ? 'true' : 'false'}>
        ${(stepper || choosing) && html`
          <div class="mcsh-as__controls">
            ${stepper && html`
              <div class="mcsh-as__control">
                <span class="mcsh-as__label" id="mcsh-as-qty">${tt('upgrades.quantity')}</span>
                <${Stepper}
                  value=${quantity}
                  max=${offer.max}
                  onChange=${setQuantity}
                  label=${tt('upgrades.quantity')}
                  moreLabel=${tt('upgrades.moreQuantity')}
                  lessLabel=${tt('upgrades.lessQuantity')}
                />
              </div>
            `}
            ${choosing && html`<${PeriodPicker} offer=${offer} value=${period} onChange=${setPeriod} disabled=${ordering} />`}
          </div>
        `}
        ${loading && !preview && html`<div class="mcsh-skel mcsh-up-dialog__skel" aria-hidden="true"></div>`}
        ${preview && html`
          <div class=${loading ? 'mcsh-as__quote is-busy' : 'mcsh-as__quote'}>
            <dl class="mcsh-up-facts">
              <${Fact} label=${tt('upgrades.dialog.adds')}>${adds}<//>
              <${Fact} label=${tt('upgrades.dialog.dueNow')} strong=${true}>
                <${Price} amount=${preview.due_now} currency=${currency} dual=${true} />
              <//>
              <${Fact} label=${tt('upgrades.dialog.renewal')}>
                ${renews
                  ? tt('upgrades.dialog.renewalValue', {
                    price: priceText(preview.renewal_amount, currency),
                    period: tt(perKey(cycle)),
                    date: renews,
                  })
                  : `${priceText(preview.renewal_amount, currency)} ${tt(perKey(cycle))}`}
              <//>
            </dl>
            <p class="mcsh-up-dialog__note">
              ${own
                ? (renews ? tt('serverAddons.sheet.billsOwn', { date: renews }) : tt('serverAddons.sheet.billsOwnNoDate'))
                : proratedDays && renews
                  ? tt('upgrades.dialog.prorated', { date: renews })
                  : tt('upgrades.dialog.proratedNoDate')}
            </p>
            <p class="mcsh-up-dialog__note">${tt(appliesKey(preview.applies))}</p>
            ${offer.kind === KIND_MANAGEMENT && html`<${ManagementScope} tt=${tt} />`}
          </div>
        `}
        ${error && html`<p class="mcsh-up-dialog__error" role="alert">${error}</p>`}
      </div>
    <//>
  `;
}
