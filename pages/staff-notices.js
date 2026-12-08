/**
 * Notices: what the brand tells its customers. A notice is something to
 * know, a planned maintenance or an incident under way. It shows on the
 * dashboard, the status page or both, to everyone or to paying or free
 * customers, between a start and an end. An incident carries a timeline of
 * updates until it is resolved.
 *
 * Pattern 2: one table, a status filter in the address, "New notice…" and
 * Edit… in a dialog, the timeline of a row in a drawer, everything that
 * changes what customers see through a confirm that names the notice.
 *
 * `?new=1` opens the editor on a new notice: the palette's "New notice" lands
 * here with it, and the address is cleaned once the editor is open.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { showToast } from '../components/toast.js';
import { Select } from '../components/select.js';
import { can, fetchMe, needsRole, useMe } from '../lib/staff-view.js';
import {
  Button,
  ChoiceCard,
  DataTable,
  Drawer,
  Facts,
  Field,
  LoadError,
  Menu,
  Panel,
  PickField,
  RowSub,
  RowTitle,
  Segmented,
  StaffModal,
  StaffPage,
  StatusPill,
  TextArea,
  TextInput,
  Toolbar,
  ago,
  dateOnly,
  describe,
  humanize,
  toDate,
  useLoad,
  useStaffConfirm,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const KINDS = [
  { key: 'info', icon: 'megaphone', title: 'Information', body: 'Something to know; a quiet bar' },
  { key: 'maintenance', icon: 'wrench', title: 'Maintenance', body: 'Planned work with a window' },
  { key: 'incident', icon: 'alert-triangle', title: 'Incident', body: 'Something is wrong; updates until fixed' },
];
const kindOf = (kind) => KINDS.find((k) => k.key === kind) || { icon: 'megaphone', title: humanize(kind) || 'Notice' };

const AUDIENCES = [
  { value: 'all', label: 'Everyone', hint: 'Every signed-in customer' },
  { value: 'paying', label: 'Paying customers', hint: 'Anyone with a paid service' },
  { value: 'free', label: 'Free customers', hint: 'Anyone on the free tier only' },
];
const PLACEMENTS = [
  { value: 'dashboard', label: 'Customer dashboard', hint: 'A bar over the dashboard' },
  { value: 'status', label: 'Status page', hint: 'Public, so it reaches everyone' },
  { value: 'both', label: 'Both', hint: 'The dashboard and the status page' },
];
const STATES = [
  { value: 'investigating', label: 'Investigating' },
  { value: 'identified', label: 'Identified' },
  { value: 'monitoring', label: 'Monitoring' },
  { value: 'update', label: 'Update' },
  { value: 'resolved', label: 'Resolved' },
];
const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'live', label: 'Live' },
  { value: 'draft', label: 'Drafts' },
  { value: 'resolved', label: 'Resolved' },
];
const DEFAULTS = { status: 'all', new: '' };

const optionLabel = (options, value) => options.find((o) => o.value === value)?.label || humanize(value) || '—';
const audienceOf = (n) => (n.placement === 'status' ? 'Public' : optionLabel(AUDIENCES, n.audience));
// Where it shows, as a phrase: the form's "Both" is clear beside its two neighbours, alone in a cell it is not.
const whereOf = (n) => (n.placement === 'both' ? 'Dashboard and status page' : optionLabel(PLACEMENTS, n.placement));
const firstLine = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
const quoted = (n) => `“${n.title}”`;

/** "Could not publish “Intermittent lag” · Title is required": the error toast, with the API's reason. */
const fail = (what, err) => showToast(`Could not ${what} · ${describe(err)}`, 'error');

