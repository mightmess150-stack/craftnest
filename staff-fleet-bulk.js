/**
 * Bulk actions on the fleet: the same decision for a selection of servers.
 *
 * A staff member who has just found a batch of miners selects them on the
 * Servers list, picks one action and says why. The actions are suspend
 * (optionally with a deletion date), unsuspend, terminate and ban the owners.
 * The API applies it per server, opens one ticket per customer and audits
 * every step. The bar sits above the table while anything is selected; the
 * modal asks for the reason and the options, shows exactly who is affected,
 * and the final question names the count (the irreversible ones are typed
 * back).
 *
 * Roles follow the single-server routes: support can suspend and unsuspend,
 * anything that ends a server or an account is admin work and the API asks
 * for a step-up, which `staff-api.js` handles.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { can } from '../lib/staff-view.js';
import { Portal } from './portal.js';
import { showToast } from './toast.js';
import {
  Button, Callout, Checkbox, Field, PickField, StaffModal, TextArea, bulkRunTitle, countText, describe, describeRunFilter, useStaffConfirm,
} from './staff-ui.js';

const html = htm.bind(h);

export { Tick } from './staff-tick.js';

export const BULK_ACTIONS = [
  { key: 'suspend', label: 'Suspend…', icon: 'pause', min: 'support', danger: false, verb: 'Suspend' },
  { key: 'unsuspend', label: 'Unsuspend…', icon: 'play', min: 'support', danger: false, verb: 'Unsuspend' },
  { key: 'pause', label: 'Pause owners…', icon: 'user-x', min: 'admin', danger: true, verb: 'Pause' },
  { key: 'terminate', label: 'Terminate…', icon: 'trash', min: 'admin', danger: true, verb: 'Terminate' },
  { key: 'ban', label: 'Ban owners…', icon: 'ban', min: 'admin', danger: true, verb: 'Ban' },
];

export const DELETE_AFTER = [
  { value: '', label: 'Keep until lifted' },
  { value: '3', label: 'Delete after 3 days' },
  { value: '7', label: 'Delete after 7 days' },
  { value: '14', label: 'Delete after 14 days' },
  { value: '30', label: 'Delete after 30 days' },
];

const EXPLAIN = {
  suspend: 'Each server is stopped and the customer cannot start it. Their files stay. Add a deletion date to have the platform remove the server unless the review finds otherwise; that needs an admin.',
  unsuspend: 'Each server can be started again by its customer, and any deletion date a suspension carried is called off.',
  terminate: 'Each server is deleted now, with a safety snapshot first and no cancellation credit. The customer keeps their account.',
  ban: 'Each owner is banned: signed out and locked out for good. Every server on their account is deleted, including any that are not selected.',
  pause: 'Each owner is paused: signed out, their account suspended and every server on it stopped, including any that are not selected. Their files stay. Unsuspending the account on Customers brings it back.',
};

/** The line a bulk bar or run dialog shows a member below admin, where the admin's actions would be. */
export const ADMIN_ACTIONS_NOTE = 'Pausing, banning and terminating need an admin.';

export function actionFor(key) {
  return BULK_ACTIONS.find((a) => a.key === key) || BULK_ACTIONS[0];
}

/** Rows grouped by owner, for the bar's count and the modal's list. */
export function groupByCustomer(rows) {
  const groups = new Map();
  for (const r of rows) {
    const id = r.customer_id ?? r.customer?.id ?? `row-${r.uuid}`;
    if (!groups.has(id)) groups.set(id, { id, email: r.customer_email || r.customer?.email || '—', name: r.customer?.name || '', rows: [] });
    groups.get(id).rows.push(r);
  }
  return Array.from(groups.values());
}

