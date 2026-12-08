/**
 * A request from support inside a ticket: logs to share, or access to a
 * server to give. Nothing is shared or granted until the account owner
 * presses the button here, and access given this way ends with the ticket.
 * A support session sees the card but cannot answer it; the API refuses it.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { isImpersonated } from '../auth.js';
import { showToast } from './toast.js';
import { useT } from '../lib/i18n.js';

const html = htm.bind(h);
const t = useT('support');
const pt = useT('permissions');

const TONE = { pending: 'is-waiting', approved: 'is-ok', failed: 'is-bad' };

function statusLabel(r) {
  const logs = r.kind === 'logs';
  switch (r.status) {
    case 'pending': return t('request.statusWaiting');
    case 'approved': return logs ? t('request.statusShared') : t('request.statusGiven');
    case 'declined': return t('request.statusDeclined');
    case 'failed': return t('request.statusFailed');
    case 'revoked': return t('request.statusRemoved');
    default: return r.revoked_reason === 'withdrawn' ? t('request.statusWithdrawn') : t('request.statusEnded');
  }
}

function asks(r, who, server) {
  if (r.kind === 'logs') return t(r.scope === 'folder' ? 'request.asksFolder' : 'request.asksLatest', { who, server });
  return t(r.scope === 'full' ? 'request.asksFull' : 'request.asksBasic', { who, server });
}

function removedWhy(r) {
  if (r.revoked_reason === 'ticket_closed') return t('request.removedClosed');
  if (r.revoked_reason === 'released') return t('request.removedReleased');
  if (r.revoked_reason === 'customer') return t('request.removedByYou');
  return t('request.removedOther');
}

/**
 * `onAnswered(card)` gets the request as the API left it; `onStale()` runs
 * when the API refused, because the card on screen is then out of date.
 */
export function SupportRequestCard({ ticketId, request: r, who, closed, confirm, onAnswered, onStale }) {
  const [busy, setBusy] = useState('');
  const logs = r.kind === 'logs';
  const server = r.server_name || t('request.yourServer');
  const open = !closed && (r.status === 'pending' || r.status === 'failed');
  const granted = !closed && !logs && r.status === 'approved';
  const locked = isImpersonated();

  const send = (verb) => {
    if (verb === 'approve') return api.post(`chat/conversations/${ticketId}/requests/${r.id}/approve`, {});
    if (verb === 'decline') return api.post(`chat/conversations/${ticketId}/requests/${r.id}/decline`, {});
    return api.post(`chat/conversations/${ticketId}/requests/${r.id}/revoke`, {});
  };

  const answer = async (verb, done) => {
    setBusy(verb);
    try {
      const card = await send(verb);
      if (card?.status === 'failed') showToast(card.failure || t('request.statusFailed'), 'error');
      else showToast(done);
      onAnswered(card);
    } catch (err) {
      showToast(err.message || t('thread.thatDidNotWork'), 'error');
      onStale();
    } finally {
      setBusy('');
    }
  };

  const approve = async () => {
    if (!logs) {
      const ok = await confirm({
        title: t('request.confirmGiveTitle', { who, server }),
        body: t('request.confirmGiveBody'),
        confirmLabel: t('request.giveAccess'),
      });
      if (!ok) return;
    }
    answer('approve', logs ? t('request.sharedToast') : t('request.givenToast', { who }));
  };

  const remove = async () => {
    const ok = await confirm({
      title: t('request.confirmRemoveTitle', { server }),
      body: t('request.confirmRemoveBody'),
      confirmLabel: t('request.removeAccess'),
      danger: true,
    });
    if (ok) answer('revoke', t('request.removedToast'));
  };

  const primary = r.status === 'failed'
    ? t('request.tryAgain')
    : logs ? t(r.scope === 'folder' ? 'request.shareLogs' : 'request.shareLog') : t('request.giveAccess');

  return html`
    <div class=${`mcsh-sup-request mcsh-sup-request--${r.status}`}>
      <div class="mcsh-sup-request-head">
        <strong>${logs ? t('request.logsTitle') : t('request.accessTitle')}</strong>
        <span class=${`mcsh-sup-request-state ${TONE[r.status] || 'is-muted'}`}>${statusLabel(r)}</span>
      </div>
      <p class="mcsh-sup-request-what">${asks(r, who, server)}</p>
      ${logs
        ? html`<p class="mcsh-sup-request-fine">${t('request.logsPrivacy')}</p>`
        : html`
          <p class="mcsh-sup-request-fine">${t(r.scope === 'full' ? 'request.fullScope' : 'request.basicScope')} ${t('request.removedOnClose')}</p>
          ${r.permissions?.length > 0 && html`
            <details class="mcsh-sup-request-perms">
              <summary>${t('request.showPermissions', { count: r.permissions.length })}</summary>
              <ul>${r.permissions.map((p) => html`<li key=${p}>${pt(p)}</li>`)}</ul>
            </details>`}
        `}
      ${r.status === 'failed' && r.failure && html`<p class="mcsh-sup-request-fail">${r.failure}</p>`}
      ${r.status === 'revoked' && html`<p class="mcsh-sup-request-fine">${removedWhy(r)}</p>`}
      ${(open || granted) && html`
        <div class="mcsh-sup-request-actions">
          ${locked
            ? html`<p class="mcsh-sup-request-fine">${t('request.onlyOwner')}</p>`
            : open
              ? html`
                <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${Boolean(busy)} onClick=${approve}>${busy === 'approve' ? t('request.working') : primary}</button>
                <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${Boolean(busy)} onClick=${() => answer('decline', t('request.declinedToast'))}>${busy === 'decline' ? t('request.working') : t('request.decline')}</button>
              `
              : html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${Boolean(busy)} onClick=${remove}>${busy === 'revoke' ? t('request.working') : t('request.removeAccess')}</button>`}
        </div>`}
    </div>
  `;
}
