/**
 * Snapshots tab: what the account has of this server, take one (a dialog
 * for the optional name that first sizes the world against the allowance),
 * cancel one still being taken, lock one, fetch a download link, and (admin
 * only) restore or delete. Each
 * asks first with the server's name in the sentence. Backups (the older
 * per-server kind) are listed below when the server still has any.
 *
 * There is no "Create backup": `POST staff/servers/{uuid}/backups` runs the
 * same `assert_customer_may_create_backups` gate as the customer route and
 * answers 410 whenever snapshots are on (`app/modules/container/backups/
 * retired.py`), so the button would only ever show that refusal. Existing
 * backups still restore, lock and delete from the panel below.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { showToast } from './toast.js';
import {
  Button, Callout, DataTable, StaffGate, StaffWait, Facts, Field, LoadError, Menu, Panel, RowSub, RowTitle, StaffModal, StatusPill, TextInput, ago, bytes, describe, useLoad, useStaffConfirm, when,
} from './staff-ui.js';

const html = htm.bind(h);

const defaultName = () => `staff-${new Date().toISOString().slice(0, 10)}`;

/** Still being taken, so `snapshots/{uuid}/cancel` takes it (support level, like taking one). */
const IN_FLIGHT = new Set(['pending', 'creating']);

/** What staff read for the reasons the platform stores that are not plain words. */
const ORIGIN_WORDS = { legacy_move: 'Moved from the old site', legacy_backup: 'Old site backup' };

/** A row menu's items with the role gates applied: no separator leads, trails or follows another. */
function menuItems(list) {
  const out = [];
  for (const item of list.filter(Boolean)) {
    if (item.separator && (!out.length || out[out.length - 1].separator)) continue;
    out.push(item);
  }
  while (out.length && out[out.length - 1].separator) out.pop();
  return out;
}

/**
 * `snapshots/estimate` answers `{ estimated_bytes, remaining_bytes, fits,
 * shortfall_bytes }`: the server's disk usage read live from the node
 * against what is left of the account's allowance. The create route checks
 * the same two numbers and answers 402 when they do not fit, so the dialog
 * says so first and does not offer a snapshot it knows will be refused.
 */
export function estimateFacts(est) {
  if (!est) return [];
  return [
    { label: 'Estimated size', value: est.estimated_bytes != null ? bytes(est.estimated_bytes) : null, help: 'The server\'s disk usage right now; the archive is at most this large.' },
    { label: 'Allowance left', value: est.remaining_bytes != null ? bytes(est.remaining_bytes) : null },
  ];
}

