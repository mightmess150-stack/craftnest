/**
 * Installed addons for one kind: what is in the folder the server loads from,
 * with marketplace installs recognised and hand-uploaded files listed as
 * plain files.
 *
 * Rows can be switched off (renamed to `.disabled`), updated when a newer
 * compatible build exists, or removed. Records whose file is gone are shown
 * separately so they can be forgotten.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { bytes } from '../lib/format.js';
import { useGlide } from '../lib/panel-glide.js';
import { fetchInto, useResource, warm } from '../lib/panel-resource.js';
import { rememberSoftwareJob } from '../lib/software-jobs.js';
import { EmptyState, useConfirm } from './ui.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

const FALLBACK_ICON = '/assets/images/resource_icon.png';

function block(data, kind) {
  const found = data?.kinds?.[kind];
  return {
    items: Array.isArray(found?.items) ? found.items : [],
    missing: Array.isArray(found?.missing) ? found.missing : [],
    directory: found?.directory || '',
  };
}

/**
 * What is in the folder a kind loads from. Another tab, or the file manager,
 * can change it, so an answer counts as current for five seconds only.
 */
export const addonInventoryKey = (uuid, kind) => `${uuid}:addons:${kind}`;
const INVENTORY_TTL_MS = 5000;

function loadInventory(uuid, kind) {
  return api.get(`portal/servers/${uuid}/software/addons`, { query: { kind } }).then((data) => block(data, kind));
}

/** Read the folder ahead of the Installed view, so pressing it shows no wait. */
export function warmAddonInventory(uuid, kind) {
  return warm(addonInventoryKey(uuid, kind), () => loadInventory(uuid, kind), INVENTORY_TTL_MS);
}

/** Read the folder again now, after an install: the Installed view then draws the new list. */
export function refreshAddonInventory(uuid, kind) {
  return fetchInto(addonInventoryKey(uuid, kind), () => loadInventory(uuid, kind), { force: true }).catch(() => null);
}

