/**
 * Mods tab: browse Modrinth / CurseForge and install into mods/.
 *
 * Layout matches the live panel: header, search + sort, pager, card grid,
 * then an install modal with a version picker. Search, versions and install
 * go through Coritan `software/search`, `software/versions` and
 * `software/install`, not the live user-server mods install path.
 *
 * The same tab, parameterised by `kind` and a label map, is the Datapacks
 * tab (`server-datapacks.js`): a datapack is browsed, versioned and installed
 * exactly like a mod, into the world's datapacks folder instead.
 *
 * A Browse / Installed switch adds the folder inventory (what is actually in
 * mods/, tracked or uploaded) without moving the browse layout the live panel
 * has.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { shortDate } from '../lib/format.js';
import { OverlayClose, leavingClass, useOverlay, usePresence } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import {
  MarketplaceFilters,
  MarketplaceSkeleton,
  useMarketplaceFilters,
  useMarketplaceSearch,
} from '../components/marketplace-filters.js';
import { showToast } from '../components/toast.js';
import {
  MOD_PAGE_SIZE,
  MOD_SORTS,
  formatDownloads,
  modIcon,
  presentSearch,
  presentVersions,
  totalPages,
  versionTypeClass,
} from '../lib/mods.js';
import {
  isJobSuccess,
  listActiveSoftwareJobs,
  pollSoftwareJob,
  rememberSoftwareJob,
} from '../lib/software-jobs.js';
import {
  AddonInventory,
  InventoryViewSwitch,
  refreshAddonInventory,
  warmAddonInventory,
} from '../components/addon-inventory.js';
import { DependencyPicker, useDependencies } from '../components/dependency-picker.js';
import { useGlide } from '../lib/panel-glide.js';
import { JobProgress } from '../components/job-progress.js';
import { ProviderCredits } from '../components/provider-credits.js';
import { mixesSources, providerFor } from '../lib/providers.js';
import { ManagementBanner } from '../components/addon-inline.js';

const html = htm.bind(h);

/** Locale keys per content kind; `server-datapacks.js` supplies the other set. */
export const MOD_LABELS = {
  title: 'serverDetail.tabModsMarket',
  subtitle: 'plugins.modsSubtitle',
  searchPlaceholder: 'plugins.searchModsPlaceholder',
  loading: 'plugins.loadingMods',
  noneFound: 'plugins.noModsFound',
  noneDesc: 'plugins.noModsDesc',
  installTitle: 'plugins.installModTitle',
  installDesc: 'plugins.installModDesc',
  installButton: 'plugins.installMod',
  installSuccess: 'plugins.modInstallSuccess',
  installFailed: 'plugins.modInstallFailed',
};

function ModIcon({ item, sizeClass = 'mcsh-mod-card-icon' }) {
  return html`
    <span class=${sizeClass}>
      <img src=${modIcon(item)} alt=${item.name || ''} />
    </span>
  `;
}

function sortLabel(tt, value) {
  if (value === 'updated') return tt('plugins.recentlyUpdated');
  if (value === 'follows') return tt('plugins.mostFollowed');
  if (value === 'relevance') return tt('plugins.mostRelevant');
  return tt('plugins.mostDownloaded');
}

function Pager({ tt, page, pages, onPage }) {
  const [draft, setDraft] = useState(String(page));
  useEffect(() => {
    setDraft(String(page));
  }, [page]);

  function commit(event) {
    event?.preventDefault();
    const next = parseInt(draft, 10);
    if (!Number.isNaN(next) && next >= 1 && next <= pages) onPage(next);
    else setDraft(String(page));
  }

  return html`
    <div class="mcsh-mod-pager">
      <button
        type="button"
        class="mcsh-mod-page"
        disabled=${page <= 1}
        title=${tt('plugins.firstPage')}
        onClick=${() => onPage(1)}
      >
        <${Icon} name="chevrons-left" size=${16} />
      </button>
      <button
        type="button"
        class="mcsh-mod-page"
        disabled=${page <= 1}
        title=${tt('plugins.previousPage')}
        onClick=${() => onPage(page - 1)}
      >
        <${Icon} name="chevron-left" size=${16} />
      </button>
      <form class="mcsh-mod-page-form" onSubmit=${commit}>
        <input
          class="mcsh-mod-page-input"
          maxlength="10"
          value=${draft}
          onInput=${(e) => setDraft(e.target.value)}
          onBlur=${commit}
        />
        <span class="mcsh-mod-page-total">/ ${pages.toLocaleString()}</span>
      </form>
      <button
        type="button"
        class="mcsh-mod-page"
        disabled=${page >= pages}
        title=${tt('plugins.nextPage')}
        onClick=${() => onPage(page + 1)}
      >
        <${Icon} name="chevron-right" size=${16} />
      </button>
      <button
        type="button"
        class="mcsh-mod-page"
        disabled=${page >= pages}
        title=${tt('plugins.lastPage')}
        onClick=${() => onPage(pages)}
      >
        <${Icon} name="chevrons-right" size=${16} />
      </button>
    </div>
  `;
}

