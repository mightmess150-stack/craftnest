/**
 * The team: everyone with a staff login on this brand.
 *
 * Every member sees who is on the team, their role and when they last signed
 * in. Admins invite, change roles, end sessions, send a password link and
 * remove people. The owner is shown but only the platform can move
 * ownership.
 *
 * The sign-in policy is read from `GET staff/team/policy` on load and
 * again after a setting is changed (the PATCH's answer stands in meanwhile);
 * the team payload's copy of it only fills in while that request is out. The
 * route answers `{ require_mfa, remember_device_days }`: whether the brand
 * requires a second factor, and for how many days a browser a member
 * remembered at sign-in skips the code. Nothing says who last changed it, so
 * the panel does not claim to know.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { showToast } from '../components/toast.js';
import { can, fetchMe, needsRole, roleLabel, useMe } from '../lib/staff-view.js';
import { peek, publish } from '../lib/panel-resource.js';
import {
  Avatar,
  Button,
  Callout,
  ChoiceCard,
  DataTable,
  Field,
  Link,
  LoadError,
  Menu,
  Panel,
  PickField,
  Segmented,
  StaffGate,
  StaffModal,
  StaffPage,
  StaffWait,
  Stat,
  StatStrip,
  StatusPill,
  TextInput,
  Toggle,
  Toolbar,
  ago,
  customerName,
  dateOnly,
  describe,
  humanize,
  useLoad,
  useStaffConfirm,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

/** What the sign-in policy route last answered, kept in the shared cache. */
const POLICY_KEY = 'staff:team:policy';

/** "Could not invite Ada Lovelace · Email already on the team": the error toast, with the API's reason. */
const fail = (what, err) => showToast(`Could not ${what} · ${describe(err)}`, 'error');

// The tiles filter the table: everyone, the admins, members without a second
// factor, invitations not yet accepted. The choice lives in the address.
const ONLY = {
  all: { label: 'Everyone', keep: () => true },
  admins: { label: 'Admins', keep: (m) => m.role === 'admin' || m.role === 'owner' },
  'mfa-off': { label: 'Two-factor off', keep: (m) => m.mfa_enabled === false },
  invited: { label: 'Invited', keep: (m) => !m.can_sign_in },
};

// Staff are customers too. Which storefront account a teammate is on this
// brand is chosen when they are invited and can be changed later.
const ACCOUNT_COPY = {
  auto: 'Their own: the customer with their email, created the first time they sign in',
  existing: 'A customer account that already exists here, under any email',
  none: 'Console only; nothing on the storefront',
};

// Both rows fit a phone's dialog (about 21rem) without the kit's fade cutting
// the last option: the account row has no icons, the password row short labels.
const ACCOUNT_OPTIONS = [
  { value: 'auto', label: 'Their own' },
  { value: 'existing', label: 'Existing customer' },
  { value: 'none', label: 'None' },
];

const PASSWORD_MODES = [
  { value: 'link', label: 'Email a link', icon: 'mail' },
  { value: 'password', label: 'Temporary password', icon: 'key' },
];

