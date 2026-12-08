/**
 * What can happen to an order, on the staff order page.
 *
 * `LifecyclePanel` is the plan and its renewal. It shows the facts, a pending
 * upgrade when one is waiting for payment, and the two moves that keep the
 * service running: "Change plan…" (a dialog that prices the move before it is
 * confirmed) and "Move due date…". `TerminatePanel` is the danger zone that
 * ends it: cancel at term end, cancel now, and the admin-only termination
 * that credits nothing. Every one confirms with a sentence naming the server
 * and the money; the irreversible ones type the hostname back. `ServiceNotes`
 * sits beside them.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { can, readsInvoices } from '../lib/staff-view.js';
import { showToast } from './toast.js';
import { SkeletonRows } from './skeleton.js';
import { PRORATED_HELP } from './staff-invoice-actions.js';
import {
  Button,
  Callout,
  Checkbox,
  DangerRow,
  DangerZone,
  EmptyState,
  Facts,
  Field,
  Link,
  LoadError,
  Panel,
  PickField,
  ReasonField,
  StaffModal,
  StatusPill,
  TextArea,
  TextInput,
  ago,
  dateOnly,
  describe,
  humanize,
  money,
  needsRole,
  useLoad,
  when,
} from './staff-ui.js';

const html = htm.bind(h);

const ENDED = ['terminated', 'pending_termination'];

/** The name staff call the order by: the hostname, else the product, else its number. */
export function orderName(order) {
  return order?.hostname || order?.product_name || `order #${order?.id}`;
}

/** `monthly` → "/mo": the suffix after a price. */
function cycleSuffix(cycle) {
  return { monthly: '/mo', weekly: '/wk', quarterly: '/qtr', annually: '/yr', yearly: '/yr', hourly: '/hr' }[String(cycle || '').toLowerCase()] || '';
}

function plural(n, word) {
  return `${n} ${word}${Number(n) === 1 ? '' : 's'}`;
}

/**
 * A checkbox inside a confirm body. The body is rendered once, so the box is
 * uncontrolled and writes into `holder.value` the way `ReasonField` does.
 */
function HolderCheck({ holder, label, description }) {
  return html`<${Checkbox} checked=${holder.value} onChange=${(v) => { holder.value = v; }} label=${label} description=${description} />`;
}

// --- change plan -----------------------------------------------------------------

const FIRST_TERM_HELP = 'This service pays nothing today, so nothing is prorated: the upgrade is one whole term at the full price, and the term starts on the day the invoice is paid.';

