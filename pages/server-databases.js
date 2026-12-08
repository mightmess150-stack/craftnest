/**
 * Databases tab: MySQL/MariaDB for this server.
 *
 * Free servers get the dedicated upgrade page (`databases.freeTitle`), not
 * the empty list. Paid servers get header + Refresh + Create, cards with
 * host / user / remote / max connections, and kebab actions for connection,
 * rotate, and delete. Copy is `server.databases.*`.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { upgradeHref } from '../lib/upgrade-intent.js';
import { isFreeServer } from '../lib/server-power.js';
import { leavingClass, usePresence } from '../components/presence.js';
import { DbModal } from '../components/db-modal.js';
import { Field } from '../components/ui.js';
import { UnlockWithBoosts, findEntitlement } from '../components/entitlement-lock.js';
import { useResource, warm } from '../lib/panel-resource.js';
import {
  asDatabaseList,
  canCreateDatabase,
  canDeleteDatabase,
  canQueryDatabase,
  canRotateDatabase,
  canViewConnection,
  clearIdempotencyKey,
  connectionString,
  createIdempotencyKey,
  hostLabel,
  isUnsettled,
  sanitizeDatabaseName,
} from '../lib/databases.js';
import { DatabaseBrowser, browseHref, queryHref } from './server-database-browser.js';

const html = htm.bind(h);

export { browseHref, queryHref };

/** What the Databases tab (and the browser inside it) know about a server's databases. */
export const databasesKey = (uuid) => `${uuid}:databases`;
export const loadDatabases = (uuid) => api.get(`portal/servers/${uuid}/databases`).then(asDatabaseList);