function CustomerPicker({ id, value, onPick, disabled = false }) {
  const [q, setQ] = useState('');
  const [needle, setNeedle] = useState('');
  useEffect(() => { const t = setTimeout(() => setNeedle(q), 250); return () => clearTimeout(t); }, [q]);
  const results = useLoad(() => (needle.trim().length >= 2 ? staffApi.get(`staff/search?q=${encodeURIComponent(needle.trim())}`) : Promise.resolve(null)), [needle]);
  const customers = (results.data?.customers || []).filter((c) => c.status === 'active');
  if (value) {
    return html`
      <div class="mcsh-staff-picked">
        <${Avatar} text=${value.email || value.name} size=${28} />
        <span class="mcsh-staff-who__text"><span class="mcsh-staff-who__name">${customerName(value)}</span><span class="mcsh-staff-who__mail">${value.email}</span></span>
        <${Button} size="sm" onClick=${() => onPick(null)} disabled=${disabled}>Change<//>
      </div>
    `;
  }
  const searching = needle.trim().length >= 2;
  return html`
    <div class="mcsh-stack">
      <${Field} label="Customer account" id=${id} hint=${searching && !results.loading && customers.length === 0 ? 'No active customer matches' : 'Search by email, name or company'}>
        <${TextInput} maxlength="200" value=${q} onChange=${setQ} placeholder="jules@example.com" autofocus disabled=${disabled} />
      <//>
      ${customers.length > 0 && html`
        <div class="mcsh-staff-choices mcsh-staff-choices--stack" role="radiogroup" aria-label="Matching customers">
          ${customers.slice(0, 5).map((c) => html`
            <${ChoiceCard} key=${c.id} on=${false} disabled=${disabled} icon=${html`<${Avatar} text=${c.email || c.name} size=${24} />`}
              title=${customerName(c)} body=${`${c.email} · #${c.id}`} onPick=${() => onPick(c)} />
          `)}
        </div>
      `}
    </div>
  `;
}

/**
 * The storefront half of a team row: the person's third line, under their
 * name and console login. The line is the customer's number and, when it is
 * not active, its state. The line is capped at 10rem, so the account's name
 * and email (worth a look when the email is not the staff login) go in the
 * tooltip and the dialog, not four letters and an ellipsis. For an admin the
 * line is the way in: clicking it opens the attach / create / detach dialog,
 * so the row's action menu stays as it is. For everyone else it opens the
 * customer.
 */
function AccountCell({ link, staffEmail, onManage = null }) {
  const mode = link?.mode || 'auto';
  const c = link?.customer;
  let text;
  let tone = '';
  let title = '';
  if (mode === 'none') text = 'No storefront account';
  else if (c) {
    text = html`<strong>Customer #${c.id}</strong>${c.status && c.status !== 'active' ? ` · ${humanize(c.status)}` : ''}`;
    title = `${customerName(c)}${c.email ? ` · ${c.email}` : ''}${c.email && c.email !== staffEmail ? ' (not the console login)' : ''}`;
  } else if (mode === 'linked') {
    text = 'Account removed';
    tone = ' mcsh-staff-count--warn';
    title = 'The attached customer account no longer exists';
  } else text = 'Made at first sign-in';
  const bag = html`<${Icon} name="shopping-bag" size=${11} />`;
  const inner = html`${bag}<span class="mcsh-staff-store__text">${text}</span>`;
  if (onManage) {
    // In a block of its own: as a flex item of the person column the button
    // would stretch to the email's width and centre its text a few pixels in.
    return html`<div><${Button} variant="quiet" size="sm" class=${`mcsh-staff-store mcsh-staff-store--btn${tone}`} icon=${bag} iconRight=${html`<${Icon} name="pencil" size=${10} />`} title=${`${title ? `${title} · ` : ''}Attach, create or detach the storefront account`} onClick=${onManage}><span class="mcsh-staff-store__text">${text}</span><//></div>`;
  }
  if (c) return html`<${Link} href=${`/staff/customers/${c.id}`} class=${`mcsh-staff-store${tone}`} title=${title}>${inner}<//>`;
  return html`<span class=${`mcsh-staff-store${tone}`} title=${title}>${inner}</span>`;
}

