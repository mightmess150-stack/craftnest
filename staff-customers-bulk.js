/**
 * Bulk actions on customers: search turns up a dozen accounts with one
 * email pattern, staff glance at what each is running, and act on the
 * accounts rather than on servers picked one by one.
 *
 * The bar sits above the directory while anything is selected. The modal
 * fetches every server the selected customers own and lists them under each
 * owner (status, node, extra ports, uptime, CPU), each with a link that opens
 * the server in a new tab, so checking their servers and then acting takes one
 * dialog. Same actions and roles as the fleet's bar: suspend / unsuspend are
 * support work; pause, terminate and ban need an admin, and the API asks
 * for a step-up.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { can } from '../lib/staff-view.js';
import { Portal } from './portal.js';
import { showToast } from './toast.js';
import { Button, Callout, Checkbox, Field, PickField, StaffModal, StatusPill, TextArea, ago, countText, customerName, describe, useLoad } from './staff-ui.js';
import { ADMIN_ACTIONS_NOTE, BULK_ACTIONS, DELETE_AFTER, actionFor } from './staff-fleet-bulk.js';

const html = htm.bind(h);

const EXPLAIN = {
  suspend: 'Every order each customer has is suspended: servers stopped, files kept. Add a deletion date to have the platform remove them unless the review finds otherwise; that needs an admin.',
  unsuspend: 'Every suspended order each customer has is lifted, and any deletion date a suspension carried is called off.',
  terminate: 'Every order each customer has is deleted now, with a safety snapshot first and no credit. The accounts stay open.',
  ban: 'Each account is banned: signed out and locked out for good. Every order on it is deleted.',
  pause: 'Each account is paused: signed out, suspended, and every order on it suspended. Their files stay. Unsuspending an account on its page brings it back.',
};

export function summarizeCustomers(out) {
  const applied = out?.applied?.length ?? 0;
  const skipped = out?.skipped?.length ?? 0;
  const orders = (out?.customers || []).reduce((n, c) => n + Number(c.changed || 0), 0);
  const tickets = (out?.customers || []).filter((c) => c.ticket_id).length;
  const banned = (out?.customers || []).filter((c) => c.banned).length;
  const paused = (out?.customers || []).filter((c) => c.paused).length;
  const verb = { suspend: 'suspended', unsuspend: 'lifted', terminate: 'terminated', ban: 'removed', pause: 'suspended' }[out?.action] || 'updated';
  const parts = [];
  if (banned) parts.push(`${banned} account${banned === 1 ? '' : 's'} banned`);
  if (paused) parts.push(`${paused} account${paused === 1 ? '' : 's'} paused`);
  parts.push(`${orders} order${orders === 1 ? '' : 's'} ${verb} across ${applied} customer${applied === 1 ? '' : 's'}`);
  if (tickets) parts.push(`${tickets} ticket${tickets === 1 ? '' : 's'} opened`);
  if (skipped) parts.push(`${skipped} skipped`);
  return parts.join(' · ');
}

/** The button label for one bulk action on accounts: "Ban accounts…", "Pause accounts…", "Suspend servers…". */
function bulkLabel(a) {
  return `${a.key === 'ban' || a.key === 'pause' ? `${a.verb} accounts` : `${a.verb} servers`}…`;
}

/**
 * `selectAll` is the page's `SelectAllMatching`, shown once the page is
 * ticked; `allCount` means the selection is every match of the filter, so
 * the count is the list's total and an action starts a bulk run.
 */
export function CustomersBulkBar({ rows, me, busy, onPick, onClear, selectAll = null, allCount = null }) {
  const servers = rows.reduce((n, r) => n + Number(r.services_active || 0), 0);
  const all = allCount != null;
  return html`
    <${Portal}>
    <div class="mcsh-staff-bulk" role="toolbar" aria-label="Selected customers">
      <strong>${all ? countText(allCount) : rows.length} selected</strong>
      ${!all && html`<span class="mcsh-quiet mcsh-xs">${servers} active server${servers === 1 ? '' : 's'}</span>`}
      ${selectAll}
      ${BULK_ACTIONS.filter((a) => can(me, a.min)).map((a) => html`
        <${Button} key=${a.key} size="sm" variant=${a.danger ? 'danger' : a.key === 'suspend' ? 'accent' : 'ghost'} icon=${a.icon} disabled=${busy} onClick=${() => onPick(a.key)}>${bulkLabel(a)}<//>
      `)}
      ${me && !can(me, 'admin') && html`<span class="mcsh-quiet mcsh-xs">${ADMIN_ACTIONS_NOTE}</span>`}
      <${Button} size="sm" icon="x" onClick=${onClear}>Clear<//>
    </div>
    <//>
  `;
}

function ServerLine({ s }) {
  const cpu = s.cpu && s.cpu.avg_1h != null ? `cpu ${Math.round(s.cpu.avg_1h)}%${s.cpu.avg_1h_of_limit != null ? ` (${s.cpu.avg_1h_of_limit}% of limit)` : ''}` : '';
  const up = s.power_state === 'running' && s.power_state_at ? `up ${ago(s.power_state_at).replace(/ ago$/, '')}` : '';
  return html`
    <li class="mcsh-staff-bulk__server">
      <a href=${`/staff/servers/${s.uuid}`} target="_blank" rel="noopener" class="mcsh-staff-link" title="Open the server in a new tab">${s.name || s.hostname || s.uuid_short || s.uuid} <${Icon} name="external-link" size=${11} /></a>
      <${StatusPill} status=${s.status || 'unknown'} size="sm" />
      ${s.locked && html`<${StatusPill} status="locked" size="sm" />`}
      <span class="mcsh-quiet mcsh-xs">${[s.template_name, s.node_name, s.is_free ? 'free tier' : '', s.extra_ports > 0 ? `+${s.extra_ports} port${s.extra_ports === 1 ? '' : 's'}` : '', up, cpu].filter(Boolean).join(' · ')}</span>
    </li>
  `;
}