/** Read the list ahead of the tab, so the first visit finds it. */
export function warmDatabases(uuid) {
  return warm(databasesKey(uuid), () => loadDatabases(uuid));
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function DatabasesHead({ tt, actions }) {
  return html`
    <div class="mcsh-db-head">
      <div class="mcsh-db-head-copy">
        <span class="mcsh-db-mark"><${Icon} name="database" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('databases.title')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('databases.subtitle')}</p>
        </div>
      </div>
      ${actions}
    </div>
  `;
}

function FreeDatabases({ tt, uuid, server }) {
  return html`
    <div class="mcsh-db mcsh-db-free">
      <${DatabasesHead} tt=${tt} />
      <div class="mcsh-db-free-card">
        <${Icon} name="database" size=${64} class="mcsh-db-free-icon" />
        <h3>${tt('databases.freeTitle')}</h3>
        <p>${tt('databases.freeDesc')}</p>
        <div class="mcsh-row mcsh-row--wrap mcsh-row--center">
          <a class="mcsh-btn mcsh-btn-accent" href=${upgradeHref(uuid)} onClick=${go(upgradeHref(uuid))}>
            ${tt('databases.viewPlans')}
          </a>
          <${UnlockWithBoosts} server=${server} entitlement=${findEntitlement(server, 'databases')} size="md" />
        </div>
      </div>
    </div>
  `;
}

function SecretField({ label, value, tt }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  return html`
    <${Field} label=${label}>
      <div class="mcsh-db-secret">
        <input
          class="mcsh-input mcsh-db-secret-input"
          type=${shown ? 'text' : 'password'}
          value=${value}
          readOnly=${true}
        />
        <div class="mcsh-db-secret-actions">
          <button type="button" class="mcsh-db-icon-btn" onClick=${() => setShown(!shown)}>
            <${Icon} name=${shown ? 'eye-off' : 'eye'} size=${16} />
          </button>
          <button
            type="button"
            class="mcsh-db-icon-btn"
            title=${tt('databases.copyPassword')}
            onClick=${async () => {
              const ok = await copyText(value);
              if (!ok) return;
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            ${copied
              ? html`<span class="mcsh-db-copied">${tt('databases.copied')}</span>`
              : html`<${Icon} name="copy" size=${16} />`}
          </button>
        </div>
      </div>
    <//>
  `;
}

function CreateModal({ tt, busy, error, onClose, onSubmit }) {
  const [name, setName] = useState('');
  const [remote, setRemote] = useState('%');
  return html`
    <${DbModal}
      title=${tt('databases.createTitle')}
      mark="database"
      markTone="orange"
      busy=${busy}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onClose}>
          ${tt('databases.cancel')}
        </button>
        <button
          type="submit"
          form="mcsh-db-create-form"
          class="mcsh-btn mcsh-btn-accent"
          disabled=${busy || !name.trim()}
        >
          ${busy ? tt('databases.creating') : tt('databases.createDatabase')}
        </button>
      `}
    >
      ${error && html`<p class="mcsh-db-form-error">${error}</p>`}
      <form
        id="mcsh-db-create-form"
        onSubmit=${(e) => {
          e.preventDefault();
          onSubmit(name, remote);
        }}
      >
        <${Field} label=${tt('databases.databaseName')} hint=${tt('databases.databaseNameHint')}>
          <input
            class="mcsh-input"
            maxlength="48"
            value=${name}
            placeholder="myapp"
            disabled=${busy}
            onInput=${(e) => setName(e.target.value)}
          />
        <//>
        <${Field} label=${tt('databases.remoteAccess')} hint=${tt('databases.remoteAccessHint')}>
          <input
            class="mcsh-input"
            maxlength="191"
            value=${remote}
            placeholder="%"
            disabled=${busy}
            onInput=${(e) => setRemote(e.target.value)}
          />
        <//>
        <div class="mcsh-db-warn">
          <${Icon} name="alert-triangle" size=${16} />
          <p>${tt('databases.passwordWarning')}</p>
        </div>
      </form>
    <//>
  `;
}

function CreatedModal({ tt, password, onClose }) {
  return html`
    <${DbModal} title=${tt('databases.createdTitle')} mark="database" markTone="orange" onClose=${onClose}>
      <div class="mcsh-db-ok">
        <${Icon} name="check-circle" size=${16} />
        <p>${tt('databases.createdSuccess')}</p>
      </div>
      <${SecretField} label=${tt('databases.dbPassword')} value=${password} tt=${tt} />
      <div class="mcsh-db-modal-foot mcsh-db-modal-foot--flush">
        <button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${onClose}>
          ${tt('databases.savedPassword')}
        </button>
      </div>
    <//>
  `;
}

function RotateModal({ tt, busy, error, password, onClose, onConfirm }) {
  if (password) {
    return html`
      <${DbModal}
        title=${tt('databases.rotateTitle')}
        mark="refresh-cw"
        markTone="yellow"
        onClose=${onClose}
      >
        <div class="mcsh-db-ok">
          <${Icon} name="check-circle" size=${16} />
          <p>${tt('databases.rotateSuccess')}</p>
        </div>
        <${SecretField} label=${tt('databases.newPassword')} value=${password} tt=${tt} />
        <div class="mcsh-db-modal-foot mcsh-db-modal-foot--flush">
          <button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${onClose}>
            ${tt('databases.savedPassword')}
          </button>
        </div>
      <//>
    `;
  }
  return html`
    <${DbModal}
      title=${tt('databases.rotateTitle')}
      mark="refresh-cw"
      markTone="yellow"
      busy=${busy}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onClose}>
          ${tt('databases.cancel')}
        </button>
        <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy} onClick=${onConfirm}>
          ${busy ? tt('databases.rotating') : tt('databases.rotateBtnLabel')}
        </button>
      `}
    >
      ${error && html`<p class="mcsh-db-form-error">${error}</p>`}
      <div class="mcsh-db-warn">
        <${Icon} name="alert-triangle" size=${16} />
        <div>
          <p class="mcsh-db-warn-title">${tt('databases.rotateImportant')}</p>
          <p>${tt('databases.rotateDesc')}</p>
        </div>
      </div>
      <p class="mcsh-db-rotate-copy">${tt('databases.rotateInstruction')}</p>
    <//>
  `;
}

function ConnectionModal({ tt, row, onClose }) {
  const value = connectionString(row);
  const [copied, setCopied] = useState(false);
  return html`
    <${DbModal}
      title=${tt('databases.connectionTitle')}
      mark="database"
      markTone="orange"
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose}>
          ${tt('databases.close')}
        </button>
      `}
    >
      <${Field} label=${tt('databases.connectionString')} hint=${tt('databases.connectionHint')}>
        <div class="mcsh-db-conn">
          <textarea class="mcsh-textarea mcsh-db-conn-text" rows="3" readOnly=${true} value=${value}></textarea>
          <button
            type="button"
            class="mcsh-db-conn-copy"
            title=${tt('databases.copyConnectionString')}
            onClick=${async () => {
              const ok = await copyText(value);
              if (!ok) return;
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            ${copied
              ? html`<span class="mcsh-db-copied">${tt('databases.copied')}</span>`
              : html`<${Icon} name="copy" size=${16} />`}
          </button>
        </div>
      <//>
    <//>
  `;
}

function DeleteModal({ tt, row, busy, error, onClose, onConfirm }) {
  return html`
    <${DbModal}
      title=${tt('databases.deleteTitle')}
      mark="trash"
      markTone="red"
      busy=${busy}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onClose}>
          ${tt('databases.cancel')}
        </button>
        <button type="button" class="mcsh-btn mcsh-db-delete-btn" disabled=${busy} onClick=${onConfirm}>
          <${Icon} name="trash" size=${16} />
          ${tt('databases.deleteDatabase')}
        </button>
      `}
    >
      ${error && html`<p class="mcsh-db-form-error">${error}</p>`}
      <p class="mcsh-db-delete-copy">
        ${tt('databases.deleteConfirm')}
        ${' '}
        <span class="mcsh-db-delete-name">"${row.name}"</span>?
      </p>
      <div class="mcsh-db-danger-box">
        <p>${tt('databases.deleteWarning')}</p>
      </div>
    <//>
  `;
}

