/**
 * One customer's record, the Customer 360. The person is in the header with
 * what staff do most (open a ticket, sign in as them) and the rest in a menu;
 * one callout for what needs a person now; six figures that lead into the
 * tabs; then the tabs for what they own, what they owe, what they asked, the
 * notes staff keep and the account itself, beside a rail with the facts staff
 * look at while they act: the profile, the labels and the latest notes, the
 * accounts that share a signal with this one and the Discord standing. Every
 * form is a dialog, so nothing on the page is an empty box waiting for a
 * click, and each dialog's code is fetched when it is first opened.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { SkeletonRows } from '../components/skeleton.js';
import { Icon } from '../lib/icons.js';
import { can, needsRole, readsInvoices, roleLabel, useMe } from '../lib/staff-view.js';
import { CustomerTimeline, RecentActivity } from '../components/staff-timeline.js';
import { rememberRecord } from '../components/staff-palette.js';
import { changeSuspension } from '../components/staff-service-actions.js';
import {
  CustomerRail,
  EmailsPanel,
  LinkHistoryPanel,
  NoteBlock,
  NoteDialog,
  PaymentMethodsPanel,
  RelatedAccountsPanel,
  lifetimePaid,
} from '../components/staff-customer-360.js';
import { LegacyMovePanel } from '../components/staff-legacy-move.js';
import { ticketColumn, ticketPriorityColumn, ticketStatusColumn, ticketWaitingColumn } from '../lib/staff-tickets.js';
import {
  Button,
  Callout,
  ChoiceCard,
  CopyText,
  DataTable,
  EMPTY,
  EmptyState,
  Field,
  IdChip,
  Link,
  LoadError,
  Menu,
  Panel,
  RowSub,
  RowTitle,
  StaffModal,
  StaffPage,
  Stat,
  StatStrip,
  StatusPill,
  Tabs,
  TextInput,
  ago,
  canQuickView,
  customerName,
  dateOnly,
  describe,
  humanize,
  iconNode,
  money,
  num,
  toDate,
  useDepartments,
  useLoad,
  useQuickView,
  useStaffConfirm,
  useTab,
  when,
} from '../components/staff-ui.js';
import { cycleLabel, displayName, invoiceColumns } from '../lib/staff-columns.js';
import { useLazy } from '../lib/staff-lazy.js';

const html = htm.bind(h);

// Overview, what they own and what was sent to them, then the notes, the account, the log.
const TABS = [
  { key: 'overview', label: 'Overview', icon: 'grid' },
  { key: 'services', label: 'Servers', icon: 'server' },
  { key: 'billing', label: 'Billing', icon: 'receipt' },
  { key: 'support', label: 'Support', icon: 'inbox' },
  { key: 'emails', label: 'Emails', icon: 'mail' },
  { key: 'notes', label: 'Notes', icon: 'file-text' },
  { key: 'account', label: 'Account', icon: 'shield' },
  { key: 'activity', label: 'Activity', icon: 'history' },
];

const OPEN_INVOICE = ['unpaid', 'overdue', 'open', 'pending'];

/** The days from a paid invoice to now, whole days, never negative. */
const daysSince = (value) => {
  const at = toDate(value)?.getTime();
  return Number.isFinite(at) ? Math.max(0, Math.floor((Date.now() - at) / 86400000)) : null;
};

function CustomerSkeleton() {
  return html`
    <div class="mcsh-stack" aria-busy="true">
      <${SkeletonRows} rows=${1} height="5.5rem" panel=${false} />
      <div class="mcsh-staff-hub">
        <div class="mcsh-stack"><${SkeletonRows} rows=${2} height="9rem" /></div>
        <div class="mcsh-staff-rail"><${SkeletonRows} rows=${1} height="18rem" /></div>
      </div>
    </div>
  `;
}

/**
 * The wallet: the balance and how it is spent in the panel head, every credit
 * in and out under it, newest first. The one place on the Billing tab that
 * says "wallet"; the tile above carries the same balance. The ledger answer's
 * `currency` is what the customer is billed in, not the wallet's.
 */
function WalletLedger({ customerId, customer: c, refreshKey, action }) {
  const ledger = useLoad(() => staffApi.get(`staff/customers/${customerId}/credit-ledger?limit=50`).catch(() => null), [customerId, refreshKey]);
  const rows = ledger.data?.entries || [];
  const currency = ledger.data?.credit_currency || c.credit_currency || 'USD';
  return html`
    <${Panel} icon="wallet" title="Wallet" flush=${true} action=${action}
      subtitle=${`Balance ${money(c.credit_balance, currency)} · auto-pay ${c.auto_pay_enabled ? 'on' : 'off'} · every credit in and out, newest first`}>
      <${DataTable}
        loading=${ledger.loading}
        rows=${rows}
        emptyIcon="wallet"
        emptyTitle="No wallet entries yet"
        emptyBody="Credit added by staff, refunds to the wallet and unused time on a canceled server all land here."
        columns=${[
          { key: 'description', label: 'Entry', fill: true, render: (r) => html`
            <div class="mcsh-staff-cell">
              <${RowTitle}>${r.description || humanize(r.kind)}<//>
              <${RowSub}>${[humanize(r.kind), r.invoice_id ? `invoice #${r.invoice_id}` : '', r.org_service_id ? `order #${r.org_service_id}` : ''].filter(Boolean).join(' · ')}<//>
            </div>` },
          { key: 'amount', label: 'Amount', align: 'num', shrink: true, render: (r) => html`<strong class=${Number(r.amount) < 0 ? 'mcsh-staff-late' : 'mcsh-staff-ok'}>${Number(r.amount) < 0 ? '−' : '+'}${money(Math.abs(Number(r.amount)), currency)}</strong>` },
          { key: 'balance_after', label: 'Balance', align: 'num', shrink: true, hideBelow: 'md', render: (r) => money(r.balance_after, currency) },
          { key: 'created_at', label: 'When', align: 'right', shrink: true, render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
        ]}
      />
    <//>
  `;
}

