/**
 * The rest of one customer's file, for the staff hub.
 *
 * Payment methods (billing roles), the emails the brand sent them, the other
 * accounts that share a signal with this one, and the staff labels on the
 * account. Each is one panel that loads its own route, so the hub's first
 * paint stays the hub. The hub's right rail is here too: profile, labels and
 * notes, related accounts, the Discord standing and where the account came
 * from, with the Discord link history that sits on the Account tab.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { can } from '../lib/staff-view.js';
import { showToast } from './toast.js';
import { AttributionCard } from './staff-attribution.js';
import {
  Avatar,
  Button,
  Callout,
  CopyText,
  CustomerLink,
  DataTable,
  EMPTY,
  EmptyState,
  Facts,
  Field,
  IconButton,
  Inline,
  Link,
  LoadError,
  Panel,
  RowSub,
  RowTitle,
  StaffModal,
  StatusPill,
  TextArea,
  TextInput,
  ago,
  customerName,
  cx,
  dateOnly,
  describe,
  humanize,
  money,
  num,
  useLoad,
  when,
} from './staff-ui.js';

const html = htm.bind(h);

const TEMPLATE_LABELS = {
  welcome: 'Welcome',
  password_reset: 'Password reset link',
  password_link_resent: 'New password link',
  password_changed_by_staff: 'Password changed by staff',
  email_verification: 'Verify your email',
  login_code: 'Sign-in code',
  reauth_code: 'Confirmation code',
  invoice_created: 'Invoice issued',
  invoice_paid: 'Invoice paid',
  invoice_overdue: 'Invoice overdue',
  service_activated: 'Server ready',
  vps_credentials: 'Cloud server sign-in details',
  service_suspended: 'Service suspended',
  service_cancelled: 'Service canceled',
  service_terminated: 'Service ended',
  service_termination_warning: 'Ending soon',
  ticket_reply: 'Ticket reply',
  refund_request_received: 'Refund request received',
  refund_approved: 'Refund approved',
  refund_rejected: 'Refund declined',
  dunning_payment_failed: 'Payment failed',
  dunning_retry_warning: 'Payment retry',
  dunning_final_warning: 'Final warning',
  dunning_service_suspended: 'Suspended for non-payment',
  dunning_payment_recovered: 'Payment recovered',
  invoice_due_tomorrow: 'Invoice due tomorrow',
  referral_reward: 'Referral reward',
  referral_welcome: 'Welcome credit',
  flow_unpaid_invoice_1: 'Reminder: unpaid invoice',
  flow_unpaid_invoice_2: 'Second reminder: unpaid invoice',
  flow_stuck_setup: 'Server setup update',
  flow_upgrade_unpaid: 'Reminder: unpaid upgrade',
  flow_free_upgrade: 'Free to paid offer',
  flow_winback: 'Win-back offer',
  flow_onboarding_1: 'Getting started',
  flow_onboarding_2: 'Onboarding tips',
  review_invite: 'Review invitation',
  subscription_price_change: 'Price change notice',
  free_server_created: 'Free server ready',
  custom_domain_unlinked: 'Custom domain unlinked',
  custom_domain_target_changed: 'Custom domain needs a DNS update',
  server_deleted_by_user: 'Server deleted',
  external_server_cancelled: 'External address canceled',
  dispute_warning: 'Dispute warning',
  password_changed: 'Password changed',
  two_factor_enabled: 'Two-factor turned on',
  two_factor_disabled: 'Two-factor turned off',
  email_changed: 'Email address changed',
  sign_in_provider_paused: 'Sign-in provider paused',
  sign_in_provider_back: 'Sign-in provider back',
  legacy_account_moved: 'Account moved from the old site',
  topup_success: 'Wallet top-up received',
  credit_added: 'Credit added by staff',
  refund_issued: 'Refund issued by staff',
  service_unsuspended: 'Service active again',
  subuser_removed: 'Server access removed',
  server_locked: 'Server locked',
  account_banned_abuse: 'Account closed for abuse',
};

export function templateLabel(slug) {
  return TEMPLATE_LABELS[slug] || String(slug || '').replace(/_/g, ' ');
}

export function PaymentMethodsPanel({ customerId }) {
  const methods = useLoad(() => staffApi.get(`staff/customers/${customerId}/payment-methods`), [customerId]);
  const rows = methods.data || [];
  return html`
    <${Panel} icon="credit-card" title="Payment methods" subtitle=${rows.length ? `${rows.length} on file` : 'What they pay with'} flush=${true}>
      ${methods.error && html`<${LoadError} message=${methods.error} onRetry=${methods.reload} />`}
      <${DataTable}
        loading=${methods.loading}
        rows=${rows}
        emptyIcon="credit-card"
        emptyTitle="No payment methods yet"
        emptyBody="They pay each invoice by hand."
        columns=${[
          { key: 'label', label: 'Method', fill: true, render: (m) => html`
            <div class="mcsh-staff-cell">
              <${RowTitle}>${m.display_label || m.brand || m.gateway}<//>
              <${RowSub}>${[m.brand && m.display_label !== m.brand ? m.brand : '', m.email, m.gateway].filter(Boolean).join(' · ')}<//>
            </div>` },
          { key: 'flags', label: 'State', shrink: true, render: (m) => html`
            <div class="mcsh-staff-inline">
              ${m.is_default ? html`<${StatusPill} status="active" label="Default" size="sm" />` : ''}
              ${!m.is_active ? html`<${StatusPill} status="closed" label="Removed" size="sm" />` : ''}
              ${m.is_active && !m.is_default ? html`<span class="mcsh-quiet">${EMPTY}</span>` : ''}
            </div>` },
          { key: 'expires', label: 'Expires', shrink: true, hideBelow: 'md', render: (m) => (m.expires_month ? html`<span class=${m.expired ? 'mcsh-staff-late' : ''}>${String(m.expires_month).padStart(2, '0')}/${m.expires_year}${m.expired ? ' · expired' : ''}</span>` : html`<span class="mcsh-quiet">${EMPTY}</span>`) },
          { key: 'created_at', label: 'Added', align: 'right', shrink: true, hideBelow: 'lg', render: (m) => html`<span title=${when(m.created_at)}>${ago(m.created_at)}</span>` },
        ]}
      />
    <//>
  `;
}

const EMAIL_PAGE = 50;

/** The delivery pill's tone: a sent email reads as done, a failed one as failed. */
function deliveryStatus(status) {
  return status === 'sent' ? 'completed' : status === 'failed' ? 'failed' : status;
}