function CopyValue({ value, copyKey, copied, onCopy }) {
  return html`
    <div class="mcsh-db-value-row">
      <p class="mcsh-db-value">${value}</p>
      <button type="button" class="mcsh-db-copy" onClick=${() => onCopy(copyKey, value)}>
        <${Icon} name=${copied === copyKey ? 'check' : 'copy'} size=${12} />
      </button>
    </div>
  `;
}

function statusLabel(tt, row) {
  const status = String(row?.status || 'ready').toLowerCase();
  if (status === 'provisioning') return tt('databases.statusCreating');
  if (status === 'deleting') return tt('databases.statusDeleting');
  if (status === 'rotating') return tt('databases.statusRotating');
  if (status === 'failed') return tt('databases.statusFailed');
  return tt('databases.statusReady');
}

function DatabaseCard({ row, server, uuid, tt, menuOpen, onMenu, onView, onRotate, onDelete, onReveal, onRetry, copied, onCopy }) {
  const menu = usePresence(menuOpen);
  const canView = canViewConnection(server);
  const canRotate = canRotateDatabase(server);
  const canDelete = canDeleteDatabase(server);
  const pending = isUnsettled(row);
  const failed = String(row.status || '') === 'failed';
  const showMenu = canView || canRotate || canDelete;
  // Only for a database that is there to open: while it is being created,
  // rotated or deleted the tools could only fail, and a failed one has no
  // schema behind it yet.
  // The Open button holds its place while a database is made, so the card does
  // not change shape when it is ready; it works only once there is a schema to open.
  const mayQuery = canQueryDatabase(server);
  const canQuery = mayQuery && !pending && !failed;
  const browser = browseHref(uuid, row.id);
  const editor = queryHref(uuid, row.id);
  return html`
    <article class=${`mcsh-db-card${pending ? ' mcsh-db-card--pending' : ''}${failed ? ' mcsh-db-card--failed' : ''}`}>
      <div class="mcsh-db-card-main">
        <div class="mcsh-db-icon"><${Icon} name="database" size=${22} /></div>
        <div class="mcsh-db-body">
          <h3 class="mcsh-db-name">
            ${row.name}
            <span class=${`mcsh-db-status mcsh-db-status--${row.status || 'ready'}`}>${statusLabel(tt, row)}</span>
          </h3>
          <div class="mcsh-db-meta">
            <div class="mcsh-db-field">
              <p class="mcsh-db-label">${tt('databases.host')}</p>
              <${CopyValue}
                value=${hostLabel(row)}
                copyKey=${`host-${row.id}`}
                copied=${copied}
                onCopy=${onCopy}
              />
            </div>
            <div class="mcsh-db-field">
              <p class="mcsh-db-label">${tt('databases.username')}</p>
              <${CopyValue}
                value=${row.username}
                copyKey=${`user-${row.id}`}
                copied=${copied}
                onCopy=${onCopy}
              />
            </div>
            <div class="mcsh-db-field">
              <p class="mcsh-db-label">${tt('databases.connectionsFrom')}</p>
              <p class="mcsh-db-value">${row.connections_from}</p>
            </div>
            <div class="mcsh-db-field">
              <p class="mcsh-db-label">${tt('databases.maxConnections')}</p>
              <p class="mcsh-db-value mcsh-db-value--plain">
                ${row.max_connections === 0 ? tt('databases.unlimited') : row.max_connections}
              </p>
            </div>
          </div>
        </div>
      </div>
      ${(showMenu || canQuery || mayQuery)
        && html`
          <div class="mcsh-db-card-side">
            ${mayQuery
              && html`
                <a
                  class="mcsh-btn mcsh-btn-accent mcsh-btn--sm mcsh-db-query"
                  href=${canQuery ? browser : undefined}
                  title=${tt('databases.openTitle')}
                  aria-disabled=${canQuery ? undefined : 'true'}
                  tabindex=${canQuery ? undefined : -1}
                  onClick=${canQuery ? go(browser) : (e) => e.preventDefault()}
                >
                  <${Icon} name="grid" size=${16} />
                  <span>${tt('databases.open')}</span>
                </a>
              `}
            ${showMenu
              && html`
                <div class="mcsh-db-card-menu">
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-db-kebab"
                    onClick=${() => onMenu(menuOpen ? null : row.id)}
                  >
                    <${Icon} name="more-horizontal" size=${16} />
                  </button>
                  ${menu.shown
                    && html`
                      <div class=${leavingClass('mcsh-db-menu', menu.leaving)}>
                        ${canQuery
                          && html`
                            <a class="mcsh-db-menu-item" href=${browser} onClick=${go(browser)}>
                              <${Icon} name="grid" size=${16} />
                              ${tt('databases.openTitle')}
                            </a>
                            <a class="mcsh-db-menu-item" href=${editor} onClick=${go(editor)}>
                              <${Icon} name="terminal" size=${16} />
                              ${tt('databases.queryOpen')}
                            </a>
                          `}
                        ${canView
                          && html`
                            <button type="button" class="mcsh-db-menu-item" onClick=${() => onView(row)}>
                              <${Icon} name="copy" size=${16} />
                              ${tt('databases.viewConnection')}
                            </button>
                          `}
                        ${canView
                          && html`
                            <button type="button" class="mcsh-db-menu-item" disabled=${pending} onClick=${() => onReveal(row)}>
                              <${Icon} name="eye" size=${16} />
                              ${tt('databases.showPassword')}
                            </button>
                          `}
                        ${failed && canCreateDatabase(server)
                          && html`
                            <button type="button" class="mcsh-db-menu-item" onClick=${() => onRetry(row)}>
                              <${Icon} name="refresh-cw" size=${16} />
                              ${tt('databases.retry')}
                            </button>
                          `}
                        ${canRotate
                          && html`
                            <button type="button" class="mcsh-db-menu-item" disabled=${pending || failed} onClick=${() => onRotate(row)}>
                              <${Icon} name="refresh-cw" size=${16} />
                              ${tt('databases.rotatePassword')}
                            </button>
                          `}
                        ${canDelete
                          && html`
                            <button type="button" class="mcsh-db-menu-item mcsh-db-menu-item--danger" disabled=${String(row.status || '') === 'deleting'} onClick=${() => onDelete(row)}>
                              <${Icon} name="trash" size=${16} />
                              ${tt('databases.deleteDatabase')}
                            </button>
                          `}
                      </div>
                    `}
                </div>
              `}
          </div>
        `}
    </article>
  `;
}

