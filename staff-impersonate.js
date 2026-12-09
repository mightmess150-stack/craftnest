/**
 * "Sign in as…": which kind of support session to open as a customer.
 *
 * Three cards. Look only is everyday support work. Servers lets an admin fix
 * a server from inside the customer's own panel. Full access lets an admin
 * act as the customer everywhere but their credentials, needs a reason in the
 * same dialog, and (like servers) triggers the step-up prompt. The API decides
 * who may pick what; a card a role would be refused is disabled and says what
 * the member needs.
 *
 * What the API does (app/domains/organizations/staff_ops.py,
 * app/core/org_context.py, docs/architecture/SUPPORT_SESSIONS.md): the session
 * lasts as long as its `expires_in` says and has no refresh token, so it ends
 * rather than renews; opening it is audited as `customer.impersonated` with
 * the mode, the reason and the expiry; a look-only session gets 403 on every
 * write; a servers or full session logs each write with the staff member's id;
 * only an active account can be opened.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { can, needsRole } from '../lib/staff-view.js';
import { showToast } from './toast.js';
import { Button, Callout, ChoiceCard, ReasonField, StaffModal, describe, toDate } from './staff-ui.js';

const html = htm.bind(h);

/** The API's words for the mode, in a toast: "Look-only session opened as …". */
const SESSION_WORDS = { read_only: 'Look-only', servers: 'Servers', full: 'Full-access' };

export const IMPERSONATION_MODES = [
  {
    key: 'read_only',
    icon: 'eye',
    title: 'Look only',
    body: 'See what they see. Every change is refused.',
    min: 'support',
    label: 'Open look-only session',
  },
  {
    key: 'servers',
    icon: 'server',
    title: 'Servers',
    body: 'Change their servers and snapshots. Everything else stays look only.',
    min: 'admin',
    label: 'Open servers session',
  },
  {
    key: 'full',
    icon: 'shield-alert',
    title: 'Full access',
    body: 'Do anything they can, except their password, email, two-factor and sessions.',
    min: 'admin',
    label: 'Open full-access session',
    danger: true,
  },
];

/** How long the session the API opened lasts, as the toast says it: "30 minutes". */
function lasting(out) {
  let seconds = Number(out?.expires_in);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    const end = toDate(out?.expires_at)?.getTime();
    seconds = Number.isFinite(end) ? Math.round((end - Date.now()) / 1000) : 0;
  }
  if (seconds <= 0) return '';
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes >= 120 ? `${Math.round(minutes / 60)} hours` : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

export function ImpersonateChooser({ customerId, customerName = '', customerEmail, me, next = null, onClose }) {
  const [mode, setMode] = useState('read_only');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const form = useRef(null);
  const chosen = IMPERSONATION_MODES.find((m) => m.key === mode) || IMPERSONATION_MODES[0];
  const reasonOk = mode !== 'full' || reason.trim().length >= 5;
  const who = customerName || customerEmail || 'this customer';

  useEffect(() => {
    if (mode === 'full') form.current?.querySelector('textarea')?.focus();
  }, [mode]);

  const open = async (e) => {
    e?.preventDefault?.();
    if (!reasonOk || busy) return;
    setBusy(true);
    try {
      const out = await staffApi.post(`staff/customers/${customerId}/impersonate`, {
        mode,
        reason: mode === 'full' ? reason.trim() : undefined,
        next: next || undefined,
      });
      if (out?.portal_url) {
        window.open(out.portal_url, '_blank', 'noopener');
        const length = lasting(out);
        showToast(`${SESSION_WORDS[mode]} session opened as ${who}${length ? ` · ends in ${length}` : ''}`);
        onClose?.();
      } else {
        showToast(`Could not open a session as ${who} · no portal URL is configured for this brand`, 'error');
      }
    } catch (err) {
      showToast(`Could not open a session as ${who} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${StaffModal}
      title=${`Sign in as ${who}`}
      subtitle=${customerName && customerEmail && customerEmail !== customerName ? `${customerEmail} \u00b7 opens in a new tab with a banner saying who is inside` : 'Opens in a new tab with a banner saying who is inside'}
      icon="user-check"
      onClose=${onClose}
      busy=${busy}
      tone=${chosen.danger ? 'danger' : undefined}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-impersonate" variant=${chosen.danger ? 'danger' : 'accent'} icon=${chosen.icon} loading=${busy} disabled=${!reasonOk}>${chosen.label}<//>
      `}
    >
      <form id="staff-impersonate" ref=${form} class="mcsh-stack" onSubmit=${open}>
        <${Callout} tone="info" icon="history" title="Recorded, and it ends on its own">
          We record the session in the customer's activity log with your name and the kind of session${mode === 'full' ? ', plus your reason' : ''}.
          It cannot be renewed${mode === 'read_only' ? ', and every change is refused while it runs.' : ', and we log every change you make against your account.'}
        <//>
        <div class="mcsh-staff-choices mcsh-staff-choices--stack" role="radiogroup" aria-label="Kind of session">
          ${IMPERSONATION_MODES.map((m) => {
            const allowed = can(me, m.min);
            return html`
              <${ChoiceCard}
                key=${m.key}
                on=${mode === m.key}
                disabled=${busy || !allowed}
                icon=${m.icon}
                title=${m.title}
                body=${allowed ? m.body : `${needsRole(m.min)}. ${m.body}`}
                tone=${m.danger ? 'danger' : ''}
                onPick=${() => {
                  if (!allowed) return;
                  // The reason box leaves the page with Full access, so what was typed in it goes too.
                  if (m.key !== 'full') setReason('');
                  setMode(m.key);
                }}
              />
            `;
          })}
        </div>
        ${mode === 'full' && html`
          <${Callout} tone="warn" compact>Every change counts as the customer's own, and we record each one against your name.<//>
          <${ReasonField} id="imp-reason" label="Reason" required value=${reason} onChange=${setReason} disabled=${busy} placeholder="Customer on the phone asked us to change their plan" hint="At least 5 characters. We record it in the activity log beside every change." />
        `}
        ${mode !== 'read_only' && html`<p class="mcsh-quiet mcsh-xs mcsh-staff-fine"><${Icon} name="lock" size=${12} /> You may be asked for your password or a code first.</p>`}
      </form>
    <//>
  `;
}