function InstallModal({ item, kind = 'mod', labels = MOD_LABELS, onClose, onInstalling, onInstalled }) {
  // What the dialog looks up after it opens (the libraries a build needs) makes it
  // longer; what is under that slides to its new place.
  useGlide({ root: '.mcsh-mod-modal' });
  // Opening the dialog was the press that began this change: tell the glide, which only
  // slides what follows a press made after it mounted.
  useEffect(() => { window.dispatchEvent(new Event('pointerdown')); }, []);
  const tt = useT('server');
  const [versions, setVersions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [phase, setPhase] = useState('idle');
  const [error, setError] = useState('');
  const [job, setJob] = useState(null);
  const pollerRef = useRef(null);
  const busy = phase === 'installing';
  const { leaving, close } = useOverlay(onClose, { busy });

  useEffect(() => () => { pollerRef.current?.cancel(); }, []);

  async function cancelInstall() {
    if (!job?.uuid) {
      pollerRef.current?.cancel();
      setPhase('idle');
      return;
    }
    try {
      await api.post(`portal/servers/${item.serverUuid}/software/installs/${encodeURIComponent(job.uuid)}/cancel`);
      pollerRef.current?.cancel();
      setPhase('error');
      setError(tt('softwareJobs.cancelled'));
      showToast(tt('softwareJobs.cancelled'), 'ok');
    } catch (err) {
      showToast(formatApiError(err) || tt('softwareJobs.failed'), 'error');
    }
  }

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setSelected(null);
    if (!item.source_uuid || !item.identifier) {
      setVersions([]);
      setLoading(false);
      return undefined;
    }
    api
      .get(`portal/servers/${item.serverUuid}/software/versions/${item.source_uuid}/${item.identifier}`, {
        query: { kind },
      })
      .then((data) => {
        if (alive) setVersions(presentVersions(data));
      })
      .catch(() => {
        if (alive) setVersions([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [item.serverUuid, item.source_uuid, item.identifier, kind]);

  const deps = useDependencies(item.serverUuid, item, selected?.version_id, kind);

  async function install() {
    if (!item.source_uuid || !item.identifier || !selected?.version_id) return;
    setPhase('installing');
    setError('');
    onInstalling?.(item);
    try {
      const queued = await api.post(`portal/servers/${item.serverUuid}/software/install`, {
        source_uuid: item.source_uuid,
        identifier: item.identifier,
        kind,
        version: selected.version_id,
        display_name: item.name,
        dependencies: deps.chosen.length ? deps.chosen : undefined,
      });
      rememberSoftwareJob(item.serverUuid, queued);
      (queued?.dependency_installs || []).forEach((dep) => rememberSoftwareJob(item.serverUuid, dep));
      if (!queued?.uuid) {
        setPhase('success');
        showToast(tt(labels.installSuccess), 'ok');
        onInstalled(item);
        setTimeout(onClose, 1200);
        return;
      }
      setJob(queued);
      const poller = pollSoftwareJob(item.serverUuid, queued.uuid, setJob);
      pollerRef.current = poller;
      const finalJob = await poller.promise;
      if (isJobSuccess(finalJob)) {
        setPhase('success');
        showToast(tt(labels.installSuccess), 'ok');
        onInstalled(item);
        setTimeout(onClose, 1200);
      } else {
        const message = finalJob?.error || tt(labels.installFailed);
        setPhase('error');
        setError(message);
        showToast(message, 'error');
      }
    } catch (err) {
      const message = formatApiError(err) || tt(labels.installFailed);
      const denied = err?.status === 403;
      setPhase('error');
      setError(denied ? tt('plugins.noPermission') : message);
      showToast(denied ? tt('plugins.noPermission') : message, 'error');
    }
  }

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-mod-modal-scrim', leaving)}
      onClick=${(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div class="mcsh-mod-modal" role="dialog" aria-modal="true" aria-label=${item.name}>
        <div class="mcsh-mod-modal-head">
          <${ModIcon} item=${item} sizeClass="mcsh-mod-modal-icon" />
          <div>
            <h2 class="mcsh-mod-modal-title">${item.name}</h2>
            <p class="mcsh-mod-modal-sub">${tt(labels.installTitle)}</p>
          </div>
          <button type="button" class="mcsh-mod-modal-close" onClick=${close} disabled=${busy} aria-label=${tt('plugins.cancel')}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-mod-modal-body">
          <div class="mcsh-mod-modal-box">
            <p class="mcsh-mod-modal-lead">${item.description}</p>
            ${item.author && html`<p class="mcsh-mod-author">${item.author}</p>`}
            ${item.project_url && html`
              <a class="mcsh-mod-project-link" href=${item.project_url} target="_blank" rel="noopener noreferrer">
                ${tt('marketplace.viewOnProvider', { provider: item.source_name || providerFor(item)?.host || '' })}
                <${Icon} name="arrow-up-right" size=${12} />
              </a>
            `}
          </div>
          <div>
            <p class="mcsh-mod-ver-label">
              <${Icon} name="package" size=${16} class="mcsh-mod-ver-mark" />
              ${tt('plugins.selectVersion')}
            </p>
            <div class="mcsh-mod-versions">
              ${loading
                ? html`
                    <div class="mcsh-mod-ver-empty">
                      <${Icon} name="loader" size=${16} class="mcsh-spin-icon" />
                      ${tt(labels.loading)}
                    </div>
                  `
                : versions.length === 0
                  ? html`<div class="mcsh-mod-ver-empty">${tt('marketplace.noFittingVersions')}</div>`
                  : versions.map((ver) => {
                      const on = selected?.version_id === ver.version_id;
                      // A build the source will not hand out (a CurseForge
                      // author's opt-out) is shown with its reason rather
                      // than failing after the install button.
                      const held = !ver.installable;
                      return html`
                        <button
                          type="button"
                          key=${ver.version_id}
                          class=${on ? 'mcsh-mod-ver mcsh-mod-ver--on' : held ? 'mcsh-mod-ver mcsh-mod-ver--held' : 'mcsh-mod-ver'}
                          disabled=${held}
                          title=${held ? (ver.reason_text || tt('marketplace.notInstallable')) : ''}
                          onClick=${() => setSelected(ver)}
                        >
                          <span class="mcsh-mod-ver-name">
                            <span>${ver.name}</span>
                            <span class=${versionTypeClass(ver.version_type)}>${ver.version_type}</span>
                            ${ver.loaders.map(
                              (loader) => html`<span class="mcsh-mod-pill" key=${loader}>${loader}</span>`,
                            )}
                            ${held && html`<span class="mcsh-mod-ver-held">${ver.reason_text || tt('marketplace.notInstallable')}</span>`}
                          </span>
                          <span class="mcsh-mod-ver-meta">
                            <span class="mcsh-mod-ver-date">${shortDate(ver.release_date)}</span>
                            ${on && html`<${Icon} name="check" size=${16} class="mcsh-mod-ver-check" />`}
                          </span>
                        </button>
                      `;
                    })}
            </div>
          </div>
          <div class="mcsh-mod-modal-box">
            <p>${tt(labels.installDesc)}</p>
          </div>
          <${DependencyPicker} deps=${deps} busy=${busy} />
          ${job && html`<${JobProgress} job=${job} />`}
          ${error && html`<div class="mcsh-mod-modal-err"><${Icon} name="alert-triangle" size=${16} /><p>${error}</p></div>`}
        </div>
        <div class="mcsh-mod-modal-foot">
          ${busy && job?.uuid
            ? html`<button type="button" class="mcsh-mod-ghost" onClick=${cancelInstall}>${tt('softwareJobs.cancel')}</button>`
            : html`<button type="button" class="mcsh-mod-ghost" disabled=${busy} onClick=${close}>${tt('plugins.cancel')}</button>`}
          <button
            type="button"
            class=${phase === 'success'
              ? 'mcsh-mod-go mcsh-mod-go--ok'
              : phase === 'error'
                ? 'mcsh-mod-go mcsh-mod-go--err'
                : 'mcsh-mod-go'}
            disabled=${!selected || busy || phase === 'success'}
            onClick=${install}
          >
            ${phase === 'installing'
              ? html`<${Icon} name="loader" size=${16} class="mcsh-spin-icon" />${tt('plugins.installing')}`
              : phase === 'success'
                ? html`<${Icon} name="check" size=${16} />${tt(labels.installSuccess)}`
                : phase === 'error'
                  ? html`<${Icon} name="alert-triangle" size=${16} />Retry`
                  : html`<${Icon} name="package" size=${16} />${tt(labels.installButton)}`}
          </button>
        </div>
      </div>
    </div>
    <//>
    <//>
  `;
}

export function ModsTab({ uuid, kind = 'mod', labels = MOD_LABELS, toolbox = null, initialView = 'browse', embedded = false, owner = true, onInstalled }) {
  const tt = useT('server');
  const [view, setView] = useState(initialView);
  const [inventoryKey, setInventoryKey] = useState(0);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sort, setSort] = useState(MOD_SORTS[0].value);
  const [sortOpen, setSortOpen] = useState(false);
  const sortMenu = usePresence(sortOpen);
  const [picked, setPicked] = useState(null);
  const [flash, setFlash] = useState(null);
  const [activeIds, setActiveIds] = useState(new Set());
  const filters = useMarketplaceFilters(uuid, kind);
  const { page, setPage, search, loading, refreshing, error } = useMarketplaceSearch({
    uuid,
    kind,
    filters,
    query: debounced,
    sort,
    limit: MOD_PAGE_SIZE,
    present: presentSearch,
    failed: tt(labels.noneFound),
  });
  const sortMeta = MOD_SORTS.find((row) => row.value === sort) || MOD_SORTS[0];

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      listActiveSoftwareJobs(uuid)
        .then((rows) => {
          if (!alive) return;
          const mods = rows.filter((row) => row.kind === kind);
          setActiveIds(new Set(mods.map((row) => row.identifier)));
          const running = mods.find((row) => row.status === 'running' || row.status === 'queued');
          if (running) setFlash({ id: running.identifier, status: 'installing' });
        })
        .catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 4000);
    const onVis = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [uuid, kind]);

  useEffect(() => {
    warmAddonInventory(uuid, kind);
  }, [uuid, kind]);

  useEffect(() => {
    const close = () => setSortOpen(false);
    if (sortOpen) document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [sortOpen]);

  const items = search?.items || [];
  const pages = totalPages(search);
  const showPager = items.length > 0 && !error;
  // Every provider's results share the grid; once a page mixes Modrinth and
  // CurseForge each card names its own. Picking one provider in the filter
  // clears the pills again.
  const mixed = mixesSources(items);

  // The head, the safe-mode card and the Browse and Installed switch are one
  // block in both views, so pressing the switch keeps them in place and
  // changes only what is under them.
  const header = (!embedded || view === 'installed') && html`
    <div class="mcsh-mod-head">
      <span class="mcsh-mod-mark"><${Icon} name="package" size=${20} /></span>
      <div>
        <h1 class="mcsh-h4">${tt(labels.title)}</h1>
        <p class="mcsh-muted mcsh-sm">${tt(labels.subtitle)}</p>
      </div>
    </div>
    <${ManagementBanner} uuid=${uuid} owner=${owner} />
    ${toolbox}
    <${InventoryViewSwitch} view=${view} onView=${setView} />
  `;

  return html`
    <div class="mcsh-mod">
      ${header}

      ${view === 'installed'
        ? html`<${AddonInventory} uuid=${uuid} kind=${kind} refreshKey=${inventoryKey} />`
        : html`
      <div class="mcsh-mod-toolbar">
        <label class="mcsh-mod-search">
          <${Icon} name="search" size=${16} class="mcsh-mod-search-icon" />
          <input
            class="mcsh-mod-search-input"
            type="search"
            maxlength="200"
            value=${query}
            placeholder=${tt(labels.searchPlaceholder)}
            onInput=${(e) => setQuery(e.target.value)}
          />
        </label>
        <div class="mcsh-mod-sort-wrap">
          <button
            type="button"
            class="mcsh-mod-sort"
            title=${tt('plugins.sort')}
            onClick=${(e) => {
              e.stopPropagation();
              setSortOpen((open) => !open);
            }}
          >
            <${Icon} name=${sortMeta.icon} size=${16} class="mcsh-mod-sort-icon" />
            <span class="mcsh-mod-sort-label">${sortLabel(tt, sort)}</span>
            <${Icon} name="chevron-down" size=${14} class="mcsh-mod-sort-chevron" />
          </button>
          ${sortMenu.shown
            && html`
              <div class=${leavingClass('mcsh-mod-sort-menu', sortMenu.leaving)}>
                ${MOD_SORTS.map(
                  (row) => html`
                    <button
                      type="button"
                      key=${row.value}
                      class=${sort === row.value ? 'mcsh-mod-sort-item mcsh-mod-sort-item--on' : 'mcsh-mod-sort-item'}
                      onClick=${() => {
                        setSort(row.value);
                        setSortOpen(false);
                      }}
                    >
                      <${Icon} name=${row.icon} size=${14} />
                      ${sortLabel(tt, row.value)}
                    </button>
                  `,
                )}
              </div>
            `}
        </div>
        <${MarketplaceFilters} filters=${filters} idPrefix="mcsh-mod-filter" />
      </div>

      <div class=${showPager ? '' : 'mcsh-pager-hold'} aria-hidden=${showPager ? undefined : 'true'}>
        <${Pager} tt=${tt} page=${showPager ? page : 1} pages=${showPager ? pages : 1} onPage=${setPage} />
      </div>

      ${loading
        ? html`<${MarketplaceSkeleton} grid="mcsh-mod-grid" label=${tt(labels.loading)} />`
        : error
          ? html`
              <div class="mcsh-mod-empty">
                <span class="mcsh-mod-empty-mark"><${Icon} name="package" size=${28} /></span>
                <h3>${tt(labels.noneFound)}</h3>
                <p>${error}</p>
              </div>
            `
          : items.length === 0
            ? html`
                <div class="mcsh-mod-empty">
                  <span class="mcsh-mod-empty-mark"><${Icon} name="package" size=${28} /></span>
                  <h3>${tt(labels.noneFound)}</h3>
                  <p>${tt(labels.noneDesc)}</p>
                </div>
              `
            : html`
                <div class=${refreshing ? 'mcsh-mod-grid mcsh-market-refreshing' : 'mcsh-mod-grid'} aria-busy=${refreshing ? 'true' : undefined}>
                  ${items.map((item) => {
                    const installing = (flash?.id === item.identifier && flash.status === 'installing')
                      || activeIds.has(item.identifier);
                    const installed = flash?.id === item.identifier && flash.status === 'success';
                    return html`
                      <button
                        type="button"
                        key=${`${item.source_uuid}-${item.identifier}`}
                        class="mcsh-mod-card"
                        disabled=${installing}
                        onClick=${() => setPicked({ ...item, serverUuid: uuid })}
                      >
                        <${ModIcon} item=${item} />
                        <span class="mcsh-mod-card-body">
                          <span class="mcsh-mod-card-name">
                            <span>${item.name}</span>
                            ${installed
                              && html`
                                <span class="mcsh-mod-badge mcsh-mod-badge--ok">
                                  <${Icon} name="check" size=${10} />${tt('plugins.installed')}
                                </span>
                              `}
                            ${installing
                              && html`
                                <span class="mcsh-mod-badge mcsh-mod-badge--ok">
                                  <${Icon} name="loader" size=${10} class="mcsh-spin-icon" />${tt('plugins.installing')}
                                </span>
                              `}
                          </span>
                          <span class="mcsh-mod-card-desc">${item.description}</span>
                          <span class="mcsh-mod-card-meta">
                            <span class="mcsh-mod-pill">
                              <${Icon} name="download" size=${12} />${formatDownloads(item.downloads)}
                            </span>
                            ${item.follows > 0 && html`
                              <span class="mcsh-mod-pill">
                                <${Icon} name="users" size=${12} />${formatDownloads(item.follows)}
                              </span>
                            `}
                            ${item.categories.slice(0, 2).map(
                              (cat) => html`<span class="mcsh-mod-pill" key=${cat}>${cat}</span>`,
                            )}
                            ${mixed && item.source_name && html`
                              <span class="mcsh-mod-pill mcsh-mod-pill--source">${item.source_name}</span>
                            `}
                          </span>
                        </span>
                      </button>
                    `;
                  })}
                </div>
              `}

      ${showPager && html`<${Pager} tt=${tt} page=${page} pages=${pages} onPage=${setPage} />`}

      ${items.length > 0
        && html`
          <${ProviderCredits}
            items=${items}
            fallback=${{ href: labels.creditHref || 'https://modrinth.com', host: labels.creditHost || 'modrinth.com' }}
            className="mcsh-mod-credit"
            linkClass="mcsh-mod-credit-link"
          />
        `}
      `}

      ${view !== 'installed' && picked
        && html`
          <${InstallModal}
            item=${picked}
            kind=${kind}
            labels=${labels}
            onClose=${() => setPicked(null)}
            onInstalling=${(item) => setFlash({ id: item.identifier, status: 'installing' })}
            onInstalled=${(item) => {
              setFlash({ id: item.identifier, status: 'success' });
              refreshAddonInventory(uuid, kind);
              setInventoryKey((n) => n + 1);
              onInstalled?.(item);
            }}
          />
        `}
    </div>
  `;
}