/**
 * `view`, `dbId` and `table` come off the URL (`?view=browse&db=<id>[&table=<name>]`,
 * `?view=query&db=<id>`): the database browser and the SQL editor are places
 * inside this tab, so a refresh or a shared link lands on them.
 */
export function DatabasesTab({ uuid, server, view = null, dbId = null, table = null }) {
  const tt = useT('server');
  const tc = useT('common');
  const [modal, setModal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [menuId, setMenuId] = useState(null);
  const [copied, setCopied] = useState('');

  // A tab seen before draws its last answer at once and asks again behind it.
  // A free server whose plan withholds databases has none and is never asked.
  // Boosts can lift that: the entitlement then allows them and names the limit.
  const databasesEntitlement = findEntitlement(server, 'databases');
  const free = isFreeServer(server) && databasesEntitlement?.allowed !== true;
  const boostLimit = isFreeServer(server) && databasesEntitlement?.allowed === true
    ? Number(databasesEntitlement.limit) || 0
    : 0;
  const list = useResource(
    free ? `${databasesKey(uuid)}:free` : databasesKey(uuid),
    () => (free ? Promise.resolve([]) : loadDatabases(uuid)),
    { words: (err) => formatApiError(err) || '' },
  );
  // A failed read keeps the last list on screen; the error stands in for a list only when there is none.
  const loadError = list.data == null ? list.error : '';
  const items = list.data ?? (loadError ? [] : null);
  const reloadRef = useRef(list.reload);
  reloadRef.current = list.reload;
  const reload = () => reloadRef.current();

  useEffect(() => {
    if (!items || !items.some(isUnsettled)) return undefined;
    const timer = setInterval(() => reloadRef.current(), 2500);
    return () => clearInterval(timer);
  }, [items]);

  useEffect(() => {
    if (!uuid) return undefined;
    const onVis = () => {
      if (document.visibilityState === 'visible') reloadRef.current();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, [uuid]);

  useEffect(() => {
    if (menuId == null) return undefined;
    const onDoc = (e) => {
      if (!e.target.closest?.('.mcsh-db-card-menu')) setMenuId(null);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [menuId]);

  useEffect(() => {
    if (!modal) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) closeModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, busy]);

  function closeModal() {
    setModal(null);
    setFormError('');
    setBusy(false);
  }

  async function onCopy(key, value) {
    const ok = await copyText(value);
    if (!ok) return;
    setCopied(key);
    setTimeout(() => setCopied((cur) => (cur === key ? '' : cur)), 1500);
  }

  async function submitCreate(name, remote) {
    const suffix = sanitizeDatabaseName(name);
    if (!suffix) {
      setFormError(tt('databases.createFailed'));
      return;
    }
    setBusy(true);
    setFormError('');
    const idempotencyKey = createIdempotencyKey(uuid, suffix);
    try {
      const result = await api.post(
        `portal/servers/${uuid}/databases`,
        {
          database: suffix,
          remote: String(remote || '').trim() || '%',
          idempotency_key: idempotencyKey,
        },
        { headers: { 'Idempotency-Key': idempotencyKey } },
      );
      clearIdempotencyKey(uuid, suffix);
      reload();
      setModal({ type: 'created', password: result?.password || '' });
    } catch (err) {
      setFormError(formatApiError(err) || tt('databases.createFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function submitReveal(row) {
    setBusy(true);
    setFormError('');
    try {
      const result = await api.get(`portal/servers/${uuid}/databases/${row.id}/credentials`);
      setModal({ type: 'created', password: result?.password || '' });
    } catch (err) {
      setFormError(formatApiError(err) || tt('databases.revealFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function submitRetry(row) {
    setBusy(true);
    setFormError('');
    try {
      const result = await api.post(`portal/servers/${uuid}/databases/${row.id}/retry`, {});
      reload();
      if (result?.password) setModal({ type: 'created', password: result.password });
      else setMenuId(null);
    } catch (err) {
      setFormError(formatApiError(err) || tt('databases.retryFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function submitRotate(id) {
    setBusy(true);
    setFormError('');
    try {
      const result = await api.post(`portal/servers/${uuid}/databases/${id}/rotate-password`, {});
      setModal({ type: 'rotated', password: result?.password || '' });
    } catch (err) {
      setFormError(formatApiError(err) || tt('databases.rotateFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function submitDelete(row) {
    setBusy(true);
    setFormError('');
    try {
      try {
        await api.delete(`portal/servers/${uuid}/databases/${row.id}`);
      } catch (err) {
        if (err?.status !== 404) throw err;
      }
      closeModal();
      reload();
    } catch (err) {
      setFormError(formatApiError(err) || tt('databases.deleteFailed'));
    } finally {
      setBusy(false);
    }
  }

  if (!server) {
    return html`<div class="mcsh-db"><div class="mcsh-skel mcsh-db-skel" aria-hidden="true"></div></div>`;
  }

  if (free) {
    return html`<${FreeDatabases} tt=${tt} uuid=${uuid} server=${server} />`;
  }

  // The list keeps loading underneath so the browser's header knows the
  // database's name and user, and so Back lands on a warm list.
  if ((view === 'browse' || view === 'query') && dbId != null && dbId !== '' && canQueryDatabase(server)) {
    const row = (items || []).find((r) => String(r.id) === String(dbId)) || null;
    return html`
      <${DatabaseBrowser}
        uuid=${uuid}
        dbId=${String(dbId)}
        row=${row}
        listLoading=${items === null}
        view=${view}
        table=${table || null}
        tt=${tt}
      />
    `;
  }

  const atBoostLimit = boostLimit > 0 && items != null && items.length >= boostLimit;
  const canCreate = canCreateDatabase(server) && !atBoostLimit;
  const loading = items === null;
  const empty = !loading && !loadError && items.length === 0;

  const actions = html`
    <div class="mcsh-db-actions">
      <button
        type="button"
        class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-db-refresh"
        disabled=${loading}
        onClick=${reload}
      >
        <${Icon} name="refresh-cw" size=${16} class=${loading ? 'mcsh-db-spin' : ''} />
        ${tt('databases.refresh')}
      </button>
      ${canCreate
        && html`
          <button
            type="button"
            class="mcsh-btn mcsh-btn-accent mcsh-btn--sm mcsh-db-create"
            onClick=${() => {
              setFormError('');
              setModal({ type: 'create' });
            }}
          >
            <${Icon} name="plus" size=${16} />
            ${tt('databases.createDatabase')}
          </button>
        `}
    </div>
  `;

  return html`
    <div class="mcsh-db">
      <${DatabasesHead} tt=${tt} actions=${actions} />
      ${boostLimit > 0
        && html`
          <p class="mcsh-muted mcsh-sm" data-source="boost">
            ${databasesEntitlement.summary}
            ${items != null && ` ${tc('boostUnlock.databasesInUse', { used: items.length, limit: boostLimit })}`}
          </p>
        `}
      ${loadError
        && html`
          <p class="mcsh-db-error">
            ${loadError}
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${reload}>
              ${tt('databases.refresh')}
            </button>
          </p>
        `}
      ${loading
        && html`
          <div class="mcsh-db-list" aria-busy="true">
            <div class="mcsh-skel mcsh-db-skel" aria-hidden="true"></div>
          </div>
        `}
      ${empty
        && html`
          <div class="mcsh-db-empty">
            <${Icon} name="database" size=${64} class="mcsh-db-empty-icon" />
            <h3>${tt('databases.noDatabases')}</h3>
            <p>${tt('databases.noDatabasesDesc')}</p>
            ${canCreate
              && html`
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-accent mcsh-db-create"
                  onClick=${() => {
                    setFormError('');
                    setModal({ type: 'create' });
                  }}
                >
                  <${Icon} name="plus" size=${16} />
                  ${tt('databases.createFirstDatabase')}
                </button>
              `}
          </div>
        `}
      ${!loading && items && items.length > 0
        && html`
          <div class="mcsh-db-list">
            ${items.map(
              (row) => html`
                <${DatabaseCard}
                  key=${row.id}
                  row=${row}
                  server=${server}
                  uuid=${uuid}
                  tt=${tt}
                  menuOpen=${menuId === row.id}
                  onMenu=${setMenuId}
                  onView=${(db) => {
                    setMenuId(null);
                    setModal({ type: 'connection', row: db });
                  }}
                  onRotate=${(db) => {
                    setMenuId(null);
                    setFormError('');
                    setModal({ type: 'rotate', id: db.id });
                  }}
                  onReveal=${(db) => {
                    setMenuId(null);
                    setFormError('');
                    submitReveal(db);
                  }}
                  onRetry=${(db) => {
                    setMenuId(null);
                    setFormError('');
                    submitRetry(db);
                  }}
                  onDelete=${(db) => {
                    setMenuId(null);
                    setFormError('');
                    setModal({ type: 'delete', row: db });
                  }}
                  copied=${copied}
                  onCopy=${onCopy}
                />
              `,
            )}
          </div>
        `}
      ${modal?.type === 'create'
        && html`
          <${CreateModal}
            tt=${tt}
            busy=${busy}
            error=${formError}
            onClose=${closeModal}
            onSubmit=${submitCreate}
          />
        `}
      ${modal?.type === 'created'
        && html`<${CreatedModal} tt=${tt} password=${modal.password} onClose=${closeModal} />`}
      ${modal?.type === 'rotate'
        && html`
          <${RotateModal}
            tt=${tt}
            busy=${busy}
            error=${formError}
            password=""
            onClose=${closeModal}
            onConfirm=${() => submitRotate(modal.id)}
          />
        `}
      ${modal?.type === 'rotated'
        && html`
          <${RotateModal}
            tt=${tt}
            busy=${false}
            error=""
            password=${modal.password}
            onClose=${closeModal}
            onConfirm=${() => {}}
          />
        `}
      ${modal?.type === 'connection'
        && html`<${ConnectionModal} tt=${tt} row=${modal.row} onClose=${closeModal} />`}
      ${modal?.type === 'delete'
        && html`
          <${DeleteModal}
            tt=${tt}
            row=${modal.row}
            busy=${busy}
            error=${formError}
            onClose=${closeModal}
            onConfirm=${() => submitDelete(modal.row)}
          />
        `}
    </div>
  `;
}
