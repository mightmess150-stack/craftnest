/**
 * The invoice page's money tools, behind one ⋯ `Menu`: charge the saved
 * method now, send the invoice email again, refund a paid invoice in full or
 * in part, download the PDF; and the dunning panel that says why money has
 * not come. Every action that moves money confirms with a sentence that
 * names the invoice and the amount; a refund back through the gateway, which
 * cannot be recalled, types the invoice number.
 *
 * Charging and refunding are step-up routes: the API answers
 * reauth_required and the shell's prompt takes over before the retry.
 */
import { h } from '../vendor/preact.mjs';
import { useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { ORG_SLUG } from '../api.js';
import { getStaffToken } from '../staff-auth.js';
import { REFUND_PRESETS, checkRefund, gatewayPayment, presetOf, refundBalance, refundLine } from '../lib/staff-billing.js';
import { showToast } from './toast.js';
import {
  Button,
  Callout,
  ChoiceCard,
  CustomerLink,
  Facts,
  Field,
  Link,
  Menu,
  Panel,
  RowSub,
  RowTitle,
  Segmented,
  StaffModal,
  StatusPill,
  TextArea,
  TextInput,
  ago,
  customerName,
  describe,
  humanize,
  money,
  needsRole,
  when,
} from './staff-ui.js';

const html = htm.bind(h);

/** "MCS-10482", or "invoice #301" when the number has not been assigned. */
export function invoiceName(invoice) {
  return invoice?.invoice_number || `invoice #${invoice?.id}`;
}

const GATEWAYS = { stripe: 'Stripe', paypal: 'PayPal', bank_transfer: 'Bank transfer', credit: 'Wallet', wallet: 'Wallet', manual: 'Manual' };

/** A transaction's type in the words the payments page's tiles and filter use. */
export const TYPE_LABEL = { payment: 'Payment', refund: 'Refund', chargeback: 'Chargeback', credit_add: 'Wallet credit', credit_deduct: 'Wallet deduction' };

/**
 * Money that left: refunds and chargebacks are stored negative, a wallet
 * deduction positive, so the sign is drawn from the type and not read from
 * the row.
 */
export const OUTFLOWS = new Set(['refund', 'chargeback', 'credit_deduct']);

/** A gateway key as the brand spells it; unknown keys are humanized. */
export function gatewayName(key, fallback = '—') {
  if (!key) return fallback;
  return GATEWAYS[String(key).toLowerCase()] || humanize(key);
}

/**
 * Columns shared by the payments list and an invoice's Payments panel, so a
 * transaction row reads the same on both: what it was for (the note, over
 * the gateway and its reference), who, its kind, the invoice, the amount
 * (outflows negative and red) and when. `compact` drops the customer and the
 * invoice, which the invoice page's header already carries.
 */
export function transactionColumns({ compact = false } = {}) {
  const cols = [
    {
      key: 'description',
      label: 'Transaction',
      fill: true,
      render: (t) => html`
        <${RowTitle}>${t.description || `${TYPE_LABEL[t.transaction_type] || humanize(t.transaction_type) || 'Transaction'} via ${gatewayName(t.gateway, 'the wallet')}`}<//>
        <${RowSub} title=${t.gateway_reference || undefined}>${gatewayName(t.gateway, 'Wallet')}${t.gateway_reference ? html` · <span class="mcsh-mono">${t.gateway_reference}</span>` : ''}<//>
      `,
    },
  ];
  if (!compact) cols.push({ key: 'customer', label: 'Customer', shrink: true, render: (t) => html`<${CustomerLink} customer=${t.customer} id=${t.customer_id} email=${t.customer_email} compact=${true} />` });
  cols.push({ key: 'transaction_type', label: 'Type', shrink: true, render: (t) => html`<${StatusPill} status=${t.transaction_type} label=${TYPE_LABEL[t.transaction_type]} />` });
  if (!compact) cols.push({ key: 'invoice', label: 'Invoice', hideBelow: 'md', shrink: true, render: (t) => (t.invoice_id ? html`<${Link} href=${`/staff/invoices/${t.invoice_id}`} class="mcsh-staff-link">${t.invoice_number || `#${t.invoice_id}`}<//>` : html`<span class="mcsh-quiet">—</span>`) });
  cols.push({
    key: 'amount',
    label: 'Amount',
    align: 'num',
    render: (t) => {
      const out = OUTFLOWS.has(t.transaction_type);
      return html`<span class=${out ? 'mcsh-staff-late' : ''}>${out ? '−' : ''}${money(Math.abs(Number(t.amount) || 0), t.currency)}</span>`;
    },
  });
  cols.push({ key: 'created_at', label: 'When', align: 'right', shrink: true, render: (t) => html`<span title=${when(t.created_at)}>${ago(t.created_at)}</span>` });
  return cols;
}

/** Fetch a file with the staff token and hand it to the browser as a download. */
export async function downloadWithToken(path, fallbackName) {
  const res = await fetch(`/api/v1/orgs/${ORG_SLUG}/${path}`, {
    headers: { Authorization: `Bearer ${getStaffToken()}`, 'Cache-Control': 'no-cache' },
    cache: 'no-store',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail?.message || err.detail || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- dunning ------------------------------------------------------------------------

/**
 * The money words, defined once and shown as a `HelpTip` wherever they head
 * a panel or a tab: the invoice page, the payments page, the refund queue.
 */
export const DUNNING_HELP = 'Dunning is the retry job: when a saved payment method fails, the invoice is charged again on a schedule and the customer is emailed at each stage. When every retry fails the job gives up and the service is suspended until the customer pays by hand.';
export const DISPUTE_HELP = 'A dispute (a chargeback) is a payment the customer asked their bank or wallet to pull back. The gateway holds the money until the bank decides; a dispute lost is money gone plus the gateway\'s fee, a dispute won is money kept.';
export const PRORATED_HELP = 'Prorated: priced for the days left in the current term, not the whole term. An upgrade bills the difference for those days; a downgrade credits it to the wallet.';

/** A dunning state in the API's words; an older API answers `gave_up`, the word the job stores, for `exhausted`. */
export function dunningWord(status) {
  const word = String(status || '');
  return word === 'gave_up' ? 'exhausted' : word;
}

/** The dunning job's state as a pill: retrying, given up, paused. Shared with the payments page. */
export function DunningPill({ status }) {
  const shown = { active: ['in_progress', 'Retrying'], exhausted: ['failed', 'Given up'], paused: ['paused', 'Paused'] }[dunningWord(status)];
  return html`<${StatusPill} status=${shown ? shown[0] : status} label=${shown ? shown[1] : undefined} />`;
}

export function DunningPanel({ schedule, methodAvailable, open }) {
  if (!open) return null;
  if (!schedule) {
    return html`
      <${Panel} icon="rotate-cw" title="Dunning" subtitle="The retry job's view of this invoice" help=${DUNNING_HELP}>
        <${Callout} tone="muted" compact icon=${methodAvailable ? 'clock' : 'credit-card'}>
          ${methodAvailable ? 'Not in dunning yet: the retry job picks it up once it is past due.' : 'No saved payment method, so the customer pays this by hand.'}
        <//>
      <//>
    `;
  }
  const exhausted = dunningWord(schedule.status) === 'exhausted';
  return html`
    <${Panel} icon="rotate-cw" title="Dunning" subtitle=${exhausted ? 'Every retry failed; the customer has to act' : `Retry ${schedule.attempt_count} of ${schedule.max_attempts}`} help=${DUNNING_HELP} tone=${exhausted ? 'warn' : ''}>
      ${!methodAvailable && !exhausted && html`<${Callout} tone="warn" compact icon="credit-card">No saved payment method: every retry fails until the customer adds one.<//>`}
      <${Facts} cols=${2} items=${[
        { label: 'Status', value: html`<${DunningPill} status=${schedule.status} />` },
        { label: 'Attempts', value: `${schedule.attempt_count} of ${schedule.max_attempts}` },
        { label: 'Next attempt', value: schedule.next_attempt_at ? when(schedule.next_attempt_at) : html`<span class="mcsh-quiet">none scheduled</span>` },
        schedule.give_up_at ? { label: 'Gives up', value: when(schedule.give_up_at) } : null,
        schedule.first_attempt_at ? { label: 'First attempt', value: when(schedule.first_attempt_at) } : null,
        schedule.last_error ? { label: 'Last error', value: html`<span class="mcsh-staff-late">${humanize(schedule.last_error)}</span>`, title: schedule.last_error } : null,
      ]} />
    <//>
  `;
}

// --- refund -------------------------------------------------------------------------

/** The reason chips of the refund dialog; a chip fills the reason box, and "Other" clears it for the member's own words. */
function ReasonPresets({ reason, disabled, onPick }) {
  const current = presetOf(reason);
  return html`
    <div class="mcsh-staff-presets" role="group" aria-label="Reason presets">
      ${REFUND_PRESETS.map((p) => html`
        <${Button} key=${p.key} size="sm" variant=${current?.key === p.key || (p.key === 'other' && reason.trim() && !current) ? 'outline' : 'quiet'}
          aria-pressed=${current?.key === p.key ? 'true' : 'false'} disabled=${disabled} onClick=${() => onPick(p)}>${p.label}<//>
      `)}
    </div>
  `;
}

/**
 * Refund a paid invoice: how much (everything left, or an amount held to
 * what can still go back), where the money goes, and why. A live line says
 * what will be sent and a sentence says where it lands; the confirm behind
 * the button names the invoice and the amount. A gateway refund cannot be
 * pulled back once sent, so its confirm asks for the invoice number to be
 * typed back. The button stays off while a refund is on its way and a
 * second press is ignored, so one decision is one refund.
 */
export function RefundModal({ invoice, customer, transactions, onClose, onDone, confirmDialog }) {
  const balance = refundBalance(invoice);
  const code = String(invoice.currency || 'USD').toUpperCase();
  // A payment the gateway can send back; an invoice paid from the wallet or by hand can only be credited.
  const gatewayOk = transactions === undefined ? true : Boolean(gatewayPayment(transactions));
  const [mode, setMode] = useState('all');
  const [amount, setAmount] = useState(balance.toFixed(2));
  const [to, setTo] = useState(gatewayOk ? 'gateway_refund' : 'wallet_credit');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const inflight = useRef(false);
  const name = invoiceName(invoice);
  const who = customer ? customerName(customer) : 'the customer';
  const check = checkRefund({ mode, amountText: amount, balance, reason, currency: code });
  const value = check.amount ?? 0;
  const reasonReady = reason.trim().length >= 5;
  const whole = check.amount != null && value >= balance - 0.005;
  const line = refundLine(value, code);
  const shown = tried ? check.errors : { amount: mode === 'amount' && amount !== '' ? check.errors.amount : undefined };

  const pick = (preset) => {
    setFailure('');
    if (preset.text) setReason(preset.text);
    else {
      if (presetOf(reason)) setReason('');
      setTimeout(() => document.getElementById('rf-reason')?.focus(), 0);
    }
  };
  const setMoney = (next) => {
    setMode(next);
    setFailure('');
    if (next === 'all') setAmount(balance.toFixed(2));
  };
  // Over the balance is held to the balance when the field is left, so the figure never sits above what can go back.
  const clamp = () => { if (Number(amount) > balance) setAmount(balance.toFixed(2)); };

  const submit = async (e) => {
    e?.preventDefault();
    if (inflight.current) return;
    setTried(true);
    if (check.amount == null || !reasonReady) {
      document.getElementById(check.errors.amount ? 'rf-amount' : 'rf-reason')?.focus();
      return;
    }
    inflight.current = true;
    try {
      const ok = !confirmDialog || await confirmDialog({
        title: `Refund ${money(value, code)} from ${name}?`,
        body: html`
          <p>${to === 'wallet_credit'
            ? `${money(value, code)} is added to ${who}'s wallet at once, to spend on the next invoice.`
            : `The gateway returns ${money(value, code)} to the card or account that paid ${name}. It takes a few days to show and cannot be recalled once sent.`}</p>
          ${whole && html`<p class="mcsh-sm">A full refund terminates the service this invoice paid for.</p>`}
        `,
        confirmLabel: `Refund ${money(value, code)}`,
        danger: true,
        phrase: to === 'gateway_refund' ? invoice.invoice_number || undefined : undefined,
      });
      if (!ok) return;
      setBusy(true);
      setFailure('');
      try {
        const out = await staffApi.post(`staff/invoices/${invoice.id}/refund`, { amount: value.toFixed(2), to, reason: reason.trim() });
        const status = out?.outcome?.status;
        if (status === 'failed') {
          const why = out?.outcome?.error ? ` · ${out.outcome.error}` : '';
          setFailure(`The gateway declined the refund${why}`);
          showToast(`${name}: the gateway declined the refund${why}`, 'error');
          return;
        }
        showToast(`${name}: ${money(out?.outcome?.refunded ?? value, code)} refunded${to === 'wallet_credit' ? ' to the wallet' : ' to the payment method'}${out?.outcome?.service_status ? ` · service ${humanize(out.outcome.service_status).toLowerCase()}` : ''}`);
        onDone?.();
      } catch (err) {
        setFailure(describe(err));
        showToast(`Could not refund ${name} · ${describe(err)}`, 'error');
      } finally {
        setBusy(false);
      }
    } finally {
      inflight.current = false;
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} variant="danger" icon="coins" type="submit" form="staff-refund" disabled=${balance <= 0} loading=${busy}>${check.amount != null ? `Refund ${line}…` : 'Refund…'}<//>
  `;

  return html`
    <${StaffModal} title=${`Refund ${name}`} subtitle=${`${refundLine(balance, code)} can still go back to ${who}`} icon="coins" size="md" footer=${footer} busy=${busy} onClose=${onClose}>
      <form id="staff-refund" class="mcsh-stack" onSubmit=${submit} noValidate>
        <div class="mcsh-field mcsh-staff-field">
          <span class="mcsh-label mcsh-staff-field__label">How much</span>
          <${Segmented} ariaLabel="How much to refund" value=${mode} onChange=${setMoney}
            options=${[{ value: 'all', label: `Everything left · ${refundLine(balance, code)}` }, { value: 'amount', label: 'An amount' }]} />
        </div>
        ${mode === 'amount' && html`
          <${Field} label=${`Amount (${code})`} id="rf-amount" required hint=${`Up to ${refundLine(balance, code)}`} error=${shown.amount || ''}>
            <${TextInput} type="number" min="0.01" max=${balance} step="0.01" value=${amount} onChange=${(v) => { setAmount(v); setFailure(''); }} onBlur=${clamp} disabled=${busy} data-autofocus="true" />
          <//>
        `}
        <div class="mcsh-staff-refund__sum" aria-live="polite">
          <span class="mcsh-quiet">Refund</span>
          <strong>${line}</strong>
        </div>

        <div class="mcsh-staff-choices mcsh-staff-choices--stack" role="radiogroup" aria-label="Where the money goes">
          <${ChoiceCard} on=${to === 'gateway_refund'} disabled=${busy || !gatewayOk} icon="credit-card" title="Back to the payment method" body=${gatewayOk ? 'The card or account that paid. A few days to show, and final once sent.' : 'Not available: nothing was paid through a gateway.'} onPick=${() => setTo('gateway_refund')} />
          <${ChoiceCard} on=${to === 'wallet_credit'} disabled=${busy} icon="wallet" title="To the wallet" body="On the customer's wallet at once, for the next invoice." onPick=${() => setTo('wallet_credit')} />
        </div>
        <${Callout} tone=${whole ? 'warn' : 'muted'} compact icon=${to === 'wallet_credit' ? 'wallet' : 'credit-card'}>
          ${to === 'wallet_credit'
            ? `${line} goes to ${who}'s wallet at once, to spend on the next invoice.`
            : `${line} goes back to the card or account that paid ${name}, which can take 5 to 10 business days to show.`}
          ${` We email ${who} a refund confirmation. ${whole ? 'A full refund ends the service this invoice paid for.' : 'A partial refund leaves the service running.'}`}
        <//>

        <${Field} label="Reason" id="rf-reason" required hint="At least five characters; kept on the refund and in the activity log" error=${shown.reason || ''}>
          <${TextArea} rows=${3} maxlength="500" value=${reason} onChange=${(v) => { setReason(v); setFailure(''); }} disabled=${busy} placeholder="Charged twice on 3 Sep; refunding the duplicate" />
        <//>
        <${ReasonPresets} reason=${reason} disabled=${busy} onPick=${pick} />
        ${failure && html`<${Callout} tone="danger" compact>${failure}<//>`}
      </form>
    <//>
  `;
}

// --- the menu -----------------------------------------------------------------------

/**
 * Charge now, send again, refund and PDF as one overflow `Menu` for the
 * invoice page's header, so it has one ⋯. The page adds its own entries in
 * the console's menu order: `items` are its "Open …" navigation and follow
 * the money actions; `danger` (cancel) goes last, after a separator.
 */
export function InvoiceMoneyActions({ invoice, customer, transactions, open, canBill, canRead, methodAvailable, busy, setBusy, reload, confirmDialog, items = [], danger = [] }) {
  const [refunding, setRefunding] = useState(false);
  const paid = refundBalance(invoice) > 0;
  const name = invoiceName(invoice);
  const owed = money(invoice.amount_remaining ?? invoice.total, invoice.currency);
  const who = customer ? customerName(customer) : 'the customer';

  const chargeNow = async () => {
    const ok = await confirmDialog({
      title: 'Charge the saved payment method now?',
      body: html`
        <p>${owed} for ${name} is taken from ${who}'s default payment method, the way the retry job would.</p>
        <p class="mcsh-sm">Skipped if they turned auto-pay off or a payment is still settling.</p>
      `,
      confirmLabel: `Charge ${owed}`,
      icon: 'zap',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const out = await staffApi.post(`staff/invoices/${invoice.id}/charge`);
      const s = out?.status;
      if (s === 'succeeded' || s === 'paid' || s === 'success') showToast(`${name} paid · ${owed} charged`);
      else if (s === 'requires_action') showToast(out?.message || `${name}: the bank wants ${who} to confirm the payment`, 'error');
      else if (s === 'skipped') showToast(`${name} not charged: ${humanize(out?.reason || 'skipped').toLowerCase()}`, 'error');
      else if (s === 'no_method') showToast(out?.message || `${name}: no saved payment method`, 'error');
      else showToast(out?.message || `${name}: charge ${humanize(s || 'attempted').toLowerCase()}`, s === 'failed' ? 'error' : undefined);
      reload();
    } catch (err) {
      showToast(`Could not charge ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    const ok = await confirmDialog({
      title: `Send ${name} again?`,
      body: html`<p>The invoice email goes out to ${customer?.email || who} once more${String(invoice.status) === 'overdue' ? ', worded as overdue' : ''}. Nothing else changes.</p>`,
      confirmLabel: 'Send invoice',
      icon: 'mail',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const out = await staffApi.post(`staff/invoices/${invoice.id}/send`);
      showToast(out?.sent ? `${name} sent to ${customer?.email || who}${out.template === 'invoice_overdue' ? ' as overdue' : ''}` : `Could not send ${name} · check the brand's email settings`, out?.sent ? undefined : 'error');
    } catch (err) {
      showToast(`Could not send ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const pdf = async () => {
    setBusy(true);
    try {
      await downloadWithToken(`staff/invoices/${invoice.id}/pdf`, `${invoice.invoice_number || `invoice-${invoice.id}`}.pdf`);
      showToast(`${name} PDF downloaded`);
    } catch (err) {
      showToast(`Could not download the PDF for ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  // Every member who can open the invoice sees the money actions; below billing they are off and say what is needed.
  const needs = needsRole('billing');
  const mine = [
    open && methodAvailable && { label: 'Charge saved method…', icon: 'zap', hint: canBill ? `${owed} from the default method` : needs, disabled: !canBill, onClick: chargeNow },
    open && { label: 'Send invoice…', icon: 'mail', hint: canBill ? 'Email it to the customer again' : needs, disabled: !canBill, onClick: resend },
    paid && { label: 'Refund…', icon: 'coins', hint: canBill ? `Up to ${money(refundBalance(invoice), invoice.currency)}` : needs, disabled: !canBill, onClick: () => setRefunding(true) },
    canRead && { label: 'Download PDF', icon: 'download', hint: 'The document the customer sees', onClick: pdf },
  ].filter(Boolean);
  const nav = (items || []).filter(Boolean);
  const last = (danger || []).filter(Boolean);
  const all = [...mine, ...nav, ...(last.length && (mine.length || nav.length) ? [{ separator: true }] : []), ...last];

  return html`
    <${Menu} items=${all} ariaLabel="More invoice actions" variant="ghost" disabled=${busy} />
    ${refunding && html`<${RefundModal} invoice=${invoice} customer=${customer} transactions=${transactions} confirmDialog=${confirmDialog} onClose=${() => setRefunding(false)} onDone=${() => { setRefunding(false); reload(); }} />`}
  `;
}
