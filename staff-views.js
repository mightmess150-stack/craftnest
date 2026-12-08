/**
 * Saved views: a list's filters under a name, kept on the server.
 *
 *   const { filters, update } = useUrlFilters(DEFAULTS);
 *   <${ViewsMenu} entity="customers" filters=${filters} defaults=${DEFAULTS}
 *     presets=${PRESETS} onApply=${(patch) => update(patch)} />
 *
 * A view's `query` is what the list keeps in its address (`useUrlFilters`)
 * minus paging and minus every filter left at its default, so applying one is
 * `update({ ...defaults, ...query })`: `onApply` receives that whole patch
 * when `defaults` is given, and the raw query when it is not. `presets`
 * are the page's built-in views, `[{ key, label, query, icon }]`.
 *
 * The routes are `staff/views` (`docs/architecture/STAFF_WORKSPACE.md`). A
 * server that answers 404 (older) or 403 (this role) has no saved views to
 * offer: the menu then lists the built-in ones and leaves out Save.
 *
 * Pages import from `components/staff-ui.js`, which re-exports this module.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { isStaffLoggedIn } from '../staff-auth.js';
import { humanize } from '../lib/staff-format.js';
import { can, useMe } from '../lib/staff-view.js';
import { fetchInto, peek, publish, subscribe } from '../lib/panel-resource.js';
import { readIsFresh } from '../lib/staff-writes.js';
import { Button, Checkbox, IconButton, TextInput, cx } from './staff-controls.js';
import { StaffModal, useStaffConfirm } from './staff-dialog.js';
import { Menu } from './staff-menu.js';
import { Callout, Field } from './staff-ui.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

/** The keys a list uses to page; a view never keeps them. */
const PAGING = new Set(['offset', 'page', 'limit']);
/** The API takes at most 40 values in a query. */
const MAX_QUERY = 40;
const NAME_MAX = 80;

const asViews = (out) => (Array.isArray(out?.views) ? out.views.filter((v) => v && v.id != null) : []);
const refused = (err) => err?.status === 404 || err?.status === 403;

function failure(err) {
  const detail = err?.detail ?? err?.message;
  if (typeof detail === 'string' && detail) return detail;
  if (detail && typeof detail === 'object') return detail.message || detail.detail || 'Something did not go through';
  return 'Something did not go through';
}

/**
 * The query a list's filters make: every one that differs from its default
 * and is not empty or paging, as strings and numbers (a flag is `'1'`).
 */
export function viewQuery(filters, defaults = {}) {
  const out = {};
  for (const [key, value] of Object.entries(filters && typeof filters === 'object' ? filters : {})) {
    if (PAGING.has(key) || value == null || value === '' || value === false) continue;
    if (Object.prototype.hasOwnProperty.call(defaults, key) && value === defaults[key]) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    out[key] = typeof value === 'boolean' ? '1' : typeof value === 'number' ? value : String(value).slice(0, 255);
    if (Object.keys(out).length >= MAX_QUERY) break;
  }
  return out;
}

/** The patch that puts a query on a list: every default, then the query's words read the way the default's type does. */
export function applyPatch(defaults, query) {
  const patch = { ...(defaults || {}) };
  for (const [key, raw] of Object.entries(query && typeof query === 'object' ? query : {})) {
    const base = defaults?.[key];
    if (typeof base === 'number') { const n = Number(raw); patch[key] = Number.isFinite(n) ? n : base; }
    else if (typeof base === 'boolean') patch[key] = raw === '1' || raw === 1 || raw === 'true' || raw === true;
    else patch[key] = raw == null ? '' : String(raw);
  }
  return patch;
}