/** Prices a move to another plan of the same cycle, then asks for it. */
function PlanChangeModal({ order, canBill, onClose, onDone, confirmDialog }) {
  const options = useLoad(() => staffApi.get(`staff/services/${order.id}/plan-options`), [order.id]);
  const [pricingId, setPricingId] = useState('');
  const [busy, setBusy] = useState(false);
  const preview = useLoad(() => (pricingId ? staffApi.get(`staff/services/${order.id}/plan-preview?org_pricing_id=${pricingId}`) : Promise.resolve(null)), [order.id, pricingId]);

  const opts = (options.data?.options || []).filter((o) => !o.is_current);
  const p = preview.data;
  const name = orderName(order);
  const target = p ? `${p.product_name}${p.plan_name ? ` · ${p.plan_name}` : ''}` : '';

  // A service that pays nothing today (the free plan) buys one whole term at the full price: `first_period`.
  const raised = !p ? '' : p.first_period
    ? `one whole term of ${plural(p.days_in_cycle, 'day')}, which starts on the day it is paid`
    : `the ${plural(p.days_remaining, 'day')} left in the term`;
  const consequence = !p ? '' : p.change_type === 'upgrade'
    ? `An invoice for ${money(p.due_today, p.currency)} is raised for ${raised}; ${name} moves to ${target} once it is paid.`
    : p.change_type === 'downgrade'
      ? `${name} moves to ${target} now${p.credit_will_be_issued ? ` and ${money(p.credit_estimate, p.currency)} is credited to the wallet` : ''}.`
      : `Same price: ${name} moves to ${target} now.`;

  const apply = async () => {
    if (!p || !canBill) return;
    const ok = !confirmDialog || await confirmDialog({
      title: `Change ${name} to ${target}?`,
      body: html`<p>${consequence}</p>${p.change_type === 'upgrade' ? html`<p class="mcsh-sm">The customer is emailed the invoice now; nothing changes until it is paid.</p>` : ''}`,
      confirmLabel: p.change_type === 'upgrade' ? `Raise ${money(p.due_today, p.currency)}` : 'Change plan',
      icon: 'arrow-right-left',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const out = await staffApi.post(`staff/services/${order.id}/change-plan`, { org_pricing_id: Number(pricingId) });
      showToast(out?.requires_payment
        ? `${name}: invoice for ${money(out.charge_amount ?? p.due_today, p.currency)} raised for the move to ${target}`
        : `${name} moved to ${target}${Number(out?.credit_issued) > 0 ? ` · ${money(out.credit_issued, p.currency)} credited` : ''}`);
      onDone?.();
      onClose?.();
    } catch (err) {
      showToast(`Could not change the plan of ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} variant="accent" icon="arrow-right-left" disabled=${!p || !canBill} loading=${busy} onClick=${apply}
      title=${canBill ? undefined : 'Billing role needed'}>${p && p.change_type === 'upgrade' ? `Raise ${money(p.due_today, p.currency)} and change plan` : 'Change plan'}<//>
  `;

  return html`
    <${StaffModal} title=${canBill ? `Change plan for ${name}` : `Price a plan change for ${name}`} subtitle="Another plan with the same term. A paid service pays for the days left, a free one for a whole term" icon="arrow-right-left" size="md" footer=${footer} busy=${busy} onClose=${onClose}>
      <div class="mcsh-stack">
        ${options.error && html`<${LoadError} message=${options.error} onRetry=${options.reload} />`}
        <${Facts} cols=${2} items=${[
          { label: 'Current plan', value: order.product_name || '—' },
          { label: 'Price', value: order.amount == null ? null : `${money(order.amount, order.currency)}${cycleSuffix(order.billing_cycle)}` },
        ]} />
        <${PickField} id="lc-plan" label="New plan" value=${pricingId} disabled=${options.loading || busy}
          placeholder=${options.loading || opts.length ? 'Choose a plan' : 'No other plan with this term'}
          options=${opts.map((o) => ({ value: String(o.org_pricing_id), label: `${o.product_name}${o.plan_name ? ` · ${o.plan_name}` : ''}`, hint: money(o.price, o.currency) }))}
          onChange=${setPricingId}
          hint=${options.data?.billing_cycle ? `${humanize(options.data.billing_cycle)} plans only` : ''} />
        ${preview.loading && html`<${SkeletonRows} rows=${2} height="2.5rem" panel=${false} />`}
        ${preview.error && html`<${LoadError} message=${preview.error} onRetry=${preview.reload} />`}
        ${p && html`
          <${Facts} cols=${3} items=${[
            { label: 'Change', value: html`<${StatusPill} status=${p.change_type} />` },
            { label: 'Due today', value: money(p.due_today, p.currency), help: p.first_period ? FIRST_TERM_HELP : PRORATED_HELP },
            { label: 'Days left', value: `${p.days_remaining} of ${p.days_in_cycle}` },
            { label: 'Price now', value: money(p.current_amount, p.currency) },
            { label: 'Price after', value: money(p.new_amount, p.currency) },
            { label: 'Credit', value: p.credit_will_be_issued ? money(p.credit_estimate, p.currency) : p.change_type === 'downgrade' ? `None · ${p.credit_declined_because || 'not eligible'}` : null },
          ]} />
          <${Callout} tone=${p.change_type === 'upgrade' ? 'info' : 'accent'} compact>${consequence}<//>
        `}
        ${!canBill && html`<${Callout} tone="muted" compact>Billing staff apply plan changes; you can price one here.<//>`}
      </div>
    <//>
  `;
}

// --- move the due date ------------------------------------------------------------

function DueDateModal({ order, onClose, onDone }) {
  const current = order.next_due_date ? String(order.next_due_date).slice(0, 10) : '';
  const [date, setDate] = useState(current);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const name = orderName(order);
  const changed = Boolean(date) && date !== current;
  const ready = changed && reason.trim().length >= 3;

  const bump = (days) => {
    const base = date ? new Date(`${date}T00:00:00Z`) : new Date();
    base.setUTCDate(base.getUTCDate() + days);
    setDate(base.toISOString().slice(0, 10));
  };

  const submit = async (e) => {
    e?.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      await staffApi.patch(`staff/services/${order.id}/due-date`, { next_due_date: date, reason: reason.trim() });
      showToast(`${name} now renews on ${dateOnly(date)}`);
      onDone?.();
      onClose?.();
    } catch (err) {
      showToast(`Could not move the due date of ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} variant="accent" icon="calendar" type="submit" form="lc-due-form" disabled=${!ready} loading=${busy}>Move due date<//>
  `;

  return html`
    <${StaffModal} title=${`Move the due date of ${name}`} subtitle="Extend as goodwill or correct a date; invoicing and suspension follow it" icon="calendar" size="md" footer=${footer} busy=${busy} onClose=${onClose}>
      <form id="lc-due-form" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Next due date" id="lc-due" hint=${current ? `Currently ${dateOnly(order.next_due_date)}${changed ? ` · moves to ${dateOnly(date)}` : ''}` : 'No renewal date is set'}>
          <${TextInput} type="date" value=${date} onChange=${setDate} disabled=${busy} data-autofocus="true" />
        <//>
        <div class="mcsh-staff-inline mcsh-staff-bumps">
          <${Button} size="sm" variant="outline" onClick=${() => bump(7)} disabled=${busy}>+7 days<//>
          <${Button} size="sm" variant="outline" onClick=${() => bump(30)} disabled=${busy}>+30 days<//>
          ${current && changed && html`<${Button} size="sm" variant="quiet" onClick=${() => setDate(current)} disabled=${busy}>Reset<//>`}
        </div>
        <${Field} label="Reason" id="lc-due-reason" required hint="Internal; recorded in the activity log">
          <${TextInput} value=${reason} onChange=${setReason} maxlength="500" placeholder="Goodwill for the outage on the 3rd" disabled=${busy} />
        <//>
      </form>
    <//>
  `;
}

// --- the panel -------------------------------------------------------------------

export function LifecyclePanel({ order, me, onChanged, confirmDialog }) {
  const [dialog, setDialog] = useState('');
  const [busy, setBusy] = useState(false);
  const ended = ENDED.includes(String(order.status));
  const canBill = can(me, 'billing');
  const canWrite = can(me, 'support');
  const scheduled = order.termination_date || order.config?.termination_date;
  const name = orderName(order);
  const options = useLoad(() => (ended || !canWrite ? Promise.resolve(null) : staffApi.get(`staff/services/${order.id}/plan-options`).catch(() => null)), [order.id, order.status, ended, canWrite]);
  const pending = options.data?.pending;

  const dropPending = async () => {
    const ok = await confirmDialog({
      title: `Drop the pending plan change on ${name}?`,
      body: html`<p>The upgrade waiting for payment is withdrawn${pending?.invoice_id ? ` and invoice #${pending.invoice_id} is canceled` : ''}. ${name} stays on ${order.product_name || 'its current plan'}.</p>`,
      confirmLabel: 'Drop plan change',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await staffApi.post(`staff/services/${order.id}/cancel-plan-change`);
      showToast(`Pending plan change on ${name} dropped`);
      options.reload();
      onChanged?.();
    } catch (err) {
      showToast(`Could not drop the plan change on ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (ended) {
    return html`
      <${Panel} icon="power-off" title="Lifecycle" subtitle="This service has ended">
        <${Facts} cols=${2} items=${[
          { label: 'Status', value: html`<${StatusPill} status=${order.status} />` },
          { label: 'Ended', value: when(order.updated_at || order.termination_date) },
        ]} />
      <//>
    `;
  }

  return html`
    <${Panel} icon="rotate-cw" title="Plan and renewal"
      subtitle=${scheduled ? `Scheduled to end ${dateOnly(scheduled)}` : 'The plan, its price and when it renews'}
      footer=${html`
        <${Button} size="sm" variant="outline" icon="arrow-right-left" onClick=${() => setDialog('plan')} disabled=${busy || String(order.status) !== 'active'} label="Change plan"
          disabledReason=${canWrite ? undefined : needsRole('support')}
          title=${String(order.status) !== 'active' ? 'Only an active service can change plan' : canBill ? undefined : 'Prices the move; billing staff apply it'}>${canBill ? 'Change plan…' : 'Price a plan change…'}<//>
        <${Button} size="sm" variant="outline" icon="calendar" onClick=${() => setDialog('due')} disabled=${busy} label="Move due date"
          disabledReason=${canBill ? undefined : needsRole('billing')}>Move due date…<//>
      `}
    >
      ${pending && html`
        <${Callout} tone="warn" icon="clock" title="An upgrade is waiting for payment" compact
          actions=${canBill && html`<${Button} size="sm" variant="quiet" onClick=${dropPending} disabled=${busy}>Drop plan change…<//>`}>
          ${pending.invoice_id ? html`${readsInvoices(me) ? html`<${Link} href=${`/staff/invoices/${pending.invoice_id}`} class="mcsh-staff-link">${pending.invoice_number || `Invoice #${pending.invoice_id}`}<//>` : pending.invoice_number || `Invoice #${pending.invoice_id}`} has to be paid before the plan changes.` : 'The plan changes once its invoice is paid.'}
        <//>
      `}
      <${Facts} cols=${3} items=${[
        { label: 'Plan', value: order.product_name },
        { label: 'Price', value: order.amount == null ? null : `${money(order.amount, order.currency)}${cycleSuffix(order.billing_cycle)}` },
        { label: 'Term', value: order.billing_cycle ? humanize(order.billing_cycle) : null },
        { label: 'Next due', value: order.next_due_date ? html`<span title=${when(order.next_due_date)}>${dateOnly(order.next_due_date)} · ${ago(order.next_due_date)}</span>` : null },
        scheduled ? { label: 'Ends on', value: html`<span class="mcsh-staff-late">${dateOnly(scheduled)}</span>` } : null,
      ]} />
      ${dialog === 'plan' && html`<${PlanChangeModal} order=${order} canBill=${canBill} confirmDialog=${confirmDialog} onClose=${() => setDialog('')} onDone=${() => { options.reload(); onChanged?.(); }} />`}
      ${dialog === 'due' && html`<${DueDateModal} order=${order} onClose=${() => setDialog('')} onDone=${onChanged} />`}
    <//>
  `;
}

// --- ending the service ----------------------------------------------------------

/**
 * Admin-only: end now, credit nothing, keep the reason. `order` is `{ id, hostname }` (a
 * `product_name` or the id names it when there is no hostname); the Quick view's
 * "Delete server…" opens it too, and `onDone` hears the order ended.
 */
export function TerminateModal({ order, onClose, onDone, confirmDialog }) {
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = orderName(order);
  const ready = reason.trim().length >= 3;

  const submit = async (e) => {
    e?.preventDefault();
    if (!ready) return;
    const ok = await confirmDialog({
      title: `Terminate ${name}?`,
      body: html`<p>Players on ${name} are disconnected and the server is deleted within minutes. Nothing is refunded or credited; the reason is recorded in the activity log. ${notify ? 'The customer is emailed.' : 'The customer is not emailed.'}</p>`,
      confirmLabel: 'Terminate',
      danger: true,
      phrase: order.hostname || `order ${order.id}`,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await staffApi.post(`staff/services/${order.id}/terminate`, { reason: reason.trim(), notify_customer: notify });
      showToast(`${name} terminated with no credit`);
      onDone?.();
      onClose?.();
    } catch (err) {
      showToast(`Could not terminate ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} variant="danger" icon="power-off" type="submit" form="lc-terminate-form" disabled=${!ready} loading=${busy}>Terminate ${name}…<//>
  `;

  return html`
    <${StaffModal} title=${`Terminate ${name} with no credit`} subtitle="Abuse, fraud, or a refund already made" icon="alert-triangle" tone="danger" size="md" footer=${footer} busy=${busy} onClose=${onClose}>
      <form id="lc-terminate-form" class="mcsh-stack" onSubmit=${submit}>
        <${Callout} tone="danger" compact>Ends the service now with no cancellation credit. If the customer is leaving, use "Cancel now" instead.<//>
        <${Field} label="Reason" id="lc-term-reason" required hint="Recorded in the activity log">
          <${TextInput} value=${reason} onChange=${setReason} maxlength="500" placeholder="Chargeback on MCS-10471; account closed for fraud" disabled=${busy} data-autofocus="true" />
        <//>
        <${Checkbox} checked=${notify} onChange=${setNotify} label="Email the customer that the service ended" disabled=${busy} />
      </form>
    <//>
  `;
}

/**
 * The danger zone: the three ways a service ends. Canceling is for support
 * and up; terminating with no credit is admin only.
 */
export function TerminatePanel({ order, me, onChanged, confirmDialog }) {
  const [busy, setBusy] = useState('');
  const [terminating, setTerminating] = useState(false);
  if (!can(me, 'support') || ENDED.includes(String(order.status))) return null;
  const isAdmin = can(me, 'admin');
  const name = orderName(order);
  const termEnd = order.next_due_date ? dateOnly(order.next_due_date) : 'the end of the paid period';

  const cancel = async (immediate) => {
    setBusy(immediate ? 'now' : 'term');
    let q = null;
    try {
      q = await staffApi.get(`staff/services/${order.id}/cancel-preview?immediate=${immediate}`);
    } catch {
      q = null;
    }
    const reason = { value: '' };
    const snapshot = { value: true };
    const credit = q?.will_credit
      ? `${money(q.credit_amount, order.currency)} for ${plural(q.creditable_days, 'unused day')} goes to the wallet.`
      : immediate
        ? `No credit${q?.declined_because ? `: ${q.declined_because}` : (q?.reasons || []).length ? `: ${q.reasons.join(', ')}` : ''}.`
        : 'No credit: an end-of-term cancellation uses every paid day.';
    const ok = await confirmDialog({
      title: immediate ? `Cancel ${name} now?` : `Cancel ${name} at the end of the term?`,
      body: html`<div class="mcsh-stack">
        <p>${immediate
          ? (q?.falls_back_to_free
            ? `Players on ${name} are disconnected and it moves to the free plan${q.free_plan_name ? ` (${q.free_plan_name})` : ''} within minutes instead of being deleted; the customer is emailed.`
            : `Players on ${name} are disconnected and the server is deleted within minutes; the customer is emailed.`)
          : `The customer keeps ${name} until ${termEnd}; it is not renewed${q?.falls_back_to_free ? ` and then moves to the free plan${q.free_plan_name ? ` (${q.free_plan_name})` : ''}` : ''}.`}</p>
        <p class="mcsh-sm">${credit}</p>
        <${ReasonField} holder=${reason} label="Reason" placeholder="Why the customer is leaving, if they said" hint="Internal, optional" />
        ${immediate && order.server_uuid && html`<${HolderCheck} holder=${snapshot} label="Take a safety snapshot before the server goes" />`}
      </div>`,
      confirmLabel: immediate ? 'Cancel now' : 'Cancel at term end',
      cancelLabel: 'Keep it running',
      danger: immediate,
      phrase: immediate ? (order.hostname || `order ${order.id}`) : undefined,
    });
    if (!ok) { setBusy(''); return; }
    try {
      const out = await staffApi.post(`staff/services/${order.id}/cancel`, { immediate, reason: reason.value.trim() || undefined, keep_snapshot: Boolean(snapshot.value) });
      showToast(immediate
        ? `${name} canceled${out?.moved_to_free ? ' and moved to the free plan' : ''}${Number(out?.credit_issued) > 0 ? ` · ${money(out.credit_issued, order.currency)} credited` : ''}`
        : `${name} canceled at term end · runs until ${termEnd}`);
      onChanged?.();
    } catch (err) {
      showToast(`Could not cancel ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  return html`
    <${DangerZone} title="End this service" description="At term end the customer keeps every paid day and nothing is credited; now, the server goes within minutes and the unused days are credited to the wallet under the policy. Both email the customer. Terminating credits nothing.">
      <${DangerRow} title="Cancel at term end" description=${`${name} runs until ${termEnd}, is not renewed, then stops. No credit.`}
        action=${html`<${Button} size="sm" variant="outline" icon="calendar" loading=${busy === 'term'} disabled=${Boolean(busy)} onClick=${() => cancel(false)}>Cancel at term end…<//>`} />
      <${DangerRow} title="Cancel now" description=${`${name} is terminated within minutes; the unused days are credited to the wallet under the policy.`}
        action=${html`<${Button} size="sm" variant="danger" icon="power-off" loading=${busy === 'now'} disabled=${Boolean(busy)} onClick=${() => cancel(true)}>Cancel now…<//>`} />
      ${isAdmin && html`
        <${DangerRow} title="Terminate with no credit" description="Abuse, fraud, or a refund already made: ends now, credits nothing, keeps the reason."
          action=${html`<${Button} size="sm" variant="danger" icon="alert-triangle" disabled=${Boolean(busy)} onClick=${() => setTerminating(true)}>Terminate…<//>`} />
      `}
      ${terminating && html`<${TerminateModal} order=${order} confirmDialog=${confirmDialog} onClose=${() => setTerminating(false)} onDone=${onChanged} />`}
    <//>
  `;
}

// --- notes -----------------------------------------------------------------------

/** `name` is what the toasts call the order (`orderName`); without it they say "the order". */
export function ServiceNotes({ serviceId, me, name = 'the order' }) {
  const notes = useLoad(() => staffApi.get(`staff/services/${serviceId}/notes`).catch(() => []), [serviceId]);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = Array.isArray(notes.data) ? notes.data : [];

  const add = async (e) => {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      await staffApi.post(`staff/services/${serviceId}/notes`, { body: body.trim() });
      setBody('');
      showToast(`Note added to ${name}`);
      notes.reload();
    } catch (err) {
      showToast(`Could not add the note to ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${Panel} icon="file-text" title="Notes" subtitle="Staff only; also shown on the customer's page">
      ${can(me, 'support') && html`
        <form class="mcsh-stack" onSubmit=${add}>
          <${Field} id=${`svc-note-${serviceId}`}>
            <${TextArea} rows=${2} value=${body} onChange=${setBody} maxlength="8000" placeholder="Something the next person should know about this server" disabled=${busy} aria-label="New note" />
          <//>
          <div class="mcsh-staff-inline mcsh-staff-inline--end">
            <${Button} size="sm" variant="outline" icon="plus" type="submit" disabled=${!body.trim()} loading=${busy}>Add note<//>
          </div>
        </form>
      `}
      ${notes.loading && !rows.length ? html`<${SkeletonRows} rows=${2} height="3rem" panel=${false} />`
        : rows.length === 0 ? html`<${EmptyState} compact icon="file-text" title="No notes yet" body="Nothing has been written about this order." />`
          : html`
        <ul class="mcsh-staff-notes">
          ${rows.map((n) => html`
            <li key=${n.id}>
              <div class="mcsh-staff-note__meta"><strong>${n.author_name || 'Staff'}</strong><span title=${when(n.created_at)}>${ago(n.created_at)}</span></div>
              <p class="mcsh-staff-note__body">${n.body}</p>
            </li>
          `)}
        </ul>
      `}
    <//>
  `;
}
