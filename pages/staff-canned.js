/**
 * Canned replies: the team's library.
 *
 * Each reply has a title, a `/shortcut` the composer opens as a list, a body,
 * an optional department it is offered first in, and, since a reply is often
 * the end of a step, what sending one also does to the ticket: set its
 * status, its priority, add tags. Every member who can use the inbox can
 * insert every reply, so there is no visibility setting. The library is a
 * set of cards that show those side effects as badges and how often a reply
 * was used. Writing and deleting are Tier 3's; the tiers below read every
 * card and see why each control is off.
 *
 * The editor is a dialog in two parts: the reply, with the placeholders the
 * composer fills from the ticket (and a live example), and "When a reply made
 * from it is sent", with a preview of the chip the composer will show.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { Select } from '../components/select.js';
import { SkeletonRows } from '../components/skeleton.js';
import { Icon } from '../lib/icons.js';
import { can, needsRole, supportTier, useMe, useUrlFilters } from '../lib/staff-view.js';
import {
  CANNED_PRIORITIES, CANNED_STATUSES, PLACEHOLDERS, actionBadges, actionChipText, cleanActions, fillPlaceholders,
} from '../lib/staff-compose.js';
import { TICKETS_ROLES_NOTE } from '../lib/staff-tickets.js';
import {
  Button,
  Callout,
  EmptyState,
  Field,
  LoadError,
  Menu,
  Panel,
  PickField,
  SearchField,
  Stat,
  StatStrip,
  StaffModal,
  StaffPage,
  TextArea,
  TextInput,
  Toolbar,
  ago,
  departmentName,
  departmentOptions,
  describe,
  num,
  useDepartments,
  usePoll,
  useStaffConfirm,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const EMPTY = { title: '', shortcut: '', body: '', department: '', is_shared: true, status: '', priority: '', tags: '' };
const FILTERS = { q: '', department: '', sort: 'used', sets: false };

const SORTS = [
  { value: 'used', label: 'Most used' },
  { value: 'title', label: 'A to Z' },
  { value: 'updated', label: 'Recently changed' },
];

/** The most tags a reply sets, and the longest one (the API's limits). */
const TAGS_MAX = 10;
const TAG_MAX = 40;

const WRITE_NEEDS = needsRole('support');

/** A shortcut as it is typed, or a dash for a reply that has none. */
const typed = (shortcut) => (typeof shortcut === 'string' && shortcut ? `/${shortcut}` : '—');

function slugify(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
}

/** What the placeholders become for the example under the editor. */
const SAMPLE = {
  first_name: 'Sam',
  name: 'Sam Reed',
  email: 'sam@example.com',
  agent_name: 'Ada Lovelace',
  agent_first_name: 'Ada',
  ticket: '1042',
  subject: 'Cannot join after the restart',
  server: 'survival.reed',
};

const PLACEHOLDER_HELP = 'A placeholder is filled from the ticket when the reply is inserted: the customer\'s name and email, your name, the ticket number and subject, the server the ticket is about. One with nothing on file is left as written, so you notice it before sending.';

/** The tags a text box holds, as the API takes them: lower case, no repeats, ten at most. */
function parseTags(text) {
  const list = String(text || '').split(/[,\n]/).map((t) => t.trim().toLowerCase()).filter(Boolean);
  return list.filter((t, i) => list.indexOf(t) === i);
}

/** A stored reply as the editor's form reads it. */
function toForm(row) {
  const a = cleanActions(row?.actions);
  return {
    ...EMPTY,
    ...(row || {}),
    department: row?.department || '',
    status: a?.status || '',
    priority: a?.priority || '',
    tags: (a?.add_tags || []).join(', '),
  };
}

/** The form as the API takes it: `actions` is always sent, null when the reply sets nothing. */
function toPayload(form) {
  const tags = parseTags(form.tags);
  const actions = cleanActions({ status: form.status, priority: form.priority, add_tags: tags });
  return {
    title: form.title.trim(),
    shortcut: slugify(form.shortcut),
    body: form.body,
    department: form.department || null,
    is_shared: form.is_shared,
    actions,
  };
}

