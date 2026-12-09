/**
 * The customer's account, as opposed to what they bought: the Account tab on
 * the staff customer hub, the profile editor and the standing dialog.
 *
 * Standing (active / suspended / banned) is admin work with a reason kept;
 * the email's verification, the open sessions and a chat mute are support
 * work; closing the account is the admin decision the customer could also
 * take themselves, with the same guard. Everything that takes access away
 * lives in the tab's danger zone and opens a dialog before it does anything.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { can, needsRole } from '../lib/staff-view.js';
import { showToast } from './toast.js';
import {
  Button,
  Callout,
  ChoiceCard,
  DangerRow,
  DangerZone,
  DataTable,
  EMPTY,
  Facts,
  Field,
  IconButton,
  Inline,
  LoadError,
  Menu,
  Panel,
  PickField,
  RowSub,
  RowTitle,
  StaffModal,
  StatusPill,
  TextInput,
  ago,
  customerName,
  describe,
  toDate,
  useLoad,
  when,
} from './staff-ui.js';

const html = htm.bind(h);

const STANDING = [
  { key: 'active', icon: 'check-circle', title: 'Active', body: 'Can sign in, order and open tickets' },
  { key: 'suspended', icon: 'pause', title: 'Suspended', body: 'Signed out and locked out until lifted; servers keep running' },
  { key: 'banned', icon: 'ban', title: 'Banned', body: 'Locked out for good; the storefront says the account is closed' },
];

const MUTE_OPTIONS = [
  { value: '60', label: '1 hour' },
  { value: '1440', label: '1 day' },
  { value: '10080', label: '1 week' },
  { value: '43200', label: '30 days' },
];

const CURRENCY_CODE = /^[A-Za-z]{3}$/;

/** The profile fields staff may change, in a dialog. Saves only what differs. */
export function ProfileEditor({ customer, me, onSaved, onCancel }) {
  const [form, setForm] = useState({
    email: customer.email || '',
    first_name: customer.first_name || '',
    last_name: customer.last_name || '',
    company: customer.company || '',
    phone: customer.phone || '',
    currency: customer.currency || 'USD',
  });
  const [busy, setBusy] = useState(false);
  const isAdmin = can(me, 'admin');
  const set = (key) => (value) => setForm((prev) => ({ ...prev, [key]: value }));
  const name = customerName(customer);

  const body = {};
  for (const key of ['email', 'first_name', 'last_name', 'company', 'phone']) {
    if ((form[key] || '').trim() !== (customer[key] || '')) body[key] = form[key].trim();
  }
  if (isAdmin && form.currency.trim() && form.currency.trim().toUpperCase() !== (customer.currency || '')) body.currency = form.currency.trim().toUpperCase();
  const emailOk = /.+@.+\..+/.test(form.email.trim());
  const currencyOk = !body.currency || CURRENCY_CODE.test(body.currency);
  const changed = Object.keys(body).length > 0;

  const submit = async (e) => {
    e.preventDefault();
    if (!changed || !emailOk || !currencyOk) return;
    setBusy(true);
    try {
      const out = await staffApi.patch(`staff/customers/${customer.id}`, body);
      const notes = [];
      if (out?.verification_sent) notes.push(`a verification email went to ${body.email}`);
      if (body.email && out?.old_address_notified) notes.push('the old address was told');
      showToast([`Profile saved for ${name}`, ...notes].join(' · '));
      onSaved?.();
    } catch (err) {
      showToast(`Could not save the profile for ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${StaffModal} title="Edit profile" subtitle=${customer.email} icon="pencil" onClose=${onCancel} busy=${busy}
      footer=${html`
        <${Button} onClick=${onCancel} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-profile" variant="accent" icon="save" loading=${busy} disabled=${!changed || !emailOk || !currencyOk}>Save profile<//>
      `}>
      <form id="staff-profile" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Email" id="pf-email" required
          error=${form.email.trim() && !emailOk ? 'Not an email address' : ''}
          hint=${'email' in body ? 'Changing it marks the address unverified, sends a verification email to the new address and tells the old address about the change.' : 'Their sign-in and where invoices go'}>
          <${TextInput} type="email" maxlength="255" value=${form.email} onChange=${set('email')} disabled=${busy} autofocus />
        <//>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${Field} label="First name" id="pf-first" optional><${TextInput} value=${form.first_name} maxlength="100" onChange=${set('first_name')} disabled=${busy} /><//>
          <${Field} label="Last name" id="pf-last" optional><${TextInput} value=${form.last_name} maxlength="100" onChange=${set('last_name')} disabled=${busy} /><//>
          <${Field} label="Company" id="pf-company" optional><${TextInput} value=${form.company} maxlength="255" onChange=${set('company')} disabled=${busy} /><//>
          <${Field} label="Phone" id="pf-phone" optional><${TextInput} type="tel" value=${form.phone} maxlength="50" onChange=${set('phone')} disabled=${busy} /><//>
          ${isAdmin && html`
            <${Field} label="Billing currency" id="pf-currency" hint="Applies to future invoices" error=${currencyOk ? '' : 'Three letters, like USD or EUR'}>
              <${TextInput} mono value=${form.currency} maxlength="3" onChange=${set('currency')} disabled=${busy} />
            <//>
          `}
        </div>
      </form>
    <//>
  `;
}

/**
 * Active, suspended or banned: three cards, a reason that is kept on the
 * record, and one button that says what it will do. Admin only; the API
 * refuses anyone else.
 */
export function StandingModal({ customer, me, onClose, onChanged }) {
  // Opens on the likely destination, so the button says what it will do at once.
  const [wanted, setWanted] = useState(customer.status === 'active' ? 'suspended' : 'active');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const isAdmin = can(me, 'admin');
  const name = customerName(customer);
  const leaving = wanted !== 'active';
  const same = wanted === customer.status;
  const reasonOk = !leaving || reason.trim().length >= 3;
  const verb = wanted === 'active' ? 'Reactivate' : wanted === 'banned' ? 'Ban' : 'Suspend';

  const apply = async (e) => {
    e.preventDefault();
    if (same || !reasonOk || !isAdmin) return;
    setBusy(true);
    try {
      const out = await staffApi.patch(`staff/customers/${customer.id}`, { status: wanted, reason: reason.trim() || undefined });
      const ended = Number(out?.sessions_ended || 0);
      showToast(`${name} ${wanted === 'active' ? 'reactivated' : wanted}${ended ? ` · ${ended} session${ended === 1 ? '' : 's'} ended` : ''}`);
      onChanged?.();
      onClose?.();
    } catch (err) {
      showToast(`Could not ${verb.toLowerCase()} ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${StaffModal} title=${customer.status === 'active' ? 'Suspend or ban' : 'Change standing'} subtitle=${customer.email} icon="shield"
      tone=${leaving && !same ? 'danger' : undefined} onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-standing" variant=${leaving ? 'danger' : 'accent'} loading=${busy} disabled=${same || !reasonOk || !isAdmin}>${verb} account<//>
      `}>
      <form id="staff-standing" class="mcsh-stack" onSubmit=${apply}>
        ${!isAdmin && html`<${Callout} tone="warn" compact>Changing it needs an admin.<//>`}
        <div class="mcsh-staff-choices mcsh-staff-choices--stack" role="radiogroup" aria-label="Account standing">
          ${STANDING.map((s) => html`<${ChoiceCard} key=${s.key} on=${wanted === s.key} icon=${s.icon} title=${s.title} body=${s.body} disabled=${busy || !isAdmin} tone=${s.key === 'banned' ? 'danger' : ''} onPick=${() => setWanted(s.key)} />`)}
        </div>
        ${!same && html`
          <${Callout} tone=${leaving ? 'danger' : 'info'} compact>
            ${leaving
              ? `${name} is signed out everywhere and cannot sign in${wanted === 'banned' ? ' again. The storefront tells them the account is closed' : ' until the suspension is lifted'}. Their servers keep running. If those should stop too, suspend them from the orders.`
              : `${name} can sign in again right away.`}
          <//>
        `}
        ${leaving && html`
          <${Field} label="Reason" id="st-reason" required hint="Kept on the record">
            <${TextInput} value=${reason} maxlength="500" placeholder="Chargeback on MCS-10471; three accounts from one card" onChange=${setReason} disabled=${busy || !isAdmin} />
          <//>
        `}
      </form>
    <//>
  `;
}

function MuteModal({ customer, onClose, onChanged }) {
  const [minutes, setMinutes] = useState('60');
  const [busy, setBusy] = useState(false);
  const handle = customer.chat_handle ? `@${customer.chat_handle}` : customerName(customer);
  const picked = MUTE_OPTIONS.find((o) => o.value === minutes) || MUTE_OPTIONS[0];
  const mute = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await staffApi.post(`staff/customers/${customer.id}/chat-mute`, { minutes: Number(minutes) });
      showToast(`${handle} muted in community chat for ${picked.label}`);
      onChanged?.();
      onClose?.();
    } catch (err) {
      showToast(`Could not mute ${handle} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`
    <${StaffModal} title="Mute in community chat" subtitle=${handle} icon="volume-x" size="sm" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-mute" variant="accent" icon="volume-x" loading=${busy}>Mute for ${picked.label}<//>
      `}>
      <form id="staff-mute" class="mcsh-stack" onSubmit=${mute}>
        <${PickField} id="mute-for" label="Mute for" value=${minutes} options=${MUTE_OPTIONS} onChange=${setMinutes} disabled=${busy} hint="They can read the chat but cannot post until the mute ends." />
      </form>
    <//>
  `;
}

/** Who they are to the brand and how they get in, with the small actions that go with it. */
function AccountFacts({ customer, me, onChanged }) {
  const [busy, setBusy] = useState('');
  const [muting, setMuting] = useState(false);
  const name = customerName(customer);
  const closed = customer.status === 'closed';
  const placeholder = customer.status === 'unclaimed';
  const fixed = closed || placeholder;
  const muted = customer.chat_muted_until && toDate(customer.chat_muted_until) > new Date();
  const isAdmin = can(me, 'admin');
  const support = can(me, 'support');

  const act = async (kind, fn, done, failed) => {
    setBusy(kind);
    try {
      const out = await fn();
      if (kind === 'resend' && out?.sent === false) showToast(`Could not send the verification email to ${customer.email} · email is not set up for this brand`, 'error');
      else showToast(done);
      onChanged?.();
    } catch (err) {
      showToast(`${failed} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };
  const resend = () => act('resend', () => staffApi.post(`staff/customers/${customer.id}/resend-verification`), `Verification email sent to ${customer.email}`, `Could not send the verification email to ${customer.email}`);
  const markVerified = () => act('verify', () => staffApi.post(`staff/customers/${customer.id}/mark-verified`), `${customer.email} marked verified`, `Could not mark ${customer.email} verified`);
  const liftMute = () => act('mute', () => staffApi.post(`staff/customers/${customer.id}/chat-mute`, { minutes: 0 }), `Chat mute lifted for ${name}`, `Could not lift the chat mute for ${name}`);

  // A role below the one an action needs sees the entry, dimmed, with what it needs.
  const items = [];
  if (!customer.email_verified && !fixed) items.push({ label: 'Mark email verified', icon: 'check-check', hint: isAdmin ? 'Vouch for an address the customer proved another way' : needsRole('admin'), disabled: !isAdmin, onClick: markVerified });
  if (!closed) {
    if (muted) items.push({ label: 'Lift chat mute', icon: 'unlock', disabled: !support, hint: support ? undefined : needsRole('support'), onClick: liftMute });
    else items.push({ label: 'Mute in community chat…', icon: 'volume-x', onClick: () => setMuting(true), disabled: !support || !customer.chat_handle, hint: !support ? needsRole('support') : customer.chat_handle ? undefined : 'No chat handle yet' });
  }

  // The header carries the email, the handle and the join date, and the
  // Overview's Profile panel how they sign in and where they signed up from;
  // this panel holds only what its actions act on.
  const standingNote = closed ? 'A closed account cannot be reopened.' : placeholder ? 'Stands for a forum author from the old site until they move their account.' : !isAdmin ? 'Changing it needs an admin.' : '';
  return html`
    <${Panel} icon="shield" title="Account" subtitle="Their standing, their email and their chat handle"
      action=${(!customer.email_verified && !fixed || items.length > 0) && html`
        <${Inline}>
          ${!customer.email_verified && !fixed && html`<${Button} size="sm" icon="send" loading=${busy === 'resend'} disabled=${Boolean(busy)} disabledReason=${support ? undefined : needsRole('support')} onClick=${resend}>Resend verification<//>`}
          ${items.length > 0 && html`<${Menu} items=${items} ariaLabel="Account actions" disabled=${Boolean(busy)} />`}
        <//>
      `}>
      <${Facts} cols=${2} items=${[
        { label: 'Standing', value: html`<${StatusPill} status=${customer.status} />${customer.status_reason ? html` <span class="mcsh-quiet mcsh-xs">${customer.status_reason}</span>` : ''}${standingNote ? html` <span class="mcsh-quiet mcsh-xs">${standingNote}</span>` : ''}` },
        { label: 'Email verification', value: html`<${StatusPill} status=${customer.email_verified ? 'verified' : 'unverified'} />${customer.email_verified && customer.email_verified_at ? html` <span class="mcsh-quiet mcsh-xs">${when(customer.email_verified_at)}</span>` : ''}` },
        { label: 'Community chat', value: customer.chat_handle
          ? html`@${customer.chat_handle}${muted ? html` <${StatusPill} status="muted" size="sm" title=${`Until ${when(customer.chat_muted_until)}`} />` : ''}`
          : html`<span class="mcsh-quiet">No handle yet</span>` },
        { label: 'Last sign-in', value: customer.last_login_at ? when(customer.last_login_at) : 'Never' },
      ]} />
      ${muting && html`<${MuteModal} customer=${customer} onClose=${() => setMuting(false)} onChanged=${onChanged} />`}
    <//>
  `;
}

function Sessions({ customer, me, refreshKey, confirmDialog }) {
  const support = can(me, 'support');
  const sessions = useLoad(() => (support ? staffApi.get(`staff/customers/${customer.id}/sessions`).catch(() => []) : Promise.resolve([])), [customer.id, refreshKey, support]);
  const [busy, setBusy] = useState('');
  const rows = Array.isArray(sessions.data) ? sessions.data : [];
  const name = customerName(customer);

  const revoke = async (row) => {
    const all = !row;
    if (all) {
      const ok = await confirmDialog({
        title: `Sign ${name} out everywhere?`,
        body: html`<p>Every device and browser they are signed in on has to sign in again.</p>`,
        confirmLabel: 'Sign out everywhere',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(all ? 'all' : `s-${row.id}`);
    try {
      const out = await staffApi.post(`staff/customers/${customer.id}/revoke-sessions`, all ? {} : { token_id: row.id });
      const n = Number(out?.revoked ?? 0);
      showToast(`${n} session${n === 1 ? '' : 's'} ended for ${name}`);
      sessions.reload();
    } catch (err) {
      showToast(`Could not ${all ? `sign ${name} out` : 'end the session'} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  // A staff support session is not one of their devices; it is counted apart.
  const own = rows.filter((r) => r.kind !== 'support').length;
  const staffSessions = rows.length - own;
  return html`
    <${Panel} icon="log-in" title="Sessions" flush=${support} subtitle=${!support ? 'Where they are signed in' : rows.length ? `${own ? `Signed in on ${own} device${own === 1 ? '' : 's'}` : 'Not signed in themselves'}${staffSessions ? ` · ${staffSessions} staff support session${staffSessions === 1 ? '' : 's'}` : ''}` : 'Where they are signed in'} flush=${true}
      action=${support && rows.length > 0 && html`<${Button} size="sm" icon="log-out" loading=${busy === 'all'} disabled=${Boolean(busy)} onClick=${() => revoke(null)}>Sign out everywhere…<//>`}
    >
      ${!support && html`<${Callout} tone="info" icon="lock" compact>Sessions are for Tier 3 support and above.<//>`}
      ${support && sessions.error && html`<${LoadError} message=${sessions.error} onRetry=${sessions.reload} />`}
      ${support && html`<${DataTable}
        loading=${sessions.loading}
        rows=${rows}
        emptyIcon="log-in"
        emptyTitle="No open sessions"
        emptyBody="Nothing is signed in as this customer right now."
        columns=${[
          { key: 'client', label: 'Session', fill: true, render: (r) => html`
            <div class="mcsh-staff-cell">
              <${RowTitle} title=${r.user_agent || ''}>${r.user_agent || 'Unknown client'}<//>
              <${RowSub} mono>${r.ip_address || EMPTY}${r.country_code ? ` · ${r.country_code}` : ''}<//>
            </div>` },
          { key: 'kind', label: 'Kind', shrink: true, render: (r) => html`<${StatusPill} status=${r.kind === 'support' ? 'support session' : r.kind} />` },
          { key: 'created_at', label: 'Signed in', shrink: true, render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
          { key: 'expires', label: 'Expires', shrink: true, hideBelow: 'md', render: (r) => html`<span title=${when(r.refresh_expires_at || r.expires_at)}>${ago(r.refresh_expires_at || r.expires_at)}</span>` },
          { key: 'actions', label: '', align: 'right', interactive: true, render: (r) => html`<${IconButton} icon="x" label="End this session" disabled=${Boolean(busy)} loading=${busy === `s-${r.id}`} onClick=${() => revoke(r)} />` },
        ]}
      />`}
    <//>
  `;
}

/**
 * Hand a JSON file to the browser. The staff client already knows how to ask
 * for a step-up and retry, so the document comes through it as parsed JSON
 * rather than through a bare fetch that would have to learn the same dance.
 */
function saveJson(document, name) {
  const blob = new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = window.document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Build the customer's data export through the API, save it, and say what it
 * held. Shared by the privacy panel and the record's overflow menu.
 */
export async function downloadPrivacyExport(customer) {
  const bundle = await staffApi.get(`staff/customers/${customer.id}/data-export`);
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  saveJson(bundle, `customer-${customer.id}-data-${stamp}.json`);
  const counts = bundle?.meta?.counts || {};
  const rows = Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
  showToast(`Export saved for ${customerName(customer)} · ${rows} record${rows === 1 ? '' : 's'} across ${Object.keys(counts).length} sections`);
}

/**
 * The privacy policy promises anyone a copy of what we hold about them. This
 * is that copy: one document, every table, built by the API and audited on
 * the customer's own record. Like closing the account, it takes an admin who
 * has stepped up, because it is the whole person in one file.
 */
function PrivacyExport({ customer, me }) {
  const [busy, setBusy] = useState(false);
  const isAdmin = can(me, 'admin');
  const run = async () => {
    setBusy(true);
    try {
      await downloadPrivacyExport(customer);
    } catch (err) {
      showToast(`Could not export the data of ${customerName(customer)} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`
    <${Panel} icon="file-text" title="Privacy request" subtitle="Everything we hold about this customer, as one JSON file"
      action=${html`<${Button} size="sm" icon="download" loading=${busy} disabledReason=${isAdmin ? undefined : needsRole('admin')} onClick=${run}>Download data<//>`}
    >
      <p class="mcsh-quiet mcsh-sm">
        Use this to answer an access or portability request. The file holds the account, sign-ins, billing,
        services, support conversations, community posts, emails sent, activity and analytics. It never includes
        passwords, session tokens, two-factor secrets or payment tokens. It does include staff notes and internal
        ticket notes about the customer, so review them before sending. The download is recorded in the
        customer's activity log.
      </p>
    <//>
  `;
}

/** Close and anonymize: a reason that is kept, and the email typed back, because there is no undo. */
function CloseAccountModal({ customer, onClose, onChanged }) {
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = reason.trim().length >= 3 && typed.trim().toLowerCase() === String(customer.email || '').toLowerCase();
  const close = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      await staffApi.post(`staff/customers/${customer.id}/close`, { reason: reason.trim() });
      showToast(`${customer.email} closed and anonymized`);
      onChanged?.();
      onClose?.();
    } catch (err) {
      const d = err?.detail;
      showToast(`Could not close ${customer.email} · ${d && typeof d === 'object' ? d.message || describe(err) : describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`
    <${StaffModal} title="Close and anonymize this account?" subtitle=${customer.email} icon="user-x" tone="danger" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-close-account" variant="danger" icon="user-x" loading=${busy} disabled=${!ready}>Close account<//>
      `}>
      <form id="staff-close-account" class="mcsh-stack" onSubmit=${close}>
        <${Callout} tone="danger" compact>
          The name, email and phone are scrubbed, every session ends and nobody can sign in again. There is no undo.
          The API refuses while the account still has active services or unpaid invoices.
        <//>
        <${Field} label="Reason" id="cl-reason" required hint="Kept on the record">
          <${TextInput} value=${reason} maxlength="500" placeholder="Customer asked for deletion on ticket #1842" onChange=${setReason} disabled=${busy} autofocus />
        <//>
        <${Field} label=${html`Type <strong class="mcsh-mono">${customer.email}</strong> to continue`} id="cl-phrase">
          <${TextInput} mono maxlength="255" value=${typed} onChange=${setTyped} disabled=${busy} autocomplete="off" spellcheck="false" />
        <//>
      </form>
    <//>
  `;
}

/**
 * The Account tab: the facts, the sessions, the privacy export, anything the
 * page slots in (`children`, the related accounts), and the danger zone.
 * `onResetPassword` and `onChangeStanding` open the page's dialogs; a row
 * appears when its callback is given and the account takes it, and a role
 * below the one the row needs sees it dimmed with what it needs.
 */
export function AccountTab({ customer, me, onChanged, confirmDialog, onResetPassword, onChangeStanding, children }) {
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState('');
  const [closing, setClosing] = useState(false);
  const changed = () => { setRefresh((k) => k + 1); onChanged?.(); };
  const name = customerName(customer);
  // A closed account, or a placeholder for a forum author from the old site,
  // takes none of the rows below.
  const fixed = customer.status === 'closed' || customer.status === 'unclaimed';
  const isAdmin = can(me, 'admin');
  const support = can(me, 'support');

  const resetMfa = async () => {
    const ok = await confirmDialog({
      title: `Reset two-factor for ${name}?`,
      body: html`<p>Their authenticator and recovery codes stop working and every session they have ends. They sign in again and, if the brand requires it, must set up a new authenticator. We email them that support removed it.</p>`,
      confirmLabel: 'Reset two-factor',
      danger: true,
    });
    if (!ok) return;
    setBusy('mfa');
    try {
      await staffApi.post(`staff/customers/${customer.id}/reset-mfa`);
      showToast(`Two-factor reset for ${name}`);
      changed();
    } catch (err) {
      showToast(`Could not reset two-factor for ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const rows = [];
  if (!fixed && onResetPassword) {
    rows.push(html`
      <${DangerRow} key="password" title="Reset password"
        description=${customer.has_password === false ? 'They sign in without a password today; setting one adds a password sign-in and ends their sessions.' : 'For a customer the reset email cannot reach. Their current password stops working and every session ends.'}
        action=${html`<${Button} icon="lock" disabled=${Boolean(busy)} disabledReason=${support ? undefined : needsRole('support')} onClick=${onResetPassword}>Reset password…<//>`} />
    `);
  }
  if (!fixed) {
    rows.push(html`
      <${DangerRow} key="mfa" title="Reset two-factor" description="For a customer who lost their authenticator. Recovery codes stop working and every session ends."
        action=${html`<${Button} icon="smartphone" loading=${busy === 'mfa'} disabled=${Boolean(busy)} disabledReason=${isAdmin ? undefined : needsRole('admin')} onClick=${resetMfa}>Reset two-factor…<//>`} />
    `);
  }
  if (!fixed && onChangeStanding) {
    rows.push(html`
      <${DangerRow} key="standing" title=${customer.status === 'active' ? 'Suspend or ban' : 'Change standing'}
        description=${customer.status === 'active'
          ? 'Signs them out and locks them out, with the reason kept on the record. Their servers keep running.'
          : `${String(customer.status).replace(/^\w/, (m) => m.toUpperCase())}${customer.status_reason ? `: ${customer.status_reason}` : ''}. Reactivating lets them sign in again right away.`}
        action=${html`<${Button} icon="shield" variant=${customer.status === 'active' ? 'danger' : 'ghost'} disabled=${Boolean(busy)} disabledReason=${isAdmin ? undefined : needsRole('admin')} onClick=${onChangeStanding}>${customer.status === 'active' ? 'Suspend or ban…' : 'Change standing…'}<//>`} />
    `);
  }
  if (!fixed) {
    rows.push(html`
      <${DangerRow} key="close" title="Close account" description="Irreversible. Name, email and phone are scrubbed and nobody can sign in again. Refused while active services or unpaid invoices remain."
        action=${html`<${Button} icon="user-x" variant="danger" disabled=${Boolean(busy)} disabledReason=${isAdmin ? undefined : needsRole('admin')} onClick=${() => setClosing(true)}>Close account…<//>`} />
    `);
  }

  // A closed account is already the record's needs-attention line, with its
  // reason; the Standing fact below says it cannot be reopened.
  return html`
    <div class="mcsh-stack">
      <${AccountFacts} customer=${customer} me=${me} onChanged=${changed} />
      <${Sessions} customer=${customer} me=${me} refreshKey=${refresh} confirmDialog=${confirmDialog} />
      <${PrivacyExport} customer=${customer} me=${me} />
      ${children}
      ${rows.length > 0 && html`
        <${DangerZone} description="Each of these takes access away from the customer. Every one is recorded in their activity log.">
          ${rows}
        <//>
      `}
      ${closing && html`<${CloseAccountModal} customer=${customer} onClose=${() => setClosing(false)} onChanged=${changed} />`}
    </div>
  `;
}
