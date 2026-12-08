/**
 * Schedules tab: what runs on a timer, when it last ran and how it went.
 * Staff can run one now, pause or resume it, read its tasks and recent runs
 * in a drawer, and (admin) delete it. Authoring stays with the customer: the
 * staff routes have no create or edit, so the drawer is a sheet, not a form.
 *
 * The drawer re-reads its schedule from `schedules/{uuid}` when it opens and
 * after every action: the list can be minutes old by then, and "Run now"
 * posts the schedule's `revision`, which the API refuses (409) when another
 * tab has changed it since. The detail also carries the last failure's
 * message, which the row does not show.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import {
  Button, DataTable, Drawer, Facts, LoadError, Menu, Panel, RowSub, RowTitle, StatusPill, ago, describe, useLoad, useStaffConfirm, when,
} from './staff-ui.js';

const html = htm.bind(h);

function cron(s) {
  return [s.cron_minute, s.cron_hour, s.cron_day_of_month, s.cron_month, s.cron_day_of_week].map((v) => v ?? '*').join(' ');
}

function taskLabel(t) {
  const payload = t.payload || {};
  if (t.action === 'command' && payload.command) return payload.command;
  if (t.action === 'power' && (payload.action || payload.signal)) return payload.action || payload.signal;
  if (t.action === 'backup' && Array.isArray(payload.ignored_files) && payload.ignored_files.length) return `ignoring ${payload.ignored_files.join(', ')}`;
  return '';
}

const stateOf = (s) => (s.is_processing ? 'running' : s.is_active ? 'active' : 'paused');
const taskCount = (s) => `${(s.tasks || []).length} task${(s.tasks || []).length === 1 ? '' : 's'}`;

/**
 * One schedule, opened from its row: the facts, its tasks in order, and the
 * last runs. `schedule` is the list's row and stands in until the detail
 * answers; a new row (the list reloads after every action) re-reads both the
 * detail and the runs.
 */