/** Our own count of people who opened or clicked, shown beside what Maileroo reported. The two are never added together. */
function trackedCell(t, done, none, count, title) {
  if (!t) return html`<span class="mcsh-quiet" title="Not tracked">${EMPTY}</span>`;
  return done
    ? html`<${StatusPill} status="completed" label=${count > 1 ? `${done}, ${count}` : done} size="sm" />`
    : html`<span class="mcsh-quiet" title=${title}>${none}</span>`;
}

function mailerooLine(t) {
  const m = t && t.maileroo;
  if (!m) return '';
  const n = (v, one) => `${v} ${one}${v === 1 ? '' : 's'}`;
  return `Maileroo: ${n(m.opens, 'open')}, ${n(m.clicks, 'click')}`;
}

export function EmailsPanel({ customerId }) {
  const [offset, setOffset] = useState(0);
  const emails = useLoad(() => staffApi.get(`staff/customers/${customerId}/emails?limit=${EMAIL_PAGE}&offset=${offset}`), [customerId, offset]);
  const rows = emails.data || [];
  return html`
    <${Panel} icon="mail" title="Emails sent" subtitle="What the brand sent this customer, and whether it was delivered" flush=${true}>
      ${emails.error && html`<${LoadError} message=${emails.error} onRetry=${emails.reload} />`}
      <${DataTable}
        loading=${emails.loading}
        rows=${rows}
        emptyIcon="mail"
        emptyTitle="No emails yet"
        emptyBody="The welcome, invoice and ticket emails the brand sends this customer land here."
        pagination=${{ offset, limit: EMAIL_PAGE, count: rows.length, onPageChange: setOffset }}
        columns=${[
          { key: 'subject', label: 'Email', fill: true, render: (e) => html`
            <div class="mcsh-staff-cell">
              <${RowTitle}>${e.subject}<//>
              <${RowSub}>${templateLabel(e.template_slug)} · to ${e.recipient_email}<//>
              ${e.error && html`<span class="mcsh-staff-late mcsh-xs mcsh-staff-preview" title=${e.error}>${e.error}</span>`}
              ${mailerooLine(e.tracking) && html`<${RowSub}>${mailerooLine(e.tracking)}<//>`}
            </div>` },
          { key: 'status', label: 'Delivery', render: (e) => html`
            <div class="mcsh-staff-cell">
              <${StatusPill} status=${deliveryStatus(e.status)} label=${e.status === 'sent' ? 'Sent' : undefined} />
            </div>` },
          { key: 'opened', label: 'Opened', shrink: true, render: (e) => trackedCell(e.tracking, e.tracking?.opened && 'Opened', 'Not opened', e.tracking?.opens, 'No one has opened it yet') },
          { key: 'clicked', label: 'Clicked', shrink: true, render: (e) => trackedCell(e.tracking, e.tracking?.clicked && 'Clicked', 'No clicks', e.tracking?.clicks, 'No one has clicked a link yet') },
          { key: 'created_at', label: 'When', align: 'right', shrink: true, render: (e) => html`<span title=${when(e.sent_at || e.created_at)}>${ago(e.sent_at || e.created_at)}</span>` },
        ]}
      />
    <//>
  `;
}