/** Attach a teammate to an existing customer account, make them one, or detach. */
function CustomerLinkModal({ member, onClose, onDone }) {
  const link = member.customer_link || { mode: 'auto', customer: null };
  const current = link.customer;
  // In auto mode an account with their email is theirs already, so a second
  // one with that email cannot be made; the API says attach that one.
  const emailTaken = link.mode === 'auto' && Boolean(current);
  const [choice, setChoice] = useState('existing');
  const [customer, setCustomer] = useState(null);
  const [busy, setBusy] = useState(false);
  const ready = choice === 'existing' ? Boolean(customer) && customer.id !== current?.id : choice === 'create' ? !emailTaken : link.mode !== 'none';
  const label = choice === 'existing' ? 'Attach account' : choice === 'create' ? 'Create account' : 'Detach account';

  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const out = choice === 'none'
        ? await staffApi.delete(`staff/team/${member.id}/customer-link`)
        : await staffApi.put(`staff/team/${member.id}/customer-link`, { mode: choice, customer_id: choice === 'existing' ? customer.id : null });
      showToast(choice === 'none' ? `${member.name} detached from the storefront` : choice === 'create' ? `Customer account created for ${member.name}` : `${member.name} attached to customer #${out?.customer_id ?? customer.id}`);
      onDone?.(out);
    } catch (err) {
      fail(`${choice === 'none' ? 'detach' : choice === 'create' ? 'create an account for' : 'attach'} ${member.name}`, err);
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${StaffModal} title="Storefront account" subtitle=${`${member.name} · ${member.email}`} icon="shopping-bag" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-customer-link" variant=${choice === 'none' ? 'danger' : 'accent'} disabled=${!ready} loading=${busy}>${label}<//>
      `}
    >
      <form id="staff-customer-link" class="mcsh-stack" onSubmit=${submit}>
        <p class="mcsh-quiet mcsh-sm mcsh-staff-store-now">Now: <${AccountCell} link=${link} staffEmail=${member.email} /></p>
        <div class="mcsh-staff-choices mcsh-staff-choices--stack" role="radiogroup" aria-label="Customer account">
          <${ChoiceCard} on=${choice === 'existing'} disabled=${busy} icon="user-check" title="Attach an existing customer" body="They sign in to the storefront as that account; its servers, invoices and tickets are theirs. Its email need not match the one they sign in here with." onPick=${() => setChoice('existing')} />
          <${ChoiceCard} on=${choice === 'create'} disabled=${busy || emailTaken} icon="user-plus" title="Create a new account" body=${emailTaken ? `A customer with ${member.email} already exists and is theirs by email; attach it instead.` : `A fresh, empty customer account with ${member.email}.`} onPick=${() => setChoice('create')} />
          ${link.mode !== 'none' && html`<${ChoiceCard} on=${choice === 'none'} disabled=${busy} icon="user-minus" tone="danger" title="Detach" body="Console only from now on. The customer account stays as it is; the storefront sessions this console opened for them end." onPick=${() => setChoice('none')} />`}
        </div>
        ${choice === 'existing' && html`<${CustomerPicker} id="cl-cust" value=${customer} onPick=${setCustomer} disabled=${busy} />`}
      </form>
    <//>
  `;
}

const ROLE_COPY = {
  owner: 'Everything, and the brand itself',
  admin: 'Everything on this console: team, customers, servers, money',
  billing: 'Tier 3 work plus invoices, credit and refunds',
  support_tier3: 'Customers, tickets and servers end to end, and the escalations; no money',
  support_tier2: 'Tier 1, plus watching servers, asking customers for access, and deciding what Tier 1 held',
  support_tier1: 'The ticket queue a few at a time, log requests, and first-line moderation',
  readonly: 'Can look, cannot change',
};

const ROLE_LEVEL = { readonly: 0, support_tier1: 1, support_tier2: 2, support_tier3: 3, billing: 4, admin: 5, owner: 6 };

const ROLE_HELP = 'Each role is a step up from the one below: Read-only looks; Tier 1 works the ticket queue and triages reports; Tier 2 also watches servers and decides on what Tier 1 held; Tier 3 acts on customers, tickets and servers; Billing adds invoices, credit and refunds; Admin adds the team and these settings; and the Owner holds the brand itself. The console hides what a role would be refused.';

const POLICY_HELP = 'Two-factor is a code from an authenticator app on top of the password, asked for at sign-in and again before money, support sessions and actions that end a server. With the policy on, nobody can turn their own off.';

/** The days a remembered browser may skip the code: what the select offers. The API takes any whole number from 0 to 90. */
const REMEMBER_CHOICES = [0, 7, 14, 30, 60, 90];

const REMEMBER_HELP = 'A remembered browser still needs the password. A sign-in that skips the code does not count as a recent code, so money and server actions still ask for one.';

const daysWord = (days) => (days === 0 ? 'Never' : `${days} day${days === 1 ? '' : 's'}`);

/** The days select's options, with the current value added when it is one the list does not offer. */
function rememberOptions(current) {
  const days = REMEMBER_CHOICES.includes(current) || !Number.isInteger(current) ? REMEMBER_CHOICES : [...REMEMBER_CHOICES, current].sort((a, b) => a - b);
  return days.map((d) => ({ value: String(d), label: daysWord(d), hint: d === 0 ? 'Every sign-in asks for a code' : undefined }));
}

/** The role as words in a sentence: "admin", "tier 2 support". */
const roleWord = (role) => roleLabel(role).toLowerCase();

function roleOptions(roles) {
  return roles.map((r) => ({ value: r, label: roleLabel(r), hint: ROLE_COPY[r] }));
}

