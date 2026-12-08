/**
 * Dashboard dialogs that the generic `Modal` was standing in for.
 *
 * The running site's plan button opens a "Plan Change Quote" card (current
 * vs new, prorated dollars, Confirm). Delete re-asks for the password, a
 * connected OAuth provider or a code by email, with the live warning list;
 * Reset on a Bedrock server asks the same way, since it wipes the server just
 * as surely. Keys
 * that already produce the live English are used; the quote chrome live
 * hardcodes is hardcoded here too.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { AUTH_EVENT } from '../auth.js';
import { money } from '../lib/format.js';
import { MoneyDual, formatPrimary, useDisplayCurrency } from '../lib/display-currency.js';
import { Icon } from '../lib/icons.js';
import { planIconCardUrl, planIconUrl } from '../lib/catalog.js';
import { iconScaleStyle, tierIcon } from '../lib/plan-tiers.js';
import {
  confirmAccountOAuth,
  confirmAccountPassword,
  loadReauthContext,
  reauthErrorMessage,
} from '../lib/reauth.js';
import { StepUpFields, useReauthCode } from '../lib/reauth-code.js';
import { nameKey, perKey } from '../lib/server-addons.js';
import { useT } from '../lib/i18n.js';
import { OverlayCancel } from '../components/presence.js';
import { PanelDialog } from '../components/panel-dialog.js';
import { priceText } from '../components/addon-sheet.js';
import { Spinner } from '../components/ui.js';

const html = htm.bind(h);

/** The "Then $6.99 every month" line of a plan's billing cycle. */
const RENEWS = {
  weekly: 'upgrade.renewsWeekly',
  monthly: 'upgrade.renewsMonthly',
  quarterly: 'upgrade.renewsQuarterly',
  annually: 'upgrade.renewsYearly',
  yearly: 'upgrade.renewsYearly',
};

function cpuLabel(vcpu, cpuWord) {
  return `${Number(vcpu || 0) * 100}% ${cpuWord}`;
}

function PlanMini({ step, name, ramLabel, storageLabel, cpuText }) {
  return html`
    <div class="mcsh-quote-plan">
      <div class="mcsh-quote-plan__icon" style=${iconScaleStyle(step.ramGb, step.icon)}>
        <img src=${planIconCardUrl(step.icon ? planIconUrl(step.icon) : tierIcon(step.ramGb, step.isFree))} alt="" width="64" height="64" />
      </div>
      <div>
        <h4>${name}</h4>
        <ul>
          <li>
            <${Icon} name="memory" size=${14} />
            ${ramLabel}
          </li>
          <li>
            <${Icon} name="hard-drive" size=${14} />
            ${storageLabel}
          </li>
          <li>
            <${Icon} name="cpu" size=${14} />
            ${cpuText}
          </li>
        </ul>
      </div>
    </div>
  `;
}