const SIGNAL_COPY = {
  signup_ip: 'same sign-up IP',
  signup_fingerprint: 'same sign-up fingerprint',
  phone: 'same phone number',
  session_ip: 'signed in from the same address',
};

export function RelatedAccountsPanel({ customerId }) {
  const related = useLoad(() => staffApi.get(`staff/customers/${customerId}/related`), [customerId]);
  const rows = related.data?.matches || [];
  const checked = related.data?.signals_checked || {};
  const noSignals = related.data && !checked.signup_ip && !checked.signup_fingerprint;
  return html`
    <${Panel} icon="users" title="Related accounts" subtitle="Other customers sharing a signal with this one" flush=${true}
      help="Matched on sign-up IP, sign-up fingerprint, phone number and the addresses they have signed in from. A match is a signal to look into, not a verdict.">
      ${related.error && html`<${LoadError} message=${related.error} onRetry=${related.reload} />`}
      <${DataTable}
        loading=${related.loading}
        rows=${rows}
        emptyIcon="check-circle"
        emptyTitle="No related accounts"
        emptyBody=${noSignals ? 'No sign-up signals were captured for this account, so only the phone number and session addresses were checked.' : 'No other customer shares a sign-up IP, fingerprint, phone number or session address with this one.'}
        rowHref=${(r) => `/staff/customers/${r.id}`}
        columns=${[
          { key: 'who', label: 'Customer', render: (r) => html`<${CustomerLink} customer=${r} id=${r.id} email=${r.email} />` },
          { key: 'status', label: 'Status', render: (r) => html`<${StatusPill} status=${r.status} />` },
          { key: 'signals', label: 'Shares', fill: true, render: (r) => html`<div class="mcsh-staff-cell">${(r.signals || []).map((s) => html`<span class="mcsh-xs" key=${`${s.kind}${s.value}`}>${SIGNAL_COPY[s.kind] || s.kind} <code class="mcsh-staff-code">${s.value}</code></span>`)}</div>` },
          { key: 'created_at', label: 'Joined', align: 'right', shrink: true, hideBelow: 'md', render: (r) => html`<span title=${when(r.created_at)}>${dateOnly(r.created_at)}</span>` },
        ]}
      />
    <//>
  `;
}

/**
 * Staff labels on the account, edited where they are shown: each chip has its
 * own remove button, the box under them adds one (Enter, or the Add button),
 * and every change saves at once and says so. The brand's vocabulary comes
 * as suggestions the first time the box is used. A role that cannot change
 * labels sees the chips and an Add button that says what it needs.
 */