function InviteModal({ roles, onClose, onDone }) {
  const [form, setForm] = useState({ email: '', name: '', role: 'support_tier1' });
  const [mode, setMode] = useState('link');
  const [password, setPassword] = useState('');
  // An account that already has a password keeps it: the API answers 409, said under the field it is about.
  const [passwordError, setPasswordError] = useState('');
  const [account, setAccount] = useState('auto');
  const [customer, setCustomer] = useState(null);
  const [busy, setBusy] = useState(false);
  const ready = /.+@.+\..+/.test(form.email.trim()) && (mode === 'link' || (password.length >= 8 && !passwordError)) && (account !== 'existing' || Boolean(customer));

  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const out = await staffApi.post('staff/team', {
        email: form.email.trim(),
        name: form.name.trim() || null,
        role: form.role,
        send_invite_email: mode === 'link',
        password: mode === 'password' ? password : null,
        customer_link: account,
        customer_id: account === 'existing' ? customer.id : null,
      });
      const who = form.name.trim() || out?.email || form.email.trim();
      showToast(out?.invite_sent ? `${who} invited · the link is on its way` : `${who} added to the team`);
      onDone?.();
    } catch (err) {
      if (err?.status === 409 && mode === 'password' && /password/i.test(describe(err))) setPasswordError(describe(err));
      else fail(`invite ${form.name.trim() || form.email.trim()}`, err);
    } finally {
      setBusy(false);
    }
  };

  // The two segmented controls sit in a block of their own: the field label is
  // inline-flex, and a control short enough to fit would share its line.
  return html`
    <${StaffModal} title="Invite member" subtitle="Someone new who can sign in to this console" icon="user-plus" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-invite" variant="accent" icon="user-plus" disabled=${!ready} loading=${busy}>${mode === 'link' ? 'Send invite' : 'Add member'}<//>
      `}
    >
      <form id="staff-invite" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Email" id="iv-email" hint="They sign in to this console with it" required>
          <${TextInput} type="email" autofocus maxlength="255" value=${form.email} onChange=${(v) => { setForm({ ...form, email: v }); setPasswordError(''); }} disabled=${busy} placeholder="name@example.com" />
        <//>
        <${Field} label="Name" id="iv-name" optional>
          <${TextInput} value=${form.name} maxlength="200" onChange=${(v) => setForm({ ...form, name: v })} disabled=${busy} />
        <//>
        <${PickField} id="iv-role" label="Role" value=${form.role} options=${roleOptions(roles)} onChange=${(v) => setForm({ ...form, role: v })} disabled=${busy} help=${ROLE_HELP} />
        <div class="mcsh-field mcsh-staff-field">
          <span class="mcsh-label mcsh-staff-field__label">How they get a password</span>
          <div><${Segmented} ariaLabel="How they get a password" value=${mode} onChange=${(v) => { setMode(v); setPasswordError(''); }} options=${PASSWORD_MODES} /></div>
        </div>
        ${mode === 'password' && html`
          <${Field} label="Temporary password" id="iv-pw" hint="At least 8 characters; they should change it once in" error=${passwordError}>
            <${TextInput} type="password" autocomplete="new-password" maxlength="128" value=${password} onChange=${(v) => { setPassword(v); setPasswordError(''); }} disabled=${busy} />
          <//>
        `}
        <div class="mcsh-field mcsh-staff-field">
          <span class="mcsh-label mcsh-staff-field__label">Storefront account</span>
          <div><${Segmented} ariaLabel="Their storefront account" value=${account} onChange=${(v) => { setAccount(v); if (v !== 'existing') setCustomer(null); }} options=${ACCOUNT_OPTIONS} /></div>
          <p class="mcsh-hint">${ACCOUNT_COPY[account]}</p>
        </div>
        ${account === 'existing' && html`<${CustomerPicker} id="iv-cust" value=${customer} onPick=${setCustomer} disabled=${busy} />`}
      </form>
    <//>
  `;
}

/** Pick a new role for a member; the dialog is the confirmation. */
function RoleModal({ member: m, roles, busy, onClose, onSave }) {
  const [picked, setPicked] = useState(m.role);
  const role = roleWord(picked);
  const changed = picked !== m.role;
  return html`
    <${StaffModal} title="Change role" subtitle=${`${m.name} · ${m.email}`} icon="shield" size="sm" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} variant=${ROLE_LEVEL[picked] > ROLE_LEVEL[m.role] ? 'warn' : 'accent'} disabled=${!changed} loading=${busy} onClick=${() => onSave(picked)}>${changed ? `Make ${m.name} ${role}` : 'Choose a role'}<//>
      `}
    >
      <div class="mcsh-stack">
        <${PickField} id="role-pick" label="Role" value=${picked} options=${roleOptions(roles)} onChange=${setPicked} disabled=${busy} help=${ROLE_HELP} />
        <p class="mcsh-quiet mcsh-sm">Their open sessions end so the old role stops working at once; they sign in again.</p>
      </div>
    <//>
  `;
}