function ScheduleSheet({ uuid, schedule, serverName, busy, canWrite, canDestroy, onRun, onToggle, onDelete, onClose }) {
  const detail = useLoad(() => staffApi.get(`staff/servers/${uuid}/schedules/${schedule.uuid}`), [uuid, schedule]);
  const runs = useLoad(() => staffApi.get(`staff/servers/${uuid}/schedules/${schedule.uuid}/runs?limit=10`), [uuid, schedule]);
  const s = detail.data && detail.data.uuid === schedule.uuid ? detail.data : schedule;
  const rows = Array.isArray(runs.data) ? runs.data : [];
  const tasks = (s.tasks || []).slice().sort((a, b) => (a.sequence_id ?? 0) - (b.sequence_id ?? 0));

  const footer = html`
    ${canDestroy && html`<${Button} variant="danger" icon="trash" disabled=${Boolean(busy)} loading=${busy === `del-${s.uuid}`} onClick=${() => onDelete(s)}>Delete schedule…<//>`}
    ${canWrite && html`<${Button} icon=${s.is_active ? 'pause' : 'play'} disabled=${Boolean(busy)} loading=${busy === `toggle-${s.uuid}`} onClick=${() => onToggle(s)}>${s.is_active ? 'Pause schedule' : 'Resume schedule'}<//>`}
    ${canWrite && html`<${Button} variant="accent" icon="play" disabled=${Boolean(busy) || s.is_processing} loading=${busy === `run-${s.uuid}`} onClick=${() => onRun(s)}>Run now…<//>`}
  `;

  return html`
    <${Drawer} title=${s.name} subtitle=${`On ${serverName}${s.timezone ? ` · ${s.timezone}` : ''}`} icon="clock" size="md" onClose=${onClose} footer=${footer}>
      <div class="mcsh-stack">
        <${Facts} cols=${2} items=${[
          { label: 'State', value: html`<${StatusPill} status=${stateOf(s)} />` },
          { label: 'Runs', value: s.only_when_online ? 'Only while the server is online' : 'Whether or not the server is online' },
          { label: 'Next run', value: s.is_active && s.next_run_at ? when(s.next_run_at) : 'Not scheduled' },
          { label: 'Last run', value: s.last_run_at ? html`<span class=${s.last_run_failed ? 'mcsh-staff-late' : ''} title=${when(s.last_run_at)}>${ago(s.last_run_at)}${s.last_run_failed ? ' · failed' : ''}</span>` : 'Never' },
          { label: 'Timer', value: cron(s), mono: true, copy: true },
          { label: 'Created', value: when(s.created_at) },
          s.last_run_failed && s.last_failure_message && { label: 'Last failure', value: html`<span class="mcsh-staff-late" title=${s.last_failure_message}>${s.last_failure_message}</span>`, title: s.last_failure_message },
        ]} />
        ${detail.error && html`<p class="mcsh-quiet mcsh-xs">Showing the list's copy of this schedule; the fresh one could not be read: ${detail.error}</p>`}

        <${Panel} icon="list" title="Tasks" subtitle=${taskCount(s)} flush=${true}>
          <${DataTable}
            rows=${tasks}
            rowKey=${(t) => t.id ?? t.sequence_id}
            compact=${true}
            emptyIcon="list"
            emptyTitle="No tasks"
            emptyBody="The schedule fires but does nothing."
            columns=${[
              { key: 'n', label: '#', shrink: true, align: 'num', render: (t, i) => t.sequence_id ?? i + 1 },
              { key: 'action', label: 'Action', shrink: true, render: (t) => html`<${StatusPill} status=${t.action} dot=${false} />` },
              { key: 'detail', label: 'Detail', fill: true, render: (t) => (taskLabel(t) ? html`<code class="mcsh-staff-code" title=${taskLabel(t)}>${taskLabel(t)}</code>` : html`<span class="mcsh-quiet">—</span>`) },
              { key: 'offset', label: 'Delay', shrink: true, align: 'num', render: (t) => (t.time_offset ? `${t.time_offset} s` : html`<span class="mcsh-quiet">—</span>`) },
            ]}
          />
        <//>

        <${Panel} icon="history" title="Recent runs" subtitle="The last ten" flush=${true}>
          ${runs.error && html`<${LoadError} message=${runs.error} onRetry=${runs.reload} />`}
          ${!runs.error && html`
            <${DataTable}
              loading=${runs.loading}
              rows=${rows}
              rowKey=${(r) => r.uuid || r.id}
              compact=${true}
              emptyIcon="clock"
              emptyTitle="Not run yet"
              emptyBody=${s.is_active && s.next_run_at ? `First run ${when(s.next_run_at)}.` : 'The schedule is paused.'}
              columns=${[
                { key: 'started', label: 'Run', shrink: true, render: (r) => html`<span title=${when(r.started_at || r.created_at)}>${ago(r.started_at || r.created_at)}</span>` },
                { key: 'status', label: 'Outcome', shrink: true, render: (r) => html`<${StatusPill} status=${r.status} />` },
                { key: 'trigger', label: 'Trigger', shrink: true, hideBelow: 'md', render: (r) => html`<span class="mcsh-quiet">${String(r.trigger || r.triggered_by || 'schedule').replace(/_/g, ' ')}</span>` },
                { key: 'detail', label: 'Detail', fill: true, render: (r) => html`<span class=${r.error ? 'mcsh-staff-late' : 'mcsh-quiet'} title=${r.error || undefined}>${r.error || (r.tasks_run != null ? `${r.tasks_run} task${r.tasks_run === 1 ? '' : 's'} run` : Array.isArray(r.steps) ? `${r.steps.filter((x) => x.status === 'completed' || x.status === 'ok').length}/${r.steps.length} steps` : '—')}</span>` },
              ]}
            />
          `}
        <//>
      </div>
    <//>
  `;
}

export function StaffSchedules({ uuid, server, canWrite = true, canDestroy = false }) {
  const list = useLoad(() => staffApi.get(`staff/servers/${uuid}/schedules`), [uuid]);
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState(null);
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const rows = Array.isArray(list.data) ? list.data : [];
  const serverName = server?.name || server?.hostname || 'the server';

  /** `failed` is the "Could not …" the error toast opens with; the API's reason follows it. */
  async function run(kind, fn, done, failed) {
    setBusy(kind);
    try {
      await fn();
      if (done) showToast(done);
      list.reload();
      return true;
    } catch (err) {
      showToast(failed ? `${failed} · ${describe(err)}` : describe(err), 'error');
      return false;
    } finally {
      setBusy('');
    }
  }

  const execute = async (s) => {
    const power = s.tasks?.some((t) => t.action === 'power');
    const ok = await confirm({
      title: `Run “${s.name}” now on ${serverName}?`,
      body: html`<p>Its ${taskCount(s)} run at once, in order, as if the timer had fired.${power ? ` One of them is a power action: players on ${serverName} are disconnected.` : ''}</p>`,
      confirmLabel: 'Run schedule',
      icon: 'play',
    });
    if (!ok) return;
    run(`run-${s.uuid}`, () => staffApi.post(`staff/servers/${uuid}/schedules/${s.uuid}/execute`, { revision: s.revision ?? undefined }), `“${s.name}” queued on ${serverName}`, `Could not run “${s.name}” on ${serverName}`);
  };

  const toggle = (s) => run(`toggle-${s.uuid}`, () => staffApi.post(`staff/servers/${uuid}/schedules/${s.uuid}/toggle`, { is_active: !s.is_active }), s.is_active ? `“${s.name}” paused` : `“${s.name}” resumed`, `Could not ${s.is_active ? 'pause' : 'resume'} “${s.name}”`);

  const remove = async (s) => {
    const ok = await confirm({
      title: `Delete “${s.name}” from ${serverName}?`,
      body: html`<p>The customer's schedule and its ${taskCount(s)} are deleted for good. Pausing is enough for most problems.</p>`,
      confirmLabel: 'Delete schedule',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    if (await run(`del-${s.uuid}`, () => staffApi.delete(`staff/servers/${uuid}/schedules/${s.uuid}`), `“${s.name}” deleted from ${serverName}`, `Could not delete “${s.name}” from ${serverName}`)) setOpen(null);
  };

  const opened = open ? rows.find((s) => s.uuid === open) : null;

  // Actions on the schedule, then the way into its sheet, then the delete after a separator.
  const rowMenu = (s) => [
    canWrite && { label: 'Run now…', icon: 'play', disabled: s.is_processing, hint: s.is_processing ? 'Running now' : undefined, onClick: () => execute(s) },
    canWrite && (s.is_active
      ? { label: 'Pause', icon: 'pause', hint: 'Stops firing until resumed', onClick: () => toggle(s) }
      : { label: 'Resume', icon: 'play', onClick: () => toggle(s) }),
    { label: 'Open schedule', icon: 'chevron-right', hint: 'Its tasks and recent runs', onClick: () => setOpen(s.uuid) },
    canDestroy && { separator: true },
    canDestroy && { label: 'Delete schedule…', icon: 'trash', danger: true, onClick: () => remove(s) },
  ].filter(Boolean);

  const columns = [
    {
      key: 'name',
      label: 'Schedule',
      fill: true,
      render: (s) => html`
        <${RowTitle}>${s.name}<//>
        <${RowSub}><code class="mcsh-staff-code">${cron(s)}</code>${s.timezone ? ` · ${s.timezone}` : ''}${s.only_when_online ? ' · only when online' : ''} · ${taskCount(s)}<//>
      `,
    },
    { key: 'state', label: 'State', shrink: true, render: (s) => html`<${StatusPill} status=${stateOf(s)} />` },
    { key: 'next', label: 'Next run', shrink: true, render: (s) => (s.is_active && s.next_run_at ? html`<span title=${when(s.next_run_at)}>${ago(s.next_run_at)}</span>` : html`<span class="mcsh-quiet">—</span>`) },
    { key: 'last', label: 'Last run', shrink: true, render: (s) => (s.last_run_at ? html`<span class=${s.last_run_failed ? 'mcsh-staff-late' : ''} title=${when(s.last_run_at)}>${ago(s.last_run_at)}${s.last_run_failed ? ' · failed' : ''}</span>` : html`<span class="mcsh-quiet">—</span>`) },
    {
      key: 'actions',
      label: '',
      shrink: true,
      interactive: true,
      render: (s) => html`<${Menu} items=${rowMenu(s)} ariaLabel=${`Actions for ${s.name}`} disabled=${Boolean(busy)} />`,
    },
  ];

  return html`
    <div class="mcsh-stack">
      <${Panel} icon="clock" title="Schedules" subtitle=${rows.length ? `${rows.filter((s) => s.is_active).length} active of ${rows.length} · a row opens its tasks and runs` : 'The customer writes these in their panel'} flush=${true}>
        ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
        ${!list.error && html`
          <${DataTable}
            loading=${list.loading}
            rows=${rows}
            rowKey=${(r) => r.uuid}
            onRow=${(r) => setOpen(r.uuid)}
            emptyIcon="clock"
            emptyTitle="No schedules yet"
            emptyBody="The customer sets up a restart, a snapshot or a command on a timer from their panel."
            columns=${columns}
          />
        `}
      <//>
      ${opened && html`
        <${ScheduleSheet} uuid=${uuid} schedule=${opened} serverName=${serverName} busy=${busy} canWrite=${canWrite} canDestroy=${canDestroy}
          onRun=${execute} onToggle=${toggle} onDelete=${remove} onClose=${() => setOpen(null)} />
      `}
      ${confirmModal}
    </div>
  `;
}
