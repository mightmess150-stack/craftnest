/**
 * Subscription detail: the live `/account/subscriptions/:id` page.
 *
 * There is no subscriptions list on the original; cards live on `/account`.
 * Change-plan talks to Coritan `plans` / `plan-preview` / `change-plan`, not
 * a hardcoded RAM ladder or a hosted checkout. Cancel is immediate +
 * pro-rata, matching the live copy even though Coritan terminates rather
 * than downgrading.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { isolateLtr, useT } from '../lib/i18n.js';
import { bytes, money, shortDate } from '../lib/format.js';
import { MoneyDual, formatPrimary, useDisplayCurrency } from '../lib/display-currency.js';
import { snapshotShortfallFor } from '../lib/backups.js';
import { isFreeServer } from '../lib/server-power.js';
import { navigate } from '../router.js';
import { openWallet } from '../components/wallet-drawer.js';
import { showToast } from '../components/toast.js';
import { OverlayClose, leavingClass, useOverlay } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import { Spinner } from '../components/ui.js';
import { planIconUrl } from '../lib/catalog.js';
import { iconScaleStyle, tierIcon, tierKey } from '../lib/plan-tiers.js';
import { newIdempotencyKey } from '../lib/billing-guard.js';
import { mergeService, noteServiceCancelled, watchServices } from '../lib/services-store.js';
import { useResource, warm } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import { useSnapshotAllowance } from '../lib/use-snapshot-allowance.js';
import { isBeingDeleted, serviceState } from '../lib/service-state.js';
import { isStandaloneService } from '../lib/priority-support.js';
import {
  addonKind,
  addonRowParts,
  addonServerUuid,
  isServerAddonService,
  keepAddonIds,
  nameKey,
  perKey,
  shapeCancelAddons,
} from '../lib/server-addons.js';
import { serviceName } from '../lib/service-state.js';
import { priceText, useAddonActions } from '../components/addon-sheet.js';
import { useServices } from '../lib/use-services.js';
import { resetSupportTier } from '../lib/support-data.js';
import {
  activatedAt,
  asList,
  canCancel,
  cycleAmount,
  cycleKey,
  daysUntil,
  formatRamLabel,
  invoiceAmount,
  invoiceBelongsTo,
  invoiceNumber,
  invoiceStatus,
  isActive,
  isIpService,
  monthlyEquivalent,
  nextDue,
  panelUuid,
  planPricingId,
  planRamGb,
  planStorageGb,
  planVcpu,
  ramGb,
  sortPlans,
  storageGb,
  subscriptionStatus,
  vcpuCount,
} from '../lib/subscriptions.js';

const html = htm.bind(h);

const STATUS_PILL = {
  active: 'mcsh-sub-pill mcsh-sub-pill--active',
  unpaid: 'mcsh-sub-pill mcsh-sub-pill--unpaid',
  suspended: 'mcsh-sub-pill mcsh-sub-pill--suspended',
  cancelled: 'mcsh-sub-pill mcsh-sub-pill--cancelled',
  terminated: 'mcsh-sub-pill mcsh-sub-pill--terminated',
};

const STATUS_LABEL = {
  active: 'subscriptionDetail.statusActive',
  unpaid: 'subscriptionDetail.statusPending',
  suspended: 'subscriptionDetail.statusSuspended',
  cancelled: 'subscriptionDetail.statusCancelled',
  terminated: 'subscriptionDetail.statusTerminated',
};

const CYCLE_WORD = {
  monthly: 'subscriptionDetail.cycleMonthly',
  weekly: 'subscriptionDetail.cycleWeekly',
  quarterly: 'subscriptionDetail.cycleQuarterly',
  yearly: 'subscriptionDetail.cycleYearly',
};

const CYCLE_NAME = {
  monthly: 'subscriptionDetail.cycleNameMonth',
  weekly: 'subscriptionDetail.cycleNameWeek',
  quarterly: 'subscriptionDetail.cycleNameQuarter',
  yearly: 'subscriptionDetail.cycleNameYear',
};

const CYCLE_PER = {
  monthly: 'subscriptions.perMonth',
  weekly: 'subscriptions.perWeek',
  quarterly: 'subscriptions.perQuarter',
  yearly: 'subscriptions.perYear',
};

const INVOICE_PILL = {
  paid: 'mcsh-sub-inv-pill mcsh-sub-inv-pill--paid',
  unpaid: 'mcsh-sub-inv-pill mcsh-sub-inv-pill--unpaid',
  cancelled: 'mcsh-sub-inv-pill mcsh-sub-inv-pill--muted',
  refunded: 'mcsh-sub-inv-pill mcsh-sub-inv-pill--muted',
};

const INVOICE_ICON = {
  paid: 'mcsh-sub-inv-icon mcsh-sub-inv-icon--paid',
  unpaid: 'mcsh-sub-inv-icon mcsh-sub-inv-icon--unpaid',
  cancelled: 'mcsh-sub-inv-icon mcsh-sub-inv-icon--muted',
  refunded: 'mcsh-sub-inv-icon mcsh-sub-inv-icon--muted',
};

const INVOICE_LABEL = {
  paid: 'invoices.paid',
  unpaid: 'invoices.unpaid',
  cancelled: 'invoices.cancelled',
  refunded: 'invoices.refunded',
};

function cycleOf(service) {
  return cycleKey(service?.billing_cycle || service?.pricing?.billing_cycle);
}

function Fact({ label, value, last }) {
  return html`
    <div class=${last ? 'mcsh-sub-fact mcsh-sub-fact--last' : 'mcsh-sub-fact'}>
      <span>${label}</span>
      <strong>${value}</strong>
    </div>
  `;
}

function ActionRow({ icon, label, href, onClick, button }) {
  const inner = html`
    <span class="mcsh-sub-action-main">
      <span class="mcsh-sub-action-icon"><${Icon} name=${icon} size=${14} /></span>
      <span>${label}</span>
    </span>
    <${Icon} name="chevron-right" size=${16} />
  `;
  if (href) {
    return html`
      <a class="mcsh-sub-action" href=${href} onClick=${go(href)}>${inner}</a>
    `;
  }
  return html`
    <button type="button" class=${button || 'mcsh-sub-action'} onClick=${onClick}>${inner}</button>
  `;
}

function PlanCard({ plan, current, tp, tu }) {
  const ram = planRamGb(plan);
  const storage = planStorageGb(plan);
  const vcpu = planVcpu(plan);
  const icon = plan?.icon || plan?.metadata?.icon;
  // `name` on a plans row is the pricing row's label ("Monthly"); the plan the
  // customer knows is the product ("Chicken", "Pig").
  const name = plan?.product_name || plan?.name || tp(tierKey(ram));
  return html`
    <div class="mcsh-sub-plan-card">
      <div class="mcsh-sub-plan-art-wrap">
        <div class="mcsh-sub-plan-art">
          <img src=${icon ? planIconUrl(icon) : tierIcon(ram)} alt=${name} style=${iconScaleStyle(ram, icon)} />
        </div>
        ${current
          && html`
            <span class="mcsh-sub-plan-check"><${Icon} name="check" size=${14} /></span>
          `}
      </div>
      <div class="mcsh-sub-plan-copy">
        <h4>${name}</h4>
        <p><${Icon} name="memory" size=${14} />${tu('upgrade.ramAmount', { amount: formatRamLabel(ram) })}</p>
        ${storage
          ? html`<p><${Icon} name="hard-drive" size=${14} />${tu('upgrade.storageAmount', { amount: formatRamLabel(storage) })}</p>`
          : null}
        ${vcpu
          ? html`<p><${Icon} name="cpu" size=${14} />${vcpu * 100}% ${tu('upgrade.cpu')}</p>`
          : null}
      </div>
    </div>
  `;
}

/**
 * One row per size, in the customer's own tier. The endpoint already limits
 * the list to the same hardware tier and cycle, but org catalogs seeded
 * without a tier on the linked product answered with both tiers, so every
 * size appeared twice with different art and prices.
 */
