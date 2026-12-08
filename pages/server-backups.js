/**
 * Server backups: create, restore, lock, delete.
 *
 * The previous tab was a hidden stub: one-shot fetch, no status, no delete,
 * no lock, no free-tier gate, and restore fired on every row. This page
 * follows the same rules as the API: one in-flight job per server, failed
 * rows do not consume a slot, and the list keeps polling so a logout, a
 * second tab, or an API reboot cannot leave the customer staring at a
 * stale "pending" they can no longer act on.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { upgradeHref } from '../lib/upgrade-intent.js';
import { bytes, shortDate } from '../lib/format.js';
import { isFreeServer } from '../lib/server-power.js';
import { OverlayClose, leavingClass, useOverlay } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import { useResource, warm } from '../lib/panel-resource.js';
import { EntitlementLock, findEntitlement } from '../components/entitlement-lock.js';
import { allows } from '../lib/subusers.js';
import { ErrorState, Spinner, StatusPill, useConfirm } from '../components/ui.js';
import { showToast } from '../components/toast.js';
import {
  backupBytes,
  backupId,
  backupLabel,
  backupLimitOf,
  backupsAllowed,
  canDeleteBackup,
  defaultBackupName,
  isRestorable,
  isUnsettled,
  occupiesSlot,
  parseExcludes,
  statusOf,
} from '../lib/backups.js';

const html = htm.bind(h);

/**
 * Start a file download from a signed URL without leaving the page.
 *
 * The node answers with Content-Disposition: attachment, so a hidden frame
 * pointed at the URL saves the file; an expired or refused token renders its
 * error inside the frame instead of replacing the panel, which is what
 * `window.location.assign` did.
 */
function startDownload(url) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.display = 'none';
  frame.src = url;
  document.body.appendChild(frame);
  setTimeout(() => frame.remove(), 120000);
}


const POLL_MS = 5000;
const IDLE_POLL_MS = 20000;

/** What the Backups tab reads. */
export const backupsKey = (uuid) => `${uuid}:backups`;
export const loadBackups = (uuid) => api.get(`portal/servers/${uuid}/backups`)
  .then((data) => (Array.isArray(data) ? data : data?.backups || []));

/** Read the list ahead of the tab, so the first visit finds it. */
export function warmBackups(uuid) {
  return warm(backupsKey(uuid), () => loadBackups(uuid));
}

function channelName(uuid) {
  return uuid ? `coritan-backups:game:${uuid}` : '';
}

function announceChange(uuid) {
  const name = channelName(uuid);
  if (!name || typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(name);
    ch.postMessage({ type: 'changed' });
    ch.close();
  } catch {
    /* ignore */
  }
}

function BackupsHead({ tt, used, limit, actions }) {
  return html`
    <div class="mcsh-bk-head">
      <div class="mcsh-bk-head-copy">
        <span class="mcsh-bk-mark"><${Icon} name="archive" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('backups.title')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('backups.subtitle')}</p>
          ${Number(limit) > 0 && html`
            <p class="mcsh-muted mcsh-sm">${used} / ${limit}</p>
          `}
        </div>
      </div>
      ${actions}
    </div>
  `;
}