export function QuoteModal({
  currentStep,
  step,
  currentName,
  name,
  quote,
  quoting,
  quoteError,
  code = '',
  codeError = '',
  onApplyCode,
  onRemoveCode,
  applying,
  onClose,
  onConfirm,
  addons = [],
  endingAddons,
  onKeepAddon,
}) {
  const tt = useT('server');
  useDisplayCurrency();
  const [draft, setDraft] = useState(code);
  useEffect(() => setDraft(code), [code]);
  const toFree = Boolean(step?.isFree && !currentStep?.isFree);
  // A paid server reaches the Free step by ending its subscription, so here
  // `quote` is the cancel preview: the credit, whether the server stays on
  // the free plan, and that plan's name. A server with no free plan to fall
  // back to would be deleted, so the dialog says so and offers no Confirm.
  const staysOnFree = toFree && quote?.falls_back_to_free === true;
  const noFreePlan = toFree && Boolean(quote) && !staysOnFree;
  const newName = toFree && quote?.free_plan_name ? quote.free_plan_name : name;
  const ending = endingAddons || new Set(addons.map((row) => row.id));
  const upgrading = !toFree && Number(step?.ramGb) > Number(currentStep?.ramGb);
  const charge = toFree ? 0 : Number(quote?.due_today ?? quote?.charge_amount ?? quote?.net_amount) || 0;
  // `credit_estimate` is what the change will actually hand over: the
  // proration less the withheld day, under the lifetime cap. `credit_amount`
  // is the engine's gross figure and promises more than arrives, and falling
  // back through it to `net_amount` would put a refund on screen for a change
  // that credits nothing.
  // The cancel preview's `credit_amount` is the figure the cancel pays, and
  // `will_credit` says whether it pays at all.
  const credit = toFree
    ? (staysOnFree && quote.will_credit ? Number(quote.credit_amount) || 0 : 0)
    : Number(
      quote?.credit_estimate ?? quote?.credit_amount
        ?? Math.abs(Math.min(Number(quote?.net_amount) || 0, 0)),
    ) || 0;
  const isCharge = !toFree && (quote?.change_type === 'upgrade' || (quote && upgrading && charge > 0));
  const amount = isCharge ? Math.abs(charge) : credit;
  // A free server onto a plan of another period pays one whole period, from payment.
  const firstPeriod = Boolean(quote?.first_period);
  const leavingFree = Boolean(currentStep?.isFree && !step?.isFree);
  const renewsKey = RENEWS[String(quote?.billing_cycle || '').toLowerCase()];
  const cpuWord = tt('upgrade.cpu');

  return html`
    <${PanelDialog}
      title=${tt('planPanel.quoteTitle')}
      tone="quote"
      size="lg"
      busy=${applying}
      closeOnScrim=${false}
      onClose=${() => !applying && onClose()}
      footer=${html`
        <${OverlayCancel} class="mcsh-quote-cancel" disabled=${applying}>
          ${tt('upgrade.cancel')}
        <//>
        ${!noFreePlan && html`
          <button
            type="button"
            class="mcsh-quote-go"
            disabled=${applying || quoting || !quote || (toFree && !staysOnFree)}
            onClick=${onConfirm}
          >
            ${applying
              ? html`<${Spinner} size=${16} /> Processing...`
              : toFree
                ? 'Confirm Downgrade'
                : 'Confirm'}
          </button>
        `}
      `}
    >
      <div class="mcsh-quote">
        ${quoting
          && html`
            <div class="mcsh-quote-wait">
              <${Spinner} size=${32} />
            </div>
          `}

        ${toFree
          && !noFreePlan
          && html`
            <div class="mcsh-quote-free">
              <${Icon} name="alert-triangle" size=${20} />
              <div>
                <p class="mcsh-quote-free__title">${tt('planPanel.downgradeToAutoSleep', { name: newName })}</p>
                <p>${tt('planPanel.cancelAndReturnToFree')}</p>
              </div>
            </div>
          `}

        ${noFreePlan
          && html`
            <div class="mcsh-quote-free" role="alert">
              <${Icon} name="alert-triangle" size=${20} />
              <div>
                <p class="mcsh-quote-free__title">
                  ${tt('servers.noFreePlanToMoveTo', { ns: 'account', defaultValue: 'This server cannot move to the free plan' })}
                </p>
                <p>
                  ${tt('servers.noFreePlanToMoveToDesc', { ns: 'account', defaultValue: 'Ending its paid plan would delete the server and its files, so we have changed nothing. Choose another plan, or contact support.' })}
                </p>
              </div>
            </div>
          `}

        <div class="mcsh-quote-pair">
          <div class="mcsh-quote-col">
            <p class="mcsh-quote-kicker">${tt('upgrade.currentPlan')}</p>
            <${PlanMini}
              step=${currentStep}
              name=${currentName}
              ramLabel=${tt('upgrade.ramAmount', { amount: currentStep.ramGb })}
              storageLabel=${tt('upgrade.storageAmount', { amount: currentStep.storageGb })}
              cpuText=${cpuLabel(currentStep.vcpu, cpuWord)}
            />
          </div>
          <${Icon} name="arrow-right" size=${20} class="mcsh-quote-arrow" />
          <div class="mcsh-quote-col">
            <p class="mcsh-quote-kicker">${tt('upgrade.newPlan')}</p>
            <${PlanMini}
              step=${step}
              name=${newName}
              ramLabel=${tt('upgrade.ramAmount', { amount: step.ramGb })}
              storageLabel=${tt('upgrade.storageAmount', { amount: step.storageGb })}
              cpuText=${cpuLabel(step.vcpu, cpuWord)}
            />
          </div>
        </div>

        ${/* The quote is on its way: its row is drawn unseen under the spinner, so the dialog is as tall as it will be and does not grow and re-centre when the answer lands. */ ''}
        ${quoting
          && !quote
          && html`
            <div class="mcsh-quote-prorate mcsh-quote-prorate--hold" aria-hidden="true">
              <div class="mcsh-quote-prorate__copy">
                <${Icon} name="credit-card" size=${16} />
                <div>
                  <p>${tt('upgrade.proratedCharge')}</p>
                  <p class="mcsh-quote-prorate__days">${tt('upgrade.daysRemaining', { count: 30 })}</p>
                </div>
              </div>
              <p class="mcsh-quote-prorate__amt">${formatPrimary(0)}</p>
            </div>
          `}

        ${quote
          && (isCharge ? charge > 0 : credit > 0)
          && html`
            <div class=${isCharge ? 'mcsh-quote-prorate mcsh-quote-prorate--charge' : 'mcsh-quote-prorate'}>
              <div class="mcsh-quote-prorate__copy">
                <${Icon} name="credit-card" size=${16} />
                <div>
                  <p>${firstPeriod ? tt('upgrade.dueToday') : isCharge ? tt('upgrade.proratedCharge') : tt('upgrade.proratedRefund')}</p>
                  ${firstPeriod
                    ? html`<p class="mcsh-quote-prorate__days">${tt('upgrade.startsWhenYouPay')}</p>`
                    : quote.days_remaining
                      ? html`<p class="mcsh-quote-prorate__days">${tt('upgrade.daysRemaining', { count: quote.days_remaining })}</p>`
                      : null}
                </div>
              </div>
              <p class="mcsh-quote-prorate__amt">
                ${isCharge
                  ? html`-<${MoneyDual} usd=${amount} />`
                  // The credit goes to the wallet, which is in dollars.
                  : `+${money(amount, 'USD')}`}
              </p>
            </div>
          `}

        ${quote && isCharge && renewsKey && Number(quote.new_amount) > 0
          && html`<p class="mcsh-quote-renews">${tt(renewsKey, { price: formatPrimary(Number(quote.new_amount)) })}</p>`}

        ${quote && isCharge && onApplyCode
          && html`
            <form
              class="mcsh-quote-code"
              onSubmit=${(e) => {
                e.preventDefault();
                if (draft.trim()) onApplyCode(draft);
              }}
            >
              <label class="mcsh-quote-code__label" for="mcsh-quote-code">${tt('upgrade.couponCode')}</label>
              <div class="mcsh-quote-code__row">
                <input
                  id="mcsh-quote-code"
                  class="mcsh-input"
                  value=${draft}
                  maxlength="40"
                  autocomplete="off"
                  spellcheck="false"
                  disabled=${quoting || applying}
                  onInput=${(e) => setDraft(e.currentTarget.value)}
                />
                <button type="submit" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${quoting || applying || !draft.trim()}>
                  ${tt('upgrade.applyCode')}
                </button>
              </div>
              ${quote.coupon
                && html`
                  <p class="mcsh-quote-code__ok">
                    ${tt('upgrade.codeApplied', { code: quote.coupon.code, amount: formatPrimary(Number(quote.coupon.discount)) })}
                    ${' '}<button type="button" class="mcsh-sa-link" disabled=${quoting || applying} onClick=${onRemoveCode}>${tt('upgrade.removeCode')}</button>
                  </p>
                `}
              ${codeError && html`<p class="mcsh-quote-err" role="alert">${codeError}</p>`}
            </form>
          `}

        ${leavingFree
          && html`
            <div class="mcsh-quote-info mcsh-quote-gains">
              <${Icon} name="check" size=${16} />
              <div>
                <p class="mcsh-quote-info__title">${tt('upgrade.withPaidPlan')}</p>
                <ul>
                  <li>${tt('upgrade.gainOnline')}</li>
                  <li>${tt('upgrade.gainFeatures')}</li>
                  <li>${tt('upgrade.keepsWorld')}</li>
                </ul>
              </div>
            </div>
          `}

        ${staysOnFree && addons.length > 0
          && html`
            <fieldset class="mcsh-sub-cancel-addons">
              <legend>${tt('serverAddons.cancel.title')}</legend>
              <p class="mcsh-sub-cancel-addons__lead">${tt('serverAddons.cancel.fallsBack')}</p>
              ${addons.map((row) => {
                const label = nameKey(row.kind) ? tt(nameKey(row.kind)) : row.name;
                return html`
                  <label key=${row.id} class="mcsh-sub-cancel-addon">
                    <input
                      type="checkbox"
                      checked=${ending.has(row.id)}
                      disabled=${applying || !onKeepAddon}
                      onChange=${(e) => onKeepAddon(row.id, !e.target.checked)}
                    />
                    <span>
                      <strong>${row.quantity > 1 ? `${label} × ${row.quantity}` : label}</strong>
                      <span class="mcsh-sub-cancel-addon__price">${priceText(row.amount, 'USD')} ${tt(perKey(row.cycle))}</span>
                      <span class="mcsh-sub-cancel-addon__tick">${tt('serverAddons.cancel.tick')}</span>
                    </span>
                  </label>
                `;
              })}
              ${ending.size < addons.length && html`
                <p class="mcsh-sub-cancel-addons__note">${tt('serverAddons.cancel.keptNote')}</p>
              `}
            </fieldset>
          `}

        ${toFree
          && !noFreePlan
          && html`
            <div class="mcsh-quote-info">
              <${Icon} name="info" size=${16} />
              <div>
                <p class="mcsh-quote-info__title">${tt('planPanel.importantInformation')}</p>
                <ul>
                  <li>${tt('planPanel.rebootWithFreeTier')}</li>
                  <li>${tt('planPanel.changesTakeEffect')}</li>
                  ${/* Promised until the preview says there is no credit to pay. */ ''}
                  ${(!quote || credit > 0) && html`<li>${tt('planPanel.proRatedRefundCredited')}</li>`}
                </ul>
              </div>
            </div>
          `}

        ${quoteError && html`<p class="mcsh-quote-err">${quoteError}</p>`}
      </div>
    <//>
  `;
}