export function StaffTeamPage() {
  const team = useLoad(() => staffApi.get('staff/team/detail'), []);
  // useMe() misses a `me` that lands between its first render and its effect
  // (the shell's request resolving first); fetchMe() joins that same request.
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const [inviting, setInviting] = useState(false);
  const [linking, setLinking] = useState(null);
  const [rerole, setRerole] = useState(null);
  const [busy, setBusy] = useState('');
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const isAdmin = can(me, 'admin');
  const { filters, update, reset } = useUrlFilters({ only: 'all' });
  const only = ONLY[filters.only] ? filters.only : 'all';
  const members = team.data?.members || [];
  const shown = members.filter(ONLY[only].keep);
  const roles = team.data?.roles || ['readonly', 'support_tier1', 'support_tier2', 'support_tier3', 'billing', 'admin'];
  // The policy's own route is the authority; the team payload's copy stands in until it answers.
  // The last answer is kept, so a page seen before opens with it and the switch does not move once it lands.
  const [policyRead, setPolicyRead] = useState(() => peek(POLICY_KEY)?.data ?? null);
  const [policyAsked, setPolicyAsked] = useState(() => Boolean(peek(POLICY_KEY)));
  const readPolicy = async () => {
    try {
      const out = await staffApi.get('staff/team/policy');
      if (out && typeof out.require_mfa === 'boolean') { setPolicyRead(out); publish(POLICY_KEY, out); }
    } catch { /* the team payload's copy of the same fact stands */ }
    setPolicyAsked(true);
  };
  useEffect(() => { readPolicy(); }, []);
  const policy = policyRead || team.data?.policy || { require_mfa: false };

  /** Runs one action; `done` is the toast when it worked, `what` the verb phrase for the toast when it did not. */
  async function run(kind, fn, done, what) {
    setBusy(kind);
    try {
      const out = await fn();
      const said = typeof done === 'function' ? done(out) : done;
      if (said) showToast(said.text || said, said.tone || 'success');
      team.reload();
      return true;
    } catch (err) {
      fail(what, err);
      return false;
    } finally {
      setBusy('');
    }
  }

  const changeRole = async (m, role) => {
    if (!role || role === m.role) return;
    const ok = await run(`role-${m.id}`, () => staffApi.patch(`staff/team/${m.id}`, { role }), `${m.name}\u2019s role changed to ${roleLabel(role)}`, `change ${m.name}\u2019s role`);
    if (ok) setRerole(null);
  };

  const remove = async (m) => {
    const ok = await confirmDialog({ title: `Remove ${m.name} from the team?`, body: html`<p>They are signed out everywhere and can no longer open this console. Their customer account, if any, is untouched.</p>`, confirmLabel: 'Remove member', danger: true });
    if (!ok) return;
    run(`rm-${m.id}`, () => staffApi.delete(`staff/team/${m.id}`), `${m.name} removed from the team`, `remove ${m.name}`);
  };

  const endSessions = async (m) => {
    const ok = await confirmDialog({ title: `Sign ${m.name} out everywhere?`, body: html`<p>Every console session they have ends now; they sign in again with their password.</p>`, confirmLabel: 'Sign out everywhere', danger: true });
    if (!ok) return;
    run(`rv-${m.id}`, () => staffApi.post(`staff/team/${m.id}/revoke-sessions`), (out) => `${m.name} signed out of ${out?.revoked ?? 0} session${out?.revoked === 1 ? '' : 's'}`, `sign ${m.name} out`);
  };

  const sendLink = async (m) => {
    const ok = await confirmDialog({ title: `Email ${m.name} a password link?`, body: html`<p>The link goes to ${m.email} and lets them set a new password; their current one keeps working until they do.</p>`, confirmLabel: 'Send link', icon: 'mail' });
    if (!ok) return;
    run(`pw-${m.id}`, () => staffApi.post(`staff/team/${m.id}/reset-password`, { send_email: true }), (out) => (out?.link_sent ? `Password link sent to ${m.email}` : { text: `Could not send the link to ${m.email} · email is not set up for this brand`, tone: 'error' }), `send ${m.name} a password link`);
  };

  const resetMfa = async (m) => {
    const ok = await confirmDialog({ title: `Reset two-factor for ${m.name}?`, body: html`<p>Their authenticator and recovery codes stop working and every session they have ends. They sign in with their password${policy.require_mfa ? ' and must set up a new authenticator right away' : ''}.</p>`, confirmLabel: 'Reset two-factor', danger: true });
    if (!ok) return;
    run(`mfa-${m.id}`, () => staffApi.post(`staff/team/${m.id}/reset-mfa`), `Two-factor reset for ${m.name}`, `reset two-factor for ${m.name}`);
  };

  const setRequireMfa = async (value) => {
    const ok = value
      ? await confirmDialog({ title: 'Require two-factor of everyone?', body: html`<p>From their next sign-in, every staff member without an authenticator can only set one up until they have. Nobody can turn their own off while this is on.</p>`, confirmLabel: 'Require two-factor', icon: 'shield' })
      : await confirmDialog({ title: 'Stop requiring two-factor?', body: html`<p>Members keep the factor they have; new ones may sign in with a password alone.</p>`, confirmLabel: 'Make it optional', danger: true });
    if (!ok) return;
    run('policy', async () => {
      const out = await staffApi.patch('staff/team/policy', { require_mfa: value });
      if (out && typeof out.require_mfa === 'boolean') setPolicyRead(out);
      readPolicy();
    }, value ? 'Two-factor required of every member' : 'Two-factor made optional', 'change the two-factor policy');
  };

  const rememberDays = Number.isInteger(policy.remember_device_days) ? policy.remember_device_days : null;

  const setRememberDays = async (text) => {
    const days = Number(text);
    if (!Number.isInteger(days) || days === rememberDays) return;
    if (rememberDays != null && days < rememberDays) {
      const ok = await confirmDialog({
        title: days === 0 ? 'Stop remembering browsers?' : `Remember browsers for ${daysWord(days)}?`,
        body: html`<p>${days === 0
          ? 'Every remembered browser is forgotten at once, and every sign-in asks for a code.'
          : `Browsers remembered more than ${daysWord(days)} ago are forgotten now. The others skip the code until ${daysWord(days)} after they were remembered.`}</p>`,
        confirmLabel: days === 0 ? 'Stop remembering' : 'Shorten the period',
        danger: true,
        icon: 'smartphone',
      });
      if (!ok) return;
    }
    run('remember', async () => {
      const out = await staffApi.patch('staff/team/policy', { remember_device_days: days });
      if (out && typeof out.require_mfa === 'boolean') setPolicyRead(out);
      readPolicy();
    }, days === 0 ? 'Browsers are no longer remembered' : `Browsers are remembered for ${daysWord(days)}`, 'change how long browsers are remembered');
  };

  const admins = members.filter(ONLY.admins.keep).length;
  const withoutMfa = members.filter(ONLY['mfa-off'].keep).length;
  const lacking = members.filter(ONLY['mfa-off'].keep);
  const lackingNames = lacking.slice(0, 4).map((m) => m.name || m.email).join(', ') + (lacking.length > 4 ? ` and ${lacking.length - 4} more` : '');
  const invited = members.filter(ONLY.invited.keep).length;
  const needOwnMfa = me?.mfa_enabled === false;
  const tileLoading = team.loading && !team.data;
  const chips = only !== 'all' ? [{ key: 'only', label: `Only: ${ONLY[only].label}`, onRemove: reset }] : [];

  const rowMenu = (m) => [
    { label: 'Change role…', icon: 'shield', onClick: () => setRerole(m) },
    m.mfa_enabled && { label: 'Reset two-factor…', icon: 'smartphone', hint: 'For a lost phone', onClick: () => resetMfa(m) },
    { label: 'Reset password…', icon: 'key', hint: 'Emails them a link', onClick: () => sendLink(m) },
    { label: 'Sign out everywhere…', icon: 'log-out', onClick: () => endSessions(m) },
    { separator: true },
    { label: 'Remove…', icon: 'user-x', danger: true, onClick: () => remove(m) },
  ];

  return html`
    <${StaffPage} icon="shield" title="Team" subtitle=${members.length ? `${members.length} member${members.length === 1 ? '' : 's'} who can open this console` : 'Who can open this console'}
      onRefresh=${() => { team.reload(); readPolicy(); }} refreshing=${team.loading && Boolean(team.data)}
      actions=${isAdmin && html`<${Button} variant="accent" size="sm" icon="user-plus" onClick=${() => setInviting(true)}>Invite member…<//>`}
    >
      ${inviting && html`<${InviteModal} roles=${roles} onClose=${() => setInviting(false)} onDone=${() => { setInviting(false); team.reload(); }} />`}
      ${linking && html`<${CustomerLinkModal} member=${linking} onClose=${() => setLinking(null)} onDone=${() => { setLinking(null); team.reload(); }} />`}
      ${rerole && html`<${RoleModal} member=${rerole} roles=${roles} busy=${busy === `role-${rerole.id}`} onClose=${() => setRerole(null)} onSave=${(role) => changeRole(rerole, role)} />`}
      ${team.error && html`<${LoadError} message=${team.error} onRetry=${team.reload} />`}

      <${StaffGate} ready=${!team.loading && policyAsked} wait=${html`<${StaffWait} tiles=${4} rows=${5} height="3.5rem" />`}>
      ${policy.require_mfa && lacking.length > 0 && only !== 'mfa-off' && html`
        <${Callout} tone="warn" icon="smartphone" title=${`${lacking.length} member${lacking.length === 1 ? ' has' : 's have'} no two-factor yet`}
          actions=${html`<${Button} size="sm" href="/staff/team?only=mfa-off">Show them<//>`}
        >${lackingNames}. The brand requires it, so ${lacking.length === 1 ? 'they can' : 'each can'} only set one up at the next sign-in.<//>
      `}

      <${StatStrip} cols=${4}>
        <${Stat} icon="users" label="Members" value=${members.length} sub="On this brand's team" loading=${tileLoading} href="/staff/team" active=${only === 'all'} />
        <${Stat} icon="shield" tone="accent" label="Admins" value=${admins} sub="Including the owner" loading=${tileLoading} href="/staff/team?only=admins" active=${only === 'admins'} />
        <${Stat} icon="smartphone" tone=${withoutMfa ? (policy.require_mfa ? 'danger' : 'warn') : 'muted'} label="Two-factor off" value=${withoutMfa} sub=${policy.require_mfa ? 'Required at next sign-in' : 'Optional on this brand'} loading=${tileLoading} href="/staff/team?only=mfa-off" active=${only === 'mfa-off'} />
        <${Stat} icon="mail" tone=${invited ? 'info' : 'muted'} label="Invited" value=${invited} sub="Have not signed in yet" loading=${tileLoading} href="/staff/team?only=invited" active=${only === 'invited'} />
      <//>

      <${Panel} flush=${true}>
        <${Toolbar} active=${chips} onReset=${chips.length > 0 ? reset : undefined} count=${team.data ? shown.length : undefined} countLabel=${shown.length === 1 ? 'member' : 'members'} />
        <${DataTable}
          loading=${team.loading}
          rows=${shown}
          stack=${true}
          emptyTitle=${only === 'all' ? 'No members yet' : 'No members match these filters'}
          emptyBody=${only !== 'all' ? undefined : isAdmin ? 'Invite the first one; they get a link to set a password.' : 'An admin invites members from here.'}
          emptyAction=${only !== 'all' ? html`<${Button} size="sm" onClick=${reset}>Clear filters<//>` : isAdmin && html`<${Button} size="sm" icon="user-plus" onClick=${() => setInviting(true)}>Invite member…<//>`}
          emptyIcon="users"
          columns=${[
            // The kit's who block with its own name and mail spans: their
            // fixed 22rem cap holds in the table's sizing pass, where
            // RowTitle's `min(22rem, 100%)` does not, and a long name or
            // email made the whole table scroll.
            { key: 'who', label: 'Person', render: (m) => html`
              <span class="mcsh-staff-who mcsh-staff-who--static">
                <${Avatar} text=${m.email || m.name} size=${30} tone=${m.can_sign_in ? 'accent' : 'warn'} />
                <span class="mcsh-staff-who__text">
                  <span class="mcsh-staff-who__name" title=${m.name || m.email}>${m.name || m.email}${m.is_me ? html` <span class="mcsh-quiet">(you)</span>` : ''}${!m.can_sign_in && html` <${StatusPill} status="pending" label="Invited" size="sm" dot=${false} title="No password yet; they sign in once they follow the link" />`}</span>
                  ${m.name && m.name !== m.email && html`<span class="mcsh-staff-who__mail" title=${m.email}>${m.email}</span>`}
                  <${AccountCell} link=${m.customer_link} staffEmail=${m.email} onManage=${isAdmin ? () => setLinking(m) : null} />
                </span>
              </span>` },
            { key: 'role', label: 'Role', render: (m) => html`<${StatusPill} status=${m.role} label=${roleLabel(m.role)} />` },
            // Joined is the fact a tablet's column has no room for: with the
            // person block at its 22rem cap, the table scrolled by a few
            // pixels and the dates were cut mid-word under the held actions
            // column. `stack` above keeps the phone layout as cards whether or
            // not the role has that column.
            { key: 'mfa', label: 'Two-factor', class: 'mcsh-staff-nowrap', render: (m) => html`<${StatusPill} status=${m.mfa_enabled ? 'active' : policy.require_mfa ? 'pending' : 'off'} label=${m.mfa_enabled ? 'On' : 'Off'} title=${m.mfa_enabled ? 'Authenticator set up' : policy.require_mfa ? 'Required; they set one up at their next sign-in' : 'Not set up'} />` },
            { key: 'last', label: 'Last sign-in', class: 'mcsh-staff-nowrap', render: (m) => (m.last_staff_login_at ? html`<span title=${when(m.last_staff_login_at)}>${ago(m.last_staff_login_at)}</span>` : html`<span class="mcsh-quiet">Never</span>`) },
            { key: 'joined', label: 'Joined', hideBelow: 'md', class: 'mcsh-staff-nowrap', render: (m) => html`<span title=${when(m.joined_at)}>${dateOnly(m.joined_at)}</span>` },
            ...(isAdmin ? [{ key: 'actions', label: '', interactive: true, shrink: true, render: (m) => (m.role === 'owner' || m.is_me ? '' : html`<${Menu} ariaLabel=${`Actions for ${m.name}`} items=${rowMenu(m)} disabled=${Boolean(busy)} />`) }] : []),
          ]}
        />
      <//>

      <div class="mcsh-dash__pair mcsh-staff-pair">
        <${Panel} icon="shield" title="Roles" subtitle="What each role may do; the console hides what a role would be refused">
          <dl class="mcsh-staff-roles">
            ${['owner', ...[...roles].reverse()].map((r) => html`<div key=${r}><dt><${StatusPill} status=${r} label=${roleLabel(r)} /></dt><dd>${ROLE_COPY[r]}</dd></div>`)}
          </dl>
        <//>

        <${Panel} icon="smartphone" title="Sign-in policy" subtitle=${policy.require_mfa ? 'Two-factor is required of everyone' : 'Two-factor is optional; each member decides'} tone=${policy.require_mfa || !withoutMfa ? '' : 'warn'} help=${POLICY_HELP}>
          <${Toggle}
            checked=${Boolean(policy.require_mfa)}
            onChange=${setRequireMfa}
            disabled=${!isAdmin || Boolean(busy) || (!policy.require_mfa && needOwnMfa)}
            label="Require two-factor for staff"
            description=${policy.require_mfa
              ? 'A member without an authenticator can only set one up at sign-in; an admin resets a lost phone from the member\u2019s row menu above.'
              : withoutMfa ? `${withoutMfa} member${withoutMfa === 1 ? ' has' : 's have'} not set one up yet.` : 'Everyone has one set up.'}
            title=${!policy.require_mfa && needOwnMfa ? 'Set up your own two-factor first, from My account' : undefined}
          />
          ${!policy.require_mfa && needOwnMfa && isAdmin && html`<p class="mcsh-hint">Set up your own two-factor first, from <${Link} href="/staff/me?tab=security" class="mcsh-staff-link">My account<//>.</p>`}
          ${rememberDays != null && html`
            <${PickField} id="policy-remember" label="Remember this browser" value=${String(rememberDays)} options=${rememberOptions(rememberDays)}
              onChange=${setRememberDays} disabled=${!isAdmin || Boolean(busy)} help=${REMEMBER_HELP}
              hint=${isAdmin ? 'A shorter period also shortens browsers already remembered. Never forgets them all.' : `${needsRole('admin')} to change how long a browser skips the code.`} />
          `}
        <//>
      </div>
      <//>
      ${confirmModal}
    <//>
  `;
}
