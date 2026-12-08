/**
 * The database browser: what is in a database, for someone who does not write SQL.
 *
 * Tables first (a list with how many rows each holds), then one table as a
 * grid you can page, search and sort, with a cell you click to change, a row
 * you can remove, a row you can add from a form, and the table's columns
 * under Structure. Emptying or deleting a table asks first. SQL stays one
 * mode switch away for whoever wants it.
 *
 * Every view has an address inside the Databases tab
 * (`?tab=databases&view=browse&db=<id>[&table=<name>]`, `view=query` for
 * the editor), so Back leaves a table the way Back leaves a schedule's
 * detail, and a link to a table can be shared.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { isolateLtr } from '../lib/i18n.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { navigate } from '../router.js';
import { hostLabel } from '../lib/databases.js';
import { DbModal } from '../components/db-modal.js';
import { Field, useConfirm } from '../components/ui.js';
import { peek, publish, useResource } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import { showToast } from '../components/toast.js';
import { leavingClass, usePresence } from '../components/presence.js';
import { DatabaseQueryView } from './server-database-query.js';

const html = htm.bind(h);

export const PAGE_SIZE = 50;

/** The tables list, or one table, inside the Databases tab. */
export function browseHref(uuid, dbId, table) {
  const base = `/servers/${uuid}?tab=databases&view=browse&db=${encodeURIComponent(String(dbId))}`;
  return table ? `${base}&table=${encodeURIComponent(String(table))}` : base;
}

/** The SQL editor for one database. */
export function queryHref(uuid, dbId) {
  return `/servers/${uuid}?tab=databases&view=query&db=${encodeURIComponent(String(dbId))}`;
}

export function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return isolateLtr(`${v} B`);
  if (v < 1024 * 1024) return isolateLtr(`${(v / 1024).toFixed(v < 10240 ? 1 : 0)} KB`);
  if (v < 1024 * 1024 * 1024) return isolateLtr(`${(v / 1024 / 1024).toFixed(1)} MB`);
  return isolateLtr(`${(v / 1024 / 1024 / 1024).toFixed(2)} GB`);
}

export function fmtCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return v.toLocaleString('en-US');
}

/** The sentence for a failed edit: the hint when the API has one, else its message. */
export function toolError(err, fallback = '') {
  const detail = err?.detail;
  if (detail && typeof detail === 'object') {
    if (typeof detail.hint === 'string' && detail.hint) return detail.hint;
    if (typeof detail.message === 'string' && detail.message) return detail.message;
  }
  return formatApiError(err) || fallback;
}

/** The server's own words, when they add to the hint. */
export function toolErrorDetail(err) {
  const detail = err?.detail;
  if (detail && typeof detail === 'object' && typeof detail.mariadb_message === 'string') {
    return detail.mariadb_message;
  }
  return '';
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
}

function rowKey(data, row) {
  const key = {};
  (data.primary_key || []).forEach((name) => {
    const at = data.columns.findIndex((c) => c.name === name);
    key[name] = at >= 0 ? row[at] : null;
  });
  return key;
}