/** A query as one comparable string, so a list's filters can be matched with a view. */
function signature(query) {
  return JSON.stringify(Object.entries(query && typeof query === 'object' ? query : {})
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => [k, String(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

/** The filters a query holds, in words, for the Save dialog: "Status: Suspended · Plan: Paper". */
function describeQuery(query) {
  const parts = Object.entries(query || {}).map(([k, v]) => `${humanize(k)}: ${String(v).length > 40 ? `${String(v).slice(0, 39)}…` : v}`);
  return parts.length ? parts.join(' · ') : 'Every filter at its default';
}

/**
 * `{ views, loaded, supported, error, save, update, remove, reload }` for one
 * list (`entity`). `views` come own first, then by name, as the API sorts
 * them. `supported` is false once the server answered 404 or 403. `save`,
 * `update` and `remove` reject with the API's error, so a dialog can say it.
 * The answer lives in the shared cache (`lib/panel-resource.js`), so a list
 * opened before draws its pinned views in the first frame and reads them
 * again quietly, and a page that asks for the views too (to wait for them
 * before it draws) and the menu share one request. `loaded` is true once the
 * read has answered or failed.
 */
export function useSavedViews(entity) {
  const key = `staff:views:${entity}`;
  const [, redraw] = useState(0);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const read = useCallback((force) => fetchInto(key, async () => {
    try {
      return { views: asViews(await staffApi.get(`staff/views?entity=${encodeURIComponent(entity)}`)), supported: true };
    } catch (err) {
      if (refused(err)) return { views: [], supported: false };
      throw err;
    }
  }, { force }).then(
    () => { if (alive.current) setError(''); },
    (err) => { if (alive.current) setError(failure(err)); },
  ), [entity]);
  const reload = useCallback(() => read(true), [read]);
  // Views read moments ago, with nothing written since, are not asked for again on a Back step.
  const opened = useRef(false);
  useEffect(() => {
    const first = !opened.current;
    opened.current = true;
    if (!(first && readIsFresh(key))) read(false);
  }, [read]);
  // An emptied cache (a sign-in event) is filled again at once, while the member is still signed in.
  useEffect(() => subscribe(key, () => {
    redraw((n) => n + 1);
    if (alive.current && !peek(key) && isStaffLoggedIn()) read(false);
  }), [key, read]);

  const held = peek(key)?.data;
  const views = held ? held.views : [];
  const supported = held ? held.supported : true;
  const put = (next) => publish(key, { views: next, supported });

  const merge = (view) => {
    const rest = (peek(key)?.data?.views || []).filter((v) => v.id !== view.id);
    put([...rest, view].sort((a, b) => Number(Boolean(b.mine)) - Number(Boolean(a.mine)) || String(a.name).localeCompare(String(b.name))));
  };

  const save = useCallback(async ({ name, query, shared = false, pinned = false }) => {
    const out = await staffApi.post('staff/views', { entity, name, query: query || {}, shared: Boolean(shared), pinned: Boolean(pinned) });
    if (out && out.id != null) merge({ mine: true, ...out });
    else await reload();
    return out;
  }, [entity, reload]);

  const update = useCallback(async (id, patch) => {
    const out = await staffApi.patch(`staff/views/${encodeURIComponent(id)}`, patch);
    if (out && out.id != null) merge(out);
    else await reload();
    return out;
  }, [reload]);

  const remove = useCallback(async (id) => {
    await staffApi.delete(`staff/views/${encodeURIComponent(id)}`);
    const now = peek(key)?.data;
    publish(key, { views: (now?.views || []).filter((v) => v.id !== id), supported: now ? now.supported : true });
  }, [key]);

  return { views, loaded: Boolean(held) || Boolean(error), supported, error, save, update, remove, reload };
}

// --- the dialogs -------------------------------------------------------------------------

function SaveViewDialog({ query, canShare, onSave, onClose }) {
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    const clean = name.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSave({ name: clean, query, shared: canShare && shared, pinned });
      showToast(`View “${clean}” saved`);
      onClose();
    } catch (err) {
      setError(failure(err));
      setBusy(false);
    }
  };
  return html`
    <${StaffModal} title="Save this view" subtitle=${describeQuery(query)} icon="layers" size="sm" busy=${busy} onClose=${onClose}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} variant="accent" loading=${busy} disabled=${!name.trim()} onClick=${submit}>Save view<//>
      `}>
      <div class="mcsh-stack">
        <${Field} label="Name" hint="It appears under My views.">
          <${TextInput} value=${name} onChange=${setName} maxlength="80" placeholder="Past due this month" data-autofocus="true" autocomplete="off"
            onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }} />
        <//>
        ${canShare && html`<${Checkbox} label="Share with the team" description="Everyone on the team can open it. Only you can change it." checked=${shared} onChange=${setShared} />`}
        <${Checkbox} label="Pin as a tab" description="Shows it as a button beside Views." checked=${pinned} onChange=${setPinned} />
        ${error && html`<${Callout} tone="danger" compact>${error}<//>`}
      </div>
    <//>
  `;
}

/** One of the member's own views in the Manage dialog: its name, whether it is pinned or shared, and delete. */
function ManageRow({ view, canShare, onUpdate, onDelete }) {
  const [name, setName] = useState(view.name || '');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setName(view.name || ''); }, [view.name]);
  const commit = async () => {
    const clean = name.trim();
    if (!clean || clean === view.name) { setName(view.name || ''); return; }
    await onUpdate(view, { name: clean });
  };
  const flip = async (patch) => {
    setBusy(true);
    try { await onUpdate(view, patch); } finally { setBusy(false); }
  };
  return html`
    <div class="mcsh-staff-views__row">
      <${TextInput} value=${name} onChange=${setName} maxlength="80" size="sm" aria-label=${`Name of ${view.name || 'this view'}`}
        onBlur=${commit} onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } }} autocomplete="off" />
      <${Checkbox} label="Pinned" checked=${Boolean(view.pinned)} disabled=${busy} onChange=${(v) => flip({ pinned: v })} />
      ${canShare && html`<${Checkbox} label="Shared" checked=${Boolean(view.shared)} disabled=${busy} onChange=${(v) => flip({ shared: v })} />`}
      <${IconButton} icon="trash" label=${`Delete ${view.name || 'this view'}`} onClick=${() => onDelete(view)} />
    </div>
  `;
}

function ManageViewsDialog({ views, canShare, onUpdate, onRemove, onClose }) {
  const { confirm, modal } = useStaffConfirm();
  const update = async (view, patch) => {
    try {
      await onUpdate(view.id, patch);
    } catch (err) {
      showToast(`Could not change “${view.name}” · ${failure(err)}`, 'error');
    }
  };
  const del = async (view) => {
    const ok = await confirm({
      title: `Delete “${view.name}”?`,
      body: html`<p>${view.shared ? 'The team loses it too. ' : ''}This cannot be undone.</p>`,
      confirmLabel: 'Delete view',
      danger: true,
    });
    if (!ok) return;
    try {
      await onRemove(view.id);
      showToast(`View “${view.name}” deleted`);
    } catch (err) {
      showToast(`Could not delete “${view.name}” · ${failure(err)}`, 'error');
    }
  };
  return html`
    <${StaffModal} title="Manage views" subtitle="Rename, pin or delete the views you saved." icon="layers" size="md" onClose=${onClose}
      footer=${html`<${Button} variant="accent" onClick=${onClose}>Done<//>`}>
      ${views.length === 0
        ? html`<p class="mcsh-quiet mcsh-sm">You have not saved a view yet.</p>`
        : html`<div class="mcsh-staff-views__rows">${views.map((v) => html`<${ManageRow} key=${v.id} view=${v} canShare=${canShare} onUpdate=${update} onDelete=${del} />`)}</div>`}
      ${modal}
    <//>
  `;
}

// --- the menu --------------------------------------------------------------------------------

/**
 * The Views menu for a list, with the pinned views as buttons beside it.
 * Built in views come first, then My views, then the ones shared with the
 * team; "Save this view…" keeps the list's current filters under a name.
 * `canShare` is read from the member's role (Tier 3 and up) unless given.
 */
export function ViewsMenu({ entity, filters, defaults, onApply, presets = [], canShare, class: cls = '' }) {
  const me = useMe();
  const { views, supported, save, update, remove } = useSavedViews(entity);
  const [dialog, setDialog] = useState('');
  const share = canShare ?? can(me, 'support');

  const query = useMemo(() => viewQuery(filters, defaults), [filters, defaults]);
  const here = signature(query);
  const builtIn = (presets || []).filter((p) => p && p.key != null).map((p) => ({ id: `preset:${p.key}`, name: p.label, query: p.query || {}, icon: p.icon, builtIn: true }));
  const all = [...builtIn, ...views];
  const active = all.find((v) => signature(viewQuery(v.query, defaults)) === here) || null;
  const mine = views.filter((v) => v.mine);
  const team = views.filter((v) => !v.mine);

  const apply = (view) => onApply?.(defaults ? applyPatch(defaults, view.query) : (view.query || {}));
  const item = (view, hint) => ({
    label: view.name || 'Untitled view', icon: view.icon, checked: active?.id === view.id, hint, title: view.name || undefined, onClick: () => apply(view),
  });

  const items = [
    builtIn.length > 0 && { heading: 'Built in' },
    ...builtIn.map((v) => item(v)),
    mine.length > 0 && { heading: 'My views' },
    ...mine.map((v) => item(v, v.shared ? 'Shared' : undefined)),
    team.length > 0 && { heading: 'Shared with the team' },
    ...team.map((v) => item(v, v.owner_name ? `by ${v.owner_name}` : undefined)),
    supported && { separator: true },
    supported && { label: 'Save this view…', icon: 'plus', onClick: () => setDialog('save') },
    supported && mine.length > 0 && { label: 'Manage views…', icon: 'sliders', onClick: () => setDialog('manage') },
  ].filter(Boolean);

  const pinned = views.filter((v) => v.pinned);
  return html`
    <span class=${cx('mcsh-staff-views', cls)}>
      <${Menu} label=${active ? `View: ${active.name}` : 'Views'} icon="layers" variant="ghost" ariaLabel="Views" align="left" items=${items} class="mcsh-staff-views__menu" />
      ${pinned.map((v) => html`
        <${Button} key=${v.id} size="sm" variant="quiet" class=${cx('mcsh-staff-views__chip', active?.id === v.id && 'is-on')} aria-pressed=${active?.id === v.id ? 'true' : 'false'}
          title=${v.name || undefined} onClick=${() => apply(v)}>${v.name || 'Untitled view'}<//>
      `)}
      ${dialog === 'save' && html`<${SaveViewDialog} query=${query} canShare=${share} onSave=${save} onClose=${() => setDialog('')} />`}
      ${dialog === 'manage' && html`<${ManageViewsDialog} views=${mine} canShare=${share} onUpdate=${update} onRemove=${remove} onClose=${() => setDialog('')} />`}
    </span>
  `;
}

export { html };