export function summarize(out) {
  const applied = out?.applied?.length ?? 0;
  const skipped = out?.skipped?.length ?? 0;
  const tickets = (out?.customers || []).filter((c) => c.ticket_id).length;
  const banned = (out?.customers || []).filter((c) => c.banned).length;
  const noun = `server${applied === 1 ? '' : 's'}`;
  const paused = (out?.customers || []).filter((c) => c.paused).length;
  const verb = { suspend: 'suspended', unsuspend: 'unsuspended', terminate: 'terminated', ban: 'removed', pause: 'stopped' }[out?.action] || 'updated';
  const parts = [`${applied} ${noun} ${verb}`];
  if (banned) parts.push(`${banned} account${banned === 1 ? '' : 's'} banned`);
  if (paused) parts.push(`${paused} account${paused === 1 ? '' : 's'} paused`);
  if (tickets) parts.push(`${tickets} ticket${tickets === 1 ? '' : 's'} opened`);
  if (skipped) parts.push(`${skipped} skipped`);
  return parts.join(' · ');
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * `selectAll` is the page's `SelectAllMatching`, shown once the page is
 * ticked; `allCount` means the selection is every server the filter
 * matches, so an action starts a bulk run instead.
 */
export function FleetBulkBar({ rows, me, busy, onPick, onClear, onSelectPage, pageSelected, selectAll = null, allCount = null }) {
  const customers = groupByCustomer(rows).length;
  const all = allCount != null;
  // On document.body: the bar is fixed to the viewport, and a panel's
  // backdrop-filter would otherwise trap it inside the panel.
  return html`
    <${Portal}>
    <div class="mcsh-staff-bulk" role="toolbar" aria-label="Selected servers">
      <strong>${all ? countText(allCount) : rows.length} selected</strong>
      ${!all && html`<span class="mcsh-quiet mcsh-xs">${plural(customers, 'customer')}</span>`}
      ${selectAll}
      ${BULK_ACTIONS.filter((a) => can(me, a.min)).map((a) => html`
        <${Button} key=${a.key} size="sm" icon=${a.icon} variant=${a.danger ? 'danger' : a.key === 'suspend' ? 'accent' : 'ghost'} disabled=${busy} onClick=${() => onPick(a.key)}>${a.label}<//>
      `)}
      ${me && !can(me, 'admin') && html`<span class="mcsh-quiet mcsh-xs">${ADMIN_ACTIONS_NOTE}</span>`}
      ${onSelectPage && html`<${Button} size="sm" icon=${pageSelected ? 'square' : 'check-square'} onClick=${onSelectPage}>${pageSelected ? 'Unselect page' : 'Select page'}<//>`}
      <${Button} size="sm" icon="x" onClick=${onClear}>Clear selection<//>
    </div>
    <//>
  `;
}

/**
 * The sentence the final question asks, naming the count and who is behind
 * it. The two that stop a running server open with the console's one
 * disconnection sentence, "Players on X are disconnected".
 */
export function confirmSentence(key, { n, customers, deleteAfter }) {
  const servers = plural(n, 'server');
  const owners = plural(customers, 'customer');
  const are = n === 1 ? 'is' : 'are';
  const these = n === 1 ? 'this server' : `these ${n} servers`;
  switch (key) {
    case 'suspend':
      return `Players on ${these} are disconnected. ${servers} across ${owners} ${are} stopped now${deleteAfter ? ` and deleted after ${deleteAfter} days unless the suspension is lifted first` : ` and ${n === 1 ? 'stays' : 'stay'} suspended until someone lifts it`}.`;
    case 'unsuspend':
      return `${servers} across ${owners} can be started again by their owners; any deletion date a suspension carried is called off.`;
    case 'terminate':
      return `Players on ${these} are disconnected. ${servers} across ${owners} ${are} deleted now, after a safety snapshot. There is no undo.`;
    case 'ban':
      return `${owners} ${customers === 1 ? 'is' : 'are'} banned for good. Every server on ${customers === 1 ? 'that account' : 'those accounts'} is deleted: the ${servers} selected and any others.`;
    case 'pause':
      return `${owners} ${customers === 1 ? 'is' : 'are'} signed out and paused. Every server on ${customers === 1 ? 'that account' : 'those accounts'} is stopped: the ${servers} selected and any others. Unsuspending an account brings it back.`;
    default:
      return `${servers} across ${owners}.`;
  }
}

export function FleetBulkModal({ action: key, rows, onClose, onDone }) {
  const action = actionFor(key);
  const [reason, setReason] = useState('');
  const [deleteAfter, setDeleteAfter] = useState('');
  const [openTicket, setOpenTicket] = useState(key !== 'ban' && key !== 'pause' && key !== 'unsuspend');
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const groups = groupByCustomer(rows);
  const free = rows.filter((r) => r.is_free).length;
  const ready = reason.trim().length >= 3 && rows.length > 0;
  const n = rows.length;
  const noun = `server${n === 1 ? '' : 's'}`;
  const dangerous = action.danger || Boolean(deleteAfter);

  const confirmLabel = key === 'ban' || key === 'pause'
    ? `${action.verb} ${plural(groups.length, 'owner')}`
    : `${action.verb} ${n} ${noun}`;

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    const ok = await confirm({
      title: `${confirmLabel}?`,
      body: html`<p>${confirmSentence(key, { n, customers: groups.length, deleteAfter })}</p>`,
      confirmLabel,
      danger: dangerous,
      // The irreversible ones are typed back, count and all.
      phrase: action.danger ? confirmLabel.toLowerCase() : undefined,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const out = await staffApi.post('staff/servers/bulk', {
        uuids: rows.map((r) => r.uuid),
        action: key,
        reason: reason.trim(),
        delete_after_days: key === 'suspend' && deleteAfter ? Number(deleteAfter) : null,
        open_ticket: key === 'unsuspend' ? false : openTicket,
        notify_customer: key === 'terminate' ? notify : false,
      });
      showToast(summarize(out));
      onDone?.(out);
    } catch (err) {
      showToast(`Could not ${key === 'ban' || key === 'pause' ? `${key} ${plural(groups.length, 'owner')}` : `${action.verb.toLowerCase()} ${n} ${noun}`} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-fleet-bulk" variant=${dangerous ? 'danger' : 'accent'} icon=${action.icon} disabled=${!ready} loading=${busy}>${confirmLabel}<//>
  `;

  return html`
    <${StaffModal}
      title=${key === 'ban' || key === 'pause' ? confirmLabel : `${action.verb} ${n} ${noun}`}
      subtitle=${`${key === 'ban' || key === 'pause' ? `${n} ${noun} selected` : plural(groups.length, 'customer')}${free ? ` · ${free} free tier` : ''}`}
      icon=${action.icon}
      tone=${action.danger ? 'danger' : undefined}
      busy=${busy}
      onClose=${onClose}
      footer=${footer}
    >
      <form id="staff-fleet-bulk" class="mcsh-stack" onSubmit=${submit}>
        <p class="mcsh-sm mcsh-muted">${EXPLAIN[key]}</p>
        <${Field} label="Reason" id="fb-reason" required hint="Recorded in the activity log and in the ticket's internal note; the customer sees a generic notice, never this.">
          <${TextArea} rows=${2} maxlength="500" value=${reason} placeholder="Nezha proxy agent inside a plugin jar; ports added, bots only" onChange=${setReason} disabled=${busy} autofocus />
        <//>
        ${key === 'suspend' && html`
          <${PickField} id="fb-delete" label="Deletion" value=${deleteAfter} disabled=${busy} options=${DELETE_AFTER} onChange=${setDeleteAfter}
            hint=${deleteAfter ? 'Needs an admin; the servers are deleted on that date unless the suspension is lifted first.' : 'The servers stay suspended until someone lifts it.'} />
        `}
        ${key !== 'unsuspend' && html`
          <${Checkbox} checked=${openTicket} disabled=${busy} onChange=${setOpenTicket}
            label="Open a ticket for each customer, assigned to me"
            description=${key === 'ban' || key === 'pause' ? 'They cannot sign in to read it; it is the record.' : undefined} />
        `}
        ${key === 'terminate' && html`
          <${Checkbox} checked=${notify} disabled=${busy} onChange=${setNotify} label="Send the cancellation email" />
        `}
        <div class="mcsh-staff-bulk__who">
          <span class="mcsh-quiet mcsh-xs">${n} ${noun} · ${plural(groups.length, 'customer')}${free ? ` · ${free} free tier` : ''}</span>
          <ul class="mcsh-staff-bulk__list">
            ${groups.map((g) => html`
              <li key=${g.id}>
                <strong>${g.name || g.email}</strong>${g.name && g.email !== '—' ? html` <span class="mcsh-quiet mcsh-xs">${g.email}</span>` : ''}
                <span class="mcsh-quiet mcsh-xs"> · ${g.rows.map((r) => r.name || r.hostname || r.uuid_short || r.uuid).join(', ')}</span>
              </li>
            `)}
          </ul>
        </div>
      </form>
      ${confirmModal}
    <//>
  `;
}

// --- a bulk run: the same decision for every row a filter matches -----------------

/** What each action does to every match, per target. The copy a run's dialog opens with. */
export const RUN_EXPLAIN = {
  customers: {
    suspend: 'Every order each account has is suspended: servers stopped, files kept. The accounts stay open.',
    unsuspend: 'Every suspended order each account has is lifted, and any deletion date a suspension carried is called off.',
    pause: 'Each account is paused: signed out, suspended, and every order on it suspended. Their files stay. Unsuspending an account on its page brings it back.',
    terminate: 'Every order each account has is deleted now, with a safety snapshot first and no credit. The accounts stay open.',
    ban: 'Each account is banned: signed out and locked out for good. Every order on it is deleted.',
  },
  servers: EXPLAIN,
};

const RUN_LABELS = {
  customers: {
    suspend: 'Suspend their orders', unsuspend: 'Unsuspend their orders', pause: 'Pause the accounts', terminate: 'Terminate their orders', ban: 'Ban the accounts',
  },
  servers: {
    suspend: 'Suspend the servers', unsuspend: 'Unsuspend the servers', pause: 'Pause the owners', terminate: 'Terminate the servers', ban: 'Ban the owners',
  },
};

/** The phrase a destructive run is typed back with: the action and the bare count ("ban 9876 customers"). */
export function runPhrase(target, key, n) {
  const noun = target === 'servers' ? `server${n === 1 ? '' : 's'}` : `customer${n === 1 ? '' : 's'}`;
  const owners = target === 'servers' && (key === 'ban' || key === 'pause');
  return `${key} ${owners ? 'the owners of ' : ''}${n} ${noun}`;
}

/**
 * The dialog that starts a bulk run over every row a list's filter matches:
 * the action (only those the member's role may use), a required reason, a
 * deletion date for a suspension (admins), and tickets and the cancellation
 * email, both off. The final question names the action and the count, and
 * the destructive ones are typed back. It posts `staff/abuse/bulk-runs`
 * with `total` as `expected_total`; when the filter has moved since
 * (409 `selection_changed`) it says the new count and asks again.
 * `pattern` is the pattern row (or its value) when the filter holds a
 * `pattern_id`, so the subtitle names the value rather than its number.
 * `onStarted(run)` hears the new run, for the progress dialog.
 */
export function BulkRunStartModal({ target = 'customers', filter, total, me, action: initialAction, pattern = null, onClose, onStarted }) {
  const allowed = BULK_ACTIONS.filter((a) => can(me, a.min));
  const [key, setKey] = useState(allowed.some((a) => a.key === initialAction) ? initialAction : (allowed[0]?.key || 'suspend'));
  const [reason, setReason] = useState('');
  const [deleteAfter, setDeleteAfter] = useState('');
  const [openTicket, setOpenTicket] = useState(false);
  const [notify, setNotify] = useState(false);
  const [count, setCount] = useState(Number(total) || 0);
  const [moved, setMoved] = useState(null);
  const [refusal, setRefusal] = useState('');
  const [busy, setBusy] = useState(false);
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const action = actionFor(key);
  const admin = can(me, 'admin');
  const draft = { target, action: key, total: count };
  const title = bulkRunTitle(draft);
  const dangerous = action.danger || Boolean(deleteAfter);
  const ready = reason.trim().length >= 3 && count > 0;
  const noun = target === 'servers' ? 'server' : 'customer';
  const filterWords = describeRunFilter(filter, { pattern });

  const pick = (next) => {
    setKey(next);
    if (next !== 'suspend') setDeleteAfter('');
    if (next !== 'terminate') setNotify(false);
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    const ok = await confirm({
      title: `${title}?`,
      body: html`
        <p>${RUN_EXPLAIN[target]?.[key] || ''}</p>
        <p class="mcsh-sm mcsh-muted">${`The run works through all ${countText(count)} in the background, 100 at a time, and you can cancel it while it runs. What it already did stays done.`}</p>
      `,
      confirmLabel: title,
      danger: dangerous,
      phrase: action.danger ? runPhrase(target, key, count) : undefined,
    });
    if (!ok) return;
    setBusy(true);
    setRefusal('');
    try {
      const run = await staffApi.post('staff/abuse/bulk-runs', {
        target,
        filter,
        expected_total: count,
        action: key,
        reason: reason.trim(),
        delete_after_days: key === 'suspend' && deleteAfter ? Number(deleteAfter) : null,
        open_ticket: key === 'unsuspend' ? false : openTicket,
        notify_customer: key === 'terminate' ? notify : false,
      });
      showToast(`Started “${bulkRunTitle(run || draft)}”`);
      onStarted?.(run);
    } catch (err) {
      const detail = err?.detail && typeof err.detail === 'object' ? err.detail : null;
      if (err?.status === 409 && detail?.error === 'selection_changed') {
        const next = Number(detail.total) || 0;
        setMoved({ from: count, to: next });
        setCount(next);
      } else {
        setRefusal(describe(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-bulk-run" variant=${dangerous ? 'danger' : 'accent'} icon=${action.icon} disabled=${!ready} loading=${busy}>${`${title}…`}<//>
  `;

  return html`
    <${StaffModal}
      title=${title}
      subtitle=${filterWords ? `Every ${noun} matching ${filterWords}` : `Every matching ${noun}`}
      icon="layers"
      tone=${dangerous ? 'danger' : undefined}
      busy=${busy}
      onClose=${onClose}
      footer=${footer}
    >
      <form id="staff-bulk-run" class="mcsh-stack" onSubmit=${submit}>
        ${moved && html`
          <${Callout} tone="warn" title=${`The filter now matches ${countText(moved.to)} ${moved.to === 1 ? noun : `${noun}s`}`} compact>
            ${`It matched ${countText(moved.from)} when you opened this dialog, and ${target === 'servers' ? 'servers' : 'accounts'} were added or changed since. Check the new count, then start the run again.`}
          <//>
        `}
        ${refusal && html`<${Callout} tone="danger" title="The run did not start" compact>${refusal}<//>`}
        <${PickField} id="br-action" label="Action" value=${key} disabled=${busy}
          options=${allowed.map((a) => ({ value: a.key, label: RUN_LABELS[target]?.[a.key] || a.verb }))}
          onChange=${pick}
          hint=${admin ? undefined : ADMIN_ACTIONS_NOTE} />
        <p class="mcsh-sm mcsh-muted">${RUN_EXPLAIN[target]?.[key]}</p>
        <${Field} label="Reason" id="br-reason" required hint="Recorded in the activity log and in each ticket's internal note; the customer sees a generic notice, never this.">
          <${TextArea} rows=${2} maxlength="500" value=${reason} placeholder="Bot sign-ups on one throwaway domain" onChange=${setReason} disabled=${busy} autofocus />
        <//>
        ${key === 'suspend' && admin && html`
          <${PickField} id="br-delete" label="Deletion" value=${deleteAfter} disabled=${busy} options=${DELETE_AFTER} onChange=${setDeleteAfter}
            hint=${deleteAfter ? 'The platform deletes what is suspended on that date unless the suspension is lifted first.' : 'Everything stays suspended until someone lifts it.'} />
        `}
        ${key !== 'unsuspend' && html`
          <${Checkbox} checked=${openTicket} disabled=${busy} onChange=${setOpenTicket}
            label="Open a ticket for each customer"
            description=${key === 'ban' || key === 'pause' ? 'They cannot sign in to read it; it is the record.' : 'Off by default: a wave of bot accounts needs no tickets.'} />
        `}
        ${key === 'terminate' && html`
          <${Checkbox} checked=${notify} disabled=${busy} onChange=${setNotify} label="Send the cancellation email" description="Off by default." />
        `}
      </form>
      ${confirmModal}
    <//>
  `;
}
