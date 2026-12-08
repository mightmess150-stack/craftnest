/**
 * Add-Ons tab for a Bedrock Dedicated Server.
 *
 * Installed: the packs in behavior_packs/ and resource_packs/, each switched on
 * or off in the world's activation list, plus imports from a file already on
 * the server or from a link, the texturepack-required switch, and the
 * recovery card (disable every pack) for a world a pack has stopped from
 * loading. Browse: CurseForge's Bedrock Add-Ons and Resource Packs through the
 * shared marketplace page in embedded mode.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { bytes } from '../lib/format.js';
import {
  isJobSuccess,
  listActiveSoftwareJobs,
  pollSoftwareJob,
  rememberSoftwareJob,
} from '../lib/software-jobs.js';
import { useConfirm } from '../components/ui.js';
import { fetchInto, useResource, warm } from '../lib/panel-resource.js';
import { Select } from '../components/select.js';
import { InventoryViewSwitch } from '../components/addon-inventory.js';
import { JobProgress } from '../components/job-progress.js';
import { showToast } from '../components/toast.js';
import { ModsTab } from './server-mods.js';
import { ManagementBanner } from '../components/addon-inline.js';

const html = htm.bind(h);

export const BEDROCK_ADDON_LABELS = {
  title: 'serverDetail.tabBedrockAddons',
  subtitle: 'bedrockAddons.subtitle',
  searchPlaceholder: 'bedrockAddons.searchAddons',
  loading: 'bedrockAddons.loading',
  noneFound: 'bedrockAddons.noneFound',
  noneDesc: 'bedrockAddons.noneDesc',
  installTitle: 'bedrockAddons.installTitle',
  installDesc: 'bedrockAddons.installDesc',
  installButton: 'bedrockAddons.install',
  installSuccess: 'bedrockAddons.installSuccess',
  installFailed: 'bedrockAddons.installFailed',
  creditHref: 'https://www.curseforge.com/minecraft-bedrock',
  creditHost: 'curseforge.com',
};

export const BEDROCK_RP_LABELS = {
  ...BEDROCK_ADDON_LABELS,
  searchPlaceholder: 'bedrockAddons.searchResourcePacks',
};

const PACK_TYPES = ['behavior', 'resources'];

function PackRow({ pack, tt, busy, onToggle, onRemove }) {
  return html`
    <li class=${pack.active ? 'mcsh-ai-row' : 'mcsh-ai-row mcsh-ai-row--off'}>
      <span class="mcsh-rpk-icon mcsh-ai-icon">
        ${pack.icon_url
          ? html`<img src=${pack.icon_url} alt="" loading="lazy" />`
          : html`<span class="mcsh-rpk-icon-fallback">${String(pack.name || '?').slice(0, 1).toUpperCase()}</span>`}
      </span>
      <span class="mcsh-ai-body">
        <span class="mcsh-pl-card-name">
          <span title=${pack.folder}>${pack.name}</span>
          ${pack.version_string && html`<span class="mcsh-pl-pill">${pack.version_string}</span>`}
          ${pack.active
            ? html`<span class="mcsh-pl-badge mcsh-pl-badge--ok">${tt('bedrockAddons.active')}</span>`
            : html`<span class="mcsh-pl-badge mcsh-pl-badge--premium">${tt('bedrockAddons.inactive')}</span>`}
          ${pack.has_scripts && html`<span class="mcsh-pl-badge mcsh-pl-badge--external" title=${tt('bedrockAddons.scriptsHint')}>${tt('bedrockAddons.scripts')}</span>`}
          ${pack.tracked && pack.source_name && html`<span class="mcsh-pl-badge mcsh-pl-badge--external">${pack.source_name}</span>`}
        </span>
        <span class="mcsh-ai-meta" title=${pack.description || ''}>
          ${[pack.description, pack.folder].filter(Boolean).join(' · ')}
        </span>
      </span>
      <span class="mcsh-ai-buttons">
        <button
          type="button"
          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
          disabled=${busy}
          title=${pack.active ? tt('bedrockAddons.deactivateHint') : tt('bedrockAddons.activateHint')}
          onClick=${() => onToggle(pack)}
        >
          ${busy ? tt('addons.working') : pack.active ? tt('bedrockAddons.deactivate') : tt('bedrockAddons.activate')}
        </button>
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-ai-remove" disabled=${busy} onClick=${() => onRemove(pack)}>
          <${Icon} name="trash" size=${14} />
          ${tt('addons.remove')}
        </button>
      </span>
    </li>
  `;
}

const bedrockPacksKey = (uuid) => `${uuid}:bedrock-packs`;
const loadBedrockPacks = (uuid) => api.get(`portal/servers/${uuid}/software/bedrock/packs`);

export function BedrockPacks({ uuid, refreshKey = 0, onChanged }) {
  const tt = useT('server');
  const { confirm, modal } = useConfirm();
  // The packs and the link source are read through the panel's cache: a visit
  // after the first draws them at once, and a change asks again without
  // taking the lists off the screen.
  const packsRes = useResource(
    bedrockPacksKey(uuid),
    () => loadBedrockPacks(uuid),
    { words: (err) => formatApiError(err) || tt('bedrockAddons.readError'), ttl: 5000 },
  );
  const data = packsRes.data;
  const setData = packsRes.setData;
  const [refreshing, setRefreshing] = useState(false);
  const loading = !data && !packsRes.error;
  const error = data ? '' : packsRes.error;
  const [busyId, setBusyId] = useState('');
  const [job, setJob] = useState(null);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkKind, setLinkKind] = useState('bedrock_addon');
  const sourcesRes = useResource(
    `${uuid}:software:sources-raw:bedrock_addon`,
    () => api
      .get(`portal/servers/${uuid}/software/sources`, { query: { kind: 'bedrock_addon' } })
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : Array.isArray(rows?.sources) ? rows.sources : [];
        return list.find((row) => String(row.adapter_type || '') === 'direct_url') || { none: true };
      })
      .catch(() => ({ none: true })),
  );
  const directSource = sourcesRes.data && !sourcesRes.data.none ? sourcesRes.data : null;
  const pollerRef = useRef(null);

  async function load() {
    setRefreshing(true);
    try {
      await packsRes.reload();
    } finally {
      setRefreshing(false);
    }
  }

  const seen = useRef(refreshKey);
  useEffect(() => {
    if (seen.current === refreshKey) return;
    seen.current = refreshKey;
    packsRes.reload();
  }, [refreshKey]);

  // An import a previous visit queued is still worth watching.
  useEffect(() => {
    let alive = true;
    listActiveSoftwareJobs(uuid)
      .then((rows) => {
        if (!alive) return;
        const running = rows.find((row) => String(row.kind || '').startsWith('bedrock_'));
        if (running?.uuid) watch(running);
      })
      .catch(() => {});
    return () => {
      alive = false;
      pollerRef.current?.cancel();
    };
  }, [uuid]);

  function watch(queued) {
    if (!queued?.uuid) return;
    rememberSoftwareJob(uuid, queued);
    setJob(queued);
    pollerRef.current?.cancel();
    const poller = pollSoftwareJob(uuid, queued.uuid, setJob);
    pollerRef.current = poller;
    poller.promise.then(async (finalJob) => {
      if (isJobSuccess(finalJob)) {
        showToast(tt('bedrockAddons.importSuccess'), 'ok');
      } else if (finalJob) {
        showToast(finalJob?.error || tt('bedrockAddons.importFailed'), 'error');
      }
      setJob(null);
      await load();
      onChanged?.();
    });
  }

  async function importFile(archive) {
    setBusyId(archive.path);
    try {
      const queued = await api.post(`portal/servers/${uuid}/software/bedrock/packs/import`, { path: archive.path });
      showToast(tt('bedrockAddons.importQueued', { name: archive.filename }), 'ok');
      watch(queued);
    } catch (err) {
      showToast(formatApiError(err) || tt('bedrockAddons.importFailed'), 'error');
    } finally {
      setBusyId('');
    }
  }

  async function installLink(event) {
    event?.preventDefault();
    const url = linkUrl.trim();
    if (!url || !directSource?.uuid) return;
    setBusyId('link');
    try {
      const queued = await api.post(`portal/servers/${uuid}/software/install`, {
        source_uuid: directSource.uuid,
        identifier: url,
        kind: linkKind,
        version: 'latest',
        display_name: decodeURIComponent(url.split('?')[0].split('/').pop() || url),
      });
      setLinkUrl('');
      showToast(tt('bedrockAddons.importQueued', { name: url }), 'ok');
      watch(queued);
    } catch (err) {
      showToast(formatApiError(err) || tt('bedrockAddons.importFailed'), 'error');
    } finally {
      setBusyId('');
    }
  }

  async function toggle(pack) {
    setBusyId(pack.uuid);
    try {
      await api.post(`portal/servers/${uuid}/software/bedrock/packs/${encodeURIComponent(pack.uuid)}/active`, { active: !pack.active });
      showToast(pack.active ? tt('bedrockAddons.deactivated', { name: pack.name }) : tt('bedrockAddons.activated', { name: pack.name }), 'ok');
      await load();
      onChanged?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('addons.actionFailed'), 'error');
    } finally {
      setBusyId('');
    }
  }

  async function remove(pack) {
    const ok = await confirm({
      title: tt('bedrockAddons.removeTitle', { name: pack.name }),
      body: tt('bedrockAddons.removeBody', { path: pack.path }),
      confirmLabel: tt('addons.remove'),
      danger: true,
    });
    if (!ok) return;
    setBusyId(pack.uuid);
    try {
      await api.post(`portal/servers/${uuid}/software/bedrock/packs/${encodeURIComponent(pack.uuid)}/remove`);
      showToast(tt('addons.removed'), 'ok');
      await load();
      onChanged?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('addons.actionFailed'), 'error');
    } finally {
      setBusyId('');
    }
  }

  async function disableAll() {
    const ok = await confirm({
      title: tt('bedrockAddons.disableAllTitle'),
      body: tt('bedrockAddons.disableAllBody'),
      confirmLabel: tt('bedrockAddons.disableAll'),
      danger: true,
    });
    if (!ok) return;
    setBusyId('disable-all');
    try {
      await api.post(`portal/servers/${uuid}/software/bedrock/packs/disable-all`);
      showToast(tt('bedrockAddons.disabledAll'), 'ok');
      await load();
      onChanged?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('addons.actionFailed'), 'error');
    } finally {
      setBusyId('');
    }
  }

  async function setRequired(required) {
    setBusyId('texturepack');
    try {
      await api.put(`portal/servers/${uuid}/software/bedrock/texturepack-required`, { required });
      setData((prev) => (prev ? { ...prev, texturepack_required: required } : prev));
      showToast(tt('bedrockAddons.textureRequiredSaved'), 'ok');
    } catch (err) {
      showToast(formatApiError(err) || tt('addons.actionFailed'), 'error');
    } finally {
      setBusyId('');
    }
  }

  const packs = PACK_TYPES.flatMap((type) => (Array.isArray(data?.[type]) ? data[type] : []));
  const archives = Array.isArray(data?.archives) ? data.archives : [];
  const anyActive = packs.some((pack) => pack.active);

  return html`
    <div class="mcsh-ai mcsh-bap">
      <section class="mcsh-safe">
        <span class="mcsh-safe-mark"><${Icon} name="shield" size=${18} /></span>
        <div class="mcsh-safe-body">
          <strong>${tt('bedrockAddons.recoveryTitle')}</strong>
          <p>${tt('bedrockAddons.recoveryDesc')}</p>
        </div>
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busyId === 'disable-all' || !anyActive} onClick=${disableAll}>
          ${tt('bedrockAddons.disableAll')}
        </button>
      </section>

      ${job && html`<${JobProgress} job=${job} />`}
      ${error && html`<div class="mcsh-alert mcsh-alert--warn">${error}</div>`}

      ${loading
        ? html`<div class="mcsh-skel mcsh-bap-skel" aria-hidden="true"></div>`
        : html`
            ${PACK_TYPES.map((type) => {
              const rows = Array.isArray(data?.[type]) ? data[type] : [];
              return html`
                <section class="mcsh-bap-section" key=${type}>
                  <div class="mcsh-ai-bar">
                    <span class="mcsh-ai-count">
                      <strong>${type === 'behavior' ? tt('bedrockAddons.behaviorPacks') : tt('bedrockAddons.resourcePacks')}</strong>
                      <code class="mcsh-ai-dir">/${type === 'behavior' ? 'behavior_packs' : 'resource_packs'}</code>
                      ${type === 'behavior' && data?.level_name && html`<span class="mcsh-bap-world">${tt('bedrockAddons.world', { name: data.level_name })}</span>`}
                    </span>
                    ${type === 'behavior' && html`
                      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${refreshing} onClick=${load}>${tt('addons.refresh')}</button>
                    `}
                  </div>
                  ${rows.length === 0
                    ? html`<p class="mcsh-ai-note">${tt('bedrockAddons.emptyType')}</p>`
                    : html`
                        <ul class="mcsh-ai-list">
                          ${rows.map((pack) => html`
                            <${PackRow} key=${pack.uuid} pack=${pack} tt=${tt} busy=${busyId === pack.uuid} onToggle=${toggle} onRemove=${remove} />
                          `)}
                        </ul>
                      `}
                </section>
              `;
            })}

            <label class="mcsh-rp-toggle">
              <input
                type="checkbox"
                checked=${!!data?.texturepack_required}
                disabled=${busyId === 'texturepack' || !data}
                onChange=${(e) => setRequired(e.target.checked)}
              />
              ${tt('bedrockAddons.textureRequired')}
            </label>

            <section class="mcsh-rp-card mcsh-bap-import">
              <div>
                <strong class="mcsh-bap-import-title">${tt('bedrockAddons.importFileTitle')}</strong>
                <p class="mcsh-rp-desc">${tt('bedrockAddons.importFileDesc')}</p>
              </div>
              ${archives.length === 0
                ? html`<p class="mcsh-ai-note">${tt('bedrockAddons.noArchives')}</p>`
                : html`
                    <ul class="mcsh-ai-list">
                      ${archives.map((archive) => html`
                        <li class="mcsh-ai-row" key=${archive.path}>
                          <span class="mcsh-rpk-icon mcsh-ai-icon"><${Icon} name="package" size=${18} /></span>
                          <span class="mcsh-ai-body">
                            <span class="mcsh-pl-card-name">${archive.filename}</span>
                            <span class="mcsh-ai-meta">${[archive.path, archive.size_bytes > 0 ? bytes(archive.size_bytes) : ''].filter(Boolean).join(' · ')}</span>
                          </span>
                          <span class="mcsh-ai-buttons">
                            <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busyId === archive.path || !!job} onClick=${() => importFile(archive)}>
                              <${Icon} name="download" size=${14} />
                              ${tt('bedrockAddons.importFile')}
                            </button>
                          </span>
                        </li>
                      `)}
                    </ul>
                  `}

              <form class="mcsh-bap-link" onSubmit=${installLink}>
                <label class="mcsh-label" for="mcsh-bap-link-url">${tt('bedrockAddons.linkLabel')}</label>
                <div class="mcsh-bap-link-row">
                  <input
                    maxlength="500"
                    id="mcsh-bap-link-url"
                    class="mcsh-input"
                    value=${linkUrl}
                    placeholder=${tt('bedrockAddons.linkPlaceholder')}
                    disabled=${!directSource || !!job}
                    onInput=${(e) => setLinkUrl(e.target.value)}
                  />
                  <${Select}
                    id="mcsh-bap-link-kind"
                    class="mcsh-bap-link-kind"
                    aria-label=${tt('bedrockAddons.kindAddon')}
                    value=${linkKind}
                    disabled=${!directSource || !!job}
                    options=${[
                      { value: 'bedrock_addon', label: tt('bedrockAddons.kindAddon') },
                      { value: 'bedrock_resource_pack', label: tt('bedrockAddons.kindResourcePack') },
                    ]}
                    onChange=${setLinkKind}
                  />
                  <button type="submit" class="mcsh-btn mcsh-btn-ghost" disabled=${!directSource || !linkUrl.trim() || busyId === 'link' || !!job}>
                    <${Icon} name="link" size=${16} />
                    ${tt('bedrockAddons.installLink')}
                  </button>
                </div>
                ${!directSource && html`<p class="mcsh-hint">${tt('bedrockAddons.noLinkSource')}</p>`}
              </form>
            </section>
            <p class="mcsh-ai-note">${tt('bedrockAddons.restartNote')}</p>
          `}
      ${modal}
    </div>
  `;
}

export function AddonsTab({ uuid, owner = true }) {
  const tt = useT('server');
  const [view, setView] = useState('installed');
  const [browseKind, setBrowseKind] = useState('bedrock_addon');
  const [refreshKey, setRefreshKey] = useState(0);

  // The installed packs are read before the Installed view is open, so it
  // draws at once, and again after an install from Browse.
  useEffect(() => {
    warm(bedrockPacksKey(uuid), () => loadBedrockPacks(uuid), 5000);
  }, [uuid]);

  return html`
    <div class="mcsh-pl">
      <div class="mcsh-pl-head">
        <span class="mcsh-pl-mark"><${Icon} name="layers" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('serverDetail.tabBedrockAddons')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('bedrockAddons.subtitle')}</p>
        </div>
      </div>
      <${ManagementBanner} uuid=${uuid} owner=${owner} />
      <div class="mcsh-bap-switches">
        <${InventoryViewSwitch} view=${view} onView=${setView} />
        ${view === 'browse' && html`
          <div class="mcsh-ai-switch" role="tablist">
            <button type="button" role="tab" aria-selected=${browseKind === 'bedrock_addon'} class=${browseKind === 'bedrock_addon' ? 'mcsh-ai-switch-btn mcsh-ai-switch-btn--on' : 'mcsh-ai-switch-btn'} onClick=${() => setBrowseKind('bedrock_addon')}>
              ${tt('bedrockAddons.kindAddons')}
            </button>
            <button type="button" role="tab" aria-selected=${browseKind === 'bedrock_resource_pack'} class=${browseKind === 'bedrock_resource_pack' ? 'mcsh-ai-switch-btn mcsh-ai-switch-btn--on' : 'mcsh-ai-switch-btn'} onClick=${() => setBrowseKind('bedrock_resource_pack')}>
              ${tt('bedrockAddons.kindResourcePacks')}
            </button>
          </div>
        `}
      </div>
      ${view === 'installed'
        ? html`<${BedrockPacks} uuid=${uuid} refreshKey=${refreshKey} />`
        : html`
            <${ModsTab}
              key=${browseKind}
              uuid=${uuid}
              kind=${browseKind}
              labels=${browseKind === 'bedrock_addon' ? BEDROCK_ADDON_LABELS : BEDROCK_RP_LABELS}
              embedded=${true}
              onInstalled=${() => {
                fetchInto(bedrockPacksKey(uuid), () => loadBedrockPacks(uuid), { force: true }).catch(() => {});
                setRefreshKey((n) => n + 1);
              }}
            />
          `}
    </div>
  `;
}