function TakeSnapshotDialog({ uuid, serverName, busy, onSubmit, onClose }) {
  const [name, setName] = useState('');
  const estimate = useLoad(() => staffApi.get(`staff/servers/${uuid}/snapshots/estimate`), [uuid]);
  const est = estimate.data;
  const refused = Boolean(est) && est.fits === false;
  const submit = (e) => {
    e?.preventDefault();
    if (busy || refused) return;
    onSubmit(name.trim() || defaultName());
  };
  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-take-snapshot" variant="accent" icon="camera" disabled=${refused} loading=${busy}>Take snapshot<//>
  `;
  return html`
    <${StaffModal} title="Take a snapshot" subtitle=${`Of ${serverName}, into the customer's allowance`} icon="camera" size="sm" busy=${busy} onClose=${onClose} footer=${footer}>
      <form id="staff-take-snapshot" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Name" id="staff-take-snapshot-name" optional hint="The server keeps running; a large world takes a few minutes.">
          <${TextInput} value=${name} placeholder=${defaultName()} maxlength="191" autofocus autocomplete="off" onChange=${setName} />
        <//>
        ${estimate.loading && html`<p class="mcsh-quiet mcsh-xs">Sizing the server's disk on the node…</p>`}
        ${estimate.error && html`<p class="mcsh-quiet mcsh-xs">The size could not be estimated: ${estimate.error}. The node checks the allowance when the snapshot starts.</p>`}
        ${est && html`<${Facts} cols=${2} items=${estimateFacts(est)} />`}
        ${refused && html`
          <${Callout} tone="warn" compact=${true} title=${`${bytes(est.shortfall_bytes)} short of the allowance`}>
            The account has ${bytes(est.remaining_bytes)} left and this snapshot needs about ${bytes(est.estimated_bytes)}. Delete a snapshot the customer no longer needs, or raise the allowance, and try again.
          <//>
        `}
      </form>
    <//>
  `;
}

export function StaffSnapshots({ uuid, server, canWrite = true, canDestroy = false }) {
  const snapshots = useLoad(() => staffApi.get(`staff/servers/${uuid}/snapshots`), [uuid]);
  const backups = useLoad(() => staffApi.get(`staff/servers/${uuid}/backups`).catch(() => []), [uuid]);
  const [busy, setBusy] = useState('');
  const [taking, setTaking] = useState(false);
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const serverName = server?.name || server?.hostname || 'the server';

  const rows = Array.isArray(snapshots.data) ? snapshots.data : snapshots.data?.items || [];
  const backupRows = Array.isArray(backups.data) ? backups.data : backups.data?.items || [];

  /** `failed` is the "Could not …" the error toast opens with; the API's reason follows it. */
  async function run(kind, fn, done, failed, reload = snapshots.reload) {
    setBusy(kind);
    try {
      const out = await fn();
      if (done) showToast(done);
      reload();
      return out;
    } catch (err) {
      showToast(failed ? `${failed} · ${describe(err)}` : describe(err), 'error');
      return undefined;
    } finally {
      setBusy('');
    }
  }

  const create = (name) => run('create', () => staffApi.post(`staff/servers/${uuid}/snapshots`, { name }), `Snapshot ${name} of ${serverName} started`, `Could not take a snapshot of ${serverName}`)
    .then((out) => { if (out) setTaking(false); });

  const lock = (row) => run(`lock-${row.uuid}`, () => staffApi.post(`staff/servers/${uuid}/snapshots/${row.uuid}/lock`), row.is_locked ? `${row.name} unlocked` : `${row.name} locked; it cannot be deleted until unlocked`, `Could not ${row.is_locked ? 'unlock' : 'lock'} ${row.name}`);

  const download = async (row) => {
    const out = await run(`dl-${row.uuid}`, () => staffApi.get(`staff/servers/${uuid}/snapshots/${row.uuid}/download`), null, `Could not get a download link for ${row.name}`, () => {});
    if (out?.url) window.open(out.url, '_blank', 'noopener');
  };

  const restore = async (row) => {
    const ok = await confirm({
      title: `Restore “${row.name}” onto ${serverName}?`,
      body: html`<p>Players on ${serverName} are disconnected: it is stopped and its files are replaced with the snapshot from ${when(row.created_at)}. What is on it now is lost unless it was snapshotted.</p>`,
      confirmLabel: 'Restore snapshot',
      danger: true,
      icon: 'rotate-ccw',
    });
    if (!ok) return;
    run(`restore-${row.uuid}`, () => staffApi.post(`staff/servers/${uuid}/snapshots/${row.uuid}/restore`, { truncate: true }), `Restore of ${row.name} onto ${serverName} started`, `Could not restore ${row.name} onto ${serverName}`);
  };

  const remove = async (row) => {
    const ok = await confirm({
      title: `Delete snapshot “${row.name}” of ${serverName}?`,
      body: html`<p>${row.size_bytes != null ? `${bytes(row.size_bytes)} is freed from the account's allowance. ` : ''}There is no undo.</p>`,
      confirmLabel: 'Delete snapshot',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    run(`del-${row.uuid}`, () => staffApi.delete(`staff/servers/${uuid}/snapshots/${row.uuid}`), `Snapshot ${row.name} deleted`, `Could not delete snapshot ${row.name}`);
  };

  const cancel = async (row) => {
    const ok = await confirm({
      title: `Cancel snapshot “${row.name}” of ${serverName}?`,
      body: html`<p>It stops being taken and what it uploaded so far is discarded. ${serverName} keeps running, and a new snapshot can start straight away.</p>`,
      confirmLabel: 'Cancel snapshot',
      cancelLabel: 'Keep going',
      danger: true,
      icon: 'x-circle',
    });
    if (!ok) return;
    run(`cancel-${row.uuid}`, () => staffApi.post(`staff/servers/${uuid}/snapshots/${row.uuid}/cancel`), `Snapshot ${row.name} cancelled`, `Could not cancel snapshot ${row.name}`);
  };

  const backupAct = async (row, action) => {
    if (action === 'restore' || action === 'delete') {
      const ok = await confirm({
        title: action === 'restore' ? `Restore backup “${row.name}” onto ${serverName}?` : `Delete backup “${row.name}” of ${serverName}?`,
        body: html`<p>${action === 'restore' ? `Players on ${serverName} are disconnected: it is stopped and its files are replaced with the backup.` : 'Gone for good.'}</p>`,
        confirmLabel: action === 'restore' ? 'Restore backup' : 'Delete backup',
        danger: true,
        icon: action === 'restore' ? 'rotate-ccw' : 'trash',
      });
      if (!ok) return;
    }
    const call = action === 'delete'
      ? () => staffApi.delete(`staff/servers/${uuid}/backups/${row.uuid}`)
      : () => staffApi.post(`staff/servers/${uuid}/backups/${row.uuid}/${action}`);
    const said = action === 'lock' ? (row.is_locked ? `${row.name} unlocked` : `${row.name} locked`) : action === 'restore' ? `Restore of ${row.name} onto ${serverName} started` : `Backup ${row.name} deleted`;
    const failed = action === 'lock' ? `Could not ${row.is_locked ? 'unlock' : 'lock'} ${row.name}` : action === 'restore' ? `Could not restore ${row.name} onto ${serverName}` : `Could not delete backup ${row.name}`;
    run(`b-${action}-${row.uuid}`, call, said, failed, backups.reload);
  };

  const lockIcon = (r) => (r.is_locked ? html`<${Icon} name="lock" size=${12} class="mcsh-staff-inline-icon" />` : '');

  // What can be done with the archive first; the two that change the server after a separator.
  const snapshotMenu = (r) => menuItems([
    r.status === 'completed' && { label: 'Download', icon: 'download', hint: 'A link that opens in a new tab', onClick: () => download(r) },
    canWrite && (r.is_locked
      ? { label: 'Unlock', icon: 'unlock', hint: 'Lets it be deleted again', onClick: () => lock(r) }
      : { label: 'Lock', icon: 'lock', hint: 'Cannot be deleted while locked', onClick: () => lock(r) }),
    canWrite && IN_FLIGHT.has(r.status) && !r.hold_reason && { label: 'Cancel snapshot…', icon: 'x-circle', danger: true, hint: 'Stops it; nothing is kept', onClick: () => cancel(r) },
    canDestroy && { separator: true },
    canDestroy && r.status === 'completed' && { label: 'Restore…', icon: 'rotate-ccw', danger: true, onClick: () => restore(r) },
    canDestroy && !r.is_locked && { label: 'Delete snapshot…', icon: 'trash', danger: true, onClick: () => remove(r) },
  ]);

  const backupMenu = (r) => menuItems([
    canWrite && (r.is_locked
      ? { label: 'Unlock', icon: 'unlock', onClick: () => backupAct(r, 'lock') }
      : { label: 'Lock', icon: 'lock', hint: 'Cannot be deleted while locked', onClick: () => backupAct(r, 'lock') }),
    canDestroy && { separator: true },
    canDestroy && { label: 'Restore…', icon: 'rotate-ccw', danger: true, onClick: () => backupAct(r, 'restore') },
    canDestroy && !r.is_locked && { label: 'Delete backup…', icon: 'trash', danger: true, onClick: () => backupAct(r, 'delete') },
  ]);

  const columns = [
    {
      key: 'name',
      label: 'Snapshot',
      fill: true,
      render: (r) => html`
        <${RowTitle} title=${r.is_locked ? `${r.name} · locked` : r.name}>${lockIcon(r)}${r.name || r.uuid}<//>
        <${RowSub}>${[
          r.software_label || r.software_slug,
          r.schedule_name ? `by the schedule “${r.schedule_name}”` : r.reason && (ORIGIN_WORDS[r.reason] || String(r.reason).replace(/_/g, ' ')),
        ].filter(Boolean).join(' · ') || '—'}<//>
      `,
    },
    { key: 'status', label: 'Status', shrink: true, render: (r) => html`<${StatusPill} status=${r.status} title=${r.status === 'failed' && r.error ? r.error : undefined} />` },
    { key: 'size', label: 'Size', shrink: true, align: 'num', render: (r) => (r.size_bytes != null ? bytes(r.size_bytes) : html`<span class="mcsh-quiet">—</span>`) },
    { key: 'created', label: 'Taken', shrink: true, render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
    {
      key: 'actions',
      label: '',
      shrink: true,
      interactive: true,
      render: (r) => (snapshotMenu(r).length ? html`<${Menu} items=${snapshotMenu(r)} ariaLabel=${`Actions for ${r.name}`} disabled=${Boolean(busy)} />` : ''),
    },
  ];

  return html`
    <div class="mcsh-stack">
      <${StaffGate} ready=${!snapshots.loading && !backups.loading} wait=${html`<${StaffWait} rows=${3} toolbar=${false} />`}>
      <${Panel} icon="camera" title="Snapshots" subtitle=${rows.length ? `${rows.length} of this server` : 'None taken yet'} flush=${true}
        action=${canWrite && html`<${Button} size="sm" variant="accent" icon="camera" disabled=${Boolean(busy)} onClick=${() => setTaking(true)}>Take snapshot…<//>`}
      >
        ${snapshots.error && html`<${LoadError} message=${snapshots.error} onRetry=${snapshots.reload} />`}
        ${!snapshots.error && html`
          <${DataTable}
            loading=${snapshots.loading}
            rows=${rows}
            rowKey=${(r) => r.uuid || r.id}
            emptyIcon="camera"
            emptyTitle="No snapshots yet"
            emptyBody="The customer takes them from their panel; take one here before a risky change."
            emptyAction=${canWrite && html`<${Button} size="sm" icon="camera" onClick=${() => setTaking(true)}>Take snapshot…<//>`}
            columns=${columns}
          />
        `}
      <//>

      ${backupRows.length > 0 && html`
        <${Panel} icon="archive" title="Backups" subtitle="The older per-server kind; customers now take snapshots" flush=${true}>
          <${DataTable}
            rows=${backupRows}
            rowKey=${(r) => r.uuid || r.id}
            emptyTitle="No backups"
            columns=${[
              { key: 'name', label: 'Backup', fill: true, render: (r) => html`<${RowTitle}>${lockIcon(r)}${r.name}<//>` },
              { key: 'status', label: 'Status', shrink: true, render: (r) => html`<${StatusPill} status=${r.status || (r.is_successful === false ? 'failed' : r.completed_at ? 'completed' : 'pending')} />` },
              { key: 'size', label: 'Size', shrink: true, align: 'num', render: (r) => (r.bytes != null ? bytes(r.bytes) : r.size_bytes != null ? bytes(r.size_bytes) : html`<span class="mcsh-quiet">—</span>`) },
              { key: 'created', label: 'Taken', shrink: true, render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
              {
                key: 'actions',
                label: '',
                shrink: true,
                interactive: true,
                render: (r) => (backupMenu(r).length ? html`<${Menu} items=${backupMenu(r)} ariaLabel=${`Actions for backup ${r.name}`} disabled=${Boolean(busy)} />` : ''),
              },
            ]}
          />
        <//>
      `}
      <//>
      ${taking && html`<${TakeSnapshotDialog} uuid=${uuid} serverName=${serverName} busy=${busy === 'create'} onSubmit=${create} onClose=${() => setTaking(false)} />`}
      ${confirmModal}
    </div>
  `;
}