/** What the step-up read about the account last, and when. A sign-in or sign-out forgets it. */
let reauthSeen = null;
let reauthAt = 0;
const REAUTH_FRESH_MS = 60000;

function reauthIsFresh() {
  return Boolean(reauthSeen) && Date.now() - reauthAt < REAUTH_FRESH_MS;
}

function keepReauth(data) {
  reauthSeen = data;
  reauthAt = Date.now();
}

if (typeof window !== 'undefined') {
  window.addEventListener(AUTH_EVENT, (event) => {
    if (event?.detail?.type !== 'refresh') reauthSeen = null;
  });
}

/** Ask what the step-up will need before a dialog opens, so it does not grow when the answer lands. */
export function warmReauth() {
  if (reauthIsFresh()) return Promise.resolve();
  return loadReauthContext().then(keepReauth, () => {});
}

/**
 * The password, connected OAuth provider or emailed code step-up a
 * destructive dialog asks for. Returns the fields to render and the submit
 * handlers; the dialog decides what it says around them.
 */
function useReauthStep({ incorrectPassword, onConfirm }) {
  const ta = useT('auth');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState('');
  // What the account answered a moment ago, when it did: the dialog opens with
  // its fields drawn, and the answer is asked for again behind them.
  const [ctx, setCtx] = useState(() => (reauthIsFresh()
    ? { loading: false, ...reauthSeen }
    : { loading: true, hasPassword: true, connections: [], email: '' }));
  const code = useReauthCode(ctx);
  const ready = code.active ? code.ready : ctx.hasPassword && password.trim().length > 0;

  useEffect(() => {
    let alive = true;
    loadReauthContext().then((data) => {
      keepReauth(data);
      if (alive) setCtx({ loading: false, ...data });
    });
    return () => {
      alive = false;
    };
  }, []);

  async function submit() {
    setLocalError('');
    if (code.active) {
      if (await code.verify()) onConfirm();
      return;
    }
    if (!password.trim()) return;
    const check = await confirmAccountPassword(password, ctx.email);
    if (!check.ok) {
      setLocalError(check.reason === 'password' ? incorrectPassword : reauthErrorMessage(check.reason, ta));
      return;
    }
    onConfirm();
  }

  async function submitOauth(provider) {
    setLocalError('');
    const check = await confirmAccountOAuth(provider);
    if (!check.ok) {
      setLocalError(reauthErrorMessage(check.reason, ta));
      return;
    }
    onConfirm();
  }

  function onPassword(value) {
    setPassword(value);
    setLocalError('');
  }

  return { ctx, code, password, ready, localError, submit, submitOauth, onPassword };
}