function CreateModal({ tt, busy, onClose, onSubmit }) {
  const [name, setName] = useState(defaultBackupName());
  const [keep, setKeep] = useState(false);
  const [excludes, setExcludes] = useState('');
  const { leaving, close } = useOverlay(onClose, { busy });

  function submit(e) {
    e?.preventDefault?.();
    if (busy) return;
    onSubmit({
      name: name.trim() || defaultBackupName(),
      is_locked: keep,
      ignored_files: parseExcludes(excludes),
    });
  }

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-db-modal-scrim', leaving)}
      onClick=${(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <form class="mcsh-db-modal" role="dialog" aria-modal="true" onSubmit=${submit}>
        <div class="mcsh-db-modal-head">
          <div class="mcsh-db-modal-head-main">
            <span class="mcsh-db-modal-mark mcsh-db-modal-mark--orange">
              <${Icon} name="archive" size=${20} />
            </span>
            <h2 class="mcsh-db-modal-title">${tt('backup.createTitle')}</h2>
          </div>
          <button type="button" class="mcsh-db-modal-close" onClick=${close} disabled=${busy}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-db-modal-body">
          <label class="mcsh-label" for="mcsh-bk-name">${tt('backup.backupName')}</label>
          <input
            id="mcsh-bk-name"
            class="mcsh-input"
            value=${name}
            maxlength="191"
            placeholder=${tt('backup.backupNamePlaceholder')}
            onInput=${(e) => setName(e.target.value)}
          />
          <label class="mcsh-bk-check">
            <input type="checkbox" checked=${keep} onChange=${(e) => setKeep(e.target.checked)} />
            <span>${tt('backup.lockBackup')}</span>
          </label>
          <label class="mcsh-label" for="mcsh-bk-ignore">${tt('backup.ignoredFilesLabel')}</label>
          <textarea
            maxlength="4096"
            id="mcsh-bk-ignore"
            class="mcsh-textarea"
            rows="3"
            placeholder=${'logs/\n*.tmp'}
            value=${excludes}
            onInput=${(e) => setExcludes(e.target.value)}
          ></textarea>
          <p class="mcsh-muted mcsh-sm">${tt('backup.ignoredFilesHelp')}</p>
        </div>
        <div class="mcsh-db-modal-foot">
          <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${close}>
            ${tt('databases.cancel')}
          </button>
          <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${busy}>
            ${busy ? tt('backup.creating') : tt('backup.createButton')}
          </button>
        </div>
      </form>
    </div>
    <//>
    <//>
  `;
}

export function BackupsTab({ uuid, server }) {
  const tt = useT('server');
  // A tab seen before draws its last list at once and asks again behind it. A
  // failed read keeps the list on screen; the error stands in for one only
  // when there is none.
  const found = useResource(backupsKey(uuid), () => loadBackups(uuid), { words: (err) => formatApiError(err) || '' });
  const rows = found.data ?? (found.error ? [] : null);
  const loadError = found.data ? '' : found.error;
  const [ops, setOps] = useState(() => new Set());
  const [creating, setCreating] = useState(false);
  const { confirm, modal } = useConfirm();

  const begin = (op) => setOps((s) => new Set(s).add(op));
  const end = (op) => setOps((s) => {
    const next = new Set(s);
    next.delete(op);
    return next;
  });
  const anyBusy = ops.size > 0;

  const reloadRef = useRef(found.reload);
  reloadRef.current = found.reload;
  const load = useCallback(() => reloadRef.current(), []);

  const loadRef = useRef(load);
  loadRef.current = load;

  const list = rows || [];
  const settling = list.some(isUnsettled);

  useEffect(() => {
    const ms = settling ? POLL_MS : IDLE_POLL_MS;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadRef.current({ silent: true });
    }, ms);
    return () => clearInterval(id);
  }, [settling]);

  useEffect(() => {
    function onVis() {
      if (document.visibilityState === 'visible') loadRef.current({ silent: true });
    }
    function onShow() {
      loadRef.current({ silent: true });
    }
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', onShow);
    window.addEventListener('online', onShow);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('online', onShow);
    };
  }, []);

  useEffect(() => {
    const name = channelName(uuid);
    if (!name || typeof BroadcastChannel === 'undefined') return undefined;
    let ch;
    try { ch = new BroadcastChannel(name); } catch { return undefined; }
    ch.onmessage = (ev) => {
      if (ev?.data?.type === 'changed') loadRef.current({ silent: true });
    };
    return () => ch.close();
  }, [uuid]);

  const entitlement = findEntitlement(server, 'backups');
  const allowed = backupsAllowed(server);
  // Creation is retired once snapshots are on (the API answers 410), so the
  // button goes rather than being disabled. Read from the snapshots
  // entitlement, which now carries the platform-wide switch, so one setting
  // moves this and the snapshots tab together.
  const canCreate = findEntitlement(server, 'snapshots')?.allowed === false
    && allows(server, 'backup.create');
  // A subuser sees the buttons their `backup.*` keys unlock, and none that
  // would answer 403. Lock and unlock ride the delete key, as on the API.
  const canRestore = allows(server, 'backup.restore');
  const canDelete = allows(server, 'backup.delete');
  const canDownload = allows(server, 'backup.download');
  const limit = backupLimitOf(server);
  const usedSlots = list.filter(occupiesSlot).length;
  const atLimit = Number(limit) > 0 && usedSlots >= Number(limit);
  const serverBusy = settling || anyBusy;

  async function create(draft) {
    begin('create');
    try {
      await api.post(`portal/servers/${uuid}/backups`, draft);
      showToast(tt('backups.started'), 'ok');
      setCreating(false);
      announceChange(uuid);
      await load({ silent: true });
    } catch (err) {
      showToast(formatApiError(err) || tt('backups.failedToCreate'), 'error');
    } finally {
      end('create');
    }
  }

  async function restore(backup) {
    if (!isRestorable(backup) || serverBusy) return;
    const ok = await confirm({
      title: tt('backup.restoreTitle'),
      body: `${tt('backup.restoreConfirm')} ${tt('backup.restoreServerNote')}`,
      confirmLabel: tt('backup.restoreButton'),
      danger: true,
    });
    if (!ok) return;
    begin('restore');
    try {
      await api.post(`portal/servers/${uuid}/backups/${backupId(backup)}/restore`, {});
      showToast(tt('backups.restoreSuccess'), 'ok');
      announceChange(uuid);
      await load({ silent: true });
    } catch (err) {
      showToast(formatApiError(err) || tt('backups.restoreFailed'), 'error');
    } finally {
      end('restore');
    }
  }

  async function remove(backup) {
    if (!canDeleteBackup(backup, { serverBusy, anyBusy })) return;
    const ok = await confirm({
      title: tt('backup.deleteTitle'),
      body: tt('backup.deleteWarning'),
      confirmLabel: tt('backup.deleteButton'),
      danger: true,
    });
    if (!ok) return;
    begin('delete');
    try {
      await api.delete(`portal/servers/${uuid}/backups/${backupId(backup)}`);
      announceChange(uuid);
      await load({ silent: true });
    } catch (err) {
      showToast(formatApiError(err) || tt('backups.failedToDelete'), 'error');
    } finally {
      end('delete');
    }
  }

  async function download(backup) {
    if (!isRestorable(backup)) return;
    const op = `download:${backupId(backup)}`;
    begin(op);
    try {
      // A short-lived signed URL: the archive streams from the node, never
      // through the API, so a multi-gigabyte world does not sit in a worker.
      const res = await api.get(`portal/servers/${uuid}/backups/${backupId(backup)}/download`);
      if (res?.url) startDownload(res.url);
      else showToast(tt('backups.failedToDownload'), 'error');
    } catch (err) {
      showToast(formatApiError(err) || tt('backups.failedToDownload'), 'error');
    } finally {
      end(op);
    }
  }

  async function toggleLock(backup) {
    if (isUnsettled(backup)) return;
    const op = `lock:${backupId(backup)}`;
    begin(op);
    try {
      await api.post(`portal/servers/${uuid}/backups/${backupId(backup)}/lock`, {});
      announceChange(uuid);
      await load({ silent: true });
    } catch (err) {
      showToast(formatApiError(err) || tt('backups.failedToToggleLock'), 'error');
    } finally {
      end(op);
    }
  }

  if (!allowed || isFreeServer(server)) {
    return html`
      <div class="mcsh-bk">
        <${BackupsHead} tt=${tt} used=${0} limit=${0} />
        <${EntitlementLock}
          entitlement=${entitlement}
          title=${tt('backups.freeTitle')}
          onUpgrade=${go(upgradeHref(uuid))}
        />
        ${!entitlement && html`
          <div class="mcsh-bk-free">
            <h3>${tt('backups.freeTitle')}</h3>
            <p>${tt('backups.freeDesc')}</p>
            <a class="mcsh-btn mcsh-btn-accent" href=${upgradeHref(uuid)} onClick=${go(upgradeHref(uuid))}>
              ${tt('backups.viewPlans')}
            </a>
          </div>
        `}
      </div>
    `;
  }

  const loading = rows === null;

  return html`
    ${modal}
    <div class="mcsh-bk">
      <${BackupsHead}
        tt=${tt}
        used=${usedSlots}
        limit=${limit}
        actions=${html`
          <div class="mcsh-bk-actions">
            <button
              type="button"
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              onClick=${() => load()}
            >${tt('backups.refresh')}</button>
            ${canCreate && html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                disabled=${serverBusy || atLimit || loading}
                onClick=${() => setCreating(true)}
              >
                ${ops.has('create') ? html`<${Spinner} size=${14} />` : html`<${Icon} name="plus" size=${13} />`}
                ${tt('backups.createBackup')}
              </button>
            `}
          </div>
        `}
      />

      ${/* The empty card below has its own button to the Snapshots tab, so the sentence stays for a list with backups in it. */ ''}
      ${(loading || loadError || list.length > 0 || canCreate) && html`
        <p class="mcsh-bk-pointer">
          ${tt('backups.snapshotsPointer')}
          ${' '}
          <a class="mcsh-link" href=${`/servers/${uuid}?tab=snapshots`} onClick=${go(`/servers/${uuid}?tab=snapshots`)}>${tt('backups.snapshotsPointerLink')}</a>
        </p>
      `}

      ${atLimit && html`<p class="mcsh-bk-note">${tt('backup.limitMessage')}</p>`}

      ${loadError && html`<${ErrorState} message=${loadError} onRetry=${() => load()} />`}

      ${loading && !loadError && html`<div class="mcsh-skel mcsh-bk-skel" aria-hidden="true"></div>`}

      ${!loading && !loadError && !list.length && html`
        <div class="mcsh-bk-empty">
          <${Icon} name="archive" size=${48} />
          <h3>${tt('backups.noBackupsYet')}</h3>
          <p>${canCreate ? tt('backups.noBackupsDesc') : tt('backups.replacedDesc')}</p>
          ${canCreate
            ? html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent"
                disabled=${serverBusy}
                onClick=${() => setCreating(true)}
              >${tt('backup.createFirst')}</button>
            `
            : html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent"
                onClick=${go(`/servers/${uuid}?tab=snapshots`)}
              >${tt('backups.goToSnapshots')}</button>
            `}
        </div>
      `}

      ${!loading && !loadError && list.length > 0 && html`
        <div class="mcsh-table-wrap">
          <table class="mcsh-table">
            <thead>
              <tr>
                <th>${tt('backup.backupName')}</th>
                <th>${tt('common:labels.status')}</th>
                <th>${tt('backups.size')}</th>
                <th>${tt('backups.created')}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${list.map((b) => {
                const id = backupId(b);
                const working = isUnsettled(b);
                const mutateBlocked = serverBusy || working;
                return html`
                  <tr key=${id} class=${working ? 'mcsh-bk-row--pending' : ''}>
                    <td>
                      <div class="mcsh-bk-name">
                        <span>${backupLabel(b)}</span>
                        ${Boolean(b.is_locked) && html`<span class="mcsh-bk-kept">${tt('backups.locked')}</span>`}
                      </div>
                    </td>
                    <td><${StatusPill} status=${b.status || 'unknown'} /></td>
                    <td class="mcsh-quiet">${working ? '—' : bytes(backupBytes(b))}</td>
                    <td class="mcsh-quiet mcsh-nowrap">${shortDate(b.created_at)}</td>
                    <td class="mcsh-right">
                      <div class="mcsh-bk-row-actions">
                        ${canRestore && html`
                          <button
                            type="button"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${mutateBlocked || !isRestorable(b)}
                            onClick=${() => restore(b)}
                          >${tt('backups.restore')}</button>
                        `}
                        ${canDownload && html`
                          <button
                            type="button"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${working || !isRestorable(b) || ops.has(`download:${id}`)}
                            onClick=${() => download(b)}
                          >${ops.has(`download:${id}`) ? tt('backups.downloading') : tt('backups.download')}</button>
                        `}
                        ${canDelete && html`
                          <button
                            type="button"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${working}
                            onClick=${() => toggleLock(b)}
                          >${b.is_locked ? tt('backups.unlock') : tt('backups.lock')}</button>
                          <button
                            type="button"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${!canDeleteBackup(b, { serverBusy, anyBusy })}
                            onClick=${() => remove(b)}
                          >${statusOf(b) === 'pending' ? tt('backup.cancel') : tt('backups.delete')}</button>
                        `}
                      </div>
                    </td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        </div>
      `}

      ${creating && html`
        <${CreateModal}
          tt=${tt}
          busy=${ops.has('create')}
          onClose=${() => setCreating(false)}
          onSubmit=${create}
        />
      `}
    </div>
  `;
}