function downloadText(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function useDebounced(value, ms) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

// --- the tables list -----------------------------------------------------------

function TablesList({ tables, error, loading, onReload, hrefFor, sqlHref, tt }) {
  if (loading && !tables) {
    return html`<div class="mcsh-skel mcsh-dbb-skel" aria-hidden="true"></div>`;
  }
  if (error) {
    return html`
      <p class="mcsh-db-error">
        ${error}
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${onReload}>${tt('databases.refresh')}</button>
      </p>
    `;
  }
  const list = tables || [];
  if (!list.length) {
    return html`
      <div class="mcsh-dbq-empty">
        <${Icon} name="grid" size=${40} class="mcsh-dbq-empty-icon" />
        <h3>${tt('databases.browseNoTables')}</h3>
        <p>${tt('databases.browseNoTablesDesc')}</p>
        <div class="mcsh-dbb-empty-actions">
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${onReload}>
            <${Icon} name="refresh-cw" size=${14} />
            ${tt('databases.refresh')}
          </button>
          <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${sqlHref} onClick=${go(sqlHref)}>
            <${Icon} name="terminal" size=${14} />
            ${tt('databases.browseSql')}
          </a>
        </div>
      </div>
    `;
  }
  return html`
    <div class="mcsh-table-wrap mcsh-dbb-tables">
      <table class="mcsh-table">
        <thead>
          <tr>
            <th>${tt('databases.browseTable')}</th>
            <th class="mcsh-dbb-num">${tt('databases.browseRows')}</th>
            <th class="mcsh-dbb-num">${tt('databases.browseSize')}</th>
            <th class="mcsh-dbb-go"><span class="mcsh-sr-only">${tt('databases.open')}</span></th>
          </tr>
        </thead>
        <tbody>
          ${list.map((t) => {
            const href = hrefFor(t.name);
            return html`
              <tr key=${t.name} class="mcsh-dbb-table-row">
                <td>
                  <a class="mcsh-dbb-table-name" href=${href} onClick=${go(href)}>
                    <${Icon} name=${t.is_view ? 'layers' : 'grid'} size=${16} />
                    <span>${t.name}</span>
                    ${t.is_view && html`<span class="mcsh-pill mcsh-pill--muted">${tt('databases.browseView')}</span>`}
                  </a>
                  ${t.comment && html`<p class="mcsh-dbb-table-note">${t.comment}</p>`}
                </td>
                <td class="mcsh-dbb-num mcsh-mono">${t.is_view ? '—' : `≈ ${fmtCount(t.estimated_rows)}`}</td>
                <td class="mcsh-dbb-num mcsh-mono">${t.is_view ? '—' : fmtBytes(t.size_bytes)}</td>
                <td class="mcsh-dbb-go">
                  <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${href} onClick=${go(href)}>
                    ${tt('databases.open')}
                    <${Icon} name="chevron-right" size=${14} />
                  </a>
                </td>
              </tr>
            `;
          })}
        </tbody>
      </table>
    </div>
  `;
}

// --- one table --------------------------------------------------------------------

function StructurePanel({ columns, tt }) {
  return html`
    <div class="mcsh-table-wrap mcsh-dbb-structure">
      <table class="mcsh-table">
        <thead>
          <tr>
            <th>${tt('databases.browseColumn')}</th>
            <th>${tt('databases.browseType')}</th>
            <th>${tt('databases.browseNullable')}</th>
            <th>${tt('databases.browseKey')}</th>
            <th>${tt('databases.browseDefault')}</th>
            <th>${tt('databases.browseExtra')}</th>
          </tr>
        </thead>
        <tbody>
          ${columns.map((c) => html`
            <tr key=${c.name}>
              <td class="mcsh-mono mcsh-dbb-colname">
                ${c.primary && html`<${Icon} name="key" size=${12} class="mcsh-dbb-keymark" />`}
                ${c.name}
              </td>
              <td class="mcsh-mono">${c.type}</td>
              <td>${c.nullable ? tt('databases.browseYes') : tt('databases.browseNo')}</td>
              <td>${c.primary ? tt('databases.browsePrimary') : (c.key || '—')}</td>
              <td class="mcsh-mono">${c.default === null || c.default === undefined ? html`<span class="mcsh-dbq-null">NULL</span>` : String(c.default)}</td>
              <td class="mcsh-mono">${c.extra || '—'}</td>
            </tr>
          `)}
        </tbody>
      </table>
    </div>
  `;
}

function AddRowModal({ columns, tt, busy, error, errorDetail, onClose, onSubmit }) {
  const fields = useMemo(
    () => columns.filter((c) => c.editable && !c.auto_increment),
    [columns],
  );
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((c) => [c.name, ''])));
  const [nulls, setNulls] = useState(() => Object.fromEntries(fields.map((c) => [c.name, false])));
  const automatic = columns.filter((c) => c.auto_increment || c.generated);

  function submit(e) {
    e.preventDefault();
    const out = {};
    for (const c of fields) {
      if (nulls[c.name]) out[c.name] = null;
      else if (values[c.name] !== '') out[c.name] = values[c.name];
    }
    onSubmit(out);
  }

  return html`
    <${DbModal}
      title=${tt('databases.browseAddRowTitle')}
      mark="plus"
      markTone="green"
      busy=${busy}
      wide=${fields.length > 4}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onClose}>
          ${tt('databases.cancel')}
        </button>
        <button type="submit" form="mcsh-dbb-add-form" class="mcsh-btn mcsh-btn-accent" disabled=${busy}>
          ${busy ? tt('databases.browseAdding') : tt('databases.browseAddRow')}
        </button>
      `}
    >
      ${error && html`
        <div class="mcsh-dbb-form-error" role="alert">
          <p>${error}</p>
          ${errorDetail && html`<pre class="mcsh-dbb-form-error-detail">${errorDetail}</pre>`}
        </div>
      `}
      <form id="mcsh-dbb-add-form" class="mcsh-dbb-add-form" onSubmit=${submit}>
        ${fields.map((c) => {
          const placeholder = c.default !== null && c.default !== undefined
            ? tt('databases.browseDefaultIs', { value: String(c.default) })
            : (c.nullable ? tt('databases.browseLeaveEmpty') : c.type);
          return html`
            <${Field} key=${c.name} label=${c.name} hint=${c.type} id=${`mcsh-dbb-add-${c.name}`}>
              <div class="mcsh-dbb-add-field">
                <input
                  maxlength="65536"
                  id=${`mcsh-dbb-add-${c.name}`}
                  class="mcsh-input mcsh-mono"
                  value=${values[c.name]}
                  placeholder=${placeholder}
                  disabled=${busy || nulls[c.name]}
                  inputmode=${c.kind === 'number' ? 'decimal' : 'text'}
                  onInput=${(e) => setValues((cur) => ({ ...cur, [c.name]: e.target.value }))}
                />
                ${c.nullable && html`
                  <label class="mcsh-check mcsh-dbb-null-check">
                    <input
                      type="checkbox"
                      checked=${nulls[c.name]}
                      disabled=${busy}
                      onChange=${(e) => setNulls((cur) => ({ ...cur, [c.name]: e.target.checked }))}
                    />
                    <span>NULL</span>
                  </label>
                `}
              </div>
            <//>
          `;
        })}
        ${automatic.length > 0 && html`
          <p class="mcsh-hint mcsh-dbb-add-auto">
            ${tt('databases.browseAutomatic', { columns: automatic.map((c) => c.name).join(', ') })}
          </p>
        `}
      </form>
    <//>
  `;
}

function Pager({ offset, count, total, exact, tt, onPrev, onNext, loading }) {
  const from = count ? offset + 1 : 0;
  const to = offset + count;
  const known = Number.isFinite(Number(total)) && total !== null;
  const atEnd = known ? to >= Number(total) : count < PAGE_SIZE;
  return html`
    <div class="mcsh-dbb-pager">
      <span class="mcsh-dbb-pager-text">
        ${known
          ? tt('databases.browseShowing', { from: fmtCount(from), to: fmtCount(to), total: `${exact ? '' : '≈ '}${fmtCount(total)}` })
          : tt('databases.browseShowingSome', { from: fmtCount(from), to: fmtCount(to) })}
      </span>
      <div class="mcsh-dbb-pager-btns">
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${loading || offset <= 0} onClick=${onPrev}>
          <${Icon} name="chevron-left" size=${14} />
          ${tt('databases.browsePrev')}
        </button>
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${loading || atEnd} onClick=${onNext}>
          ${tt('databases.browseNext')}
          <${Icon} name="chevron-right" size=${14} />
        </button>
      </div>
    </div>
  `;
}

/** Where a table's first page is kept, so a table seen before opens at once. */
const firstPageKey = (uuid, dbId, table) => `${uuid}:databases:${dbId}:rows:${table}`;

function TableView({ uuid, dbId, table, tt, onTableGone }) {
  const seen = useMemo(() => peek(firstPageKey(uuid, dbId, table))?.data || null, [uuid, dbId, table]);
  const quiet = useRef(Boolean(seen));
  const [data, setData] = useState(seen);
  const [loading, setLoading] = useState(!seen);
  const [error, setError] = useState('');
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounced(searchInput.trim(), 300);
  const [sort, setSort] = useState(null);
  const [direction, setDirection] = useState('asc');
  const [tick, setTick] = useState(0);
  const [structure, setStructure] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = usePresence(menuOpen);
  const [adding, setAdding] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState('');
  const [addErrorDetail, setAddErrorDetail] = useState('');
  const [editing, setEditing] = useState(null); // { r, c }
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [rowBusy, setRowBusy] = useState(null);
  const { confirm, modal: confirmModal } = useConfirm();
  const dataRef = useRef(data);
  dataRef.current = data;
  // Every call below spells its path in full: the storefront/route drift
  // guard reads the segments, and a shared prefix would hide them from it.
  const tableName = encodeURIComponent(table);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    setOffset(0);
  }, [search, sort, direction, table]);

  useEffect(() => {
    let alive = true;
    // The first read behind a page that was already drawn is not a wait.
    if (!quiet.current) setLoading(true);
    quiet.current = false;
    setError('');
    api
      .get(`portal/servers/${uuid}/databases/${dbId}/tables/${tableName}/rows`, {
        query: {
          limit: PAGE_SIZE,
          offset,
          search: search || undefined,
          sort: sort || undefined,
          direction: sort ? direction : undefined,
        },
      })
      .then((payload) => {
        if (!alive) return;
        setData(payload);
        setEditing(null);
        if (offset === 0 && !search && !sort) publish(firstPageKey(uuid, dbId, table), payload);
      })
      .catch((err) => {
        if (!alive) return;
        if (err?.status === 404) {
          onTableGone?.();
          return;
        }
        setError(toolError(err, tt('databases.browseLoadFailed')));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [uuid, dbId, tableName, offset, search, sort, direction, tick]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDoc = (e) => {
      if (!e.target.closest?.('.mcsh-dbb-menu-wrap')) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [menuOpen]);

  const columns = data?.columns || [];
  const rows = data?.rows || [];
  const editable = Boolean(data?.editable);

  function toggleSort(name) {
    if (sort === name) {
      if (direction === 'asc') setDirection('desc');
      else {
        setSort(null);
        setDirection('asc');
      }
    } else {
      setSort(name);
      setDirection('asc');
    }
  }

  function startEdit(r, c) {
    if (!editable || saving) return;
    const col = columns[c];
    if (!col?.editable) return;
    setEditError('');
    setEditing({ r, c });
    setDraft(cellText(rows[r][c]));
  }

  async function commitEdit(asNull = false) {
    if (!editing || saving) return;
    const current = dataRef.current;
    const { r, c } = editing;
    const col = current.columns[c];
    const before = current.rows[r][c];
    const next = asNull ? null : draft;
    if ((before === null && next === null) || (before !== null && cellText(before) === next)) {
      setEditing(null);
      return;
    }
    setSaving(true);
    setEditError('');
    try {
      await api.patch(`portal/servers/${uuid}/databases/${dbId}/tables/${tableName}/rows`, { key: rowKey(current, current.rows[r]), values: { [col.name]: next } });
      setData((cur) => {
        if (!cur) return cur;
        const copy = cur.rows.map((row) => row.slice());
        copy[r][c] = next;
        return { ...cur, rows: copy };
      });
      setEditing(null);
      showToast(tt('databases.browseRowSaved'));
      reload();
    } catch (err) {
      setEditError(toolError(err, tt('databases.browseSaveFailed')));
    } finally {
      setSaving(false);
    }
  }

  async function deleteRow(r) {
    const current = dataRef.current;
    const ok = await confirm({
      title: tt('databases.browseDeleteRow'),
      body: html`<p class="mcsh-db-delete-copy">${tt('databases.browseDeleteRowBody', { table })}</p>`,
      confirmLabel: tt('databases.browseDeleteRow'),
      cancelLabel: tt('databases.cancel'),
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    setRowBusy(r);
    try {
      await api.post(`portal/servers/${uuid}/databases/${dbId}/tables/${tableName}/rows/delete`, { key: rowKey(current, current.rows[r]) });
      showToast(tt('databases.browseRowDeleted'));
      reload();
    } catch (err) {
      showToast(toolError(err, tt('databases.browseDeleteFailed')), 'error');
    } finally {
      setRowBusy(null);
    }
  }

  async function submitAdd(values) {
    setAddBusy(true);
    setAddError('');
    setAddErrorDetail('');
    try {
      await api.post(`portal/servers/${uuid}/databases/${dbId}/tables/${tableName}/rows`, { values });
      setAdding(false);
      showToast(tt('databases.browseRowAdded'));
      reload();
    } catch (err) {
      setAddError(toolError(err, tt('databases.browseAddFailed')));
      setAddErrorDetail(toolErrorDetail(err));
    } finally {
      setAddBusy(false);
    }
  }

  async function emptyTable() {
    setMenuOpen(false);
    const ok = await confirm({
      title: tt('databases.browseEmptyTable'),
      body: html`
        <p class="mcsh-db-delete-copy">${tt('databases.browseEmptyBody')} <span class="mcsh-db-delete-name">"${table}"</span>?</p>
        <div class="mcsh-db-danger-box"><p>${tt('databases.browseEmptyWarning')}</p></div>
      `,
      confirmLabel: tt('databases.browseEmptyTable'),
      cancelLabel: tt('databases.cancel'),
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    try {
      await api.post(`portal/servers/${uuid}/databases/${dbId}/tables/${tableName}/truncate`, {});
      showToast(tt('databases.browseEmptied'));
      reload();
    } catch (err) {
      showToast(toolError(err, tt('databases.browseEmptyFailed')), 'error');
    }
  }

  async function dropTable() {
    setMenuOpen(false);
    const ok = await confirm({
      title: tt('databases.browseDeleteTable'),
      body: html`
        <p class="mcsh-db-delete-copy">${tt('databases.browseDropBody')} <span class="mcsh-db-delete-name">"${table}"</span>?</p>
        <div class="mcsh-db-danger-box"><p>${tt('databases.browseDropWarning')}</p></div>
      `,
      confirmLabel: tt('databases.browseDeleteTable'),
      cancelLabel: tt('databases.cancel'),
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    try {
      await api.delete(`portal/servers/${uuid}/databases/${dbId}/tables/${tableName}`);
      showToast(tt('databases.browseDropped', { table }));
      onTableGone?.();
    } catch (err) {
      showToast(toolError(err, tt('databases.browseDropFailed')), 'error');
    }
  }

  async function exportCsv() {
    setMenuOpen(false);
    try {
      const blob = await api.getBlob(`portal/servers/${uuid}/databases/${dbId}/tables/${tableName}/export.csv`);
      downloadText(blob, `${table}.csv`);
    } catch (err) {
      showToast(toolError(err, tt('databases.browseExportFailed')), 'error');
    }
  }

  // Structure opens above the grid, and a grid cannot have a slot of its own
  // for it: what moves slides to its new place instead of jumping there.
  useGlide({ root: '.mcsh-dbb-table' });

  const tablesHref = browseHref(uuid, dbId);
  const total = data?.total;

  return html`
    <div class="mcsh-dbb-table">
      <div class="mcsh-dbb-bar">
        <div class="mcsh-dbb-bar-copy">
          <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-dbq-back" href=${tablesHref} onClick=${go(tablesHref)}>
            <${Icon} name="chevron-left" size=${16} />
            ${tt('databases.browseTables')}
          </a>
          <h2 class="mcsh-dbb-title mcsh-mono">${table}</h2>
          <span class="mcsh-dbb-count">
            ${data
              ? (data.is_view
                ? tt('databases.browseView')
                : tt('databases.browseRowCount', { count: `${data.total_exact ? '' : '≈ '}${fmtCount(total)}` }))
              : '\u00a0'}
          </span>
        </div>
        <div class="mcsh-dbb-bar-actions">
          <label class="mcsh-fm-search mcsh-dbb-search">
            <${Icon} name="search" size=${16} />
            <input
              maxlength="200"
              type="search"
              class="mcsh-input mcsh-fm-filter"
              placeholder=${tt('databases.browseSearch')}
              value=${searchInput}
              onInput=${(e) => setSearchInput(e.target.value)}
            />
          </label>
          ${(editable || !data) && html`
            <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm mcsh-dbb-add" disabled=${!data} onClick=${() => { setAddError(''); setAddErrorDetail(''); setAdding(true); }}>
              <${Icon} name="plus" size=${14} />
              ${tt('databases.browseAddRow')}
            </button>
          `}
          <button
            type="button"
            class=${`mcsh-btn mcsh-btn-ghost mcsh-btn--sm${structure ? ' is-on' : ''}`}
            aria-pressed=${structure ? 'true' : 'false'}
            onClick=${() => setStructure((v) => !v)}
          >
            <${Icon} name="list" size=${14} />
            ${tt('databases.browseStructure')}
          </button>
          <div class="mcsh-db-card-menu mcsh-dbb-menu-wrap">
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-db-kebab" aria-label=${tt('databases.browseMore')} onClick=${() => setMenuOpen((v) => !v)}>
              <${Icon} name="more-horizontal" size=${16} />
            </button>
            ${menu.shown && html`
              <div class=${leavingClass('mcsh-db-menu', menu.leaving)}>
                <button type="button" class="mcsh-db-menu-item" onClick=${() => { setMenuOpen(false); reload(); }}>
                  <${Icon} name="refresh-cw" size=${16} />
                  ${tt('databases.refresh')}
                </button>
                <button type="button" class="mcsh-db-menu-item" onClick=${exportCsv}>
                  <${Icon} name="download" size=${16} />
                  ${tt('databases.browseExport')}
                </button>
                ${!data?.is_view && html`
                  <button type="button" class="mcsh-db-menu-item mcsh-db-menu-item--danger" onClick=${emptyTable}>
                    <${Icon} name="trash" size=${16} />
                    ${tt('databases.browseEmptyTable')}
                  </button>
                `}
                <button type="button" class="mcsh-db-menu-item mcsh-db-menu-item--danger" onClick=${dropTable}>
                  <${Icon} name="trash" size=${16} />
                  ${tt('databases.browseDeleteTable')}
                </button>
              </div>
            `}
          </div>
        </div>
      </div>

      ${data && !editable && html`
        <p class="mcsh-dbb-readonly">
          <${Icon} name="lock" size=${14} />
          ${data.is_view ? tt('databases.browseReadOnlyView') : tt('databases.browseReadOnly')}
        </p>
      `}
      ${error && html`
        <p class="mcsh-db-error" role="alert">
          ${error}
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${reload}>${tt('databases.refresh')}</button>
        </p>
      `}
      ${editError && html`<p class="mcsh-db-error" role="alert"><${Icon} name="alert-triangle" size=${14} /> ${editError}</p>`}

      ${structure && columns.length > 0 && html`<${StructurePanel} columns=${columns} tt=${tt} />`}

      ${!data && loading && html`<div class="mcsh-skel mcsh-dbb-skel mcsh-dbb-skel--grid" aria-hidden="true"></div>`}

      ${data && html`
        <div class=${`mcsh-table-wrap mcsh-dbb-grid${loading ? ' is-loading' : ''}`}>
          <table class="mcsh-table">
            <thead>
              <tr>
                <th class="mcsh-dbq-rowno" aria-label="#"></th>
                ${columns.map((col) => html`
                  <th key=${col.name} class=${`mcsh-dbb-th${col.kind === 'number' ? ' mcsh-dbq-cell--number' : ''}${sort === col.name ? ' is-sorted' : ''}`}>
                    <button type="button" class="mcsh-dbb-sort" onClick=${() => toggleSort(col.name)} title=${col.type}>
                      ${col.primary && html`<${Icon} name="key" size=${11} class="mcsh-dbb-keymark" />`}
                      <span>${col.name}</span>
                      ${sort === col.name && html`<${Icon} name=${direction === 'asc' ? 'chevron-up' : 'chevron-down'} size=${12} />`}
                    </button>
                  </th>
                `)}
                ${editable && html`<th class="mcsh-dbb-rowact"><span class="mcsh-sr-only">${tt('databases.browseRowActions')}</span></th>`}
              </tr>
            </thead>
            <tbody>
              ${rows.length === 0
                ? html`
                  <tr>
                    <td class="mcsh-dbq-cell mcsh-dbq-cell--empty" colspan=${columns.length + 1 + (editable ? 1 : 0)}>
                      ${search ? tt('databases.browseNoMatches', { search }) : tt('databases.browseNoRows')}
                    </td>
                  </tr>
                `
                : rows.map((row, r) => html`
                  <tr key=${r} class=${rowBusy === r ? 'is-busy' : ''}>
                    <td class="mcsh-dbq-rowno">${offset + r + 1}</td>
                    ${row.map((value, c) => {
                      const col = columns[c];
                      const isEditing = editing && editing.r === r && editing.c === c;
                      const canEdit = editable && col?.editable;
                      const cls = `mcsh-dbq-cell mcsh-dbb-cell${col?.kind === 'number' ? ' mcsh-dbq-cell--number' : ''}${canEdit ? ' is-editable' : ''}${isEditing ? ' is-editing' : ''}`;
                      if (isEditing) {
                        return html`
                          <td key=${c} class=${cls}>
                            <div class="mcsh-dbb-edit">
                              <input
                                maxlength="65536"
                                class="mcsh-input mcsh-dbb-cell-input"
                                value=${draft}
                                disabled=${saving}
                                autofocus
                                onInput=${(e) => setDraft(e.target.value)}
                                onKeyDown=${(e) => {
                                  if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
                                  if (e.key === 'Escape') { e.preventDefault(); setEditing(null); }
                                }}
                              />
                              ${col?.nullable && html`
                                <button type="button" class="mcsh-dbb-edit-null" disabled=${saving} title=${tt('databases.browseSetNull')} onClick=${() => commitEdit(true)}>NULL</button>
                              `}
                              <button type="button" class="mcsh-dbb-edit-ok" disabled=${saving} aria-label=${tt('databases.browseSave')} onClick=${() => commitEdit()}>
                                <${Icon} name="check" size=${14} />
                              </button>
                              <button type="button" class="mcsh-dbb-edit-cancel" disabled=${saving} aria-label=${tt('databases.cancel')} onClick=${() => setEditing(null)}>
                                <${Icon} name="x" size=${14} />
                              </button>
                            </div>
                          </td>
                        `;
                      }
                      const text = cellText(value);
                      return html`
                        <td
                          key=${c}
                          class=${cls}
                          title=${canEdit ? tt('databases.browseClickToEdit') : text}
                          tabindex=${canEdit ? 0 : undefined}
                          onClick=${canEdit ? () => startEdit(r, c) : undefined}
                          onKeyDown=${canEdit ? (e) => { if (e.key === 'Enter') startEdit(r, c); } : undefined}
                        >
                          ${value === null || value === undefined
                            ? html`<span class="mcsh-dbq-null">NULL</span>`
                            : text}
                        </td>
                      `;
                    })}
                    ${editable && html`
                      <td class="mcsh-dbb-rowact">
                        <button
                          type="button"
                          class="mcsh-dbb-rowdel"
                          disabled=${rowBusy === r}
                          aria-label=${tt('databases.browseDeleteRow')}
                          title=${tt('databases.browseDeleteRow')}
                          onClick=${() => deleteRow(r)}
                        >
                          <${Icon} name="trash" size=${14} />
                        </button>
                      </td>
                    `}
                  </tr>
                `)}
            </tbody>
          </table>
        </div>
        <${Pager}
          offset=${offset}
          count=${rows.length}
          total=${total}
          exact=${Boolean(data.total_exact)}
          tt=${tt}
          loading=${loading}
          onPrev=${() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
          onNext=${() => setOffset((o) => o + PAGE_SIZE)}
        />
        ${editable && html`<p class="mcsh-hint mcsh-dbb-tip">${tt('databases.browseEditHint')}</p>`}
      `}

      ${adding && html`
        <${AddRowModal}
          columns=${columns}
          tt=${tt}
          busy=${addBusy}
          error=${addError}
          errorDetail=${addErrorDetail}
          onClose=${() => setAdding(false)}
          onSubmit=${submitAdd}
        />
      `}
      ${confirmModal}
    </div>
  `;
}

// --- the browser ------------------------------------------------------------------

/**
 * @param {{ uuid: string, dbId: string, row: object|null, listLoading: boolean,
 *           tt: Function, view: 'browse'|'query', table?: string|null }} props
 */
export function DatabaseBrowser({ uuid, dbId, row, listLoading, tt, view = 'browse', table = null }) {
  const ready = Boolean(row) && String(row.status || 'ready') === 'ready';
  const missing = !listLoading && !row;
  // The tables a database holds are kept for the next visit. Until the list
  // names the database there is nothing to ask the daemon about.
  const found = useResource(
    `${uuid}:databases:${dbId}:tables${ready ? '' : ':wait'}`,
    () => (ready
      ? api.get(`portal/servers/${uuid}/databases/${dbId}/tables`).then((payload) => (Array.isArray(payload?.tables) ? payload.tables : []))
      : Promise.resolve(null)),
    { words: (err) => toolError(err, tt('databases.browseLoadFailed')) },
  );
  const tables = found.data;
  const tablesError = found.error;
  const tablesLoading = ready && tables == null && !tablesError;
  const reloadTables = found.reload;

  // Back from a table to the list: its row counts may have moved.
  const openTable = useRef(table);
  useEffect(() => {
    if (openTable.current && !table) reloadTables();
    openTable.current = table;
  }, [table]);

  const back = `/servers/${uuid}?tab=databases`;
  const tablesHref = browseHref(uuid, dbId);
  const sqlHref = queryHref(uuid, dbId);
  // An empty line keeps its height, so the name arriving does not push the page down.
  const subtitle = row ? `${row.username}@${hostLabel(row)}` : (listLoading ? '\u00a0' : tt('databases.queryNotFound'));

  return html`
    <div class="mcsh-db mcsh-dbb">
      <div class="mcsh-db-head">
        <div class="mcsh-db-head-copy">
          <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-dbq-back" href=${back} onClick=${go(back)}>
            <${Icon} name="chevron-left" size=${16} />
            ${tt('databases.queryBack')}
          </a>
          <span class="mcsh-db-mark"><${Icon} name="database" size=${20} /></span>
          <div class="mcsh-dbq-who">
            <h1 class="mcsh-h4">${row ? row.name : tt('databases.title')}</h1>
            <p class=${`mcsh-muted mcsh-sm${row ? ' mcsh-dbq-sub' : ''}`}>${subtitle}</p>
          </div>
        </div>
        <nav class="mcsh-adv-tabs mcsh-dbb-modes" role="tablist" aria-label=${tt('databases.browseModes')}>
          <a role="tab" href=${tablesHref} aria-selected=${view === 'browse' ? 'true' : 'false'} class=${view === 'browse' ? 'is-active' : ''} onClick=${go(tablesHref)}>
            <${Icon} name="grid" size=${14} />
            ${tt('databases.browseTables')}
          </a>
          <a role="tab" href=${sqlHref} aria-selected=${view === 'query' ? 'true' : 'false'} class=${view === 'query' ? 'is-active' : ''} onClick=${go(sqlHref)}>
            <${Icon} name="terminal" size=${14} />
            ${tt('databases.browseSql')}
          </a>
        </nav>
      </div>

      ${missing && html`
        <p class="mcsh-db-error">
          ${tt('databases.queryNotFound')}
          <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${back} onClick=${go(back)}>${tt('databases.queryBack')}</a>
        </p>
      `}
      ${row && !ready && html`<p class="mcsh-db-error">${tt('databases.queryNotReady')}</p>`}

      ${view === 'query'
        ? html`
          <${DatabaseQueryView}
            uuid=${uuid}
            dbId=${dbId}
            row=${row}
            listLoading=${listLoading}
            tables=${tables || []}
            tt=${tt}
          />
        `
        : table
          ? html`
            <${TableView}
              key=${table}
              uuid=${uuid}
              dbId=${dbId}
              table=${table}
              tt=${tt}
              onTableGone=${() => { reloadTables(); navigate(tablesHref); }}
            />
          `
          : ready && html`
            <${TablesList}
              tables=${tables}
              error=${tablesError}
              loading=${tablesLoading}
              onReload=${() => reloadTables()}
              hrefFor=${(name) => browseHref(uuid, dbId, name)}
              sqlHref=${sqlHref}
              tt=${tt}
            />
          `}
    </div>
  `;
}