export function CustomersBulkModal({ action: key, rows, onClose, onDone }) {
  const action = actionFor(key);
  const [reason, setReason] = useState('');
  const [deleteAfter, setDeleteAfter] = useState('');
  const [openTicket, setOpenTicket] = useState(key !== 'ban' && key !== 'pause' && key !== 'unsuspend');
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const ids = rows.map((r) => r.id);
  const fleet = useLoad(() => staffApi.get(`staff/servers?customer_ids=${ids.join(',')}&limit=200`).catch(() => []), [ids.join(',')]);
  const byCustomer = new Map();
  for (const s of fleet.data || []) {
    const cid = s.customer_id ?? s.customer?.id;
    if (!byCustomer.has(cid)) byCustomer.set(cid, []);
    byCustomer.get(cid).push(s);
  }
  const ready = reason.trim().length >= 3 && rows.length > 0;
  const n = rows.length;
  const noun = `account${n === 1 ? '' : 's'}`;
  const totalServers = (fleet.data || []).length;
  const danger = Boolean(action.danger || deleteAfter);

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      const out = await staffApi.post('staff/customers/bulk', {
        customer_ids: ids,
        action: key,
        reason: reason.trim(),
        delete_after_days: key === 'suspend' && deleteAfter ? Number(deleteAfter) : null,
        open_ticket: key === 'unsuspend' ? false : openTicket,
        notify_customer: key === 'terminate' ? notify : false,
      });
      showToast(summarizeCustomers(out));
      onDone?.(out);
    } catch (err) {
      showToast(`Could not ${key === 'ban' || key === 'pause' ? key : `${action.verb.toLowerCase()} the servers of`} ${n} ${noun} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const confirmLabel = key === 'ban' || key === 'pause' ? `${action.verb} ${n} ${noun}` : `${action.verb} their servers`;

  return html`
    <${StaffModal}
      title=${key === 'ban' ? `Ban ${n} ${noun} and delete their servers` : key === 'pause' ? `Pause ${n} ${noun} and suspend their servers` : `${action.verb} every server of ${n} ${noun}`}
      icon=${action.icon}
      tone=${danger ? 'danger' : undefined}
      size="lg"
      onClose=${onClose}
      busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-customers-bulk" variant=${danger ? 'danger' : 'accent'} icon=${action.icon} loading=${busy} disabled=${!ready}>${confirmLabel}<//>
      `}
    >
      <form id="staff-customers-bulk" class="mcsh-stack" onSubmit=${submit}>
        <${Callout} tone=${danger ? 'danger' : 'warn'} compact>${EXPLAIN[key]}<//>
        <div class="mcsh-staff-bulk__who">
          <span class="mcsh-quiet mcsh-xs">${n} ${noun} · ${fleet.loading ? 'finding their servers…' : `${totalServers} server${totalServers === 1 ? '' : 's'}`}. Open one in a new tab to check it before you decide.</span>
          <ul class="mcsh-staff-bulk__list mcsh-staff-bulk__list--tall">
            ${rows.map((c) => html`
              <li key=${c.id}>
                <div class="mcsh-staff-inline">
                  <strong>${customerName(c)}</strong>
                  ${c.email && c.email !== customerName(c) ? html`<span class="mcsh-quiet mcsh-xs">${c.email}</span>` : ''}
                  <${StatusPill} status=${c.status} size="sm" />
                  <span class="mcsh-quiet mcsh-xs">${[c.is_free ? 'free tier' : '', `joined ${ago(c.created_at)}`].filter(Boolean).join(' · ')}</span>
                </div>
                ${(byCustomer.get(c.id) || []).length > 0
                  ? html`<ul class="mcsh-staff-bulk__servers">${byCustomer.get(c.id).map((s) => html`<${ServerLine} key=${s.uuid} s=${s} />`)}</ul>`
                  : html`<p class="mcsh-quiet mcsh-xs mcsh-staff-bulk__none">${fleet.loading ? '…' : 'No live server'}</p>`}
              </li>
            `)}
          </ul>
        </div>
        <${Field} label="Reason" id="cb-reason" required hint="Recorded in the activity log and in each ticket's internal note; the customer sees a generic notice, never this.">
          <${TextArea} rows=${2} maxlength="500" value=${reason} placeholder="Same throwaway email pattern, all running the nezha agent" onChange=${setReason} disabled=${busy} />
        <//>
        ${key === 'suspend' && html`
          <${PickField} id="cb-delete" label="Deletion" value=${deleteAfter} disabled=${busy} options=${DELETE_AFTER} onChange=${setDeleteAfter}
            hint=${deleteAfter ? 'Needs an admin; the platform deletes the servers on that date unless the suspension is lifted first.' : 'The servers stay suspended until someone lifts it.'} />
        `}
        ${key !== 'unsuspend' && html`
          <${Checkbox} checked=${openTicket} onChange=${setOpenTicket} disabled=${busy}
            label="Open a ticket for each customer, assigned to me"
            description=${key === 'ban' || key === 'pause' ? 'They cannot sign in to read it; it is the record.' : undefined} />
        `}
        ${key === 'terminate' && html`
          <${Checkbox} checked=${notify} onChange=${setNotify} disabled=${busy} label="Send the cancellation email" />
        `}
      </form>
    <//>
  `;
}