/**
 * What an agent should know before saying a word: the account is not in good
 * standing, the email was never verified, money is owed, a server is
 * suspended, a ticket is waiting on us. One callout, one line per thing, each
 * with the one action that deals with it or leads to the tab that does.
 * Nothing to flag, nothing shown.
 */
function AttentionStrip({ customer: c, services, invoices, tickets, me, busy, onResend, onTab }) {
  const unpaid = invoices.filter((inv) => ['unpaid', 'overdue'].includes(String(inv.status)));
  const overdue = unpaid.filter((inv) => String(inv.status) === 'overdue');
  const suspended = services.filter((s) => String(s.status) === 'suspended');
  const failed = services.filter((s) => ['failed', 'install_failed'].includes(String(s.platform_status || s.status)));
  const waiting = tickets.filter((t) => ['open', 'awaiting_agent'].includes(String(t.status)));
  const placeholder = c.status === 'unclaimed';
  const flags = [];
  if (placeholder) flags.push({ tone: 'info', icon: 'info', text: 'Stands for a forum author from the old site until they move their account. It cannot sign in, and its standing, email, password and credit cannot change.' });
  else if (c.status !== 'active') flags.push({ tone: 'danger', icon: 'alert-triangle', text: `Account ${humanize(c.status).toLowerCase()}${c.status_reason ? `: ${c.status_reason}` : ''}`, action: { label: 'Account', onClick: () => onTab('account') } });
  if (!placeholder && c.email_verified === false) flags.push({ tone: 'warn', icon: 'mail', text: 'Email address never verified, so password resets and invoices may not reach them', action: can(me, 'support') ? { label: 'Resend verification', icon: 'send', onClick: onResend, busy: busy === 'verify' } : null });
  if (unpaid.length) flags.push({ tone: overdue.length ? 'danger' : 'warn', icon: 'receipt', text: `${unpaid.length} unpaid invoice${unpaid.length === 1 ? '' : 's'} · ${money(unpaid.reduce((n, inv) => n + Number(inv.total || 0), 0), c.currency)}${overdue.length ? ` · ${overdue.length} overdue` : ''}`, action: { label: 'Billing', onClick: () => onTab('billing') } });
  if (suspended.length) flags.push({ tone: 'warn', icon: 'pause', text: `${suspended.length} server${suspended.length === 1 ? '' : 's'} suspended`, action: { label: 'Servers', onClick: () => onTab('services') } });
  if (failed.length) flags.push({ tone: 'danger', icon: 'server', text: `${failed.length} server${failed.length === 1 ? ' has' : 's have'} not come up`, action: { label: 'Servers', onClick: () => onTab('services') } });
  if (waiting.length === 1) flags.push({ tone: 'warn', icon: 'inbox', text: `1 ticket waiting for a reply from us${waiting[0].subject ? `: ${waiting[0].subject}` : ''}`, action: { label: 'Open ticket', href: `/staff/inbox/${waiting[0].id}` } });
  else if (waiting.length) flags.push({ tone: 'warn', icon: 'inbox', text: `${waiting.length} tickets waiting for a reply from us`, action: { label: 'Support', onClick: () => onTab('support') } });
  if (!flags.length) return null;
  const one = flags.length === 1;
  const tone = flags.some((f) => f.tone === 'danger') ? 'danger' : flags.some((f) => f.tone === 'warn') ? 'warn' : 'info';
  const act = (f) => {
    if (!f.action) return null;
    if (f.action.href) return html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" href=${f.action.href}>${f.action.label}<//>`;
    if (f.action.icon) return html`<${Button} size="sm" variant="outline" icon=${f.action.icon} loading=${f.action.busy} disabled=${Boolean(busy)} onClick=${f.action.onClick}>${f.action.label}<//>`;
    return html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" disabled=${Boolean(busy)} onClick=${f.action.onClick}>${f.action.label}<//>`;
  };
  return html`
    <${Callout} tone=${tone} icon=${one ? flags[0].icon : 'alert-triangle'} title=${one ? undefined : 'Needs attention'} actions=${one ? act(flags[0]) : undefined}>
      ${one
        ? flags[0].text
        : flags.map((f) => html`
          <div key=${f.text} class="mcsh-staff-flag">
            ${iconNode(f.icon, 14)}<span>${f.text}</span>
            <div>${act(f)}</div>
          </div>
        `)}
    <//>
  `;
}