export function TagEditor({ customerId, customerName: name = 'this customer', tags = [], canEdit, editReason, onChanged }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [suggest, setSuggest] = useState(false);
  const vocab = useLoad(() => (suggest ? staffApi.get('staff/customers/tags') : Promise.resolve(null)), [suggest]);
  const suggestions = (vocab.data?.tags || []).map((t) => t.tag).filter((t) => !tags.includes(t)).slice(0, 12);

  const save = async (next, done) => {
    setBusy(true);
    try {
      await staffApi.put(`staff/customers/${customerId}/tags`, { tags: next });
      showToast(done);
      onChanged?.();
    } catch (err) {
      showToast(`Could not save the labels on ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const add = (raw) => {
    const tag = String(raw ?? draft).trim().toLowerCase();
    if (!tag) return;
    setDraft('');
    if (!tags.includes(tag)) save([...tags, tag], `Label “${tag}” added to ${name}`);
  };
  const remove = (tag) => save(tags.filter((t) => t !== tag), `Label “${tag}” removed from ${name}`);

  return html`
    <div class="mcsh-staff-rail__labels">
      <div class="mcsh-staff-tags mcsh-staff-tags--rail" aria-label="Labels">
        ${tags.map((t) => html`
          <span class="mcsh-pill mcsh-staff-tag" key=${t} title=${t}>
            <${Icon} name="tag" size=${11} /><span class="mcsh-staff-tag__text">${t}</span>
            ${canEdit && html`<${IconButton} icon="x" label=${`Remove label ${t}`} disabled=${busy} onClick=${() => remove(t)} class="mcsh-staff-tag__btn" />`}
          </span>
        `)}
        ${!tags.length && html`<span class="mcsh-quiet mcsh-xs">No labels yet</span>`}
      </div>
      ${canEdit
        ? html`
          <form class="mcsh-staff-rail__addlabel" onSubmit=${(e) => { e.preventDefault(); add(); }}>
            <${TextInput} size="sm" list="staff-tag-vocab" maxlength="30" placeholder="Add a label, such as vip" aria-label="Add a label" value=${draft}
              onChange=${setDraft} onFocus=${() => setSuggest(true)} disabled=${busy} autocomplete="off" />
            <datalist id="staff-tag-vocab">${suggestions.map((t) => html`<option key=${t} value=${t}></option>`)}</datalist>
            <${Button} type="submit" size="sm" variant="outline" icon="plus" disabled=${busy || !draft.trim()}>Add<//>
          </form>
        `
        : editReason && html`<${Button} size="sm" variant="outline" icon="plus" disabledReason=${editReason}>Add a label<//>`}
    </div>
  `;
}

/** A note written by staff, in a dialog: the form is out of the way until someone has something to say. */
export function NoteDialog({ customerName: name = 'this customer', onSave, onClose }) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = body.trim().length > 0;

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      await onSave(body.trim());
      onClose?.();
    } catch (err) {
      showToast(`Could not save the note on ${name} · ${describe(err)}`, 'error');
      setBusy(false);
    }
  };

  return html`
    <${StaffModal} title="Add a note" subtitle=${`Only staff see it · ${name}`} icon="file-text" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-customer-note" variant="accent" icon="plus" loading=${busy} disabled=${!ready}>Add note<//>
      `}>
      <form id="staff-customer-note" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Note" id="staff-note" hint="For whoever helps this customer next. It stays on the record.">
          <${TextArea} rows=${5} maxlength="8000" value=${body} onChange=${setBody} placeholder="What happened, what you changed and what to watch for" disabled=${busy} data-autofocus="true" />
        <//>
      </form>
    <//>
  `;
}

/** The staff member behind a note: the name when the API gives one, else the email, else the member's number. */
const noteAuthor = (n) => n.author_name || n.author_email || (n.author_user_id != null ? `staff #${n.author_user_id}` : 'staff');

/** One note as a block: who, when, and the text cut to a few lines with the whole of it as the tooltip. */
export function NoteBlock({ note: n, clamp = false }) {
  return html`
    <div class="mcsh-staff-memo">
      <div class="mcsh-staff-note__meta">
        <${Avatar} text=${n.author_email || n.author_name || 'staff'} size=${22} tone="muted" />
        <span class="mcsh-staff-note__who" title=${noteAuthor(n)}>${noteAuthor(n)}</span>
        <span class="mcsh-quiet" title=${when(n.created_at)}>${ago(n.created_at)}</span>
      </div>
      <p class=${cx('mcsh-staff-note__body', clamp && 'is-clamped')} title=${clamp ? n.body : undefined}>${n.body}</p>
    </div>
  `;
}

// --- the rail -------------------------------------------------------------------------------

/** What a signal is called when a match shares it, and the short word for a chip. */
const SIGNAL_WORDS = {
  signup_ip: { chip: 'Sign-up IP', short: 'IP' },
  signup_fingerprint: { chip: 'Device', short: 'device' },
  phone: { chip: 'Phone', short: 'phone' },
  session_ip: { chip: 'Session IP', short: 'session' },
};
const signalWord = (kind, key) => SIGNAL_WORDS[kind]?.[key] || humanize(kind);
const RISKY = new Set(['banned', 'suspended']);

/** What a pattern's accounts share, as the Abuse page words it. */
const PATTERN_KINDS = {
  email_domain: 'Email domain',
  signup_network: 'Sign-up network',
  order_network: 'Free-order network',
  server_name: 'Server name',
};

/**
 * What the account paid over its life, each currency on its own and joined
 * with " + ": an amount in one currency is never added to another's. An older
 * answer with no per-currency figure reads as the one scalar, in the account's
 * currency.
 */
export function lifetimePaid(c) {
  const by = c?.lifetime_paid_by_currency && typeof c.lifetime_paid_by_currency === 'object' ? Object.entries(c.lifetime_paid_by_currency) : [];
  const parts = by.filter(([, amount]) => Number(amount) > 0).map(([code, amount]) => money(amount, code));
  return parts.length ? parts.join(' + ') : money(c?.lifetime_paid || 0, c?.currency);
}

/**
 * The open or blocked abuse patterns the account belongs to (`customer.abuse_patterns`),
 * as chips of kind and value. Tier 3 support and up open the directory filtered
 * to the pattern's accounts; the Abuse page opens at the same tier, so a lower
 * role reads the chips as text.
 */
export function PatternChips({ patterns, linkable = false }) {
  const list = (Array.isArray(patterns) ? patterns : []).filter((p) => p && p.id != null);
  if (!list.length) return null;
  return html`
    <div class="mcsh-staff-rail__patterns">
      <p class="mcsh-quiet mcsh-xs">In ${list.length === 1 ? 'an abuse pattern' : `${list.length} abuse patterns`}${linkable ? '. Open one to list its accounts.' : ''}</p>
      <div class="mcsh-staff-rail__signals" aria-label="Abuse patterns">
        ${list.map((p) => {
          const label = `${PATTERN_KINDS[p.kind] || humanize(p.kind || 'pattern')} · ${p.value}`;
          const cls = cx('mcsh-pill', p.status === 'blocked' ? 'mcsh-pill--danger' : 'mcsh-pill--warn', 'mcsh-staff-rail__signal', 'mcsh-staff-rail__pattern');
          const title = `${p.status === 'blocked' ? 'Blocked' : 'Open'} pattern · ${label}`;
          return linkable
            ? html`<${Link} key=${p.id} href=${`/staff/customers?pattern_id=${p.id}`} class=${cls} title=${title}>${label}<//>`
            : html`<span key=${p.id} class=${cls} title=${title}>${label}</span>`;
        })}
      </div>
    </div>
  `;
}

/**
 * Other customers that share a sign-up address, device, phone or sign-in
 * address with this one, as the rail's short list: how many, which signals,
 * the first few with their standing. The whole table is on the Account tab.
 * A match is a reason to look, never a verdict. Tier 3 support and up.
 */
export function RelatedRail({ customerId, signupIp, patterns, onAll }) {
  const related = useLoad(() => staffApi.get(`staff/customers/${customerId}/related`), [customerId]);
  const rows = (related.data?.matches || []).filter((r) => r && r.id != null);
  const risky = rows.filter((r) => RISKY.has(String(r.status))).length;
  const totals = new Map();
  for (const r of rows) {
    for (const kind of new Set((r.signals || []).map((s) => s.kind))) totals.set(kind, (totals.get(kind) || 0) + 1);
  }
  const shown = rows.slice(0, 4);
  return html`
    <${Panel} icon="users" title="Related accounts" class="mcsh-staff-rail__panel"
      subtitle=${rows.length ? `${rows.length} ${rows.length === 1 ? 'account shares' : 'accounts share'} a signal` : 'Who shares a signal with this one'}
      help="Matched on sign-up IP, sign-up fingerprint, phone number and the addresses they have signed in from. A match is a signal to look into, not a verdict."
      action=${rows.length > shown.length && html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" onClick=${onAll}>All ${rows.length}<//>`}>
      <${PatternChips} patterns=${patterns} linkable=${true} />
      ${related.error && html`<${LoadError} message=${related.error} onRetry=${related.reload} />`}
      ${related.loading && !related.data && html`<div class="mcsh-skel mcsh-staff-rail__skel" aria-busy="true"></div>`}
      ${related.data && rows.length === 0 && html`<${EmptyState} compact icon="check-circle" title="No related accounts" body="Nobody else shares a sign-up IP, device, phone number or sign-in address." />`}
      ${rows.length > 0 && html`
        ${risky > 0 && html`<${Callout} tone="warn" compact>${risky === rows.length ? 'All of them are' : `${risky} of them ${risky === 1 ? 'is' : 'are'}`} suspended or banned.<//>`}
        <div class="mcsh-staff-rail__signals" aria-label="Signals they share">
          ${Array.from(totals.entries()).map(([kind, n]) => (kind === 'signup_ip' && signupIp
            ? html`<${Link} key=${kind} href=${`/staff/customers?q=${encodeURIComponent(signupIp)}`} class="mcsh-pill mcsh-pill--warn mcsh-staff-rail__signal" title=${`Search the directory for ${signupIp}`}>${signalWord(kind, 'chip')} · ${n}<//>`
            : html`<span key=${kind} class="mcsh-pill mcsh-pill--warn mcsh-staff-rail__signal">${signalWord(kind, 'chip')} · ${n}</span>`))}
        </div>
        <ul class="mcsh-staff-rail__list">
          ${shown.map((r) => html`
            <li key=${r.id}>
              <div class="mcsh-staff-rail__rel">
                <${CustomerLink} customer=${r} id=${r.id} email=${r.email} compact=${true} />
                <${StatusPill} status=${r.status} size="sm" />
              </div>
              <span class="mcsh-quiet mcsh-xs mcsh-staff-rail__why" title=${(r.signals || []).map((s) => `${signalWord(s.kind, 'chip')} ${s.value}`).join(' · ')}>
                ${Array.from(new Set((r.signals || []).map((s) => signalWord(s.kind, 'short')))).join(' · ') || EMPTY}
              </span>
            </li>
          `)}
        </ul>
      `}
    <//>
  `;
}

/**
 * The customer's Discord account, from the hub's `discord` block: whose it
 * is, how old, since when it is linked, and whether it meets the age a free
 * server needs. No link says so plainly.
 */
export function DiscordStanding({ discord: d }) {
  if (!d) return null;
  if (!d.linked) {
    return html`
      <${Panel} icon="message-circle" title="Discord standing" class="mcsh-staff-rail__panel" subtitle="The account a free server is checked against">
        <${EmptyState} compact icon="message-circle" title="No Discord account linked" body="They cannot order a free server until they link one old enough." />
      <//>
    `;
  }
  const rule = d.meets_age_rule
    ? html`<${StatusPill} status="active" label="Met" size="sm" />`
    : html`<${StatusPill} status="pending" label=${d.qualifies_on ? `Not met until ${dateOnly(d.qualifies_on)}` : 'Not met'} size="sm" />`;
  return html`
    <${Panel} icon="message-circle" title="Discord standing" class="mcsh-staff-rail__panel" subtitle="The account a free server is checked against">
      <${Facts} cols=${1} layout="rows" items=${[
        { label: 'Username', value: d.username || EMPTY },
        { label: 'Discord ID', value: d.discord_id || EMPTY, mono: true, copy: Boolean(d.discord_id) },
        { label: 'Account age', value: d.age_days != null ? html`<span title=${d.account_created_at ? `Created ${when(d.account_created_at)}` : undefined}>${num(d.age_days)} day${Number(d.age_days) === 1 ? '' : 's'}</span>` : EMPTY },
        { label: 'Linked since', value: d.linked_at ? html`<span title=${when(d.linked_at)}>${dateOnly(d.linked_at)}</span>` : EMPTY },
        { label: 'Free-server age rule', value: rule, help: 'A free server needs a linked Discord account of a minimum age, 30 days unless the platform set another.' },
      ]} />
    <//>
  `;
}

/** Who they are to the brand, in the rail: how to reach them, where they signed up from, how they sign in. */
function ProfileFacts({ customer: c }) {
  const providers = c.oauth_connections?.length
    ? c.oauth_connections.map((o) => (o?.provider ? `${o.provider}${o.provider_username ? ` (${o.provider_username})` : ''}` : null))
    : (c.oauth_providers || []);
  const signIn = [c.has_password ? 'password' : null, ...providers].filter(Boolean).join(', ') || 'nothing yet';
  return html`
    <${Facts} cols=${1} layout="rows" items=${[
      { label: 'Email', value: c.email ? html`<${CopyText} value=${c.email} mono=${false} label="Copy email" />${c.email_verified === false ? html` <${StatusPill} status="unverified" size="sm" />` : ''}` : null, title: c.email || undefined },
      (c.first_name || c.last_name) ? { label: 'Name', value: [c.first_name, c.last_name].filter(Boolean).join(' ') } : null,
      c.company ? { label: 'Company', value: c.company } : null,
      c.phone ? { label: 'Phone', value: c.phone, copy: true } : null,
      { label: 'Country', value: c.country_code ? html`${c.country_code}${c.country_source && c.country_source !== 'default' ? html` <span class="mcsh-quiet mcsh-xs">(${c.country_source})</span>` : ''}` : html`<span class="mcsh-quiet">Unknown</span>` },
      { label: 'Currency', value: html`${c.currency || 'USD'}${c.currency_source && c.currency_source !== 'default' ? html` <span class="mcsh-quiet mcsh-xs">(${c.currency_source})</span>` : ''}` },
      { label: 'Auto-pay', value: c.auto_pay_enabled ? 'On: the saved method is charged when due' : html`<span class="mcsh-quiet">Off</span>` },
      { label: 'Signs in with', value: signIn },
      c.signup_ip ? { label: 'Signed up from', value: html`<code class="mcsh-staff-code">${c.signup_ip}</code>${c.signup_fingerprint ? html` <span class="mcsh-quiet mcsh-xs" title="Sign-up fingerprint, first 12 characters">fp ${c.signup_fingerprint}</span>` : ''}` } : null,
      c.first_order_at ? { label: 'First order', value: html`<span title=${when(c.first_order_at)}>${dateOnly(c.first_order_at)}</span>` } : null,
      Number(c.open_disputes) > 0 ? { label: 'Open disputes', value: html`<strong class="mcsh-staff-late">${c.open_disputes}</strong>` } : null,
    ]} />
  `;
}

/** How many of the newest notes the rail holds before it sends the reader to the Notes tab. */
const RAIL_NOTES = 5;

/**
 * The facts staff look at while they act, in one column beside the tabs:
 * profile, labels and the latest notes, related accounts with the signals
 * they share, the Discord standing and the attribution. `editReason` and `noteReason` are the
 * sentence a role below the one an action needs reads, or nothing when it
 * may; `onTab` sends a "see all" to the tab that holds the rest. `showNotes`
 * is off on the Notes tab, which lists every note beside the rail.
 */
export function CustomerRail({ customer: c, customerId, name, me, notes = [], showNotes = true, discord, attribution, editReason, noteReason, tagReason, onEditProfile, onAddNote, onChanged, onTab }) {
  const latest = notes.slice(0, RAIL_NOTES);
  const support = can(me, 'support');
  return html`
    <div class="mcsh-staff-rail__stack">
      <${Panel} icon="info" title="Profile" class="mcsh-staff-rail__panel" subtitle="Who they are to the brand"
        action=${html`<${Button} size="sm" icon="pencil" disabledReason=${editReason} onClick=${onEditProfile}>Edit…<//>`}>
        <${ProfileFacts} customer=${c} />
      <//>
      <${Panel} icon="tag" title=${showNotes ? 'Labels and notes' : 'Labels'} class="mcsh-staff-rail__panel" subtitle="Only staff see these">
        <${TagEditor} customerId=${customerId} customerName=${name} tags=${c.tags || []} canEdit=${!tagReason} editReason=${tagReason} onChanged=${onChanged} />
        ${showNotes && html`
        <div class="mcsh-staff-rail__notes">
          <div class="mcsh-staff-rail__noteshead">
            <strong>Notes${notes.length > 0 ? html` <span class="mcsh-quiet mcsh-xs">${notes.length}</span>` : ''}</strong>
            <${Button} size="sm" variant="outline" icon="plus" disabledReason=${noteReason} onClick=${onAddNote}>Add note…<//>
          </div>
          ${latest.length > 0
            ? html`<ol class="mcsh-staff-rail__list">${latest.map((n) => html`<li key=${n.id}><${NoteBlock} note=${n} clamp=${true} /></li>`)}</ol>`
            : html`<p class="mcsh-quiet mcsh-xs">No notes yet. Add what the next person on this account should know.</p>`}
          ${notes.length > 0 && html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" onClick=${() => onTab('notes')}>${notes.length > latest.length ? `All ${notes.length} notes` : 'Open in Notes'}<//>`}
        </div>
        `}
      <//>
      ${support && html`<${RelatedRail} customerId=${customerId} signupIp=${c.signup_ip} patterns=${c.abuse_patterns} onAll=${() => onTab('account')} />`}
      ${!support && Array.isArray(c.abuse_patterns) && c.abuse_patterns.length > 0 && html`
        <${Panel} icon="shield-alert" title="Abuse patterns" class="mcsh-staff-rail__panel" subtitle="Values many new accounts share">
          <${PatternChips} patterns=${c.abuse_patterns} />
        <//>
      `}
      <${DiscordStanding} discord=${discord} />
      <${AttributionCard} attribution=${attribution} kind="customer" class="mcsh-staff-rail__panel" />
    </div>
  `;
}

// --- Discord link history -------------------------------------------------------------------------

const LINK_REASONS = {
  customer: 'The customer removed it',
  replaced: 'Replaced by another Discord account',
  account_closed: 'The account was closed',
  taken: 'Linked to another account at the time',
  move_limit: 'Moved too often',
};

/**
 * The accounts on the other side of an event, as a line under it (a
 * half-width panel has no room for its own column). `customer` made the
 * event and `previous_customer` held the sign-in account before; for a
 * `move_limit` refusal that is the last holder, who may have unlinked it
 * since. The history also lists the events of every Discord account this
 * customer has held, so when neither account is this one the line names
 * both. A refusal with no `customer` is a sign-up, where no account exists yet.
 */
function otherAccount(r, customerId) {
  const known = (o) => o && o.id != null;
  const other = (o) => known(o) && String(o.id) !== String(customerId);
  const signup = r.event === 'refused' && !known(r.customer);
  const maker = other(r.customer) ? r.customer : null;
  const holder = other(r.previous_customer) ? r.previous_customer : null;
  const held = r.reason === 'move_limit' ? 'last held by' : 'held by';
  const by = r.event === 'unlinked' ? 'Unlinked by' : 'Linked by';
  const parts = [];
  if (signup) {
    parts.push(['Sign-up attempt', null]);
    if (holder) parts.push([held, holder]);
  } else if (maker && holder) {
    if (r.event === 'moved') parts.push(['Moved from', holder], ['to', maker]);
    else if (r.event === 'refused') parts.push(['Tried by', maker], [held, holder]);
    else parts.push([by, maker], [held, holder]);
  } else if (holder) {
    parts.push([r.event === 'moved' ? 'Moved from' : held.replace(/^./, (ch) => ch.toUpperCase()), holder]);
  } else if (maker) {
    parts.push([r.event === 'moved' ? 'Moved to' : r.event === 'refused' ? 'Tried by' : by, maker]);
  }
  if (!parts.length) return '';
  const label = (o) => o.email || customerName(o) || `#${o.id}`;
  // "Moved from a@… to c@…" reads as one phrase; the other pairs are two facts.
  const joiner = (i) => (i === 0 ? '' : parts[i][0] === 'to' ? ' ' : ' · ');
  const text = parts.map(([lead, o], i) => `${joiner(i)}${lead}${o ? ` ${label(o)}` : ''}`).join('');
  return html`
    <${RowSub} title=${text}>
      ${parts.map(([lead, o], i) => html`${joiner(i)}${lead}${o ? html` <${Link} href=${`/staff/customers/${o.id}`} class="mcsh-staff-link">${label(o)}<//>` : ''}`)}
    <//>
  `;
}

/** Why the event happened and where from: "Moved too often · 198.51.100.23". */
const reasonLine = (r) => [LINK_REASONS[r.reason] || (r.reason ? humanize(r.reason) : ''), r.ip].filter(Boolean).join(' · ');

/**
 * Every link, move, unlink and refusal of a sign-in account on this
 * customer, newest first, naming the other account on the brand each event
 * involved. Tier 3 support and up.
 */
export function LinkHistoryPanel({ customerId }) {
  const history = useLoad(() => staffApi.get(`staff/customers/${customerId}/oauth-history?limit=50`), [customerId]);
  const rows = history.data?.events || [];
  return html`
    <${Panel} icon="history" title="Link history" subtitle="Sign-in accounts linked, moved, unlinked or refused" flush=${true}>
      ${history.error && html`<${LoadError} message=${`Could not load the link history · ${history.error}`} onRetry=${history.reload} />`}
      <${DataTable}
        loading=${history.loading}
        rows=${rows}
        compact=${true}
        emptyIcon="link"
        emptyTitle="No sign-in account events yet"
        emptyBody="Each Discord or other sign-in link, move and refusal shows here."
        columns=${[
          { key: 'event', label: 'Event', fill: true, render: (r) => html`
            <div class="mcsh-staff-cell">
              <${Inline}>
                <${StatusPill} status=${r.event} size="sm" />
                <span class="mcsh-sm">${[humanize(r.provider || ''), r.username].filter(Boolean).join(' · ')}</span>
              <//>
              <${RowSub} title=${reasonLine(r) || undefined}>${reasonLine(r)}<//>
              ${otherAccount(r, customerId)}
            </div>` },
          { key: 'at', label: 'When', align: 'right', shrink: true, render: (r) => html`<span title=${when(r.at)}>${ago(r.at)}</span>` },
        ]}
      />
    <//>
  `;
}