function foldPlans(plans, currentPricingId) {
  const current = plans.find((plan) => plan.current || planPricingId(plan) === currentPricingId);
  const tier = String(current?.tier_code || '').toLowerCase();
  const byRam = new Map();
  for (const plan of plans) {
    const planTier = String(plan?.tier_code || '').toLowerCase();
    if (tier && planTier && planTier !== tier) continue;
    const ram = planRamGb(plan);
    const prev = byRam.get(ram);
    const isCurrent = plan === current;
    if (!prev || isCurrent || (prev !== current && Number(plan.price || 0) < Number(prev.price || 0))) {
      byRam.set(ram, plan);
    }
  }
  return [...byRam.values()];
}

const plansKey = (id) => `subscription:${id}:plans`;
const loadPlans = (service) => api
  .get(`portal/services/${service.id}/plans`)
  .then((data) => foldPlans(sortPlans(asList(data)), service.org_pricing_id));

/** The plans a subscription can move to, read ahead of the dialog that shows them. */
export function warmPlans(service) {
  return warm(plansKey(service.id), () => loadPlans(service));
}

const cancelPreviewKey = (id) => `subscription:${id}:cancel-preview`;
const loadCancelPreview = (service) => api
  .get(`portal/services/${service.id}/cancel-preview`, { query: { immediate: true } });

/** What cancelling would return, read ahead of the dialog that says so. */
export function warmCancelPreview(service) {
  if (subscriptionStatus(service) === 'unpaid') return Promise.resolve();
  return warm(cancelPreviewKey(service.id), () => loadCancelPreview(service));
}

function currentPlanIndex(list, service) {
  const current = (list || []).findIndex((plan) => plan.current || planPricingId(plan) === service.org_pricing_id);
  return current >= 0 ? current : 0;
}

