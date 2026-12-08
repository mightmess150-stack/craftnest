/**
 * Suspending a server and lifting a suspension: the one dialog the server
 * page, the customer page and the Quick view drawer all open.
 *
 * `changeSuspension` asks, posts `staff/services/{id}/suspend` (with the
 * reason the member typed, or nothing) or `.../unsuspend`, and says in a
 * toast how it went. It answers `true` when the order changed, so the caller
 * reloads what it shows. A suspension needs support level on the route; the
 * caller decides who sees the control.
 *
 * `QuickActions` is the drawer's footer row: what a card's `actions` list asks
 * for (a card holds data only) as buttons. Suspend and Unsuspend run
 * `changeSuspension`; "Delete server…" opens the order page's Terminate dialog
 * (`TerminateModal`, fetched on first use), which asks for a reason, offers to
 * email the customer, wants the server's name typed back, and steps up first.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { Button } from './staff-controls.js';
import { useStaffConfirm } from './staff-dialog.js';
import { ReasonField, describe } from './staff-ui.js';

const html = htm.bind(h);

let lifecycleLoad = null;

/** The order page's lifecycle module, fetched when a member first asks to terminate; a failed fetch can be asked for again. */
function loadLifecycle() {
  if (!lifecycleLoad) {
    lifecycleLoad = import('./staff-lifecycle.js');
    lifecycleLoad.catch(() => { lifecycleLoad = null; });
  }
  return lifecycleLoad;
}

/**
 * Ask, then suspend (`suspended` false) or lift the suspension of (`suspended`
 * true) order `id`, which the member knows as `name`. `setBusy(true|false)`
 * brackets the request for a caller that dims its own controls. Answers
 * whether the order changed; cancelling the question and a refusal both
 * answer `false`, and a refusal says why in a toast.
 */
export async function changeSuspension({ confirm, id, name, suspended, setBusy }) {
  const reason = { value: '' };
  const ok = await confirm({
    title: suspended ? `Unsuspend ${name}?` : `Suspend ${name}?`,
    body: suspended
      ? html`<p>${name} comes back for the customer as soon as the node applies it.</p>`
      : html`
        <div class="mcsh-stack">
          <p>Players on ${name} are disconnected and the customer sees it as suspended, with the reason below, until it is lifted.</p>
          <${ReasonField} holder=${reason} placeholder="Unpaid invoice MCS-10455, or abuse report #12" hint="Shown to the customer on the suspended server" />
        </div>
      `,
    confirmLabel: suspended ? 'Unsuspend server' : 'Suspend server',
    danger: !suspended,
    icon: suspended ? 'play' : 'ban',
  });
  if (!ok) return false;
  setBusy?.(true);
  try {
    await staffApi.post(`staff/services/${id}/${suspended ? 'unsuspend' : 'suspend'}`, suspended ? undefined : { reason: reason.value.trim() || null });
    showToast(suspended ? `${name} unsuspended` : `${name} suspended`, 'success');
    return true;
  } catch (err) {
    showToast(`Could not ${suspended ? 'unsuspend' : 'suspend'} ${name} · ${describe(err)}`, 'error');
    return false;
  } finally {
    setBusy?.(false);
  }
}

/** The buttons a card's `actions` ask for, in the order the card lists them. */
const ACTION_BUTTONS = {
  suspend: { icon: 'ban', variant: 'outline' },
  unsuspend: { icon: 'play', variant: 'outline' },
  terminate: { icon: 'trash', variant: 'danger' },
};

/**
 * The drawer's action buttons, labelled, in a row of their own above Close
 * and Open. `actions` is a card's `actions` list, each
 * `{ kind: 'suspend' | 'unsuspend' | 'terminate', label, order: { id, name, hostname } }`;
 * a kind this does not know is left out. `onChanged({ ended })` hears that an
 * order changed: `ended` is true after a termination, when the record is gone.
 */
export function QuickActions({ actions, onChanged }) {
  const { confirm, modal } = useStaffConfirm();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [terminating, setTerminating] = useState(null);
  const list = (actions || []).filter((a) => a && ACTION_BUTTONS[a.kind] && a.order && a.order.id != null);
  if (!list.length) return null;

  const run = async (a) => {
    if (a.kind === 'terminate') {
      setLoading(true);
      try {
        setTerminating({ order: a.order, mod: await loadLifecycle() });
      } catch {
        showToast('Could not load the termination dialog. Reload the page and try again', 'error');
      } finally {
        setLoading(false);
      }
      return;
    }
    if (await changeSuspension({ confirm, id: a.order.id, name: a.order.name, suspended: a.kind === 'unsuspend', setBusy })) onChanged?.({ ended: false });
  };

  return html`
    <div class="mcsh-staff-drawer__actions">
      ${list.map((a) => html`
        <${Button} key=${a.kind} variant=${ACTION_BUTTONS[a.kind].variant} icon=${ACTION_BUTTONS[a.kind].icon}
          disabled=${busy} loading=${a.kind === 'terminate' && loading} onClick=${() => run(a)}>${a.label}<//>
      `)}
    </div>
    ${terminating && html`
      <${terminating.mod.TerminateModal} order=${terminating.order} confirmDialog=${confirm}
        onClose=${() => setTerminating(null)} onDone=${() => onChanged?.({ ended: true })} />
    `}
    ${modal}
  `;
}
