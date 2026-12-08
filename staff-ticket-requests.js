/**
 * Asking the customer, from a ticket, for what only they can hand over: a
 * server's logs (any tier) or subuser access to it (Tier 2 and above). The
 * request goes into the thread as a card the customer answers; nothing is
 * shared or granted until they do, and access ends with the ticket.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { isImpersonated, isLoggedIn as isCustomerLoggedIn, setTokens as setCustomerTokens } from '../auth.js';
import { Icon } from '../lib/icons.js';
import { showToast } from './toast.js';
import { Button, Callout, Field, PickField, Segmented, StaffModal, StatusPill, TextArea, describe } from './staff-ui.js';

const html = htm.bind(h);

/**
 * Open a storefront page as the member's own customer account: the one a
 * ticket made a subuser. A support session in this browser would open it as
 * the customer instead, so that is refused; with no storefront session at
 * all, one is minted first.
 */
export function openAsYourself(href) {
  if (isImpersonated()) {
    showToast('End the support session first: the panel would open as the customer, not as you', 'error');
    return;
  }
  if (isCustomerLoggedIn()) {
    window.open(href, '_blank', 'noopener');
    return;
  }
  // Opened before the request so the browser still counts it as the click's.
  const tab = window.open('about:blank', '_blank');
  staffApi.post('staff/auth/customer-session').then((session) => {
    if (!session?.access_token) throw new Error('You have no storefront account on this brand');
    setCustomerTokens(session.access_token, session.refresh_token || null, { newSession: true });
    if (tab) {
      tab.opener = null;
      tab.location.href = href;
    } else {
      window.open(href, '_blank', 'noopener');
    }
  }).catch((err) => {
    if (tab) tab.close();
    showToast(`Could not open the panel · ${describe(err)}`, 'error');
  });
}

export const LOG_SCOPES = [
  { value: 'latest', label: 'latest.log', hint: 'The current log, from the last start until now' },
  { value: 'folder', label: 'Logs folder', hint: 'latest.log and the four newest archived logs' },
];

export const ACCESS_PRESETS = [
  { value: 'basic', label: 'Basic', hint: 'Console, start, stop and restart, and reading and adding files' },
  { value: 'full', label: 'Full support', hint: 'Everything but reinstalling, and restoring or deleting backups, snapshots and databases' },
];

const ENDED = new Set(['terminated', 'pending_termination', 'cancelled', 'canceled']);

/** Why a grant ended, in the words the card uses. */
const REVOKED = {
  ticket_closed: 'the ticket closed',
  released: 'released',
  reassigned: 'the ticket went to someone else',
  transferred: 'the ticket went to someone else',
  escalated: 'the ticket was escalated',
  customer: 'the customer removed it',
  subuser_removed: 'the subuser was removed from the server',
  demoted: 'the engineer\u2019s role changed',
  sweep: 'the ticket was no longer theirs',
  withdrawn: 'withdrawn',
};

/** The request's state as a pill: a status word for the tone, words for the label. */
function statusOf(r) {
  const logs = r.kind === 'logs';
  switch (r.status) {
    case 'pending': return { status: 'pending', label: 'Awaiting customer' };
    case 'approved': return { status: 'approved', label: logs ? 'Shared' : 'Access given' };
    case 'declined': return { status: 'declined', label: 'Declined' };
    case 'failed': return { status: 'failed', label: logs ? 'Could not be shared' : 'Could not be given' };
    case 'revoked': return { status: 'revoked', label: 'Access removed' };
    default: return { status: 'cancelled', label: r.revoked_reason === 'withdrawn' ? 'Withdrawn' : 'Canceled' };
  }
}

function asked(r) {
  if (r.kind === 'logs') return r.scope === 'folder' ? 'the logs folder' : 'logs/latest.log';
  return r.scope === 'full' ? 'full support access' : 'basic access';
}

/**
 * The request as it sits in the thread. The engineer who asked (or Tier 3)
 * can withdraw it while it waits and release access once given; the one
 * who asked opens the server in the ordinary panel, as the subuser they are.
 */
