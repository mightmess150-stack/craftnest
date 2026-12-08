/**
 * Plugins tab: browse Spiget, Modrinth and CurseForge and install into
 * plugins/.
 *
 * Layout matches the live panel: header, search + sort, pager, card grid,
 * then an install / premium / external modal. Search and install go through
 * Coritan `software/search` and `software/install`, not the live
 * user-server plugin install path.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { OverlayCancel, OverlayClose, leavingClass, useOverlay, usePresence } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import {
  MarketplaceFilters,
  MarketplaceSkeleton,
  useMarketplaceFilters,
  useMarketplaceSearch,
} from '../components/marketplace-filters.js';
import { showToast } from '../components/toast.js';
import {
  PLUGIN_PAGE_SIZE,
  PLUGIN_SORTS,
  formatDownloads,
  installKind,
  pluginIcon,
  presentSearch,
  totalPages,
  visibleVersions,
} from '../lib/plugins.js';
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
import { mixesSources } from '../lib/providers.js';
import { ManagementBanner } from '../components/addon-inline.js';

const html = htm.bind(h);

function PluginIcon({ item, sizeClass = 'mcsh-pl-card-icon' }) {
  return html`
    <span class=${sizeClass}>
      <img src=${pluginIcon(item)} alt=${item.name || ''} />
    </span>
  `;
}

function Compat({ versions, expanded, onToggle, limit = 3 }) {
  const tt = useT('server');
  const list = Array.isArray(versions) ? versions : [];
  if (!list.length) return null;
  const shown = visibleVersions(list, expanded, limit);
  const extra = list.length - limit;
  return html`
    <div class="mcsh-pl-compat">
      <span>${tt('plugins.compatible')}</span>
      ${shown.map((ver) => html`<span class="mcsh-pl-pill" key=${ver}>${ver}</span>`)}
      ${extra > 0 && !expanded
        && html`
          <button type="button" class="mcsh-pl-more" onClick=${onToggle}>
            ${tt('plugins.moreVersions', { count: extra })}
          </button>
        `}
      ${expanded
        && html`
          <button type="button" class="mcsh-pl-more" onClick=${onToggle}>
            ${tt('plugins.showLess')}
          </button>
        `}
    </div>
  `;
}

function PlModal({ title, subtitle, icon, badge, busy, onClose, children, footer }) {
  const { leaving, close } = useOverlay(onClose, { busy });
  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-pl-modal-scrim', leaving)}
      onClick=${(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div class="mcsh-pl-modal" role="dialog" aria-modal="true" aria-label=${title}>
        <div class="mcsh-pl-modal-head">
          ${icon}
          <div>
            <h2 class="mcsh-pl-modal-title">
              ${title}
              ${badge}
            </h2>
            ${subtitle && html`<p class="mcsh-pl-modal-sub">${subtitle}</p>`}
          </div>
          <button type="button" class="mcsh-pl-modal-close" onClick=${close} disabled=${busy} aria-label=${title}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-pl-modal-body">${children}</div>
        ${footer && html`<div class="mcsh-pl-modal-foot">${footer}</div>`}
      </div>
    </div>
    <//>
    <//>
  `;
}

function InstallModal({ item, onClose, onInstalled, onInstalling }) {
  // What the dialog looks up after it opens (the libraries a build needs, its versions) makes it
  // longer; what is under that slides to its new place.
  useGlide({ root: '.mcsh-pl-modal' });
  // Opening the dialog was the press that began this change: tell the glide, which only
  // slides what follows a press made after it mounted.
  useEffect(() => { window.dispatchEvent(new Event('pointerdown')); }, []);
  const tt = useT('server');
  const kind = installKind(item);
  const [expanded, setExpanded] = useState(false);
  const [phase, setPhase] = useState('idle');
  const [error, setError] = useState('');
  const [job, setJob] = useState(null);
  const pollerRef = useRef(null);
  const busy = phase === 'installing';
  // Installs go in at "latest"; the picker resolves that the same way the
  // installer will, so the libraries it lists are the ones that build needs.
  const deps = useDependencies(item.serverUuid, kind === 'install' ? item : null, 'latest', 'plugin');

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

  async function install() {
    if (!item.source_uuid || !item.identifier) {
      setPhase('error');
      setError(tt('plugins.installFailed'));
      return;
    }
    setPhase('installing');
    setError('');
    onInstalling?.(item);
    try {
      const queued = await api.post(`portal/servers/${item.serverUuid}/software/install`, {
        source_uuid: item.source_uuid,
        identifier: item.identifier,
        kind: 'plugin',
        version: 'latest',
        display_name: item.name,
        dependencies: deps.chosen.length ? deps.chosen : undefined,
      });
      rememberSoftwareJob(item.serverUuid, queued);
      (queued?.dependency_installs || []).forEach((dep) => rememberSoftwareJob(item.serverUuid, dep));
      if (!queued?.uuid) {
        setPhase('success');
        showToast(tt('plugins.installSuccess'), 'ok');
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
        showToast(tt('plugins.installSuccess'), 'ok');
        onInstalled(item);
        setTimeout(onClose, 1200);
      } else {
        const message = finalJob?.error || tt('plugins.installFailed');
        setPhase('error');
        setError(message);
        showToast(message, 'error');
      }
    } catch (err) {
      const message = formatApiError(err) || tt('plugins.installFailed');
      const denied = err?.status === 403;
      setPhase('error');
      setError(denied ? tt('plugins.noPermission') : message);
      showToast(denied ? tt('plugins.noPermission') : message, 'error');
    }
  }

  const badge = kind === 'premium'
    ? html`<span class="mcsh-pl-badge mcsh-pl-badge--premium">${tt('plugins.premium')}</span>`
    : kind === 'external'
      ? html`<span class="mcsh-pl-badge mcsh-pl-badge--external">${tt('plugins.external')}</span>`
      : null;

  const subtitle = kind === 'premium'
    ? tt('plugins.premiumTitle')
    : kind === 'external'
      ? tt('plugins.manualInstallTitle')
      : tt('plugins.installTitle');

  const goHref = item.project_url || '';

  return html`
    <${PlModal}
      title=${item.name}
      subtitle=${subtitle}
      icon=${html`<${PluginIcon} item=${item} sizeClass="mcsh-pl-modal-icon" />`}
      badge=${badge}
      busy=${busy}
      onClose=${onClose}
      footer=${kind === 'install'
        ? html`
            ${busy && job?.uuid
              ? html`<button type="button" class="mcsh-pl-ghost" onClick=${cancelInstall}>${tt('softwareJobs.cancel')}</button>`
              : html`<${OverlayCancel} class="mcsh-pl-ghost" disabled=${busy}>${tt('plugins.cancel')}<//>`}
            <button
              type="button"
              class=${phase === 'success'
                ? 'mcsh-pl-go mcsh-pl-go--ok'
                : phase === 'error'
                  ? 'mcsh-pl-go mcsh-pl-go--err'
                  : 'mcsh-pl-go'}
              disabled=${busy || phase === 'success'}
              onClick=${install}
            >
              ${phase === 'installing'
                ? html`<${Icon} name="loader" size=${16} class="mcsh-pl-spin" />${tt('plugins.installing')}`
                : phase === 'success'
                  ? html`<${Icon} name="check" size=${16} />${tt('plugins.installSuccess')}`
                  : phase === 'error'
                    ? html`<${Icon} name="alert-triangle" size=${16} />Retry`
                    : html`<${Icon} name="package" size=${16} />${tt('plugins.installPlugin')}`}
            </button>
          `
        : html`
            <${OverlayCancel} class="mcsh-pl-ghost">${tt('plugins.close')}<//>
            ${goHref
              && html`
                <a
                  class="mcsh-pl-go"
                  href=${goHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick=${onClose}
                >
                  <${Icon} name="arrow-up-right" size=${16} />
                  ${kind === 'premium' ? tt('plugins.viewOnSpigot') : tt('plugins.viewDownloadPage')}
                </a>
              `}
          `}
    >
      <div class="mcsh-pl-modal-box">
        <p class="mcsh-pl-modal-lead">${item.description}</p>
        <${Compat}
          versions=${item.game_versions}
          expanded=${expanded}
          onToggle=${() => setExpanded((v) => !v)}
        />
      </div>
      ${kind === 'install'
        && html`<div class="mcsh-pl-modal-box"><p>${tt('plugins.installDesc')}</p></div>`}
      ${kind === 'install' && html`<${DependencyPicker} deps=${deps} busy=${busy} />`}
      ${kind === 'external'
        && html`
          <div class="mcsh-pl-modal-box">
            <p>${tt('plugins.manualInstallDesc')}</p>
            <p class="mcsh-pl-modal-strong">${tt('plugins.manualInstallSteps')}</p>
            <ol class="mcsh-pl-modal-steps">
              <li>${tt('plugins.manualStep1')}</li>
              <li>${tt('plugins.manualStep2')}</li>
              <li>${tt('plugins.manualStep3')}</li>
            </ol>
          </div>
        `}
      ${kind === 'premium'
        && html`
          <div class="mcsh-pl-modal-box">
            <p>${tt('plugins.premiumDesc')}</p>
            <p class="mcsh-pl-modal-strong">${tt('plugins.premiumSteps')}</p>
            <ol class="mcsh-pl-modal-steps">
              <li>${tt('plugins.premiumStep1')}</li>
              <li>${tt('plugins.premiumStep2')}</li>
              <li>${tt('plugins.premiumStep3')}</li>
              <li>${tt('plugins.premiumStep4')}</li>
              <li>${tt('plugins.premiumStep5')}</li>
            </ol>
          </div>
        `}
      ${job && html`<${JobProgress} job=${job} />`}
      ${error && html`<div class="mcsh-pl-modal-err"><${Icon} name="alert-triangle" size=${16} /><p>${error}</p></div>`}
    <//>
  `;
}

function sortLabel(tt, value) {
  if (value === '-updateDate') return tt('plugins.recentlyUpdated');
  if (value === '-rating') return tt('plugins.highestRated');
  return tt('plugins.mostPopular');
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
    <div class="mcsh-pl-pager">
      <button
        type="button"
        class="mcsh-pl-page"
        disabled=${page <= 1}
        title=${tt('plugins.firstPage')}
        onClick=${() => onPage(1)}
      >
        <${Icon} name="chevrons-left" size=${16} />
      </button>
      <button
        type="button"
        class="mcsh-pl-page"
        disabled=${page <= 1}
        title=${tt('plugins.previousPage')}
        onClick=${() => onPage(page - 1)}
      >
        <${Icon} name="chevron-left" size=${16} />
      </button>
      <form class="mcsh-pl-page-form" onSubmit=${commit}>
        <input
          class="mcsh-pl-page-input"
          maxlength="10"
          value=${draft}
          onInput=${(e) => setDraft(e.target.value)}
          onBlur=${commit}
        />
        <span class="mcsh-pl-page-total">/ ${pages.toLocaleString()}</span>
      </form>
      <button
        type="button"
        class="mcsh-pl-page"
        disabled=${page >= pages}
        title=${tt('plugins.nextPage')}
        onClick=${() => onPage(page + 1)}
      >
        <${Icon} name="chevron-right" size=${16} />
      </button>
      <button
        type="button"
        class="mcsh-pl-page"
        disabled=${page >= pages}
        title=${tt('plugins.lastPage')}
        onClick=${() => onPage(pages)}
      >
        <${Icon} name="chevrons-right" size=${16} />
      </button>
    </div>
  `;
}

export function PluginsTab({ uuid, owner = true }) {
  const tt = useT('server');
  const [view, setView] = useState('browse');
  const [inventoryKey, setInventoryKey] = useState(0);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sort, setSort] = useState(PLUGIN_SORTS[0].value);
  const [sortOpen, setSortOpen] = useState(false);
  const sortMenu = usePresence(sortOpen);
  const [picked, setPicked] = useState(null);
  const [flash, setFlash] = useState(null);
  const [activeIds, setActiveIds] = useState(new Set());
  const filters = useMarketplaceFilters(uuid, 'plugin');
  const { page, setPage, search, loading, refreshing, error } = useMarketplaceSearch({
    uuid,
    kind: 'plugin',
    filters,
    query: debounced,
    sort,
    limit: PLUGIN_PAGE_SIZE,
    present: presentSearch,
    failed: tt('plugins.noPluginsFound'),
  });
  const sortMeta = PLUGIN_SORTS.find((row) => row.value === sort) || PLUGIN_SORTS[0];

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
          const plugins = rows.filter((row) => row.kind === 'plugin');
          setActiveIds(new Set(plugins.map((row) => row.identifier)));
          const running = plugins.find((row) => row.status === 'running' || row.status === 'queued');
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
  }, [uuid]);

  useEffect(() => {
    warmAddonInventory(uuid, 'plugin');
  }, [uuid]);

  useEffect(() => {
    const close = () => setSortOpen(false);
    if (sortOpen) document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [sortOpen]);

  const items = search?.items || [];
  const pages = totalPages(search);
  const showPager = items.length > 0 && !error;
  const mixed = mixesSources(items);

  if (view === 'installed') {
    return html`
      <div class="mcsh-pl">
        <div class="mcsh-pl-head">
          <span class="mcsh-pl-mark"><${Icon} name="package" size=${20} /></span>
          <div>
            <h1 class="mcsh-h4">${tt('serverDetail.tabPluginsMarket')}</h1>
            <p class="mcsh-muted mcsh-sm">${tt('plugins.subtitle')}</p>
          </div>
        </div>
        <${ManagementBanner} uuid=${uuid} owner=${owner} />
        <${InventoryViewSwitch} view=${view} onView=${setView} />
        <${AddonInventory} uuid=${uuid} kind="plugin" refreshKey=${inventoryKey} />
      </div>
    `;
  }

  return html`
    <div class="mcsh-pl">
      <div class="mcsh-pl-head">
        <span class="mcsh-pl-mark"><${Icon} name="package" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('serverDetail.tabPluginsMarket')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('plugins.subtitle')}</p>
        </div>
      </div>
      <${ManagementBanner} uuid=${uuid} owner=${owner} />
      <${InventoryViewSwitch} view=${view} onView=${setView} />

      <div class="mcsh-pl-toolbar">
        <label class="mcsh-pl-search">
          <${Icon} name="search" size=${16} class="mcsh-pl-search-icon" />
          <input
            class="mcsh-pl-search-input"
            type="search"
            maxlength="200"
            value=${query}
            placeholder=${tt('plugins.searchPlaceholder')}
            onInput=${(e) => setQuery(e.target.value)}
          />
        </label>
        <div class="mcsh-pl-sort-wrap">
          <button
            type="button"
            class="mcsh-pl-sort"
            title=${tt('plugins.sort')}
            onClick=${(e) => {
              e.stopPropagation();
              setSortOpen((open) => !open);
            }}
          >
            <${Icon} name=${sortMeta.icon} size=${16} class="mcsh-pl-sort-icon" />
            <span class="mcsh-pl-sort-label">${sortLabel(tt, sort)}</span>
            <${Icon} name="chevron-down" size=${14} class="mcsh-pl-sort-chevron" />
          </button>
          ${sortMenu.shown
            && html`
              <div class=${leavingClass('mcsh-pl-sort-menu', sortMenu.leaving)}>
                ${PLUGIN_SORTS.map(
                  (row) => html`
                    <button
                      type="button"
                      key=${row.value}
                      class=${sort === row.value ? 'mcsh-pl-sort-item mcsh-pl-sort-item--on' : 'mcsh-pl-sort-item'}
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
        <${MarketplaceFilters} filters=${filters} idPrefix="mcsh-pl-filter" />
      </div>

      <div class=${showPager ? '' : 'mcsh-pager-hold'} aria-hidden=${showPager ? undefined : 'true'}>
        <${Pager} tt=${tt} page=${showPager ? page : 1} pages=${showPager ? pages : 1} onPage=${setPage} />
      </div>

      ${loading
        ? html`<${MarketplaceSkeleton} grid="mcsh-pl-grid" label=${tt('plugins.loadingPlugins')} />`
        : error
          ? html`
              <div class="mcsh-pl-empty">
                <span class="mcsh-pl-empty-mark"><${Icon} name="package" size=${28} /></span>
                <h3>${tt('plugins.noPluginsFound')}</h3>
                <p>${error}</p>
              </div>
            `
          : items.length === 0
            ? html`
                <div class="mcsh-pl-empty">
                  <span class="mcsh-pl-empty-mark"><${Icon} name="package" size=${28} /></span>
                  <h3>${tt('plugins.noPluginsFound')}</h3>
                  <p>${tt('plugins.noPluginsDesc')}</p>
                </div>
              `
            : html`
                <div class=${refreshing ? 'mcsh-pl-grid mcsh-market-refreshing' : 'mcsh-pl-grid'} aria-busy=${refreshing ? 'true' : undefined}>
                  ${items.map((item) => {
                    const installing = (flash?.id === item.identifier && flash.status === 'installing')
                      || activeIds.has(item.identifier);
                    const installed = flash?.id === item.identifier && flash.status === 'success';
                    return html`
                      <button
                        type="button"
                        key=${`${item.source_uuid}-${item.identifier}`}
                        class="mcsh-pl-card"
                        disabled=${installing}
                        onClick=${() => setPicked({ ...item, serverUuid: uuid })}
                      >
                        <${PluginIcon} item=${item} />
                        <span class="mcsh-pl-card-body">
                          <span class="mcsh-pl-card-name">
                            <span>${item.name}</span>
                            ${item.premium && html`<span class="mcsh-pl-badge mcsh-pl-badge--premium">${tt('plugins.premium')}</span>`}
                            ${item.external && !item.premium
                              && html`<span class="mcsh-pl-badge mcsh-pl-badge--external">${tt('plugins.external')}</span>`}
                            ${installed
                              && html`
                                <span class="mcsh-pl-badge mcsh-pl-badge--ok">
                                  <${Icon} name="check" size=${10} />${tt('plugins.installed')}
                                </span>
                              `}
                            ${installing
                              && html`
                                <span class="mcsh-pl-badge mcsh-pl-badge--ok">
                                  <${Icon} name="loader" size=${10} class="mcsh-pl-spin" />${tt('plugins.installing')}
                                </span>
                              `}
                          </span>
                          <span class="mcsh-pl-card-desc">${item.description}</span>
                          <span class="mcsh-pl-card-meta">
                            <span class="mcsh-pl-pill">
                              <${Icon} name="download" size=${12} />${formatDownloads(item.downloads)}
                            </span>
                            ${item.rating > 0
                              && html`
                                <span class="mcsh-pl-pill">
                                  <${Icon} name="star" size=${12} />${item.rating.toFixed(1)}
                                </span>
                              `}
                            ${item.game_versions.slice(-2).reverse().map(
                              (ver) => html`<span class="mcsh-pl-pill" key=${ver}>${ver}</span>`,
                            )}
                            ${mixed && item.source_name && html`
                              <span class="mcsh-pl-pill mcsh-pl-pill--source">${item.source_name}</span>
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
            fallback=${{ href: 'https://www.spigotmc.org', host: 'spigotmc.org' }}
            className="mcsh-pl-credit"
            linkClass="mcsh-pl-credit-link"
          />
        `}

      ${picked
        && html`
          <${InstallModal}
            item=${picked}
            onClose=${() => setPicked(null)}
            onInstalling=${(item) => setFlash({ id: item.identifier, status: 'installing' })}
            onInstalled=${(item) => {
              setFlash({ id: item.identifier, status: 'success' });
              refreshAddonInventory(uuid, 'plugin');
              setInventoryKey((n) => n + 1);
            }}
          />
        `}
    </div>
  `;
}