function toLocalInput(value) {
  const d = toDate(value);
  if (!d) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * When a notice starts showing. Without a set start it shows from
 * publication, so a draft has not started, a live one is up now and a
 * resolved one showed for as long as it was live. `fmt` is `dateOnly` in a
 * list cell and `when` in the drawer's facts.
 */
const fromLabel = (n, fmt = when) => (n.starts_at ? fmt(n.starts_at) : n.status === 'draft' ? 'When published' : n.status === 'resolved' ? 'While live' : 'Now');

/**
 * "21 Sep 2026" over "until 27 Sep 2026": the window a notice shows in, to
 * the day; the exact times are the tooltip. A window that ends the day it
 * starts says the hour instead ("until 03:00"), not the same date twice.
 */
function ShowsCell({ n }) {
  const sameDay = Boolean(n.starts_at && n.ends_at) && dateOnly(n.starts_at) === dateOnly(n.ends_at);
  const until = n.ends_at ? `until ${sameDay ? when(n.ends_at).split(', ').pop() : dateOnly(n.ends_at)}` : n.kind === 'incident' && n.status !== 'resolved' ? 'until resolved' : n.status === 'resolved' && n.resolved_at ? `resolved ${dateOnly(n.resolved_at)}` : 'open-ended';
  return html`<span class="mcsh-staff-cell"><span title=${n.starts_at ? when(n.starts_at) : undefined}>${fromLabel(n, dateOnly)}</span><${RowSub} title=${n.ends_at ? when(n.ends_at) : n.resolved_at ? when(n.resolved_at) : undefined}>${until}<//></span>`;
}

/**
 * New and Edit in one dialog. The footer belongs to the dialog, so the form
 * state lives here and the buttons submit the form by its id.
 */
function NoticeModal({ initial, onSave, onClose, busy }) {
  const editing = Boolean(initial?.id);
  const [form, setForm] = useState({
    kind: initial?.kind || 'info',
    title: initial?.title || '',
    body: initial?.body || '',
    audience: initial?.audience || 'all',
    placement: initial?.placement || 'dashboard',
    starts_at: toLocalInput(initial?.starts_at),
    ends_at: toLocalInput(initial?.ends_at),
  });
  const set = (key) => (value) => setForm((prev) => ({ ...prev, [key]: value }));
  const publicOnly = form.placement === 'status';
  const ready = form.title.trim().length > 0;
  const endsBeforeStart = Boolean(form.starts_at && form.ends_at && fromLocalInput(form.ends_at) && fromLocalInput(form.ends_at) <= fromLocalInput(form.starts_at));
  const payload = () => ({
    kind: form.kind,
    title: form.title.trim(),
    body: form.body.trim() || null,
    audience: publicOnly ? 'all' : form.audience,
    placement: form.placement,
    starts_at: fromLocalInput(form.starts_at),
    ends_at: fromLocalInput(form.ends_at),
  });
  const changed = !editing || (() => {
    const next = payload();
    return next.kind !== initial.kind || next.title !== initial.title || (next.body || '') !== (initial.body || '')
      || next.audience !== initial.audience || next.placement !== initial.placement
      || toLocalInput(next.starts_at) !== toLocalInput(initial.starts_at) || toLocalInput(next.ends_at) !== toLocalInput(initial.ends_at);
  })();
  const submit = (status) => {
    if (!ready || endsBeforeStart || busy || !changed) return;
    onSave({
      ...payload(),
      ...(editing ? {} : { status }),
      ...(editing && !form.starts_at && initial.starts_at ? { clear_starts_at: true } : {}),
      ...(editing && !form.ends_at && initial.ends_at ? { clear_ends_at: true } : {}),
    }, status);
  };
  const footer = html`
    <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
    ${editing
      ? html`<${Button} variant="accent" icon="save" form="notice-form" type="submit" disabled=${!ready || endsBeforeStart || !changed} loading=${busy}>Save notice<//>`
      : html`
        <${Button} icon="file-text" disabled=${!ready || endsBeforeStart || busy} onClick=${() => submit('draft')}>Save as draft<//>
        <${Button} variant="accent" icon="send" form="notice-form" type="submit" disabled=${!ready || endsBeforeStart} loading=${busy}>Publish notice<//>
      `}
  `;
  return html`
    <${StaffModal} title=${editing ? `Edit ${quoted(initial)}` : 'New notice'} subtitle=${editing ? 'Status changes from the row menu' : 'A draft waits; a published notice shows as soon as its window opens'}
      icon=${editing ? 'pencil' : 'megaphone'} size="lg" onClose=${onClose} busy=${busy} footer=${footer}>
      <form id="notice-form" class="mcsh-stack" onSubmit=${(e) => { e.preventDefault(); submit(editing ? undefined : 'live'); }}>
        <div class="mcsh-staff-choices mcsh-staff-choices--stack" role="radiogroup" aria-label="Kind">
          ${KINDS.map((k) => html`<${ChoiceCard} key=${k.key} on=${form.kind === k.key} icon=${k.icon} title=${k.title} body=${k.body} disabled=${busy} onPick=${() => set('kind')(k.key)} />`)}
        </div>
        <${Field} label="Title" id="nt-title" required>
          <${TextInput} value=${form.title} maxlength="200" onChange=${set('title')} disabled=${busy} autofocus placeholder=${form.kind === 'incident' ? 'Intermittent lag on fra-01' : form.kind === 'maintenance' ? 'Network maintenance, Sunday 02:00–03:00 CEST' : 'Paper 1.21.9 builds are available'} />
        <//>
        <${Field} label="Body" id="nt-body" optional hint="Plain text. An address that starts with https:// becomes a link. The first line shows under the title in the list.">
          <${TextArea} rows=${3} value=${form.body} maxlength="8000" onChange=${set('body')} disabled=${busy} />
        <//>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${PickField} id="nt-placement" label="Where" value=${form.placement} options=${PLACEMENTS} onChange=${set('placement')} disabled=${busy} />
          <${PickField} id="nt-audience" label="Who" value=${publicOnly ? 'all' : form.audience} options=${AUDIENCES} onChange=${set('audience')} disabled=${busy || publicOnly} hint=${publicOnly ? 'The status page is public, so everyone' : ''} help="Every signed-in customer, only those with a paid service, or only the free tier: the same split as the console's audience switch." />
          <${Field} label="From" id="nt-start" optional hint="Empty shows it as soon as it is live">
            <${TextInput} type="datetime-local" value=${form.starts_at} onChange=${set('starts_at')} disabled=${busy} />
          <//>
          <${Field} label="Until" id="nt-end" optional error=${endsBeforeStart ? 'The notice must end after it starts' : ''} hint="Empty keeps it up until resolved or taken down">
            <${TextInput} type="datetime-local" value=${form.ends_at} onChange=${set('ends_at')} disabled=${busy} />
          <//>
        </div>
      </form>
    <//>
  `;
}

/** One update on an incident's timeline, posted from the drawer. */
function UpdateForm({ notice, onPosted }) {
  const [state, setState] = useState(notice.kind === 'incident' ? 'investigating' : 'update');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const resolving = state === 'resolved';
  const submit = async (e) => {
    e.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    try {
      await staffApi.post(`staff/notices/${notice.id}/updates`, { state, body: body.trim() });
      setBody('');
      showToast(resolving ? `${quoted(notice)} resolved` : `Update posted to ${quoted(notice)}`);
      onPosted?.();
    } catch (err) {
      fail(`post the update to ${quoted(notice)}`, err);
    } finally {
      setBusy(false);
    }
  };
  return html`
    <form class="mcsh-stack" onSubmit=${submit}>
      <${Field} label="Update" id=${`up-body-${notice.id}`} hint="Posting it as “Resolved” also closes the notice">
        <${TextArea} rows=${2} value=${body} maxlength="4000" placeholder="What changed, in a sentence" onChange=${setBody} disabled=${busy} />
      <//>
      <div class="mcsh-staff-inline mcsh-staff-inline--end">
        <${Select} value=${state} options=${STATES} onChange=${setState} disabled=${busy} aria-label="State of the update" class="mcsh-staff-pick mcsh-staff-pick--narrow" />
        <${Button} type="submit" variant=${resolving ? 'accent' : 'ghost'} size="sm" icon=${resolving ? 'check' : 'send'} disabled=${!body.trim()} loading=${busy}>${resolving ? 'Post and resolve' : 'Post update'}<//>
      </div>
    </form>
  `;
}

const DOT_TONE = { resolved: 'accent', investigating: 'danger', identified: 'warn' };

/** A notice's timeline and facts, without leaving the list. */
function NoticeDrawer({ notice: n, canWrite, canDelete, onClose, onEdit, onPublish, onResolve, onReopen, onDelete, onPosted, busy }) {
  const kind = kindOf(n.kind);
  const updates = Array.isArray(n.updates) ? n.updates : [];
  // Below Tier 3 the drawer is a reading view: Edit stays, dimmed, with the role it needs, and the rest wait for it.
  const footer = html`
    <${Button} size="sm" icon="pencil" onClick=${() => onEdit(n)} disabled=${busy} disabledReason=${canWrite ? undefined : needsRole('support')}>Edit…<//>
    ${canWrite && n.status === 'draft' && html`<${Button} size="sm" variant="accent" icon="send" onClick=${() => onPublish(n)} disabled=${busy}>Publish<//>`}
    ${canWrite && n.status === 'live' && html`<${Button} size="sm" icon="check" onClick=${() => onResolve(n)} disabled=${busy}>Resolve…<//>`}
    ${canWrite && n.status === 'resolved' && html`<${Button} size="sm" icon="rotate-ccw" onClick=${() => onReopen(n)} disabled=${busy}>Reopen<//>`}
    ${canWrite && html`<${Button} size="sm" variant="danger" icon="trash" onClick=${() => onDelete(n)} disabled=${busy} disabledReason=${canDelete ? undefined : needsRole('admin')}>Delete…<//>`}
  `;
  return html`
    <${Drawer} title=${n.title} icon=${kind.icon} size="lg" onClose=${onClose} footer=${footer}
      subtitle=${`${kind.title} · ${n.is_showing ? 'showing to customers now' : humanize(n.status)}`}>
      <div class="mcsh-dash">
        ${n.body ? html`<p class="mcsh-staff-note__body">${n.body}</p>` : html`<p class="mcsh-quiet mcsh-sm">No body; the title is the whole notice.</p>`}
        <${Facts} cols=${2} items=${[
          { label: 'Notice', value: `#${n.id}`, mono: true },
          { label: 'Kind', value: html`<${StatusPill} status=${n.kind} label=${kind.title} size="sm" />` },
          { label: 'Created', value: when(n.created_at) },
          { label: 'Last change', value: when(n.updated_at) },
          { label: 'Where', value: whereOf(n) },
          { label: 'Who', value: audienceOf(n) },
          { label: 'From', value: fromLabel(n) },
          { label: 'Until', value: n.ends_at ? when(n.ends_at) : n.resolved_at ? `Resolved ${when(n.resolved_at)}` : n.kind === 'incident' ? 'Resolved by an update' : 'Open-ended' },
        ]} />
        ${updates.length > 0 && html`
          <${Panel} icon="clock" title="Timeline" subtitle=${`${updates.length} update${updates.length === 1 ? '' : 's'}, newest first`} flush=${true}>
            <ol class="mcsh-staff-timeline">
              ${updates.map((u) => html`
                <li key=${u.id} class="mcsh-staff-timeline__item">
                  <span class=${`mcsh-staff-timeline__dot mcsh-staff-timeline__dot--${DOT_TONE[u.state] || 'muted'}`}><${Icon} name=${u.state === 'resolved' ? 'check' : 'circle'} size=${12} /></span>
                  <div class="mcsh-staff-timeline__body">
                    <div class="mcsh-staff-timeline__head"><strong>${humanize(u.state) || 'Update'}</strong><span class="mcsh-quiet mcsh-xs" title=${when(u.created_at)}>${ago(u.created_at)}</span></div>
                    <span>${u.body}</span>
                  </div>
                </li>
              `)}
            </ol>
          <//>
        `}
        ${canWrite && n.status !== 'resolved'
          ? html`<${Panel} icon="message-square" title="New update" subtitle=${n.kind === 'incident' ? 'Customers follow an incident by its updates' : 'Optional; a plain notice needs none'}><${UpdateForm} notice=${n} onPosted=${onPosted} /><//>`
          : !updates.length && html`<p class="mcsh-quiet mcsh-sm">No updates were posted to this notice.</p>`}
      </div>
    <//>
  `;
}

export function StaffNoticesPage() {
  const { filters, update } = useUrlFilters(DEFAULTS);
  const filter = FILTERS.some((f) => f.value === filters.status) ? filters.status : 'all';
  const list = useLoad(() => staffApi.get(`staff/notices?status=${filter}`), [filter]);
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const [editing, setEditing] = useState(null); // 'new' | notice
  const [openId, setOpenId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const rows = list.data?.notices || [];
  const canWrite = can(me, 'support');
  const canDelete = can(me, 'admin');
  const open = openId != null ? rows.find((n) => n.id === openId) : null;

  useEffect(() => { if (list.data) setUpdatedAt(new Date()); }, [list.data]);

  // `?new=1` asks for the editor. It waits for the member, so the role is known, then goes from the address.
  useEffect(() => {
    if (filters.new !== '1' || !me) return;
    if (canWrite) setEditing('new');
    else showToast(`Could not start a new notice · ${needsRole('support')}`, 'error');
    update({ new: '' });
  }, [filters.new, me]);

  /** Runs one change; `done` is the toast when it worked, `what` the verb phrase for the toast when it did not. */
  const run = async (fn, done, what) => {
    setBusy(true);
    try {
      await fn();
      if (done) showToast(done);
      list.reload();
      return true;
    } catch (err) {
      fail(what, err);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async (payload, status) => {
    const isNew = editing === 'new';
    const name = `“${payload.title}”`;
    const ok = await run(
      () => (isNew ? staffApi.post('staff/notices', payload) : staffApi.patch(`staff/notices/${editing.id}`, payload)),
      isNew ? (status === 'live' ? `${name} published` : `Draft ${name} saved`) : `${name} saved`,
      isNew ? (status === 'live' ? `publish ${name}` : `save the draft ${name}`) : `save ${name}`,
    );
    if (ok) setEditing(null);
  };

  const publish = (n) => run(() => staffApi.patch(`staff/notices/${n.id}`, { status: 'live' }), `${quoted(n)} published`, `publish ${quoted(n)}`);
  const reopen = (n) => run(() => staffApi.patch(`staff/notices/${n.id}`, { status: 'live' }), `${quoted(n)} reopened`, `reopen ${quoted(n)}`);
  const resolve = async (n) => {
    const ok = await confirmDialog({
      title: `Resolve ${quoted(n)}?`,
      body: html`<p>It leaves the ${n.placement === 'status' ? 'status page' : n.placement === 'both' ? 'dashboard and the status page' : 'dashboard'}; the timeline stays on record.</p>`,
      confirmLabel: 'Resolve notice',
      icon: 'check',
    });
    if (!ok) return;
    run(() => staffApi.patch(`staff/notices/${n.id}`, { status: 'resolved' }), `${quoted(n)} resolved`, `resolve ${quoted(n)}`);
  };
  const remove = async (n) => {
    const ok = await confirmDialog({
      title: `Delete ${quoted(n)}?`,
      body: html`<p>It leaves the dashboard and the status page at once, with its ${(n.updates || []).length ? `${n.updates.length} timeline update${n.updates.length === 1 ? '' : 's'}` : 'timeline'}. Resolving keeps the record instead.</p>`,
      confirmLabel: 'Delete notice',
      danger: true,
    });
    if (!ok) return;
    const done = await run(() => staffApi.delete(`staff/notices/${n.id}`), `${quoted(n)} deleted`, `delete ${quoted(n)}`);
    if (done && openId === n.id) setOpenId(null);
  };

  const gate = (level, spec) => (can(me, level) ? spec : { ...spec, disabled: true, hint: needsRole(level), onClick: undefined });
  const showing = rows.filter((n) => n.is_showing).length;
  const newButton = me && html`<${Button} variant="accent" size="sm" icon="plus" disabledReason=${canWrite ? undefined : needsRole('support')} onClick=${() => setEditing('new')}>New notice…<//>`;

  return html`
    <${StaffPage} icon="megaphone" title="Notices"
      subtitle=${showing ? `${showing} showing to customers right now` : 'Information, maintenance windows and incidents on the dashboard and the status page'}
      onRefresh=${list.reload} refreshing=${list.loading && Boolean(list.data)} updatedAt=${updatedAt}
      actions=${newButton}
    >
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${Panel} flush=${true}>
        <${Toolbar} count=${list.data ? rows.length : undefined} countLabel=${rows.length === 1 ? 'notice' : 'notices'}>
          <${Segmented} ariaLabel="Status" value=${filter} onChange=${(v) => update({ status: v })} options=${FILTERS} />
        <//>
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          emptyIcon="megaphone"
          emptyTitle=${filter === 'all' ? 'No notices yet' : 'No notices match these filters'}
          emptyBody=${filter === 'all' ? 'Tell customers about an incident, a maintenance window or something new.' : undefined}
          emptyAction=${filter === 'all' ? newButton : html`<${Button} size="sm" onClick=${() => update({ status: 'all' })}>Clear filters<//>`}
          onRow=${(n) => setOpenId(n.id)}
          keyboard=${true}
          rowClass=${(n) => (openId === n.id ? 'is-selected' : '')}
          columns=${[
            { key: 'title', label: 'Notice', fill: true, render: (n) => html`
              <span class="mcsh-staff-cell">
                <${RowTitle} title=${n.title || 'Untitled notice'}><${Icon} name=${kindOf(n.kind).icon} size=${13} class="mcsh-staff-inline-icon" />${n.title || html`<span class="mcsh-quiet">Untitled notice</span>`}<//>
                ${firstLine(n.body) && html`<${RowSub}>${firstLine(n.body)}<//>`}
              </span>` },
            { key: 'kind', label: 'Kind', class: 'mcsh-staff-nowrap', render: (n) => html`<${StatusPill} status=${n.kind} label=${kindOf(n.kind).title} size="sm" />` },
            { key: 'status', label: 'Status', class: 'mcsh-staff-nowrap', render: (n) => html`<${StatusPill} status=${n.is_showing ? 'showing' : n.status} size="sm" title=${n.is_showing ? 'Live and inside its window' : undefined} />` },
            { key: 'audience', label: 'Audience', class: 'mcsh-staff-nowrap', render: (n) => html`<span class="mcsh-staff-cell"><span>${audienceOf(n)}</span><${RowSub}>${whereOf(n)}<//></span>` },
            { key: 'window', label: 'Shows', hideBelow: 'lg', class: 'mcsh-staff-nowrap', render: (n) => html`<${ShowsCell} n=${n} />` },
            // The menu is there for every role (read-only gets Timeline), so
            // the table has five columns whoever is looking, and the kit
            // stacks it into cards on a phone instead of scrolling sideways.
            { key: 'actions', label: '', interactive: true, shrink: true, render: (n) => html`
              <${Menu} ariaLabel=${`Actions for ${n.title}`} disabled=${busy} items=${[
                // Actions on the notice, then the way to its timeline, then the one that removes it. An item the role cannot use stays, dimmed, with the role it needs.
                gate('support', { label: 'Edit…', icon: 'pencil', onClick: () => setEditing(n) }),
                n.status === 'draft' && gate('support', { label: 'Publish', icon: 'send', hint: 'Shows as soon as its window opens', onClick: () => publish(n) }),
                n.status === 'live' && gate('support', { label: 'Resolve…', icon: 'check', hint: 'Takes it down; keeps the record', onClick: () => resolve(n) }),
                n.status === 'resolved' && gate('support', { label: 'Reopen', icon: 'rotate-ccw', hint: 'Back to live', onClick: () => reopen(n) }),
                { label: 'Open timeline', icon: 'clock', hint: (n.updates || []).length ? `${n.updates.length} update${n.updates.length === 1 ? '' : 's'}` : 'Nothing posted yet', onClick: () => setOpenId(n.id) },
                { separator: true },
                gate('admin', { label: 'Delete…', icon: 'trash', danger: true, onClick: () => remove(n) }),
              ]} />` },
          ]}
        />
      <//>
      ${editing && html`<${NoticeModal} key=${editing === 'new' ? 'new' : editing.id} initial=${editing === 'new' ? null : editing} onSave=${save} onClose=${() => setEditing(null)} busy=${busy} />`}
      ${open && html`
        <${NoticeDrawer} notice=${open} canWrite=${canWrite} canDelete=${canDelete} busy=${busy}
          onClose=${() => setOpenId(null)} onEdit=${setEditing} onPublish=${publish} onResolve=${resolve} onReopen=${reopen} onDelete=${remove} onPosted=${list.reload} />
      `}
      ${confirmModal}
    <//>
  `;
}