export function AddonInventory({ uuid, kind, refreshKey = 0, onChanged }) {
  const tt = useT('server');
  const { confirm, modal } = useConfirm();
  const [updates, setUpdates] = useState(null);
  const [checking, setChecking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyPath, setBusyPath] = useState('');
  const { data: inventory, error: readError, reload } = useResource(
    addonInventoryKey(uuid, kind),
    () => loadInventory(uuid, kind),
    { words: (err) => formatApiError(err) || tt('addons.readError'), ttl: INVENTORY_TTL_MS },
  );
  const loading = !inventory && !readError;
  const error = readError;
  // Checking for updates, switching a row off and removing one change what is
  // under the press; the list slides to its new shape instead of jumping.
  useGlide({ root: '.mcsh-ai' });

  async function load() {
    setRefreshing(true);
    try {
      await reload();
    } finally {
      setRefreshing(false);
    }
  }

  const seen = useRef(refreshKey);
  useEffect(() => {
    if (seen.current === refreshKey) return;
    seen.current = refreshKey;
    reload();
  }, [refreshKey]);

  async function checkUpdates() {
    setChecking(true);
    try {
      const data = await api.get(`portal/servers/${uuid}/software/updates`, {
        query: { kind, include_current: '1' },
      });
      const list = Array.isArray(data?.updates) ? data.updates : [];
      setUpdates(Object.fromEntries(list.map((row) => [row.record_uuid, row])));
    } catch (err) {
      showToast(formatApiError(err) || tt('addons.actionFailed'), 'error');
    } finally {
      setChecking(false);
    }
  }

  async function afterChange() {
    await load();
    onChanged?.();
  }

  async function toggle(row) {
    setBusyPath(row.path);
    try {
      const result = await api.post(`portal/servers/${uuid}/software/addons/toggle`, {
        path: row.path,
        enabled: !row.enabled,
      });
      showToast(
        result?.enabled ? tt('addons.enabled', { name: row.name }) : tt('addons.disabledToast', { name: row.name }),
        'ok',
      );
      await afterChange();
    } catch (err) {
      showToast(formatApiError(err) || tt('addons.actionFailed'), 'error');
    } finally {
      setBusyPath('');
    }
  }

  async function update(row) {
    const pending = updates?.[row.record_uuid];
    setBusyPath(row.path);
    try {
      const job = await api.post(
        `portal/servers/${uuid}/software/${encodeURIComponent(row.record_uuid)}/update`,
        pending?.latest_version ? { version: pending.latest_version } : {},
      );
      rememberSoftwareJob(uuid, job);
      showToast(tt('addons.updateQueued', { name: row.name }), 'ok');
      setUpdates((prev) => {
        if (!prev) return prev;
        const next = { ...prev };
        delete next[row.record_uuid];
        return next;
      });
      onChanged?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('addons.actionFailed'), 'error');
    } finally {
      setBusyPath('');
    }
  }

  async function remove(row) {
    const ok = await confirm({
      title: row.missing ? tt('addons.forgetTitle') : tt('addons.removeTitle', { name: row.name || row.identifier }),
      body: row.missing
        ? tt('addons.forgetBody', { name: row.name || row.identifier })
        : tt('addons.removeBody', { path: row.path || row.install_path }),
      confirmLabel: row.missing ? tt('addons.forget') : row.tracked ? tt('addons.uninstall') : tt('addons.remove'),
      danger: true,
    });
    if (!ok) return;
    setBusyPath(row.path || row.record_uuid);
    try {
      if (row.missing && row.record_uuid) {
        await api.delete(`portal/servers/${uuid}/software/addons/records/${encodeURIComponent(row.record_uuid)}`);
        showToast(tt('addons.forgotten'), 'ok');
      } else {
        await api.post(`portal/servers/${uuid}/software/addons/remove`, { path: row.path });
        showToast(row.tracked ? tt('addons.uninstalled') : tt('addons.removed'), 'ok');
      }
      await afterChange();
    } catch (err) {
      showToast(formatApiError(err) || tt('addons.actionFailed'), 'error');
    } finally {
      setBusyPath('');
    }
  }

  const items = inventory?.items || [];
  const missing = inventory?.missing || [];
  const tracked = items.some((row) => row.tracked);
  const available = updates ? Object.values(updates).filter((row) => row.update_available).length : 0;

  return html`
    <div class="mcsh-ai">
      <div class="mcsh-ai-bar">
        <span class="mcsh-ai-count">
          ${inventory && tt('addons.installedCount', { count: items.length })}
          ${inventory?.directory && html`<code class="mcsh-ai-dir">${inventory.directory}</code>`}
        </span>
        <span class="mcsh-ai-actions">
          <span class="mcsh-ai-status">
            ${updates && html`
              <span class=${available ? 'mcsh-pl-badge mcsh-pl-badge--ok' : 'mcsh-pl-pill'}>
                ${available ? tt('addons.updatesAvailable', { count: available }) : tt('addons.upToDate')}
              </span>
            `}
          </span>
          <button
            type="button"
            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
            disabled=${checking || loading || !tracked}
            onClick=${checkUpdates}
          >
            <${Icon} name=${checking ? 'loader' : 'download'} size=${14} class=${checking ? 'mcsh-pl-spin' : ''} />
            ${checking ? tt('addons.checking') : tt('addons.checkUpdates')}
          </button>
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${loading || refreshing} onClick=${load}>
            ${tt('addons.refresh')}
          </button>
        </span>
      </div>

      ${error && html`<div class="mcsh-alert mcsh-alert--warn">${error}</div>`}

      ${loading
        ? html`
            <ul class="mcsh-ai-list" aria-hidden="true">
              ${[0, 1, 2].map((i) => html`<li key=${i} class="mcsh-skel mcsh-ai-skel"></li>`)}
            </ul>
          `
        : items.length === 0 && missing.length === 0
          ? html`
              <${EmptyState} title=${tt('addons.empty')}>
                ${tt('addons.emptyDesc')}
              <//>
            `
          : html`
              <ul class="mcsh-ai-list">
                ${items.map((row) => {
                  const pending = row.record_uuid ? updates?.[row.record_uuid] : null;
                  const busy = busyPath === row.path;
                  return html`
                    <li key=${row.path} class=${row.enabled ? 'mcsh-ai-row' : 'mcsh-ai-row mcsh-ai-row--off'}>
                      <span class="mcsh-pl-card-icon mcsh-ai-icon">
                        <img src=${row.icon_url || FALLBACK_ICON} alt=${row.name || ''} loading="lazy" />
                      </span>
                      <span class="mcsh-ai-body">
                        <span class="mcsh-pl-card-name">
                          <span title=${row.filename}>${row.name}</span>
                          ${(row.version_name || row.version)
                            && html`<span class="mcsh-pl-pill">${row.version_name || row.version}</span>`}
                          ${!row.enabled && html`<span class="mcsh-pl-badge mcsh-pl-badge--premium">${tt('addons.disabled')}</span>`}
                          ${row.directory && html`<span class="mcsh-pl-badge mcsh-pl-badge--external">${tt('addons.folder')}</span>`}
                          ${!row.tracked
                            && html`<span class="mcsh-pl-badge mcsh-pl-badge--external" title=${tt('addons.uploadedHint')}>${tt('addons.uploaded')}</span>`}
                          ${pending?.update_available
                            && html`
                              <span class="mcsh-pl-badge mcsh-pl-badge--ok">
                                ${tt('addons.updateTo', { version: pending.latest?.name || pending.latest_version })}
                              </span>
                            `}
                        </span>
                        <span class="mcsh-ai-meta">
                          ${[row.source_name, row.filename, row.size_bytes > 0 ? bytes(row.size_bytes) : '']
                            .filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span class="mcsh-ai-buttons">
                        ${pending?.update_available
                          && html`
                            <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy} onClick=${() => update(row)}>
                              ${tt('addons.update')}
                            </button>
                          `}
                        ${row.can_toggle
                          && html`
                            <button
                              type="button"
                              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                              disabled=${busy}
                              title=${row.enabled ? tt('addons.disableHint') : tt('addons.enableHint')}
                              onClick=${() => toggle(row)}
                            >
                              ${busy ? tt('addons.working') : row.enabled ? tt('addons.disable') : tt('addons.enable')}
                            </button>
                          `}
                        <button
                          type="button"
                          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-ai-remove"
                          disabled=${busy}
                          aria-label=${row.tracked ? tt('addons.uninstall') : tt('addons.remove')}
                          onClick=${() => remove(row)}
                        >
                          <${Icon} name="trash" size=${14} />
                          ${row.tracked ? tt('addons.uninstall') : tt('addons.remove')}
                        </button>
                      </span>
                    </li>
                  `;
                })}
              </ul>
            `}

      ${missing.length > 0
        && html`
          <div class="mcsh-alert mcsh-alert--warn mcsh-ai-missing">
            <strong>${tt('addons.missingTitle')}</strong>
            <p>${tt('addons.missingDesc')}</p>
            <ul class="mcsh-ai-list">
              ${missing.map((row) => html`
                <li key=${row.record_uuid} class="mcsh-ai-row mcsh-ai-row--off">
                  <span class="mcsh-ai-body">
                    <span class="mcsh-pl-card-name">${row.name || row.identifier}</span>
                    <span class="mcsh-ai-meta">${row.path || row.install_path}</span>
                  </span>
                  <span class="mcsh-ai-buttons">
                    <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busyPath === row.record_uuid} onClick=${() => remove(row)}>
                      ${tt('addons.forget')}
                    </button>
                  </span>
                </li>
              `)}
            </ul>
          </div>
        `}

      <p class="mcsh-ai-note">${tt('addons.restartNote')}</p>
      ${modal}
    </div>
  `;
}

/** Browse / Installed switch shared by the plugin, mod and datapack tabs. */
export function InventoryViewSwitch({ view, onView, count }) {
  const tt = useT('server');
  return html`
    <div class="mcsh-ai-switch" role="tablist">
      <button
        type="button"
        role="tab"
        aria-selected=${view === 'browse'}
        class=${view === 'browse' ? 'mcsh-ai-switch-btn mcsh-ai-switch-btn--on' : 'mcsh-ai-switch-btn'}
        onClick=${() => onView('browse')}
      >
        <${Icon} name="search" size=${14} />
        ${tt('addons.viewBrowse')}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected=${view === 'installed'}
        class=${view === 'installed' ? 'mcsh-ai-switch-btn mcsh-ai-switch-btn--on' : 'mcsh-ai-switch-btn'}
        onClick=${() => onView('installed')}
      >
        <${Icon} name="check" size=${14} />
        ${tt('addons.viewInstalled')}
        ${Number.isFinite(count) && count > 0 && html`<span class="mcsh-pl-pill">${count}</span>`}
      </button>
    </div>
  `;
}