/**
 * Add to or take from the wallet. One dialog: the two cards say which way the
 * money goes, the button names the amount, and a deduction can never take the
 * balance below zero.
 */
function CreditModal({ id, customer: c, onClose, onDone }) {
  const [creditMode, setCreditMode] = useState('add');
  const [credit, setCredit] = useState('');
  const [creditNote, setCreditNote] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = Number(credit);
  const balance = Number(c.credit_balance || 0);
  const wallet = c.credit_currency || 'USD';
  const overdrawn = creditMode === 'deduct' && Number(credit) > Number(c.credit_balance || 0);
  const ready = amount > 0 && !overdrawn;
  const name = customerName(c);

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    const signed = creditMode === 'deduct' ? -amount : amount;
    setBusy(true);
    try {
      await staffApi.post(`staff/customers/${id}/credit`, { amount: signed, description: creditNote.trim() || (signed > 0 ? 'Staff credit' : 'Staff deduction') });
      showToast(signed > 0 ? `${money(amount, wallet)} added to ${name}'s wallet` : `${money(amount, wallet)} taken from ${name}'s wallet`);
      onDone?.();
    } catch (err) {
      showToast(`Could not adjust ${name}'s wallet · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${StaffModal} title="Adjust wallet credit" subtitle=${`${name} · balance ${money(balance, wallet)}`} icon="wallet" onClose=${onClose} busy=${busy}
      tone=${creditMode === 'deduct' ? 'danger' : undefined}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-credit" variant=${creditMode === 'add' ? 'accent' : 'danger'} icon=${creditMode === 'add' ? 'plus' : 'minus'} loading=${busy} disabled=${!ready}>
          ${creditMode === 'add' ? 'Add' : 'Deduct'} ${amount > 0 ? money(amount, wallet) : 'credit'}
        <//>
      `}>
      <form id="staff-credit" class="mcsh-stack" onSubmit=${submit}>
        <div class="mcsh-staff-choices" role="radiogroup" aria-label="Direction">
          <${ChoiceCard} on=${creditMode === 'add'} icon="plus" title="Add credit" body="Goodwill, a comp or an outside payment" disabled=${busy} onPick=${() => setCreditMode('add')} />
          <${ChoiceCard} on=${creditMode === 'deduct'} icon="minus" title="Deduct credit" body="A correction or a clawback; never below zero" tone="danger" disabled=${busy} onPick=${() => setCreditMode('deduct')} />
        </div>
        <${Field} label=${`Amount in ${wallet}`} id="staff-credit-amount" required
          error=${overdrawn ? `Only ${money(balance, wallet)} is in the wallet` : ''}
          hint=${creditMode === 'add' ? 'Spendable on their next invoice right away' : `Leaves ${money(Math.max(0, balance - (amount > 0 ? amount : 0)), wallet)} in the wallet`}>
          <${TextInput} type="number" min="0.01" step="0.01" max="99999999" value=${credit} onChange=${setCredit} placeholder="0.00" disabled=${busy} autofocus />
        <//>
        <${Field} label="Reason" id="staff-credit-note" optional hint="Shows in the customer's wallet history and, for credit added, in the email we send them">
          <${TextInput} maxlength="120" value=${creditNote} onChange=${setCreditNote} placeholder=${creditMode === 'add' ? 'Goodwill for the outage on the 3rd' : 'Duplicate credit from the 4th'} disabled=${busy} />
        <//>
      </form>
    <//>
  `;
}

/** A new password set by staff, for a customer the reset email cannot reach. */
function PasswordModal({ id, customer: c, onClose, onDone }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const name = customerName(c);
  const ready = password.length >= 8;

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      await staffApi.post(`staff/customers/${id}/reset-password`, { password });
      showToast(`Password reset for ${name} · they were signed out everywhere`);
      onDone?.();
    } catch (err) {
      showToast(`Could not reset ${name}'s password · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${StaffModal} title="Set a new password for this customer?" subtitle=${c.email} icon="lock" tone="danger" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-password" variant="danger" icon="lock" loading=${busy} disabled=${!ready}>Set password<//>
      `}>
      <form id="staff-password" class="mcsh-stack" onSubmit=${submit}>
        <${Callout} tone="warn" compact>
          ${c.has_password === false ? 'They sign in without a password today; this adds one.' : 'Their current password stops working at once.'}
          ${' '}Every session ends and they are emailed that staff changed it. Tell them the new one through a channel you trust.
        <//>
        <${Field} label="New password" id="staff-new-password" required hint="At least 8 characters">
          <${TextInput} type="password" autocomplete="new-password" maxlength="128" value=${password} onChange=${setPassword} disabled=${busy} autofocus />
        <//>
      </form>
    <//>
  `;
}

export function StaffCustomerPage({ id }) {
  const { data: hub, error, loading, reload } = useLoad(() => staffApi.get(`staff/customers/${id}`), [id]);
  const me = useMe();
  const departments = useDepartments();
  const [tab, setTab] = useTab(TABS, 'overview');
  const [busy, setBusy] = useState('');
  const [ledgerKey, setLedgerKey] = useState(0);
  const [raising, setRaising] = useState(false);
  const [openingTicket, setOpeningTicket] = useState(false);
  const [addingNote, setAddingNote] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  // The money and password forms are dialogs, opened from the menu, the
  // Billing tab and the Account tab's danger zone: most visits are to read,
  // and a form that is always open is a form that is filled in by mistake.
  const [showCredit, setShowCredit] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [standing, setStanding] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const { open: peek, node: quickNode } = useQuickView({ onChanged: reload });
  // Dialogs and the account tab load on first use, so the record opens without them.
  const chooser = useLazy('staff-impersonate', () => import('../components/staff-impersonate.js'));
  const ticketForm = useLazy('staff-ticket-form', () => import('../components/staff-ticket-form.js'));
  const invoiceForm = useLazy('staff-invoice-form', () => import('../components/staff-invoice-form.js'));
  const account = useLazy('staff-account', () => import('../components/staff-account.js'));
  const openTicketForm = async () => { if (await ticketForm.ready()) setOpeningTicket(true); };
  const openInvoiceForm = async () => { if (await invoiceForm.ready()) setRaising(true); };
  const openProfile = async () => { if (await account.ready()) setEditingProfile(true); };
  const openStanding = async () => { if (await account.ready()) setStanding(true); };

  const c = hub?.customer;
  const services = hub?.services || [];
  const invoices = hub?.invoices || [];
  const tickets = hub?.tickets || [];
  const notes = hub?.notes || [];
  const name = displayName(c);

  // The palette's "Recent records": once the person has a name to show.
  useEffect(() => {
    if (c) rememberRecord({ path: `/staff/customers/${id}`, label: name, kind: 'customer', hint: `Customer · ${c.email}` });
  }, [c?.id, c?.email, name]);
  useEffect(() => { if (hub) setUpdatedAt(new Date()); }, [hub]);
  useEffect(() => { if (tab === 'account') account.ready(); }, [tab]);

  /** Runs one action; `failed` is what the error toast opens with ("Could not suspend survival.okoro"). */
  async function run(kind, fn, done, failed = `Could not update ${name}`) {
    setBusy(kind);
    try {
      await fn();
      if (done) showToast(done);
      reload();
    } catch (err) {
      showToast(`${failed} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  }

  /** The dialog's save: it closes on success and stays open, with the reason in a toast, when this throws. */
  const saveNote = async (body) => {
    await staffApi.post(`staff/customers/${id}/notes`, { body });
    showToast(`Note saved on ${name}`);
    reload();
  };

  // Which kind of support session: the chooser posts staff/customers/${id}/impersonate itself.
  const [impersonating, setImpersonating] = useState(false);
  const impersonate = async () => { if (await chooser.ready()) setImpersonating(true); };

  const toggleService = async (row) => {
    const changed = await changeSuspension({
      confirm: confirmDialog, id: row.id, name: row.hostname || 'this service', suspended: row.status === 'suspended',
      setBusy: (on) => setBusy(on ? `svc-${row.id}` : ''),
    });
    if (changed) reload();
  };

  const markPaid = async (inv) => {
    const label = inv.invoice_number || `invoice #${inv.id}`;
    const ok = await confirmDialog({
      title: `Mark ${inv.invoice_number || `invoice #${inv.id}`} as paid?`,
      body: html`<p>${money(inv.total, inv.currency)} is recorded as settled outside the gateways and the services on it are activated.</p>`,
      confirmLabel: 'Mark paid',
      icon: 'check-circle',
    });
    if (!ok) return;
    // A 400 or 409 says the invoice was paid or closed meanwhile; the reload shows how.
    run(`inv-${inv.id}`, () => staffApi.post(`staff/invoices/${inv.id}/mark-paid`).catch((err) => {
      if (err?.status === 400 || err?.status === 409) reload();
      throw err;
    }), `${label} marked paid`, `Could not mark ${label} paid`);
  };

  const exportData = async () => {
    const ok = await confirmDialog({
      title: `Download everything we hold about ${name}?`,
      body: html`<p>One JSON file with the account, sign-ins, billing, services, support conversations, community posts, emails sent and activity. It includes staff notes about them, so review those before sending. The download is recorded in the customer's activity log.</p>`,
      confirmLabel: 'Download data',
      icon: 'download',
    });
    if (!ok) return;
    run('export', async () => {
      const loaded = await account.ready();
      if (!loaded) throw new Error('The export code did not load');
      return loaded.downloadPrivacyExport(c);
    }, null, `Could not export ${name}'s data`);
  };

  if (error) {
    return html`<${StaffPage} icon="users" title="Customer" back=${{ href: '/staff/customers', label: 'Customers' }}><${LoadError} message=${error} onRetry=${reload} /><//>`;
  }
  // A refresh keeps the record on screen and spins the header's icon; the first
  // load, or another customer's id in the address, is a skeleton.
  if (!c || (loading && String(c.id) !== String(id))) {
    return html`<${StaffPage} icon="users" title="Customer" back=${{ href: '/staff/customers', label: 'Customers' }}><${CustomerSkeleton} /><//>`;
  }

  const openTicketRows = tickets.filter((t) => !['closed', 'resolved'].includes(String(t.status)));
  const openTickets = openTicketRows.length;
  const unpaid = invoices.filter((inv) => OPEN_INVOICE.includes(String(inv.status)));
  const owed = unpaid.reduce((n, inv) => n + Number(inv.total || 0), 0);
  const active = services.filter((s) => s.status === 'active').length;
  const closed = c.status === 'closed';
  // A placeholder for a forum author from the old site: readable, never changed.
  const placeholder = c.status === 'unclaimed';
  const here = (key) => `/staff/customers/${id}?tab=${key}`;

  // The newest invoice that was paid, for the days since the customer last paid.
  const lastPaid = invoices
    .filter((inv) => String(inv.status) === 'paid' && Number(inv.total) > 0 && Number.isFinite(toDate(inv.paid_at)?.getTime()))
    .sort((a, b) => toDate(b.paid_at).getTime() - toDate(a.paid_at).getTime())[0];
  const sincePaid = lastPaid ? daysSince(lastPaid.paid_at) : null;
  const refunded = Number(c.lifetime_refunded) || 0;
  const disputes = Number(c.open_disputes) || 0;
  const walletCurrency = c.credit_currency || 'USD';

  // Why a control is off for this member, or nothing when it is on.
  const supportReason = can(me, 'support') ? undefined : needsRole('support');
  const profileReason = closed ? 'A closed account cannot be edited' : placeholder ? 'A forum author from the old site cannot be edited' : supportReason;
  const signInReason = supportReason || (c.status !== 'active' ? 'Only an active account can be signed in as' : undefined);
  const gate = (level, spec) => (can(me, level) ? spec : { ...spec, disabled: true, hint: needsRole(level), onClick: undefined });

  // Actions on the account, then where to go from here, then the two that lock them out.
  const menu = [
    !closed && gate('support', { label: 'Edit profile…', icon: 'pencil', onClick: openProfile }),
    !placeholder && gate('billing', { label: 'New invoice…', icon: 'plus', onClick: openInvoiceForm }),
    !placeholder && gate('billing', { label: 'Adjust credit…', icon: 'wallet', hint: `Balance ${money(c.credit_balance, walletCurrency)}`, onClick: () => setShowCredit(true) }),
    gate('admin', { label: 'Export data…', icon: 'download', hint: 'Everything we hold, as one JSON file', onClick: exportData }),
    c.staff_member && { separator: true },
    c.staff_member && { label: 'Open team member', icon: 'shield', href: '/staff/team', hint: `On the team as ${roleLabel(c.staff_member.role)}` },
    !closed && !placeholder && { separator: true },
    !closed && !placeholder && gate('support', { label: 'Reset password…', icon: 'lock', hint: 'For a customer the reset email cannot reach', danger: true, onClick: () => setShowPassword(true) }),
    !closed && !placeholder && gate('admin', { label: c.status === 'active' ? 'Suspend or ban…' : 'Change standing…', icon: 'shield', danger: c.status === 'active', onClick: openStanding }),
  ];

  // The peek a server row opens: the server itself for a role that reads servers, the order for the rest.
  const serviceQuick = {
    kind: 'order',
    idKey: 'id',
    open: (kind, rowId, opts) => (opts?.row?.server_uuid && canQuickView(me, 'server')
      ? peek('server', opts.row.server_uuid, opts)
      : peek('order', rowId, opts)),
  };

  const serviceTable = (rows, { actions = true } = {}) => html`
    <${DataTable}
      rows=${rows}
      emptyIcon="server"
      emptyTitle="No servers yet"
      emptyBody=${`${name} has not ordered a server yet.`}
      rowHref=${(row) => `/staff/orders/${row.id}`}
      quickView=${serviceQuick}
      keyboard=${actions}
      columns=${[
        { key: 'hostname', label: 'Server', fill: true, render: (r) => html`
          <div class="mcsh-staff-cell">
            <${RowTitle}>${r.hostname || r.product_name || `Order #${r.id}`}<//>
            <${RowSub}>${[r.product_name || '—', r.is_free ? 'free tier' : '', r.amount != null && !r.is_free ? `${money(r.amount, r.currency)}${cycleLabel(r.billing_cycle)}` : ''].filter(Boolean).join(' · ')}<//>
          </div>` },
        { key: 'status', label: 'Status', render: (r) => html`
          <div class="mcsh-staff-cell">
            <${StatusPill} status=${r.status} />
            ${r.platform_status && r.platform_status !== r.status && html`<span class="mcsh-quiet mcsh-xs">server ${humanize(r.platform_status).toLowerCase()}</span>`}
          </div>` },
        { key: 'next_due_date', label: 'Next due', align: 'right', shrink: true, hideBelow: 'md', render: (r) => (r.next_due_date ? dateOnly(r.next_due_date) : EMPTY) },
        ...(actions && can(me, 'support') ? [{ key: 'actions', label: '', interactive: true, render: (r) => {
          const items = [
            r.status === 'suspended' && { label: 'Unsuspend…', icon: 'play', disabled: Boolean(busy), onClick: () => toggleService(r) },
            r.server_uuid && { label: 'Open server', icon: 'terminal', href: `/staff/servers/${r.server_uuid}`, hint: 'Power, console, reinstall' },
            r.status === 'active' && { separator: true },
            r.status === 'active' && { label: 'Suspend…', icon: 'pause', danger: true, disabled: Boolean(busy), onClick: () => toggleService(r) },
          ].filter(Boolean);
          return items.length ? html`<${Menu} ariaLabel=${`Actions for ${r.hostname || `order #${r.id}`}`} items=${items} />` : '';
        } }] : []),
      ]}
    />
  `;

  const invoiceTable = (rows, { actions = true } = {}) => html`
    <${DataTable}
      rows=${rows}
      emptyIcon="receipt"
      emptyTitle="No invoices yet"
      emptyBody="The first order or renewal raises one."
      rowHref=${readsInvoices(me) ? (inv) => `/staff/invoices/${inv.id}` : undefined}
      quickView=${readsInvoices(me) ? { kind: 'invoice', idKey: 'id' } : undefined}
      keyboard=${false}
      columns=${[
        // The invoices list's own columns, less the customer this page already names; the Overview's short list drops the issue date too.
        ...invoiceColumns({ compact: true }).filter((col) => actions || col.key !== 'created_at'),
        actions && can(me, 'billing') && { key: 'actions', label: '', interactive: true, render: (inv) => (OPEN_INVOICE.includes(String(inv.status))
          ? html`<${Menu} ariaLabel=${`Actions for ${inv.invoice_number || `invoice #${inv.id}`}`} items=${[
              { label: 'Mark paid…', icon: 'check-circle', disabled: Boolean(busy), onClick: () => markPaid(inv) },
              { label: 'Open invoice', icon: 'receipt', href: `/staff/invoices/${inv.id}` },
            ]} />`
          : '') },
      ]}
    />
  `;

  // The inbox's row: subject, the last thing said, then `#number · department ·
  // customer`, plus who on staff has it. The hub's rows carry no customer
  // fields of their own, so the person's are filled in.
  const ticketTable = (rows, emptyTitle = 'No tickets yet', emptyBody = `${name} has not asked for help yet.`) => html`
    <${DataTable}
      rows=${rows.map((t) => ({ ...t, user_name: t.user_name || name, user_email: t.user_email || c.email }))}
      emptyIcon="inbox"
      emptyTitle=${emptyTitle}
      emptyBody=${emptyBody}
      rowHref=${(t) => `/staff/inbox/${t.id}`}
      quickView=${{ kind: 'ticket', idKey: 'id' }}
      keyboard=${false}
      stack=${true}
      columns=${[
        ticketColumn({
          departments,
          body: (t) => t.last_message_preview && html`<span class="mcsh-staff-lastmsg" title=${t.last_message_preview}>${t.last_message_preview}</span>`,
          extra: (t) => [t.assigned_agent_name ? `with ${t.assigned_agent_name}` : t.assigned_agent_id ? `with staff #${t.assigned_agent_id}` : ''],
        }),
        ticketStatusColumn(),
        ticketPriorityColumn({ hideBelow: 'md' }),
        ticketWaitingColumn(),
      ]}
    />
  `;

  const tags = Array.isArray(c.tags) ? c.tags.filter(Boolean) : [];
  const discordLinked = Boolean(hub?.discord?.linked);
  // The header's badges: the standing and a linked Discord account. The first labels go on the facts line, so a long name keeps its room.
  const badges = html`
    <${StatusPill} status=${c.status} />
    ${discordLinked && html`<${StatusPill} status="linked" label="Discord" size="sm" title=${`Discord linked${hub.discord.username ? ` · ${hub.discord.username}` : ''}`} />`}
  `;
  const labelChips = tags.length > 0 && html`
    <span class="mcsh-staff-head__tags">
      ${tags.slice(0, 3).map((t) => html`<span key=${t} class="mcsh-pill mcsh-staff-tag" title=${`Label: ${t}`}><${Icon} name="tag" size=${11} /><span class="mcsh-staff-tag__text">${t}</span></span>`)}
      ${tags.length > 3 && html`<span class="mcsh-quiet" title=${tags.slice(3).join(', ')}>+${tags.length - 3}</span>`}
    </span>
  `;

  return html`
    <${StaffPage}
      icon="users"
      class="mcsh-staff-customer"
      title=${name}
      badge=${badges}
      meta=${[
        html`Customer ID <${IdChip} value=${c.id} prefix="" copy />`,
        html`<span title=${when(c.created_at)}>joined ${dateOnly(c.created_at)}</span>`,
        c.last_login_at ? html`<span title=${when(c.last_login_at)}>last sign-in ${ago(c.last_login_at)}</span>` : 'never signed in',
        html`<${CopyText} value=${c.email} mono=${false} label="Copy email" />`,
        c.chat_handle && `@${c.chat_handle}`,
        c.company,
        c.is_free && 'free tier',
        labelChips,
        c.staff_member && html`<${Link} href="/staff/team" title=${`On the team as ${roleLabel(c.staff_member.role)}`}><${StatusPill} status=${c.staff_member.role} label=${roleLabel(c.staff_member.role)} prefix="team · " size="sm" dot=${false} /><//>`,
      ]}
      back=${{ href: '/staff/customers', label: 'Customers' }}
      onRefresh=${reload} refreshing=${loading} updatedAt=${updatedAt}
      actions=${me && html`
        <${Button} size="sm" variant="accent" icon="inbox" disabled=${Boolean(busy)} disabledReason=${supportReason} loading=${ticketForm.busy} onClick=${openTicketForm} title="Open a ticket on their behalf">Open a ticket…<//>
        <${Button} size="sm" icon="user-check" disabled=${Boolean(busy)} loading=${chooser.busy} disabledReason=${signInReason} onClick=${impersonate} title="Their panel, in a new tab">Sign in as…<//>
        <${Menu} items=${menu} ariaLabel="More customer actions" variant="ghost" disabled=${Boolean(busy)} />
      `}
    >
      ${impersonating && chooser.mod && html`<${chooser.mod.ImpersonateChooser} customerId=${id} customerName=${name} customerEmail=${c.email} me=${me} onClose=${() => setImpersonating(false)} />`}
      ${openingTicket && ticketForm.mod && html`<${ticketForm.mod.NewTicketModal} customer=${c} onClose=${() => setOpeningTicket(false)} onCreated=${() => { setOpeningTicket(false); reload(); }} />`}
      ${editingProfile && account.mod && html`<${account.mod.ProfileEditor} customer=${c} me=${me} onSaved=${() => { setEditingProfile(false); reload(); }} onCancel=${() => setEditingProfile(false)} />`}
      ${showCredit && html`<${CreditModal} id=${id} customer=${c} onClose=${() => setShowCredit(false)} onDone=${() => { setShowCredit(false); setLedgerKey((k) => k + 1); reload(); }} />`}
      ${showPassword && html`<${PasswordModal} id=${id} customer=${c} onClose=${() => setShowPassword(false)} onDone=${() => { setShowPassword(false); reload(); }} />`}
      ${standing && account.mod && html`<${account.mod.StandingModal} customer=${c} me=${me} onClose=${() => setStanding(false)} onChanged=${reload} />`}
      ${raising && invoiceForm.mod && html`<${invoiceForm.mod.NewInvoiceDrawer} customer=${c} onClose=${() => setRaising(false)} onCreated=${() => { setRaising(false); reload(); }} />`}
      ${addingNote && html`<${NoteDialog} customerName=${name} onSave=${saveNote} onClose=${() => setAddingNote(false)} />`}

      <${AttentionStrip} customer=${c} services=${services} invoices=${invoices} tickets=${tickets} me=${me} busy=${busy}
        onResend=${() => run('verify', () => staffApi.post(`staff/customers/${id}/resend-verification`), `Verification email sent to ${c.email}`)}
        onTab=${setTab} />

      <${StatStrip} cols=${6}>
        <${Stat} icon="banknote" tone=${Number(c.lifetime_paid) > 0 ? 'accent' : 'muted'} label="Lifetime paid" value=${lifetimePaid(c)} sub=${c.first_order_at ? `Since ${dateOnly(c.first_order_at)}` : 'No order yet'} href=${here('billing')} />
        <${Stat} icon="coins" tone=${disputes > 0 ? 'danger' : refunded > 0 ? 'warn' : 'muted'} label="Refunded" value=${money(refunded, c.currency)} sub=${disputes > 0 ? `${num(disputes)} open ${disputes === 1 ? 'dispute' : 'disputes'}` : refunded > 0 ? 'Handed back to them' : 'Nothing refunded'} href=${here('billing')} />
        <${Stat} icon="server" tone="cpu" label="Active servers" value=${active} sub=${services.length > active ? `${services.length} ordered in all` : services.length ? 'All active' : 'None ordered yet'} href=${here('services')} active=${tab === 'services'} />
        <${Stat} icon="inbox" tone=${openTickets ? 'warn' : 'muted'} label="Open tickets" value=${openTickets} sub=${openTickets ? `${tickets.length} in all` : tickets.length ? `${tickets.length} in all, none open` : 'None asked yet'} href=${here('support')} active=${tab === 'support'} />
        <${Stat} icon="clock" tone=${sincePaid == null ? 'muted' : sincePaid >= 180 ? 'danger' : sincePaid >= 60 ? 'warn' : 'muted'} label="Last payment"
          value=${sincePaid == null ? null : sincePaid === 0 ? 'Today' : `${num(sincePaid)} ${sincePaid === 1 ? 'day' : 'days'} ago`}
          sub=${lastPaid ? `Paid ${dateOnly(lastPaid.paid_at)}` : 'No payment yet'} href=${here('billing')} />
        <${Stat} icon="wallet" tone=${Number(c.credit_balance) > 0 ? 'accent' : 'muted'} label="Credit" value=${money(c.credit_balance, walletCurrency)} sub=${c.auto_pay_enabled ? 'Auto-pay on' : 'Auto-pay off'} href=${here('billing')} />
      <//>

      <${Tabs} ariaLabel="Customer" tabs=${TABS.map((t) => ({ ...t, count: t.key === 'services' ? services.length : t.key === 'billing' ? invoices.length : t.key === 'support' ? tickets.length : t.key === 'notes' ? notes.length : undefined }))} value=${tab} onChange=${setTab} />

      <div class="mcsh-staff-hub">
        <div class="mcsh-staff-hub__main mcsh-stack">
          ${tab === 'overview' && html`
            <${LegacyMovePanel} customerId=${id} customerName=${name} move=${hub?.legacy_move} me=${me} onChanged=${reload} />
            <${Panel} icon="server" title="Servers" subtitle="What they are running, newest first" flush=${true}
              action=${services.length > 0 && html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" onClick=${() => setTab('services')}>${services.length > 4 ? `All ${services.length}` : 'Manage'}<//>`}>
              ${serviceTable(services.slice(0, 4), { actions: false })}
            <//>
            <${Panel} icon="receipt" title="Invoices" flush=${true}
              subtitle=${unpaid.length ? `${unpaid.length} unpaid · ${money(owed, c.currency)} owed` : 'Newest first, nothing owed'}
              action=${invoices.length > 0 && html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" onClick=${() => setTab('billing')}>${invoices.length > 4 ? `All ${invoices.length}` : 'Billing'}<//>`}>
              ${invoiceTable(invoices.slice(0, 4), { actions: false })}
            <//>
            <${Panel} icon="inbox" title="Open tickets" flush=${true}
              subtitle=${openTickets ? 'Waiting on us or on them' : 'Nothing open'}
              action=${tickets.length > 0 && html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" onClick=${() => setTab('support')}>${tickets.length > openTickets ? `All ${tickets.length}` : 'Support'}<//>`}>
              ${ticketTable(openTicketRows.slice(0, 4), 'No open tickets', tickets.length ? `Every ticket ${name} opened is closed.` : `${name} has not asked for help yet.`)}
            <//>
            ${can(me, 'support') && html`<${RecentActivity} customerId=${id} limit=${3} onAll=${() => setTab('activity')} />`}
          `}
          ${tab === 'services' && html`
            <${Panel} icon="server" title="Servers" subtitle="Suspend and unsuspend here; power and console are on the server" flush=${true}>
              ${serviceTable(services)}
            <//>
          `}
          ${tab === 'billing' && html`
            <div class="mcsh-stack">
              <${Panel} icon="receipt" title="Invoices" subtitle=${readsInvoices(me)
                ? `Newest first · ${lifetimePaid(c)} paid over the account's life${Number(c.lifetime_refunded) > 0 ? `, ${money(c.lifetime_refunded, c.currency)} refunded` : ''}`
                : `Newest first · ${lifetimePaid(c)} paid · Tier 3 support and above open them`} flush=${true}
                action=${html`<${Button} size="sm" icon="plus" disabledReason=${can(me, 'billing') ? undefined : needsRole('billing')} onClick=${openInvoiceForm}>New invoice…<//>`}>
                ${invoiceTable(invoices)}
              <//>
              ${can(me, 'support') && html`<${WalletLedger} customerId=${id} customer=${c} refreshKey=${ledgerKey}
                action=${html`<${Button} size="sm" icon="wallet" disabledReason=${can(me, 'billing') ? undefined : needsRole('billing')} onClick=${() => setShowCredit(true)}>Adjust credit…<//>`} />`}
              ${can(me, 'billing') && html`<${PaymentMethodsPanel} customerId=${id} />`}
            </div>
          `}
          ${tab === 'support' && html`
            <${Panel} icon="inbox" title="Tickets" subtitle="Most recent message first" flush=${true}>
              ${ticketTable(tickets)}
            <//>
          `}
          ${tab === 'notes' && html`
            <${Panel} icon="file-text" title="Internal notes" subtitle="Only staff see these"
              action=${html`<${Button} size="sm" variant="outline" icon="plus" disabledReason=${can(me, 'tier1') ? undefined : needsRole('tier1')} onClick=${() => setAddingNote(true)}>Add note…<//>`}>
              ${notes.length ? html`
                <ol class="mcsh-staff-notes">
                  ${notes.map((n) => html`<li key=${n.id}><${NoteBlock} note=${n} /></li>`)}
                </ol>
              ` : html`<${EmptyState} compact icon="file-text" title="No notes yet" body=${`Nothing has been written about ${name}. Notes are only ever seen by staff.`} />`}
            <//>
          `}
          ${tab === 'emails' && html`<${EmailsPanel} customerId=${id} />`}
          ${tab === 'account' && !account.mod && html`<${SkeletonRows} rows=${3} height="6rem" />`}
          ${tab === 'account' && account.mod && html`
            <${account.mod.AccountTab} customer=${c} me=${me} onChanged=${reload} confirmDialog=${confirmDialog}
              onResetPassword=${() => setShowPassword(true)}
              onChangeStanding=${openStanding}>
              ${can(me, 'support') && html`<${RelatedAccountsPanel} customerId=${id} />`}
              ${can(me, 'support') && html`<${LinkHistoryPanel} customerId=${id} />`}
            <//>
          `}
          ${tab === 'activity' && html`<${CustomerTimeline} customerId=${id} />`}
        </div>
        <aside class="mcsh-staff-rail" aria-label="About this customer">
          <${CustomerRail} customer=${c} customerId=${id} name=${name} me=${me} notes=${notes} showNotes=${tab !== 'notes'} discord=${hub?.discord} attribution=${hub?.attribution}
            editReason=${profileReason} noteReason=${can(me, 'tier1') ? undefined : needsRole('tier1')} tagReason=${supportReason}
            onEditProfile=${openProfile} onAddNote=${() => setAddingNote(true)} onChanged=${reload} onTab=${setTab} />
        </aside>
      </div>
      ${confirmModal}
      ${quickNode}
    <//>
  `;
}