function ChangePlanModal({ service, onClose, onChanged }) {
  const tu = useT('server');
  const tp = useT('products');
  useDisplayCurrency();
  // A subscription whose plans were read before opens with them: no spinner.
  const found = useResource(plansKey(service.id), () => loadPlans(service), { words: (err) => formatApiError(err) || tu('upgrade.failedToGetQuote') });
  const plans = found.data ?? (found.error ? [] : null);
  const [idx, setIdx] = useState(() => currentPlanIndex(found.data, service));
  const [quote, setQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const touch = useRef({ start: 0, end: 0 });
  const planKey = useRef('');
  // Choosing a plan swaps one card for two and adds the quote under them.
  useGlide({ root: '.mcsh-sub-plan' });

  useEffect(() => {
    if (found.data) setIdx(currentPlanIndex(found.data, service));
    else if (found.error) setError(found.error);
  }, [found.data, found.error]);

  const currentIdx = (plans || []).findIndex(
    (plan) => plan.current || planPricingId(plan) === service.org_pricing_id,
  );
  const selected = plans && plans[idx];
  const current = plans && currentIdx >= 0 ? plans[currentIdx] : selected;
  const changed = Boolean(selected && current && planPricingId(selected) !== planPricingId(current));

  useEffect(() => {
    if (!selected || !changed) {
      setQuote(null);
      return undefined;
    }
    // One key per attempt, minted with the quote the customer is about to
    // accept. Built from the service and the plan alone it repeated every time
    // someone left a plan and came back, and the server replayed the first
    // answer: the invoice already paid, or a downgrade's "Plan updated".
    planKey.current = newIdempotencyKey('plan', `${service.id}:${planPricingId(selected)}`);
    let alive = true;
    setQuoting(true);
    setError('');
    api
      .get(`portal/services/${service.id}/plan-preview`, {
        query: { org_pricing_id: planPricingId(selected) },
      })
      .then((data) => {
        if (alive) setQuote(data);
      })
      .catch((err) => {
        if (!alive) return;
        setQuote(null);
        setError(formatApiError(err) || tu('upgrade.failedToGetQuote'));
      })
      .finally(() => {
        if (alive) setQuoting(false);
      });
    return () => {
      alive = false;
    };
  }, [service.id, selected && planPricingId(selected), changed]);

  async function apply() {
    if (!selected || !changed || applying) return;
    setApplying(true);
    setError('');
    try {
      const result = await api.post(`portal/services/${service.id}/change-plan`, {
        org_pricing_id: planPricingId(selected),
      }, { idempotencyKey: planKey.current });
      watchServices();
      if (result?.invoice_id) {
        navigate(`/account/invoices/${result.invoice_id}`);
        return;
      }
      onChanged();
      onClose();
    } catch (err) {
      const invoiceId = err?.detail?.invoice_id;
      if (invoiceId) {
        navigate(`/account/invoices/${invoiceId}`);
        return;
      }
      setError(formatApiError(err) || tu('upgrade.failedToApply'));
    } finally {
      setApplying(false);
    }
  }

  const upgrade = selected && current && Number(selected.price || 0) > Number(current.price || 0);

  // A downgrade can leave the account holding more snapshots than the new
  // plan covers, which starts the retention clock. Saying so here is the
  // point: a customer who finds out from an email three days later reads it
  // as us deleting their data.
  const allowance = useSnapshotAllowance();

  const snapshotShortfall = snapshotShortfallFor({
    allowance,
    current,
    next: selected,
  });
  const changeType = tu(upgrade ? 'upgrade.upgrade' : 'upgrade.downgrade');
  const last = Math.max((plans || []).length - 1, 1);
  const { leaving, close } = useOverlay(onClose, { busy: applying });

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div class=${leavingClass('mcsh-sub-scrim', leaving)} onClick=${(e) => e.target === e.currentTarget && close()}>
      <div class="mcsh-sub-plan" role="dialog" aria-modal="true">
        <div class="mcsh-sub-plan-head">
          <h3>${tu('upgrade.changePlan')}</h3>
          <button type="button" class="mcsh-sub-modal-x" onClick=${close} disabled=${applying}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-sub-plan-body">
          ${plans === null
            ? html`<div class="mcsh-sub-plan-boot"><${Spinner} size=${32} /></div>`
            : plans.length === 0
              ? html`<p class="mcsh-sub-plan-empty">${error || tu('upgrade.failedToGetQuote')}</p>`
              : html`
                  <div
                    class="mcsh-sub-plan-compare"
                    onTouchStart=${(e) => {
                      touch.current.start = e.touches[0].clientX;
                    }}
                    onTouchMove=${(e) => {
                      touch.current.end = e.touches[0].clientX;
                    }}
                    onTouchEnd=${() => {
                      // Dragging towards the start of the line goes on, in either direction of writing.
                      const delta = (touch.current.start - touch.current.end) * (document.documentElement.dir === 'rtl' ? -1 : 1);
                      if (Math.abs(delta) > 50) {
                        if (delta > 0 && idx < plans.length - 1) setIdx(idx + 1);
                        if (delta < 0 && idx > 0) setIdx(idx - 1);
                      }
                      touch.current = { start: 0, end: 0 };
                    }}
                  >
                    ${changed
                      ? html`
                          <div class="mcsh-sub-plan-pair">
                            <${PlanCard} plan=${current} tp=${tp} tu=${tu} />
                            <span class="mcsh-sub-plan-arrow"><${Icon} name="arrow-right" size=${22} /></span>
                            <${PlanCard} plan=${selected} tp=${tp} tu=${tu} />
                          </div>
                          <div class="mcsh-sub-plan-mobile">
                            <${PlanCard} plan=${selected} tp=${tp} tu=${tu} />
                            <div class="mcsh-sub-plan-dots">
                              ${plans.map(
                                (_, i) => html`
                                  <span
                                    class=${i === idx ? 'mcsh-sub-plan-dot mcsh-sub-plan-dot--on' : 'mcsh-sub-plan-dot'}
                                  ></span>
                                `,
                              )}
                            </div>
                          </div>
                        `
                      : html`<${PlanCard} plan=${current} current=${true} tp=${tp} tu=${tu} />`}
                  </div>
                  ${plans.length > 1
                    && html`
                      <p class="mcsh-sub-plan-hint">
                        <span class="mcsh-sub-plan-hint-desk">${tu('upgrade.dragSlider')}</span>
                        <span class="mcsh-sub-plan-hint-mob">${tu('upgrade.swipeToSelect')}</span>
                      </p>
                      <div class="mcsh-sub-plan-slider">
                        <div class="mcsh-sub-plan-track">
                          <div class="mcsh-sub-plan-fill" style=${`width:${(idx / last) * 100}%`}></div>
                          ${plans.map(
                            (_, i) => html`
                              <span
                                class=${i <= idx ? 'mcsh-sub-plan-tick mcsh-sub-plan-tick--on' : 'mcsh-sub-plan-tick'}
                              ></span>
                            `,
                          )}
                        </div>
                        <input
                          type="range"
                          min="0"
                          max=${plans.length - 1}
                          step="1"
                          value=${idx}
                          disabled=${applying}
                          onInput=${(e) => setIdx(Number(e.target.value))}
                        />
                        <div class="mcsh-sub-plan-rams">
                          ${plans.map((plan) => html`<span>${formatRamLabel(planRamGb(plan))}</span>`)}
                        </div>
                      </div>
                    `}
                  ${quoting
                    && html`
                      <p class="mcsh-sub-plan-quote-wait">
                        <${Icon} name="loader" size=${16} class="mcsh-spin-icon" />
                        ${tu('upgrade.calculatingPricing')}
                      </p>
                    `}
                  ${!quoting && quote && changed
                    && html`
                      <div class="mcsh-sub-plan-quote">
                        <div>
                          <span>${tu(upgrade ? 'upgrade.proratedCharge' : 'upgrade.proratedRefund')}</span>
                          <strong>
                            ${upgrade
                              ? html`<${MoneyDual} usd=${quote.due_today || quote.charge_amount} />`
                              // What the change will hand over, not the
                              // engine's gross figure: a day is withheld and
                              // the credit is capped at what was paid. It goes
                              // to the wallet, which is in dollars.
                              : money(quote.credit_estimate ?? quote.credit_amount, 'USD')}
                          </strong>
                        </div>
                        <p>${tu('upgrade.daysRemaining', { count: quote.days_remaining ?? 0 })}</p>
                      </div>
                    `}
                  ${changed && snapshotShortfall && html`
                    <p class="mcsh-sub-plan-warn">
                      ${tu('upgrade.snapshotShortfall', {
                        used: bytes(snapshotShortfall.usedBytes),
                        allowance: bytes(snapshotShortfall.allowanceBytes),
                        defaultValue:
                          'You are holding {{used}} of snapshots and this plan '
                          + 'includes {{allowance}}. You will have time to delete '
                          + 'some or add snapshot storage before anything is '
                          + 'removed, and we will email you the date. Your worlds '
                          + 'and servers are not affected.',
                      })}
                    </p>
                  `}
                  ${error && html`<p class="mcsh-sub-plan-err">${error}</p>`}
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-accent mcsh-sub-plan-go"
                    disabled=${!changed || quoting || applying || !quote}
                    onClick=${apply}
                  >
                    ${applying
                      ? tu('upgrade.applying')
                      : changed
                        ? tu('upgrade.confirmChange', { changeType })
                        : tu('upgrade.selectAPlan')}
                  </button>
                `}
        </div>
      </div>
    </div>
    <//>
    <//>
  `;
}

/**
 * The cancel dialog, shared with the Networking tab: an address is a
 * subscription too, and its detail view offers the same immediate,
 * pro-rata cancellation rather than sending the customer here to find it.
 */
export function CancelModal({ service, onClose, onCancelled }) {
  const t = useT('account');
  useDisplayCurrency();
  const [busy, setBusy] = useState(false);
  // Default on: regret tickets are real, and this turns one from an apology
  // into a restore. Opt-out rather than automatic, so somebody deliberately
  // destroying their data is not overruled.
  const [keepSnapshot, setKeepSnapshot] = useState(true);
  // Every add-on is ticked to end with the server; the ones left unticked are
  // kept on the free plan and bill on their own from then on.
  const [kept, setKept] = useState(() => new Set());
  const tv = useT('server');
  const { leaving, close } = useOverlay(onClose, { busy });
  useGlide({ root: '.mcsh-sub-cancel' });
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  const pending = subscriptionStatus(service) === 'unpaid';
  const ip = isIpService(service);
  // What cancelling returns is read ahead of the dialog (`warmCancelPreview`)
  // and again when it opens, so the promise above the button carries the
  // actual figure from the first frame.
  const found = useResource(
    cancelPreviewKey(service.id),
    () => (pending ? Promise.resolve(null) : loadCancelPreview(service)),
    { words: () => '' },
  );
  const quote = found.data;

  // The API says whether the server survives on the free plan or is torn
  // down; until the preview answers, assume the live promise (free plan).
  const fallsBackToFree = quote ? Boolean(quote.falls_back_to_free) : true;
  const addons = pending || ip ? [] : shapeCancelAddons(quote);
  const ending = new Set(addons.filter((row) => !kept.has(row.id)).map((row) => row.id));
  const ram = ramGb(service);
  const cycle = cycleOf(service);

  async function confirm() {
    setBusy(true);
    try {
      const result = await api.post(`portal/services/${service.id}/cancel`, {
        immediate: true,
        keep_snapshot: keepSnapshot,
        keep_addon_ids: fallsBackToFree ? keepAddonIds(addons, ending) : [],
      });
      // The navbar and `/servers` read what the cancel answered now, not at
      // whichever poll gets there first: a server being deleted says so in
      // both, and neither opens it.
      noteServiceCancelled(service.id, result);
      const credited = Number(result?.credit_issued || 0);
      if (credited > 0) {
        showToast(t('subscriptionDetail.refundCredited', {
          amount: money(credited, 'USD'),
          defaultValue: '{{amount}} credited to your balance.',
        }));
      }
      onCancelled();
      onClose();
    } catch (err) {
      showToast(formatApiError(err) || t('subscriptionDetail.failedCancel'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div class=${leavingClass('mcsh-sub-scrim', leaving)} onClick=${(e) => e.target === e.currentTarget && close()}>
      <div class="mcsh-sub-cancel" role="dialog" aria-modal="true">
        <div class="mcsh-sub-cancel-head">
          <div class="mcsh-sub-cancel-title">
            <span class="mcsh-sub-cancel-mark"><${Icon} name="alert-triangle" size=${22} /></span>
            <h2>${t('subscriptionDetail.cancelSubscription')}</h2>
          </div>
          <button type="button" class="mcsh-sub-modal-x" onClick=${close} disabled=${busy}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        ${pending
          ? html`<p class="mcsh-sub-cancel-lead">${t('subscriptions.cancelPendingDesc')}</p>`
          : html`
              <p class="mcsh-sub-cancel-lead">${t('subscriptionDetail.cancellingEffect')}</p>
              <div class="mcsh-sub-cancel-points">
                <div class="mcsh-sub-cancel-point">
                  <${Icon} name="check-circle" size=${16} />
                  <div>
                    <strong>${t('subscriptionDetail.proRataRefund')}</strong>
                    <p>${t('subscriptionDetail.proRataRefundDesc')}</p>
                    ${quote?.will_credit
                      && html`
                        <p class="mcsh-sub-cancel-credit">
                          ${t('subscriptionDetail.refundEstimate', {
                            amount: money(quote.credit_amount, 'USD'),
                            defaultValue: '{{amount}} will be credited.',
                          })}
                        </p>
                      `}
                  </div>
                </div>
                <div class="mcsh-sub-cancel-point mcsh-sub-cancel-point--warn">
                  <${Icon} name="alert-triangle" size=${16} />
                  <div>
                    <strong>${t(ip
                      ? 'subscriptionDetail.ipReleased'
                      : fallsBackToFree
                        ? 'subscriptionDetail.downgradedToFree'
                        : 'subscriptionDetail.serverRemoved')}</strong>
                    <p>${t(ip
                      ? 'subscriptionDetail.ipReleasedDesc'
                      : fallsBackToFree
                        ? 'subscriptionDetail.downgradedToFreeDesc'
                        : 'subscriptionDetail.serverRemovedDesc')}</p>
                  </div>
                </div>
              </div>
            `}
        <div class="mcsh-sub-cancel-plan">
          <span class="mcsh-sub-cancel-plan-icon"><${Icon} name="server" size=${16} /></span>
          <div>
            <strong>
              ${ip
                ? (service?.product_name || t('subscriptionDetail.dedicatedIp'))
                : ram === 0
                  ? t('subscriptions.externalServer')
                  : `${isolateLtr(`${formatRamLabel(ram)} GB`)} ${t('subscriptions.ram')}`}
            </strong>
            <p>${formatPrimary(cycleAmount(service))}/${t(CYCLE_NAME[cycle])}</p>
          </div>
        </div>
        ${addons.length > 0 && html`
          <fieldset class="mcsh-sub-cancel-addons">
            <legend>${tv('serverAddons.cancel.title')}</legend>
            <p class="mcsh-sub-cancel-addons__lead">
              ${fallsBackToFree ? tv('serverAddons.cancel.fallsBack') : tv('serverAddons.cancel.endWithServer')}
            </p>
            ${addons.map((row) => {
              const label = nameKey(row.kind) ? tv(nameKey(row.kind)) : row.name;
              const price = `${priceText(row.amount, 'USD')} ${tv(perKey(row.cycle))}`;
              return fallsBackToFree
                ? html`
                    <label key=${row.id} class="mcsh-sub-cancel-addon">
                      <input
                        type="checkbox"
                        checked=${ending.has(row.id)}
                        disabled=${busy}
                        onChange=${(e) => setKept((now) => {
                          const next = new Set(now);
                          if (e.target.checked) next.delete(row.id);
                          else next.add(row.id);
                          return next;
                        })}
                      />
                      <span>
                        <strong>${row.quantity > 1 ? `${label} × ${row.quantity}` : label}</strong>
                        <span class="mcsh-sub-cancel-addon__price">${price}</span>
                        <span class="mcsh-sub-cancel-addon__tick">${tv('serverAddons.cancel.tick')}</span>
                      </span>
                    </label>
                  `
                : html`
                    <p key=${row.id} class="mcsh-sub-cancel-addon mcsh-sub-cancel-addon--plain">
                      <span>
                        <strong>${row.quantity > 1 ? `${label} × ${row.quantity}` : label}</strong>
                        <span class="mcsh-sub-cancel-addon__price">${price}</span>
                      </span>
                    </p>
                  `;
            })}
            ${fallsBackToFree && ending.size < addons.length && html`
              <p class="mcsh-sub-cancel-addons__note">${tv('serverAddons.cancel.keptNote')}</p>
            `}
          </fieldset>
        `}
        ${!pending && !ip && !fallsBackToFree && html`
          <label class="mcsh-sub-cancel-keep">
            <input
              type="checkbox"
              checked=${keepSnapshot}
              onChange=${(e) => setKeepSnapshot(e.target.checked)}
              disabled=${busy}
            />
            <span>
              <strong>${t('subscriptionDetail.keepSnapshot')}</strong>
              <p>${t('subscriptionDetail.keepSnapshotDesc')}</p>
            </span>
          </label>
        `}
        <div class="mcsh-sub-cancel-actions">
          <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${close} disabled=${busy}>
            ${t('subscriptionDetail.keepPlan')}
          </button>
          <button type="button" class="mcsh-btn mcsh-sub-cancel-go" onClick=${confirm} disabled=${busy}>
            ${busy ? t('subscriptions.cancelling') : t('subscriptionDetail.cancelAndRefund')}
          </button>
        </div>
      </div>
    </div>
    <//>
    <//>
  `;
}

const STANDALONE_CYCLE = {
  monthly: 'priority.cycle.monthly',
  weekly: 'priority.cycle.weekly',
  quarterly: 'priority.cycle.quarterly',
  yearly: 'priority.cycle.yearly',
  one_time: 'priority.cycle.oneTime',
};

const STANDALONE_PER = {
  monthly: 'priority.per.monthly',
  weekly: 'priority.per.weekly',
  quarterly: 'priority.per.quarterly',
  yearly: 'priority.per.yearly',
  one_time: 'priority.per.oneTime',
};

/** What a product sold on its own is called: its product name, else the support product's. */
function standaloneTitle(service, ts) {
  return service?.product?.name || service?.product_name || ts('priority.title');
}

/** Cancels a service sold on its own at the end of the period paid for. */
function StandaloneCancelModal({ service, onClose, onCancelled }) {
  const t = useT('account');
  const ts = useT('support');
  useDisplayCurrency();
  const [busy, setBusy] = useState(false);
  const { leaving, close } = useOverlay(onClose, { busy });
  const cycle = cycleOf(service);
  const due = nextDue(service);

  async function confirm() {
    setBusy(true);
    try {
      await api.post(`portal/services/${service.id}/cancel`, { immediate: false });
      resetSupportTier();
      onCancelled();
      onClose();
    } catch (err) {
      showToast(formatApiError(err) || t('subscriptionDetail.failedCancel'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div class=${leavingClass('mcsh-sub-scrim', leaving)} onClick=${(e) => e.target === e.currentTarget && close()}>
      <div class="mcsh-sub-cancel" role="dialog" aria-modal="true" aria-labelledby="sub-cancel-title">
        <div class="mcsh-sub-cancel-head">
          <div class="mcsh-sub-cancel-title">
            <span class="mcsh-sub-cancel-mark"><${Icon} name="alert-triangle" size=${22} /></span>
            <h2 id="sub-cancel-title">${t('subscriptionDetail.cancelSubscription')}</h2>
          </div>
          <button type="button" class="mcsh-sub-modal-x" onClick=${close} disabled=${busy} aria-label=${ts('thread.close')}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <p class="mcsh-sub-cancel-lead">
          ${due
            ? ts('priority.cancelLead', { date: shortDate(due) })
            : ts('priority.cancelLeadNoDate')}
        </p>
        <div class="mcsh-sub-cancel-plan">
          <span class="mcsh-sub-cancel-plan-icon"><${Icon} name="life-buoy" size=${16} /></span>
          <div>
            <strong>${standaloneTitle(service, ts)}</strong>
            <p>${formatPrimary(cycleAmount(service))} ${cycle === 'one_time' ? '' : ts(STANDALONE_PER[cycle])}</p>
          </div>
        </div>
        <div class="mcsh-sub-cancel-actions">
          <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${close} disabled=${busy}>
            ${ts('priority.keepIt')}
          </button>
          <button type="button" class="mcsh-btn mcsh-sub-cancel-go" onClick=${confirm} disabled=${busy}>
            ${busy ? t('subscriptions.cancelling') : ts('priority.cancelAtEnd')}
          </button>
        </div>
      </div>
    </div>
    <//>
    <//>
  `;
}

/** The invoices behind a service sold on its own, or an add-on. */
function RelatedInvoices({ invoices, t }) {
  if (!invoices.length) return null;
  return html`
    <section class="mcsh-sub-card">
      <div class="mcsh-sub-card-head">
        <span class="mcsh-sub-card-mark"><${Icon} name="file-text" size=${16} /></span>
        <h2>${t('subscriptionDetail.relatedInvoices')}</h2>
        <span class="mcsh-sub-count">${invoices.length}</span>
      </div>
      <div class="mcsh-sub-invs">
        ${invoices.map((invoice) => {
          const href = `/account/invoices/${invoice.id}`;
          const st = invoiceStatus(invoice);
          return html`
            <a class="mcsh-sub-inv" key=${invoice.id} href=${href} onClick=${go(href)}>
              <div class="mcsh-sub-inv-left">
                <span class=${INVOICE_ICON[st] || INVOICE_ICON.cancelled}>
                  <${Icon} name="credit-card" size=${16} />
                </span>
                <div>
                  <div class="mcsh-sub-inv-title">
                    <strong>${invoiceNumber(invoice)}</strong>
                    <span class=${INVOICE_PILL[st] || INVOICE_PILL.cancelled}>
                      ${t(INVOICE_LABEL[st] || INVOICE_LABEL.cancelled)}
                    </span>
                  </div>
                  <p>${shortDate(invoice.created_at)}</p>
                </div>
              </div>
              <div class="mcsh-sub-inv-right">
                <strong>${money(invoiceAmount(invoice), invoice.currency || 'USD')}</strong>
                <${Icon} name="chevron-right" size=${16} />
              </div>
            </a>
          `;
        })}
      </div>
    </section>
  `;
}

/**
 * A service sold on its own (Priority Support): no server, no plan sizes, no
 * plan change. It shows what it costs, when it renews, the invoices behind it
 * and how to stop it.
 */
function StandaloneDetail({ service, invoices, load }) {
  const t = useT('account');
  const ts = useT('support');
  useDisplayCurrency();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = subscriptionStatus(service);
  const active = isActive(service);
  const cycle = cycleOf(service);
  const due = nextDue(service);
  const away = daysUntil(due);
  const ending = active && Boolean(service.ends_at_term_end) && Boolean(service.termination_date);
  const title = standaloneTitle(service, ts);
  const facts = [
    [t('subscriptionDetail.billingCycle'), ts(STANDALONE_CYCLE[cycle])],
    cycle !== 'one_time' && [
      t('subscriptionDetail.monthlyEquivalent'),
      `${formatPrimary(monthlyEquivalent(service))}${t('subscriptionDetail.perMonthShort')}`,
    ],
    [t('subscriptionDetail.created'), shortDate(service.created_at)],
    activatedAt(service) && [t('subscriptionDetail.activated'), shortDate(activatedAt(service))],
    service.cancelled_at && [t('subscriptionDetail.cancelled'), shortDate(service.cancelled_at)],
  ].filter(Boolean);

  async function keep() {
    setBusy(true);
    try {
      await api.post(`portal/services/${service.id}/keep`, {});
      resetSupportTier();
      await load();
    } catch (err) {
      showToast(formatApiError(err) || ts('priority.keepFailed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="mcsh-sub">
      <div class="mcsh-sub-top">
        <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
          <a class="mcsh-acct-back" href="/account" onClick=${go('/account')}>
            <${Icon} name="chevron-left" size=${16} />
            <span>${t('subscriptionDetail.backToAccount')}</span>
          </a>
          <div class="mcsh-sub-title-row">
            <div class="mcsh-sub-title-main">
              <div class=${active ? 'mcsh-sub-mark mcsh-sub-mark--on' : 'mcsh-sub-mark'}>
                <${Icon} name="life-buoy" size=${28} />
              </div>
              <div>
                <div class="mcsh-sub-title-line">
                  <h1>${title}</h1>
                  <span class=${STATUS_PILL[status] || STATUS_PILL.cancelled}>
                    <span class="mcsh-sub-pill-dot"></span>
                    ${t(STATUS_LABEL[status] || STATUS_LABEL.cancelled)}
                  </span>
                </div>
                <p class="mcsh-sub-subline">
                  ${ts(STANDALONE_CYCLE[cycle])} ${t('subscriptions.billing')} · ${t('subscriptionDetail.subscriptionNumber', { id: service.id })}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div class="mcsh-sub-heroes">
          <div class="mcsh-sub-hero mcsh-sub-hero--price">
            <p class="mcsh-sub-hero-kicker">${t('subscriptionDetail.cyclePrice', { cycle: ts(STANDALONE_CYCLE[cycle]) })}</p>
            <p class="mcsh-sub-hero-value"><${MoneyDual} usd=${cycleAmount(service)} /></p>
            <p class="mcsh-sub-hero-hint">${ts(STANDALONE_PER[cycle])}</p>
          </div>
          <div class="mcsh-sub-hero">
            <p class="mcsh-sub-hero-kicker">${ending ? ts('priority.factEnds') : t('subscriptionDetail.nextBilling')}</p>
            ${due || ending
              ? html`
                  <p class="mcsh-sub-hero-value mcsh-sub-hero-value--sm">${shortDate(ending ? service.termination_date : due)}</p>
                  <p class="mcsh-sub-hero-hint">${t('subscriptionDetail.daysAway', { count: daysUntil(ending ? service.termination_date : due) ?? away ?? 0 })}</p>
                `
              : html`<p class="mcsh-sub-hero-value mcsh-sub-hero-value--muted">${t('subscriptionDetail.notAvailable')}</p>`}
          </div>
          <div class="mcsh-sub-hero">
            <p class="mcsh-sub-hero-kicker">${ts('priority.covers')}</p>
            <p class="mcsh-sub-hero-value mcsh-sub-hero-value--sm">${ts('priority.coversValue')}</p>
            <p class="mcsh-sub-hero-hint">${ts('priority.coversHint')}</p>
          </div>
        </div>

        <div class="mcsh-sub-grid">
          <div class="mcsh-sub-main">
            <section class="mcsh-sub-card">
              <div class="mcsh-sub-card-head">
                <span class="mcsh-sub-card-mark"><${Icon} name="life-buoy" size=${16} /></span>
                <h2>${t('subscriptionDetail.planDetails')}</h2>
              </div>
              <div class="mcsh-sub-card-body">
                ${facts.map(([label, value], i) => html`
                  <${Fact} key=${label} label=${label} value=${value} last=${i === facts.length - 1} />
                `)}
              </div>
            </section>

            <${RelatedInvoices} invoices=${invoices} t=${t} />
          </div>

          <aside class="mcsh-sub-side">
            <section class="mcsh-sub-side-card">
              <h3>${t('subscriptionDetail.quickActions')}</h3>
              <${ActionRow} icon="life-buoy" label=${ts('priority.title')} href="/support/priority" />
              <${ActionRow} icon="message-square" label=${ts('hub.openATicket')} href="/support/new" />
              <${ActionRow}
                icon="wallet"
                label=${t('subscriptionDetail.manageWallet')}
                onClick=${() => openWallet()}
              />
              <${ActionRow} icon="file-text" label=${t('subscriptionDetail.allInvoices')} href="/account/invoices" />
            </section>

            ${ending
              && html`
                <section class="mcsh-sub-side-card">
                  <h3>${ts('priority.endsOn', { date: shortDate(service.termination_date) })}</h3>
                  <p class="mcsh-sub-ended-copy">${ts('priority.endsBody')}</p>
                  <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-sub-ended-btn" onClick=${keep} disabled=${busy}>
                    ${ts('priority.keepIt')}
                  </button>
                </section>
              `}

            ${!ending && canCancel(service)
              && html`
                <section class="mcsh-sub-danger">
                  <h3>${t('subscriptionDetail.dangerZone')}</h3>
                  <p>${ts('priority.cancelDesc')}</p>
                  <button type="button" class="mcsh-sub-danger-btn" onClick=${() => setCancelOpen(true)}>
                    <${Icon} name="ban" size=${16} />
                    ${t('subscriptionDetail.cancelSubscription')}
                  </button>
                </section>
              `}

            ${status === 'cancelled'
              && html`
                <section class="mcsh-sub-side-card">
                  <h3>${t('subscriptionDetail.subscriptionEnded')}</h3>
                  <p class="mcsh-sub-ended-copy">${ts('priority.endedBody')}</p>
                  <a class="mcsh-btn mcsh-btn-accent mcsh-sub-ended-btn" href="/support/priority" onClick=${go('/support/priority')}>
                    ${ts('priority.howItWorks')}
                  </a>
                </section>
              `}
          </aside>
        </div>
      </div>

      ${cancelOpen
        && html`
          <${StandaloneCancelModal}
            service=${service}
            onClose=${() => setCancelOpen(false)}
            onCancelled=${() => load().catch(() => {})}
          />
        `}
    </div>
  `;
}

const ADDON_ICON = { container_cpu: 'cpu', container_auto_backups: 'archive', server_management: 'wrench' };

/**
 * A server add-on (extra CPU, automatic backups, Server Management): no plan
 * sizes and no plan change. It shows what it costs, when it renews with its
 * server, the invoices behind it, and how to stop or keep it.
 */
function AddonDetail({ service, invoices, load, services }) {
  const t = useT('account');
  const ts = useT('support');
  const tv = useT('server');
  useDisplayCurrency();
  const status = subscriptionStatus(service);
  const active = isActive(service);
  const cycle = cycleOf(service);
  const due = nextDue(service);
  const ending = active && Boolean(service.ends_at_term_end) && Boolean(service.termination_date);
  // Our name for a kind we know, so the page says "Daily snapshots" whatever the product is called.
  const { name, server, serverRow } = addonRowParts(service, services, serviceName, (kind) => (nameKey(kind) ? tv(nameKey(kind)) : null));
  const title = server ? t('subscriptions.addonFor', { name, server }) : name;
  const serverUuid = addonServerUuid(service, services, panelUuid);
  const actions = useAddonActions({ uuid: serverUuid, onDone: () => load() });
  const serverHref = serverUuid ? `/servers/${encodeURIComponent(serverUuid)}` : null;
  const icon = ADDON_ICON[addonKind(service)] || 'plus-circle';
  const managed = addonKind(service) === 'server_management' && active && serverRow;
  const facts = [
    server && [t('addon.server'), server],
    [t('subscriptionDetail.billingCycle'), ts(STANDALONE_CYCLE[cycle])],
    [
      t('subscriptionDetail.monthlyEquivalent'),
      `${formatPrimary(monthlyEquivalent(service))}${t('subscriptionDetail.perMonthShort')}`,
    ],
    [t('subscriptionDetail.created'), shortDate(service.created_at)],
    activatedAt(service) && [t('subscriptionDetail.activated'), shortDate(activatedAt(service))],
    service.cancelled_at && [t('subscriptionDetail.cancelled'), shortDate(service.cancelled_at)],
  ].filter(Boolean);
  const busy = actions.busyId === service.id;
  const ref = { id: service.id, name, due: ending ? service.termination_date : due, pending: status === 'unpaid' };

  return html`
    <div class="mcsh-sub">
      ${actions.modal}
      <div class="mcsh-sub-top">
        <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
          <a class="mcsh-acct-back" href="/account" onClick=${go('/account')}>
            <${Icon} name="chevron-left" size=${16} />
            <span>${t('subscriptionDetail.backToAccount')}</span>
          </a>
          <div class="mcsh-sub-title-row">
            <div class="mcsh-sub-title-main">
              <div class=${active ? 'mcsh-sub-mark mcsh-sub-mark--on' : 'mcsh-sub-mark'}>
                <${Icon} name=${icon} size=${28} />
              </div>
              <div>
                <div class="mcsh-sub-title-line">
                  <h1>${title}</h1>
                  <span class=${STATUS_PILL[status] || STATUS_PILL.cancelled}>
                    <span class="mcsh-sub-pill-dot"></span>
                    ${t(STATUS_LABEL[status] || STATUS_LABEL.cancelled)}
                  </span>
                </div>
                <p class="mcsh-sub-subline">
                  ${ts(STANDALONE_CYCLE[cycle])} ${t('subscriptions.billing')} · ${t('subscriptionDetail.subscriptionNumber', { id: service.id })}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div class="mcsh-sub-heroes">
          <div class="mcsh-sub-hero mcsh-sub-hero--price">
            <p class="mcsh-sub-hero-kicker">${t('subscriptionDetail.cyclePrice', { cycle: ts(STANDALONE_CYCLE[cycle]) })}</p>
            <p class="mcsh-sub-hero-value"><${MoneyDual} usd=${cycleAmount(service)} /></p>
            <p class="mcsh-sub-hero-hint">${ts(STANDALONE_PER[cycle])}</p>
          </div>
          <div class="mcsh-sub-hero">
            <p class="mcsh-sub-hero-kicker">${ending ? t('addon.endsLabel') : t('subscriptionDetail.nextBilling')}</p>
            ${due || ending
              ? html`
                  <p class="mcsh-sub-hero-value mcsh-sub-hero-value--sm">${shortDate(ending ? service.termination_date : due)}</p>
                  <p class="mcsh-sub-hero-hint">${t('subscriptionDetail.daysAway', { count: daysUntil(ending ? service.termination_date : due) ?? 0 })}</p>
                `
              : html`<p class="mcsh-sub-hero-value mcsh-sub-hero-value--muted">${t('subscriptionDetail.notAvailable')}</p>`}
          </div>
          <div class="mcsh-sub-hero">
            <p class="mcsh-sub-hero-kicker">${t('addon.server')}</p>
            <p class="mcsh-sub-hero-value mcsh-sub-hero-value--sm">${server || t('subscriptionDetail.notAvailable')}</p>
            <p class="mcsh-sub-hero-hint">${service.config?.billing === 'own' ? t('addon.billsOwn') : t('addon.renewsWithServer')}</p>
          </div>
        </div>

        <div class="mcsh-sub-grid">
          <div class="mcsh-sub-main">
            <section class="mcsh-sub-card">
              <div class="mcsh-sub-card-head">
                <span class="mcsh-sub-card-mark"><${Icon} name=${icon} size=${16} /></span>
                <h2>${t('subscriptionDetail.planDetails')}</h2>
              </div>
              <div class="mcsh-sub-card-body">
                ${facts.map(([label, value], i) => html`
                  <${Fact} key=${label} label=${label} value=${value} last=${i === facts.length - 1} />
                `)}
              </div>
            </section>
            <${RelatedInvoices} invoices=${invoices} t=${t} />
          </div>

          <aside class="mcsh-sub-side">
            <section class="mcsh-sub-side-card">
              <h3>${t('subscriptionDetail.quickActions')}</h3>
              ${serverHref && html`<${ActionRow} icon="server" label=${t('addon.openServer')} href=${serverHref} />`}
              ${managed && html`
                <${ActionRow}
                  icon="message-square"
                  label=${t('addon.requestPlugins')}
                  href=${`/support/new?template=managed&service=${serverRow.id}`}
                />
              `}
              <${ActionRow} icon="wallet" label=${t('subscriptionDetail.manageWallet')} onClick=${() => openWallet()} />
              <${ActionRow} icon="file-text" label=${t('subscriptionDetail.allInvoices')} href="/account/invoices" />
            </section>

            ${ending && html`
              <section class="mcsh-sub-side-card">
                <h3>${t('addon.endsOn', { date: shortDate(service.termination_date) })}</h3>
                <p class="mcsh-sub-ended-copy">${t('addon.endsBody')}</p>
                <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-sub-ended-btn" onClick=${() => actions.keep(ref)} disabled=${busy}>
                  ${tv('upgrades.keep')}
                </button>
              </section>
            `}

            ${!ending && canCancel(service) && html`
              <section class="mcsh-sub-danger">
                <h3>${t('subscriptionDetail.dangerZone')}</h3>
                <p>${t('addon.cancelDesc')}</p>
                <button type="button" class="mcsh-sub-danger-btn" onClick=${() => actions.cancel(ref)} disabled=${busy}>
                  <${Icon} name="ban" size=${16} />
                  ${t('addon.cancelButton')}
                </button>
              </section>
            `}

            ${status === 'cancelled' && html`
              <section class="mcsh-sub-side-card">
                <h3>${t('subscriptionDetail.subscriptionEnded')}</h3>
                <p class="mcsh-sub-ended-copy">${t('addon.endedBody')}</p>
                ${serverHref && html`
                  <a class="mcsh-btn mcsh-btn-accent mcsh-sub-ended-btn" href=${serverHref} onClick=${go(serverHref)}>
                    ${t('addon.openServer')}
                  </a>
                `}
              </section>
            `}
          </aside>
        </div>
      </div>
    </div>
  `;
}

const subscriptionKey = (id) => `subscription:${id}`;

/** The subscription and the invoices that belong to it, read together. */
const loadSubscription = (id) => Promise.all([
  api.get(`portal/services/${id}`),
  api.get('portal/invoices', { query: { limit: 200 } }).catch(() => []),
]).then(([svc, inv]) => {
  // This row is newer than the shared list's copy of it, so hand it over
  // rather than let the navbar wait for its own poll to catch up.
  mergeService(svc);
  return { service: svc, invoices: asList(inv).filter((row) => invoiceBelongsTo(row, svc.id)) };
});

/** Read a subscription ahead of its page, so a press on a link to it finds it. */
export function warmSubscription(id) {
  return warm(subscriptionKey(id), () => loadSubscription(id));
}

export function SubscriptionDetailPage({ subscriptionId }) {
  const t = useT('account');
  useDisplayCurrency();
  // A page seen before draws what it knew and asks again behind it.
  const found = useResource(subscriptionKey(subscriptionId), () => loadSubscription(subscriptionId), { words: (err) => err });
  const service = found.data ? found.data.service : null;
  const invoices = found.data ? found.data.invoices : [];
  const { items: allServices } = useServices({ poll: false });
  const [planOpen, setPlanOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const gone = !found.data && found.error?.status === 404;
  const missing = !found.data && Boolean(found.error) && !gone;

  const load = () => found.reload();

  useEffect(() => {
    if (gone) navigate('/account');
  }, [gone]);

  // The dialogs this page opens read what they show ahead of the press.
  const serviceId = service ? service.id : null;
  useEffect(() => {
    if (!service || isStandaloneService(service) || isServerAddonService(service)) return;
    if (isActive(service)) warmPlans(service);
    if (canCancel(service)) warmCancelPreview(service);
  }, [serviceId]);

  if (missing || gone) return null;
  if (!service) {
    return html`
      <div class="mcsh-sub mcsh-sub-boot">
        <${Spinner} size=${40} />
      </div>
    `;
  }

  if (isStandaloneService(service)) {
    return html`<${StandaloneDetail} service=${service} invoices=${invoices} load=${() => load()} />`;
  }

  if (isServerAddonService(service)) {
    return html`<${AddonDetail} service=${service} invoices=${invoices} load=${() => load()} services=${allServices} />`;
  }

  const status = subscriptionStatus(service);
  const active = isActive(service);
  const pending = status === 'unpaid';
  const cancelled = status === 'cancelled';
  const cycle = cycleOf(service);
  const ram = ramGb(service);
  const storage = storageGb(service);
  const vcpu = vcpuCount(service);
  const due = nextDue(service);
  const away = daysUntil(due);
  const uuid = panelUuid(service);
  // Named, but not linked, while it is being deleted: the panel is closed.
  const deleting = isBeingDeleted(service);
  const serverHref = uuid && !deleting ? `/servers/${uuid}` : null;
  const serverLabel = service.resource?.label || service.hostname || (uuid ? `#${String(uuid).slice(0, 8)}` : '');
  const title = ram === 0
    ? t('subscriptions.externalServer')
    : t('subscriptions.ramPlan', { ram: formatRamLabel(ram) });
  const pendingPlan = service.pending_plan_change && typeof service.pending_plan_change === 'object'
    ? service.pending_plan_change
    : null;

  async function cancelPendingPlan() {
    try {
      await api.post(`portal/services/${service.id}/cancel-plan-change`, {});
      showToast(t('subscriptionDetail.planChangeCancelled'));
      await load();
    } catch (err) {
      showToast(formatApiError(err) || tu('upgrade.failedToApply'));
    }
  }

  return html`
    <div class="mcsh-sub">
      <div class="mcsh-sub-top">
        <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
          <a class="mcsh-acct-back" href="/account" onClick=${go('/account')}>
            <${Icon} name="chevron-left" size=${16} />
            <span>${t('subscriptionDetail.backToAccount')}</span>
          </a>
          <div class="mcsh-sub-title-row">
            <div class="mcsh-sub-title-main">
              <div class=${active ? 'mcsh-sub-mark mcsh-sub-mark--on' : 'mcsh-sub-mark'}>
                <${Icon} name="server" size=${28} />
              </div>
              <div>
                <div class="mcsh-sub-title-line">
                  <h1>${title}</h1>
                  <span class=${STATUS_PILL[status] || STATUS_PILL.cancelled}>
                    <span class="mcsh-sub-pill-dot"></span>
                    ${t(STATUS_LABEL[status] || STATUS_LABEL.cancelled)}
                  </span>
                </div>
                <p class="mcsh-sub-subline">
                  ${t(CYCLE_WORD[cycle])} ${t('subscriptions.billing')} · ${t('subscriptionDetail.subscriptionNumber', { id: service.id })}
                </p>
              </div>
            </div>
            ${active
              && html`
                <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-sub-change" onClick=${() => setPlanOpen(true)}>
                  <${Icon} name="arrow-up-down" size=${16} />
                  ${t('subscriptionDetail.changePlan')}
                </button>
              `}
          </div>
        </div>
      </div>

      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div class="mcsh-sub-heroes">
          <div class="mcsh-sub-hero mcsh-sub-hero--price">
            <p class="mcsh-sub-hero-kicker">${t('subscriptionDetail.cyclePrice', { cycle: t(CYCLE_WORD[cycle]) })}</p>
            <p class="mcsh-sub-hero-value"><${MoneyDual} usd=${cycleAmount(service)} /></p>
            <p class="mcsh-sub-hero-hint">${t(CYCLE_PER[cycle])}</p>
          </div>
          <div class="mcsh-sub-hero">
            <p class="mcsh-sub-hero-kicker">${t('subscriptionDetail.nextBilling')}</p>
            ${due
              ? html`
                  <p class="mcsh-sub-hero-value mcsh-sub-hero-value--sm">${shortDate(due)}</p>
                  <p class="mcsh-sub-hero-hint">${t('subscriptionDetail.daysAway', { count: away ?? 0 })}</p>
                `
              : html`<p class="mcsh-sub-hero-value mcsh-sub-hero-value--muted">${t('subscriptionDetail.notAvailable')}</p>`}
          </div>
          <div class="mcsh-sub-hero">
            <p class="mcsh-sub-hero-kicker">${t('subscriptionDetail.server')}</p>
            ${serverHref
              ? html`
                  <a class="mcsh-sub-hero-server" href=${serverHref} onClick=${go(serverHref)}>
                    <span>${serverLabel}</span>
                    <${Icon} name="arrow-up-right" size=${14} />
                  </a>
                `
              : deleting && serverLabel
                ? html`<p class="mcsh-sub-hero-value mcsh-sub-hero-value--sm">${serverLabel}</p>`
                : html`<p class="mcsh-sub-hero-value mcsh-sub-hero-value--muted">${t('subscriptionDetail.unlinked')}</p>`}
            <p class="mcsh-sub-hero-hint">
              ${deleting ? serviceState(service, t).label : t('subscriptionDetail.linkedServer')}
            </p>
          </div>
        </div>

        ${pendingPlan && html`
          <div class="mcsh-inv-banner mcsh-inv-banner--warn" style="margin: 1rem 0">
            <span class="mcsh-inv-banner-icon mcsh-inv-banner-icon--warn">
              <${Icon} name="alert-triangle" size=${16} />
            </span>
            <div class="mcsh-inv-banner-body">
              <p class="mcsh-inv-banner-title">${t('subscriptionDetail.planChangePending')}</p>
              <p class="mcsh-inv-banner-copy">${t('subscriptionDetail.planChangePendingDesc')}</p>
            </div>
            ${pendingPlan.invoice_id && html`
              <a
                class="mcsh-btn mcsh-btn-accent"
                href=${`/account/invoices/${pendingPlan.invoice_id}`}
                onClick=${go(`/account/invoices/${pendingPlan.invoice_id}`)}
              >${t('invoices.payNow')}</a>
            `}
            <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${cancelPendingPlan}>
              ${t('subscriptionDetail.cancelChange')}
            </button>
          </div>
        `}

        <div class="mcsh-sub-grid">
          <div class="mcsh-sub-main">
            <section class="mcsh-sub-card">
              <div class="mcsh-sub-card-head">
                <span class="mcsh-sub-card-mark"><${Icon} name="server" size=${16} /></span>
                <h2>${t('subscriptionDetail.planDetails')}</h2>
              </div>
              <div class="mcsh-sub-card-body">
                ${ram > 0
                  && html`
                    <div class="mcsh-sub-specs">
                      <div class="mcsh-sub-spec">
                        <${Icon} name="memory" size=${20} />
                        <strong>${isolateLtr(`${formatRamLabel(ram)} GB`)}</strong>
                        <span>${t('subscriptions.ram')}</span>
                      </div>
                      <div class="mcsh-sub-spec">
                        <${Icon} name="hard-drive" size=${20} />
                        <strong>${isolateLtr(`${formatRamLabel(storage)} GB`)}</strong>
                        <span>${t('subscriptions.storage')}</span>
                      </div>
                      <div class="mcsh-sub-spec">
                        <${Icon} name="cpu" size=${20} />
                        <strong>${vcpu * 100}%</strong>
                        <span>${t('subscriptions.cpu')}</span>
                      </div>
                    </div>
                  `}
                <${Fact} label=${t('subscriptionDetail.billingCycle')} value=${t(CYCLE_WORD[cycle])} />
                <${Fact}
                  label=${t('subscriptionDetail.monthlyEquivalent')}
                  value=${`${formatPrimary(monthlyEquivalent(service))}${t('subscriptionDetail.perMonthShort')}`}
                />
                <${Fact} label=${t('subscriptionDetail.created')} value=${shortDate(service.created_at)} />
                ${activatedAt(service)
                  && html`<${Fact} label=${t('subscriptionDetail.activated')} value=${shortDate(activatedAt(service))} />`}
                ${service.cancelled_at
                  && html`<${Fact} label=${t('subscriptionDetail.cancelled')} value=${shortDate(service.cancelled_at)} />`}
                ${service.grace_period_ends
                  && html`<${Fact} label=${t('subscriptionDetail.gracePeriodEnds')} value=${shortDate(service.grace_period_ends)} />`}
                ${serverHref
                  && html`
                    <${Fact}
                      last
                      label=${t('subscriptionDetail.linkedServerLabel')}
                      value=${html`
                        <a class="mcsh-sub-fact-link" href=${serverHref} onClick=${go(serverHref)}>
                          <${Icon} name="server" size=${14} />
                          ${t('subscriptionDetail.server')} ${serverLabel}
                        </a>
                      `}
                    />
                  `}
              </div>
            </section>

            ${invoices.length > 0
              && html`
                <section class="mcsh-sub-card">
                  <div class="mcsh-sub-card-head">
                    <span class="mcsh-sub-card-mark"><${Icon} name="file-text" size=${16} /></span>
                    <h2>${t('subscriptionDetail.relatedInvoices')}</h2>
                    <span class="mcsh-sub-count">${invoices.length}</span>
                  </div>
                  <div class="mcsh-sub-invs">
                    ${invoices.map((invoice) => {
                      const href = `/account/invoices/${invoice.id}`;
                      const st = invoiceStatus(invoice);
                      return html`
                        <a class="mcsh-sub-inv" key=${invoice.id} href=${href} onClick=${go(href)}>
                          <div class="mcsh-sub-inv-left">
                            <span class=${INVOICE_ICON[st] || INVOICE_ICON.cancelled}>
                              <${Icon} name="credit-card" size=${16} />
                            </span>
                            <div>
                              <div class="mcsh-sub-inv-title">
                                <strong>${invoiceNumber(invoice)}</strong>
                                <span class=${INVOICE_PILL[st] || INVOICE_PILL.cancelled}>
                                  ${t(INVOICE_LABEL[st] || INVOICE_LABEL.cancelled)}
                                </span>
                              </div>
                              <p>${shortDate(invoice.created_at)}</p>
                            </div>
                          </div>
                          <div class="mcsh-sub-inv-right">
                            <strong>${money(invoiceAmount(invoice), invoice.currency || 'USD')}</strong>
                            <${Icon} name="chevron-right" size=${16} />
                          </div>
                        </a>
                      `;
                    })}
                  </div>
                </section>
              `}
          </div>

          <aside class="mcsh-sub-side">
            <section class="mcsh-sub-side-card">
              <h3>${t('subscriptionDetail.quickActions')}</h3>
              ${active
                && html`
                  <${ActionRow}
                    icon="arrow-up-down"
                    label=${t('subscriptionDetail.changePlan')}
                    onClick=${() => setPlanOpen(true)}
                    button="mcsh-sub-action mcsh-sub-action-change"
                  />
                `}
              ${serverHref
                && html`
                  <${ActionRow} icon="server" label=${t('subscriptionDetail.goToServer')} href=${serverHref} />
                `}
              <${ActionRow}
                icon="wallet"
                label=${t('subscriptionDetail.manageWallet')}
                onClick=${() => openWallet()}
              />
              <${ActionRow} icon="file-text" label=${t('subscriptionDetail.allInvoices')} href="/account/invoices" />
            </section>

            ${canCancel(service)
              && html`
                <section class="mcsh-sub-danger">
                  <h3>${t('subscriptionDetail.dangerZone')}</h3>
                  <p>
                    ${t(
                      active
                        ? (isIpService(service)
                          ? 'subscriptionDetail.cancelRefundIpDesc'
                          : 'subscriptionDetail.cancelRefundActiveDesc')
                        : pending
                          ? 'subscriptionDetail.cancelPendingDesc'
                          : 'subscriptionDetail.cancelSuspendedDesc',
                    )}
                  </p>
                  <button type="button" class="mcsh-sub-danger-btn" onClick=${() => setCancelOpen(true)}>
                    <${Icon} name="ban" size=${16} />
                    ${t('subscriptionDetail.cancelSubscription')}
                  </button>
                </section>
              `}

            ${!canCancel(service) && isFreeServer(service) && !cancelled
              && html`
                <section class="mcsh-sub-side-card">
                  <h3>${t('subscriptionDetail.freeServerTitle')}</h3>
                  <p>${t('subscriptionDetail.freeServerDesc')}</p>
                  ${serverHref
                    && html`
                      <a class="mcsh-btn mcsh-btn-ghost" href=${serverHref} onClick=${go(serverHref)}>
                        ${t('subscriptionDetail.openDashboard')}
                      </a>
                    `}
                </section>
              `}

            ${cancelled
              && html`
                <section class="mcsh-sub-side-card">
                  <h3>${t('subscriptionDetail.subscriptionEnded')}</h3>
                  <p class="mcsh-sub-ended-copy">${t('subscriptionDetail.subscriptionEndedDesc')}</p>
                  <a class="mcsh-btn mcsh-btn-accent mcsh-sub-ended-btn" href="/products" onClick=${go('/products')}>
                    <${Icon} name="zap" size=${16} />
                    ${t('subscriptionDetail.browsePlans')}
                  </a>
                </section>
              `}
          </aside>
        </div>
      </div>

      ${cancelOpen
        && html`
          <${CancelModal}
            service=${service}
            onClose=${() => setCancelOpen(false)}
            onCancelled=${() => load().catch(() => {})}
          />
        `}
      ${planOpen
        && html`
          <${ChangePlanModal}
            service=${service}
            onClose=${() => setPlanOpen(false)}
            onChanged=${() => load().catch(() => {})}
          />
        `}
    </div>
  `;
}