function Editor({ initial, departments, onSave, onClose, busy, me }) {
  const [form, setForm] = useState(() => toForm(initial));
  const set = (key) => (value) => setForm((prev) => ({ ...prev, [key]: value }));
  const tags = parseTags(form.tags);
  const tooMany = tags.length > TAGS_MAX;
  const tooLong = tags.some((t) => t.length > TAG_MAX);
  const ready = form.title.trim() && form.shortcut.trim() && form.body.trim() && !tooMany && !tooLong;
  const usesPlaceholders = /\{\{\s*[a-z_]+\s*\}\}/i.test(form.body);
  const agent = me?.name || SAMPLE.agent_name;
  const sample = { ...SAMPLE, agent_name: agent, agent_first_name: agent.split(/\s+/)[0] };
  const chip = actionChipText(cleanActions({ status: form.status, priority: form.priority, add_tags: tags.slice(0, TAGS_MAX) }));
  const insertAtCursor = (key) => {
    const el = document.getElementById('cn-body');
    const token = `{{${key}}}`;
    if (!el) { setForm((prev) => ({ ...prev, body: `${prev.body}${token}` })); return; }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    const body = `${el.value.slice(0, start)}${token}${el.value.slice(end)}`;
    setForm((prev) => ({ ...prev, body }));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + token.length, start + token.length); });
  };
  const submit = (e) => {
    e.preventDefault();
    if (ready) onSave(toPayload(form), form);
  };
  return html`
    <${StaffModal} title=${initial?.id ? 'Edit reply' : 'New reply'} icon="clipboard-list" size="lg" onClose=${onClose} busy=${busy}
      subtitle=${initial?.id ? `Typed as /${initial.shortcut} in a ticket` : 'A reply the team types often, ready to insert'}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-canned-editor" variant="accent" icon="save" disabled=${!ready} loading=${busy}>${initial?.id ? 'Save changes' : 'Add reply'}<//>
      `}
    >
      <form id="staff-canned-editor" class="mcsh-stack mcsh-staff-canned-form" onSubmit=${submit}>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${Field} label="Title" id="cn-title" required>
            <${TextInput} value=${form.title} maxlength="200" disabled=${busy} data-autofocus="true"
              onChange=${(title) => setForm((prev) => ({ ...prev, title, shortcut: prev.shortcut && prev.shortcut !== slugify(prev.title) ? prev.shortcut : slugify(title) }))} />
          <//>
          <${Field} label="Shortcut" id="cn-shortcut" required hint="Typed as /shortcut in a ticket">
            <${TextInput} mono value=${form.shortcut} maxlength="50" disabled=${busy} onChange=${set('shortcut')} />
          <//>
          <${PickField} id="cn-dept" label="Department" value=${form.department} disabled=${busy} hint="The composer offers it first on that department's tickets"
            options=${[{ value: '', label: 'Every department' }, ...departmentOptions(departments, form.department)]} onChange=${set('department')} />
        </div>
        <${Field} label="Body" id="cn-body" required help=${PLACEHOLDER_HELP} hint="Click a placeholder to drop it in where the cursor is. The text can still be edited in the composer before sending.">
          <${TextArea} id="cn-body" rows=${6} maxlength="10000" value=${form.body} disabled=${busy} onChange=${set('body')} />
        <//>
        <div class="mcsh-staff-placeholders" role="group" aria-label="Placeholders">
          ${PLACEHOLDERS.map((ph) => html`<${Button} key=${ph.key} size="sm" variant="outline" title=${ph.label} disabled=${busy} onClick=${() => insertAtCursor(ph.key)}><code>{{${ph.key}}}</code><//>`)}
        </div>
        ${usesPlaceholders && html`
          <div class="mcsh-staff-canned-example">
            <span class="mcsh-staff-context__label">How it reads for Sam Reed, ticket #1042, server survival.reed</span>
            <p>${fillPlaceholders(form.body, sample)}</p>
          </div>
        `}

        <section class="mcsh-staff-canned-sets" aria-labelledby="cn-sets-title">
          <h3 class="mcsh-staff-canned-sets__title" id="cn-sets-title">When a reply made from it is sent</h3>
          <p class="mcsh-quiet mcsh-sm">The ticket can change in the same step. The composer shows what will change and lets the person sending cancel it.</p>
          <div class="mcsh-staff-grid mcsh-staff-grid--pair">
            <${PickField} id="cn-status" label="Set the status to" value=${form.status} disabled=${busy}
              options=${[{ value: '', label: 'No change' }, ...CANNED_STATUSES]} onChange=${set('status')} />
            <${PickField} id="cn-priority" label="Set the priority to" value=${form.priority} disabled=${busy}
              options=${[{ value: '', label: 'No change' }, ...CANNED_PRIORITIES]} onChange=${set('priority')} />
          </div>
          <${Field} label="Add tags" id="cn-tags" optional error=${tooMany ? `At most ${TAGS_MAX} tags` : tooLong ? `A tag is at most ${TAG_MAX} characters` : ''}
            hint="Separate tags with commas. They are added to the ticket's tags, in lower case.">
            <${TextInput} value=${form.tags} maxlength="400" disabled=${busy} placeholder="billing, refund" onChange=${set('tags')} />
          <//>
          <div class="mcsh-staff-canned-sets__preview" aria-live="polite">
            <span class="mcsh-staff-context__label">What the composer shows</span>
            ${chip
              ? html`<span class="mcsh-staff-ticket-chip mcsh-staff-ticket-chip--preview"><${Icon} name="zap" size=${13} /><span class="mcsh-staff-ticket-chip__text">${chip}</span></span>`
              : html`<span class="mcsh-quiet mcsh-sm">Nothing. Sending it changes only the conversation.</span>`}
          </div>
        </section>
      </form>
    <//>
  `;
}

function Card({ row, departments, canWrite, busy, onEdit, onDelete }) {
  const badges = actionBadges(row.actions);
  const used = Number(row.usage_count) || 0;
  return html`
    <article class="mcsh-staff-canned-card">
      <header class="mcsh-staff-canned-card__head">
        <div class="mcsh-staff-canned-card__name">
          <h3 class="mcsh-staff-canned-card__title" title=${row.title}>${row.title}</h3>
          <code class="mcsh-staff-canned-card__key">${typed(row.shortcut)}</code>
        </div>
        <${Menu} ariaLabel=${`Actions for ${row.title}`} disabled=${busy || !canWrite} items=${[
          { label: 'Edit…', icon: 'pencil', onClick: () => onEdit(row) },
          { separator: true },
          { label: 'Delete…', icon: 'trash', danger: true, onClick: () => onDelete(row) },
        ]} />
      </header>
      <p class="mcsh-staff-canned-card__body" title=${row.body}>${row.body}</p>
      <div class="mcsh-staff-canned-card__badges">
        <span class="mcsh-staff-canned-card__dept">${row.department ? departmentName(row.department, departments) : 'Every department'}</span>
        ${badges.map((b) => html`<span key=${b} class="mcsh-staff-canned-badge"><${Icon} name="zap" size=${11} />${b}</span>`)}
      </div>
      <footer class="mcsh-staff-canned-card__foot">
        <span class="mcsh-quiet mcsh-xs" title=${row.last_used_at ? `Last used ${when(row.last_used_at)}` : undefined}>${used > 0 ? `Used ${num(used)} time${used === 1 ? '' : 's'}` : 'Not used yet'}</span>
        <span class="mcsh-quiet mcsh-xs" title=${when(row.updated_at || row.created_at)}>Changed ${ago(row.updated_at || row.created_at)}</span>
        <${Button} size="sm" variant="quiet" icon="pencil" disabled=${busy || !canWrite} disabledReason=${canWrite ? undefined : WRITE_NEEDS} onClick=${() => onEdit(row)}>Edit<//>
      </footer>
    </article>
  `;
}

export function StaffCannedPage() {
  const poll = usePoll(() => staffApi.get('chat/staff/canned-responses'), { interval: 60000, key: 'canned:list' });
  const departments = useDepartments();
  const me = useMe();
  const tier = supportTier(me);
  const [editing, setEditing] = useState(null); // null | 'new' | row
  const [busy, setBusy] = useState(false);
  const { filters, update, reset, isFiltered } = useUrlFilters(FILTERS);
  const { q, department, sort, sets } = filters;
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const all = Array.isArray(poll.data) ? poll.data : [];
  const needle = q.trim().toLowerCase();
  const withSets = all.filter((c) => cleanActions(c.actions));
  const key = SORTS.some((s) => s.value === sort) ? sort : 'used';
  const rows = all
    .filter((c) => (!needle || [c.title, c.shortcut, c.body].join(' ').toLowerCase().includes(needle))
      && (!department || String(c.department || '') === department)
      && (!sets || cleanActions(c.actions)))
    .sort((a, b) => {
      if (key === 'title') return String(a.title).localeCompare(String(b.title), undefined, { sensitivity: 'base' });
      if (key === 'updated') return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
      return (Number(b.usage_count) || 0) - (Number(a.usage_count) || 0) || String(a.title).localeCompare(String(b.title), undefined, { sensitivity: 'base' });
    });
  const canWrite = can(me, 'support');
  const most = [...all].sort((a, b) => (Number(b.usage_count) || 0) - (Number(a.usage_count) || 0))[0];

  const save = async (payload, form) => {
    setBusy(true);
    try {
      if (editing && editing !== 'new' && editing.id) await staffApi.put(`chat/staff/canned-responses/${editing.id}`, payload);
      else await staffApi.post('chat/staff/canned-responses', payload);
      showToast(editing === 'new' ? `Reply “${form.title.trim()}” added · /${payload.shortcut}` : `Reply “${form.title.trim()}” saved`);
      setEditing(null);
      poll.reload();
    } catch (err) {
      showToast(`Could not save reply “${form.title.trim()}” · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row) => {
    const ok = await confirmDialog({ title: `Delete “${row.title}”?`, body: html`<p>Nobody on the team can insert ${typed(row.shortcut)} anymore.</p>`, confirmLabel: 'Delete reply', danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await staffApi.delete(`chat/staff/canned-responses/${row.id}`);
      showToast(`Reply “${row.title}” deleted`);
      poll.reload();
    } catch (err) {
      showToast(`Could not delete reply “${row.title}” · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const newButton = html`<${Button} size="sm" variant="accent" icon="plus" disabled=${busy || !canWrite} disabledReason=${me && !canWrite ? WRITE_NEEDS : undefined} onClick=${() => setEditing('new')}>New reply…<//>`;

  // The library is a ticket route too: the read-only role gets the explanation, not the 403.
  if (me && tier < 1) {
    return html`
      <${StaffPage} icon="inbox" title="Canned replies" subtitle="The team's library of replies" back=${{ href: '/staff/inbox', label: 'Inbox' }}>
        <${Callout} tone="info" icon="lock" compact>${TICKETS_ROLES_NOTE}<//>
      <//>
    `;
  }

  return html`
    <${StaffPage} icon="inbox" title="Canned replies" subtitle="The team's library, typed as /shortcut in a ticket"
      help="Type / in a ticket's box and pick a reply, or use the Canned replies menu there. Placeholders such as {{first_name}} are filled from the ticket, and a reply can also set the ticket's status, priority or tags when it is sent."
      back=${{ href: '/staff/inbox', label: 'Inbox' }}
      onRefresh=${() => poll.reload()} updatedAt=${poll.updatedAt}
      actions=${newButton}
    >
      ${poll.error && !poll.data && html`<${LoadError} message=${poll.error} onRetry=${poll.reload} />`}
      ${editing && html`<${Editor} key=${editing === 'new' ? 'new' : editing.id} initial=${editing === 'new' ? null : editing} departments=${departments} onSave=${save} onClose=${() => setEditing(null)} busy=${busy} me=${me} />`}

      <${StatStrip} cols=${3}>
        <${Stat} icon="clipboard-list" tone="info" label="Replies" value=${poll.data ? all.length : undefined} loading=${poll.loading && !poll.data}
          sub="Every member can insert them" href="/staff/inbox/canned" active=${!sets && !isFiltered} />
        <${Stat} icon="zap" tone="accent" label="Change the ticket" value=${poll.data ? withSets.length : undefined} loading=${poll.loading && !poll.data} quiet=${poll.data != null && withSets.length === 0}
          sub="Set a status, a priority or tags" href="/staff/inbox/canned?sets=1" active=${Boolean(sets)} />
        <${Stat} icon="star" tone="muted" label="Most used" value=${most && Number(most.usage_count) > 0 ? typed(most.shortcut) : '—'} loading=${poll.loading && !poll.data}
          sub=${most && Number(most.usage_count) > 0 ? `Used ${num(most.usage_count)} times` : 'Nothing counted yet'} />
      <//>

      <${Panel} flush>
        <${Toolbar}
          active=${[
            needle && { key: 'q', label: `“${q.trim()}”`, onRemove: () => update({ q: '' }) },
            department && { key: 'department', label: `Department: ${departmentName(department, departments)}`, onRemove: () => update({ department: '' }) },
            sets && { key: 'sets', label: 'Changes the ticket', onRemove: () => update({ sets: false }) },
          ]}
          onReset=${isFiltered ? reset : undefined}
          count=${rows.length > 0 ? rows.length : undefined}
          countLabel=${rows.length === 1 ? 'reply' : 'replies'}
        >
          <${SearchField} size="sm" shortcut value=${q} onChange=${(text) => update({ q: text })} placeholder="Title, shortcut or text" ariaLabel="Search canned replies" />
          <div class="mcsh-staff-toolbar__picks">
            <${Select} value=${department} options=${[{ value: '', label: 'Any department' }, ...departmentOptions(departments, department)]} onChange=${(v) => update({ department: v })} aria-label="Department" class="mcsh-staff-pick" />
            <${Select} value=${key} options=${SORTS} onChange=${(v) => update({ sort: v })} aria-label="Sort" class="mcsh-staff-pick" />
          </div>
        <//>
        ${!poll.data && poll.loading
          ? html`<div class="mcsh-staff-canned-grid" aria-busy="true"><${SkeletonRows} rows=${3} height="7rem" panel=${false} /></div>`
          : rows.length === 0
          ? html`<${EmptyState} icon="clipboard-list" title=${isFiltered ? 'No replies match these filters' : 'No canned replies yet'}
              body=${isFiltered ? (needle ? `No title, shortcut or text contains “${q.trim()}”.` : 'No reply matches these filters.') : 'Add the replies the team types most. Each gets a /shortcut for the composer.'}
              action=${isFiltered ? html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>` : newButton} />`
          : html`
            <div class="mcsh-staff-canned-grid">
              ${rows.map((row) => html`<${Card} key=${row.id} row=${row} departments=${departments} canWrite=${canWrite} busy=${busy} onEdit=${setEditing} onDelete=${remove} />`)}
            </div>
          `}
      <//>
      ${confirmModal}
    <//>
  `;
}