export function RequestCard({ request: r, myId, tier, busy, onCancel, onRelease }) {
  const logs = r.kind === 'logs';
  const mine = Number(r.requested_by_user_id) === Number(myId);
  const lead = mine || tier >= 3;
  const pill = statusOf(r);
  return html`
    <div class=${`mcsh-staff-request mcsh-staff-request--${r.status}`}>
      <div class="mcsh-staff-request__head">
        <${Icon} name=${logs ? 'file-text' : 'key'} size=${14} />
        <strong>${logs ? 'Log request' : 'Server access request'}</strong>
        <${StatusPill} status=${pill.status} label=${pill.label} size="sm" />
      </div>
      <p class="mcsh-staff-request__what">${r.requested_by || 'Staff'} asked for ${asked(r)} on <strong>${r.server_name || 'a server'}</strong></p>
      ${!logs && r.permissions?.length > 0 && html`<p class="mcsh-quiet mcsh-xs">${r.permissions.length} permission${r.permissions.length === 1 ? '' : 's'}; removed when the ticket closes</p>`}
      ${r.failure && html`<p class="mcsh-staff-request__fail">${r.failure}</p>`}
      ${r.status === 'revoked' && r.revoked_reason && html`<p class="mcsh-quiet mcsh-xs">Removed: ${REVOKED[r.revoked_reason] || r.revoked_reason}</p>`}
      <div class="mcsh-staff-inline">
        ${(r.status === 'pending' || r.status === 'failed') && lead && html`<${Button} size="sm" variant="ghost" icon="x" loading=${busy === `cancel-${r.id}`} disabled=${Boolean(busy)} onClick=${() => onCancel(r)}>Withdraw<//>`}
        ${!logs && r.status === 'approved' && mine && html`<${Button} size="sm" variant="accent" icon="external-link" onClick=${() => openAsYourself(`/servers/${r.server_uuid}`)} title="Opens the server in the panel as your own account, the subuser the customer added">Open in panel<//>`}
        ${!logs && r.status === 'approved' && lead && html`<${Button} size="sm" icon="log-out" loading=${busy === `release-${r.id}`} disabled=${Boolean(busy)} onClick=${() => onRelease(r)}>Release access<//>`}
      </div>
    </div>
  `;
}

/** Ask for logs or for access: which server, how much, and a line of why. */
export function RequestModal({ kind, services, busy, onClose, onSubmit }) {
  const logs = kind === 'logs';
  const servers = (services || []).filter((s) => s.server_uuid && !ENDED.has(String(s.status || '')));
  const [server, setServer] = useState(servers[0]?.server_uuid || '');
  const [scope, setScope] = useState(logs ? 'latest' : 'basic');
  const [note, setNote] = useState('');
  const options = logs ? LOG_SCOPES : ACCESS_PRESETS;
  const submit = (e) => {
    e.preventDefault();
    if (!server) return;
    onSubmit({ kind, server_uuid: server, scope, note: note.trim() || undefined });
  };
  return html`
    <${StaffModal}
      title=${logs ? 'Ask for the server logs' : 'Ask for access to the server'}
      subtitle=${logs ? 'The customer presses Share log and the files land in this ticket' : 'The customer presses Give access; your own account becomes a subuser until the ticket closes'}
      icon=${logs ? 'file-text' : 'key'} size="sm" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-request" variant="accent" icon="send" disabled=${!server} loading=${busy}>Send the request<//>
      `}
    >
      <form id="staff-request" class="mcsh-stack" onSubmit=${submit}>
        ${servers.length === 0
          ? html`<${Callout} tone="warn" icon="server" compact>This customer has no server to ask about.<//>`
          : html`<${PickField} id="rq-server" label="Server" value=${server} disabled=${busy}
              options=${servers.map((s) => ({ value: s.server_uuid, label: s.hostname || s.product_name || s.server_uuid.slice(0, 8), hint: s.product_name || undefined }))}
              onChange=${setServer} />`}
        <div class="mcsh-field mcsh-staff-field">
          <span class="mcsh-label mcsh-staff-field__label">${logs ? 'What to share' : 'Access level'}</span>
          <div><${Segmented} ariaLabel=${logs ? 'What to share' : 'Access level'} value=${scope} onChange=${setScope} options=${options} /></div>
          <p class="mcsh-hint">${options.find((o) => o.value === scope)?.hint}</p>
        </div>
        <${Field} label="Message to the customer" id="rq-note" optional hint="Shown with the request: what you want to look at, and why">
          <${TextArea} rows=${3} maxlength="500" value=${note} onChange=${setNote} disabled=${busy} />
        <//>
      </form>
    <//>
  `;
}