export function DeleteModal({ busy, error, addonCount = 0, onClose, onConfirm }) {
  const tt = useT('server');
  const step = useReauthStep({ incorrectPassword: tt('delete.incorrectPassword'), onConfirm });
  const shownError = step.localError || error;

  return html`
    <${PanelDialog}
      title=${tt('delete.title')}
      tone="danger"
      busy=${busy}
      closeOnScrim=${false}
      mark=${html`
        <span class="mcsh-pd-mark mcsh-pd-mark--danger">
          <${Icon} name="trash" size=${20} />
        </span>
      `}
      onClose=${() => !busy && onClose()}
      footer=${html`
        <${OverlayCancel} class="mcsh-del-cancel" disabled=${busy}>
          ${tt('delete.cancel')}
        <//>
        <button
          type="button"
          class="mcsh-del-go"
          disabled=${!step.ready || busy || step.ctx.loading}
          onClick=${step.submit}
        >
          ${busy ? tt('delete.deleting') : tt('delete.deleteButton')}
        </button>
      `}
    >
      <div class="mcsh-del">
        <div class="mcsh-del-warn">
          <p class="mcsh-del-warn__title">${tt('delete.warning')}</p>
          <p>${tt('delete.description')}</p>
          <ul>
            <li><span>•</span> ${tt('delete.filesAndConfigs')}</li>
            <li><span>•</span> ${tt('delete.backupsAndDatabases')}</li>
            <li><span>•</span> ${tt('delete.schedulesAndSettings')}</li>
            ${addonCount > 0 && html`<li><span>•</span> ${tt('serverAddons.cancel.deleteLine', { count: addonCount })}</li>`}
          </ul>
        </div>

        <${StepUpFields}
          code=${step.code}
          hasPassword=${step.ctx.hasPassword}
          connections=${step.ctx.connections}
          password=${step.password}
          busy=${busy}
          loading=${step.ctx.loading}
          passwordLabel=${tt('delete.enterPassword')}
          passwordPlaceholder=${tt('delete.passwordPlaceholder')}
          onPassword=${step.onPassword}
          onOauth=${step.submitOauth}
        />
        ${/* Always here, so an answer that fails takes a line that was already kept and the buttons under it stay where they were. */ ''}
        <p class="mcsh-del-err" role=${shownError ? 'alert' : undefined}>${shownError}</p>
      </div>
    <//>
  `;
}

/**
 * Reset a Bedrock server from the Danger Zone. A Java reset confirms in the
 * Software tab's install panel, where there is software to pick, with this
 * same password step-up; Bedrock has nothing to pick, so the step-up is the
 * whole dialog. It used to reinstall on the bare click of the Reset button.
 */
export function ResetModal({ busy, error, onClose, onConfirm }) {
  const tt = useT('server');
  const step = useReauthStep({ incorrectPassword: tt('installModal.incorrectPassword'), onConfirm });
  const shownError = step.localError || error;

  return html`
    <${PanelDialog}
      title=${tt('dashboard.resetServer')}
      tone="danger"
      busy=${busy}
      closeOnScrim=${false}
      mark=${html`
        <span class="mcsh-pd-mark mcsh-pd-mark--danger">
          <${Icon} name="refresh-cw" size=${20} />
        </span>
      `}
      onClose=${() => !busy && onClose()}
      footer=${html`
        <${OverlayCancel} class="mcsh-del-cancel" disabled=${busy}>
          ${tt('installModal.cancel')}
        <//>
        <button
          type="button"
          class="mcsh-del-go"
          disabled=${!step.ready || busy || step.ctx.loading}
          onClick=${step.submit}
        >
          ${busy ? tt('dashboard.resetting') : tt('dashboard.confirmReset')}
        </button>
      `}
    >
      <div class="mcsh-del">
        <div class="mcsh-del-warn">
          <p class="mcsh-del-warn__title">${tt('dashboard.resetConfirm')}</p>
          <p>${tt('dashboard.resetServerDescription')}</p>
        </div>

        <${StepUpFields}
          code=${step.code}
          hasPassword=${step.ctx.hasPassword}
          connections=${step.ctx.connections}
          password=${step.password}
          busy=${busy}
          loading=${step.ctx.loading}
          passwordLabel=${tt('installModal.enterPasswordToConfirm')}
          passwordPlaceholder=${tt('installModal.password')}
          onPassword=${step.onPassword}
          onOauth=${step.submitOauth}
        />
        ${/* Always here, so an answer that fails takes a line that was already kept and the buttons under it stay where they were. */ ''}
        <p class="mcsh-del-err" role=${shownError ? 'alert' : undefined}>${shownError}</p>
      </div>
    <//>
  `;
}
