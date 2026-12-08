/**
 * Modpacks tab: browse Modrinth and CurseForge and install a pack.
 *
 * A CurseForge pack installs through its server pack (the adapter follows
 * `serverPackFileId`); packs that publish none are not listed at all, so
 * every card here can be installed.
 *
 * A pack brings its own loader and Minecraft version, and the install moves
 * the server to them; the tab is on every Java server, Paper and Vanilla
 * included, and the modal says what the picked version does to the server
 * before the customer commits. The /installing page then follows the
 * software change the install queued.
 *
 * Layout matches the live panel: header, search + sort, pager, card grid,
 * then an install modal with a version picker and Add vs Reset options.
 * Search, versions and install go through Coritan `software/search`,
 * `software/versions` and `software/install` (`mode: add|replace`), not the
 * live user-server modpacks install path or a client-side wipe.
 *
 * Reset & Install empties the server first, so it is confirmed the way the
 * Software tab confirms a wipe: the customer types the server name, and the
 * API refuses a `replace` install that does not carry it.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { shortDate } from '../lib/format.js';
import { navigate } from '../router.js';
import { staleSoftwareContext } from '../lib/software-context.js';
import { AddonInline, ManagementBanner } from '../components/addon-inline.js';
import { KIND_BACKUPS } from '../lib/server-addons.js';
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
  MODPACK_PAGE_SIZE,
  MODPACK_SORTS,
  formatDownloads,
  installMode,
  packIcon,
  platformChange,
  presentSearch,
  presentVersions,
  totalPages,
  versionTypeClass,
} from '../lib/modpacks.js';
import {
  isJobSuccess,
  pollSoftwareJob,
  rememberSoftwareJob,
} from '../lib/software-jobs.js';
import { JobProgress } from '../components/job-progress.js';
import { ProviderCredits } from '../components/provider-credits.js';
import { useGlide } from '../lib/panel-glide.js';
import { mixesSources } from '../lib/providers.js';
import { matchesConfirmName, serverConfirmName } from '../lib/software.js';

const html = htm.bind(h);

const CARD_ICON_CLASS = 'mcsh-mp-card-icon';
const MODAL_ICON_CLASS = 'mcsh-mp-modal-icon';

function PackIcon({ item, sizeClass = CARD_ICON_CLASS }) {
  return html`
    <span class=${sizeClass}>
      <img src=${packIcon(item)} alt=${item.name || ''} />
    </span>
  `;
}

function sortLabel(tt, value) {
  if (value === 'updated') return tt('modpacks.recentlyUpdated');
  if (value === 'follows') return tt('modpacks.mostFollowed');
  if (value === 'relevance') return tt('modpacks.mostRelevant');
  return tt('modpacks.mostDownloaded');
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
    <div class="mcsh-mp-pager">
      <button type="button" class="mcsh-mp-page" disabled=${page <= 1} title=${tt('modpacks.firstPage')} onClick=${() => onPage(1)}>
        <${Icon} name="chevrons-left" size=${16} />
      </button>
      <button type="button" class="mcsh-mp-page" disabled=${page <= 1} title=${tt('modpacks.previousPage')} onClick=${() => onPage(page - 1)}>
        <${Icon} name="chevron-left" size=${16} />
      </button>
      <form class="mcsh-mp-page-form" onSubmit=${commit}>
        <input class="mcsh-mp-page-input" maxlength="10" value=${draft} onInput=${(e) => setDraft(e.target.value)} onBlur=${commit} />
        <span class="mcsh-mp-page-total">/ ${pages.toLocaleString()}</span>
      </form>
      <button type="button" class="mcsh-mp-page" disabled=${page >= pages} title=${tt('modpacks.nextPage')} onClick=${() => onPage(page + 1)}>
        <${Icon} name="chevron-right" size=${16} />
      </button>
      <button type="button" class="mcsh-mp-page" disabled=${page >= pages} title=${tt('modpacks.lastPage')} onClick=${() => onPage(pages)}>
        <${Icon} name="chevrons-right" size=${16} />
      </button>
    </div>
  `;
}

/** The sentence(s) above the install options: where this version takes the server. */
function PlatformNote({ tt, item, server, version, reset }) {
  const move = platformChange(server, version);
  let text;
  if (!version || move.changes === null) text = tt('modpacks.platformUnknown');
  else if (!move.changes) text = tt('modpacks.platformKeep', { pack: item.name, target: move.target });
  else if (move.current) text = tt('modpacks.platformSwitch', { pack: item.name, target: move.target, current: move.current });
  else text = tt('modpacks.platformSwitchFromUnknown', { pack: item.name, target: move.target });
  // Keeping the files across a Minecraft version move is the one case a
  // world may not survive; a reset has no world to lose.
  const worldWarning = Boolean(version) && move.versionMoves && !reset;
  return html`
    <div class="mcsh-mp-platform" role="note">
      <${Icon} name="info" size=${16} class="mcsh-mp-platform-icon" />
      <div>
        <p>${text}</p>
        ${worldWarning && html`<p>${tt('modpacks.worldVersionWarning')}</p>`}
      </div>
    </div>
  `;
}

/**
 * `server` is the software context (loader, game version) the platform note
 * reads; `serverName` is the name the customer types to confirm a reset.
 */
function InstallModal({ uuid, owner = true, item, server, serverName, onClose }) {
  // The versions are read after the dialog opens; what is under them slides if it moves.
  useGlide({ root: '.mcsh-mp-modal' });
  // Opening the dialog was the press that began this change: tell the glide, which only
  // slides what follows a press made after it mounted.
  useEffect(() => { window.dispatchEvent(new Event('pointerdown')); }, []);
  const tt = useT('server');
  const [versions, setVersions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [reset, setReset] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [phase, setPhase] = useState('idle');
  const [error, setError] = useState('');
  const [job, setJob] = useState(null);
  const busy = phase === 'installing';
  const { leaving, close } = useOverlay(onClose, { busy });
  // A reset is confirmed by hand, the same way the Software tab confirms a wipe.
  const nameOk = !reset || matchesConfirmName(confirmName, serverName);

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
        query: { kind: 'modpack' },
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
  }, [item.serverUuid, item.source_uuid, item.identifier]);

  async function install() {
    if (!item.source_uuid || !item.identifier || !selected?.version_id) return;
    if (!nameOk) {
      setError(tt('serverSoftware.typeNameToConfirm'));
      return;
    }
    setPhase('installing');
    setError('');
    try {
      const queued = await api.post(`portal/servers/${item.serverUuid}/software/install`, {
        source_uuid: item.source_uuid,
        identifier: item.identifier,
        kind: 'modpack',
        version: selected.version_id,
        display_name: item.name,
        mode: installMode(reset),
        confirm_server_name: reset ? serverName : undefined,
        stop_server: true,
      });
      rememberSoftwareJob(item.serverUuid, queued);
      // A pack moves the server to its own loader and version.
      staleSoftwareContext(item.serverUuid);
      setJob(queued);
      if (queued?.uuid) {
        const poller = pollSoftwareJob(item.serverUuid, queued.uuid, setJob);
        const finalJob = await poller.promise;
        if (!isJobSuccess(finalJob)) {
          const message = finalJob?.error || tt('modpacks.installFailed');
          setPhase('error');
          setError(message);
          showToast(message, 'error');
          return;
        }
      }
      setPhase('success');
      setTimeout(() => navigate(`/servers/${item.serverUuid}/installing`), 800);
    } catch (err) {
      const denied = err?.status === 403;
      const message = denied
        ? tt('modpacks.noPermissionToInstall')
        : formatApiError(err) || tt('modpacks.installFailed');
      setPhase('error');
      setError(message);
      showToast(message, 'error');
    }
  }

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-mp-modal-scrim', leaving)}
      onClick=${(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div class="mcsh-mp-modal" role="dialog" aria-modal="true" aria-label=${item.name}>
        <div class="mcsh-mp-modal-head">
          <${PackIcon} item=${item} sizeClass=${MODAL_ICON_CLASS} />
          <div>
            <h2 class="mcsh-mp-modal-title">${item.name}</h2>
            ${item.author && html`<p class="mcsh-mp-modal-sub">${tt('modpacks.by')} ${item.author}</p>`}
          </div>
          <button type="button" class="mcsh-mp-modal-close" onClick=${close} disabled=${busy} aria-label=${tt('modpacks.cancel')}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-mp-modal-body">
          <div class="mcsh-mp-modal-box">
            <p class="mcsh-mp-modal-lead">${item.description}</p>
          </div>
          <div>
            <p class="mcsh-mp-ver-label">
              <${Icon} name="package" size=${16} class="mcsh-mp-ver-mark" />
              ${tt('modpacks.selectVersion')}
            </p>
            <div class="mcsh-mp-versions">
              ${loading
                ? html`
                    <div class="mcsh-mp-ver-empty">
                      <${Icon} name="loader" size=${16} class="mcsh-spin-icon" />
                      ${tt('modpacks.loadingModpacks')}
                    </div>
                  `
                : versions.length === 0
                  ? html`<div class="mcsh-mp-ver-empty">${tt('modpacks.noVersionsAvailable')}</div>`
                  : versions.map((ver) => {
                      const on = selected?.version_id === ver.version_id;
                      return html`
                        <button
                          type="button"
                          key=${ver.version_id}
                          class=${on ? 'mcsh-mp-ver mcsh-mp-ver--on' : 'mcsh-mp-ver'}
                          onClick=${() => setSelected(ver)}
                        >
                          <span class="mcsh-mp-ver-name">
                            <span>${ver.name}</span>
                            <span class=${versionTypeClass(ver.version_type)}>${ver.version_type}</span>
                            ${ver.loaders.map((loader) => html`<span class="mcsh-mp-pill" key=${loader}>${loader}</span>`)}
                            ${ver.game_versions.slice(0, 2).map((game) => html`<span class="mcsh-mp-pill" key=${`mc-${game}`}>${game}</span>`)}
                          </span>
                          <span class="mcsh-mp-ver-meta">
                            <span class="mcsh-mp-ver-date">${shortDate(ver.release_date)}</span>
                            ${on && html`<${Icon} name="check" size=${16} class="mcsh-mp-ver-check" />`}
                          </span>
                        </button>
                      `;
                    })}
            </div>
          </div>
          <${PlatformNote} tt=${tt} item=${item} server=${server} version=${selected} reset=${reset} />
          <div>
            <p class="mcsh-mp-ver-label">
              <${Icon} name="package" size=${16} class="mcsh-mp-ver-mark" />
              ${tt('modpacks.installationOptions')}
            </p>
            <div class="mcsh-mp-opts">
              <button
                type="button"
                class=${reset ? 'mcsh-mp-opt' : 'mcsh-mp-opt mcsh-mp-opt--on'}
                onClick=${() => setReset(false)}
              >
                <span class=${reset ? 'mcsh-mp-radio' : 'mcsh-mp-radio mcsh-mp-radio--on'}>
                  ${!reset && html`<${Icon} name="check" size=${12} />`}
                </span>
                <span>
                  <span class="mcsh-mp-opt-title">${tt('modpacks.addToExistingServer')}</span>
                  <span class="mcsh-mp-opt-desc">${tt('modpacks.addToExistingServerDescription')}</span>
                </span>
              </button>
              <button
                type="button"
                class=${reset ? 'mcsh-mp-opt mcsh-mp-opt--reset mcsh-mp-opt--on' : 'mcsh-mp-opt mcsh-mp-opt--reset'}
                onClick=${() => setReset(true)}
              >
                <span class=${reset ? 'mcsh-mp-radio mcsh-mp-radio--danger' : 'mcsh-mp-radio'}>
                  ${reset && html`<${Icon} name="check" size=${12} />`}
                </span>
                <span>
                  <span class="mcsh-mp-opt-title">
                    ${tt('modpacks.resetAndInstall')}
                    <span class="mcsh-mp-danger">${tt('modpacks.destructive')}</span>
                  </span>
                  <span class="mcsh-mp-opt-desc">${tt('modpacks.resetAndInstallDescription')}</span>
                </span>
              </button>
            </div>
            ${reset
              && html`
                <div class="mcsh-mp-warn">
                  <${Icon} name="alert-triangle" size=${16} />
                  <div>
                    <p class="mcsh-mp-warn-title">${tt('modpacks.warningAllDataDeleted')}</p>
                    <p>${tt('modpacks.warningAllDataDeletedDescription')}</p>
                  </div>
                </div>
                <label class="mcsh-sw-var mcsh-sw-confirm mcsh-mp-confirm">
                  <span>${tt('serverSoftware.typeNameToConfirm')}</span>
                  <input
                    class="mcsh-sw-confirm-input"
                    value=${confirmName}
                    placeholder=${serverName}
                    autocomplete="off"
                    disabled=${busy}
                    onInput=${(e) => {
                      setConfirmName(e.target.value);
                      // The unmatched-name notice goes as soon as typing resumes;
                      // a failed install's reason stays until the retry.
                      if (phase !== 'error') setError('');
                    }}
                  />
                </label>
              `}
          </div>
          <${AddonInline} uuid=${uuid} kind=${KIND_BACKUPS} form="row" compact=${true} owner=${owner} />
          ${job && html`<${JobProgress} job=${job} />`}
          ${error && html`<div class="mcsh-mp-modal-err"><${Icon} name="alert-triangle" size=${16} /><p>${error}</p></div>`}
        </div>
        <div class="mcsh-mp-modal-foot">
          <button type="button" class="mcsh-mp-ghost" disabled=${busy} onClick=${close}>
            ${tt('modpacks.cancel')}
          </button>
          <button
            type="button"
            class=${phase === 'success'
              ? 'mcsh-mp-go mcsh-mp-go--ok'
              : phase === 'error'
                ? 'mcsh-mp-go mcsh-mp-go--err'
                : reset
                  ? 'mcsh-mp-go mcsh-mp-go--reset'
                  : 'mcsh-mp-go'}
            disabled=${!selected || busy || phase === 'success' || !nameOk}
            onClick=${install}
          >
            ${phase === 'installing'
              ? html`<${Icon} name="loader" size=${16} class="mcsh-spin-icon" />${tt('modpacks.installing')}`
              : phase === 'success'
                ? html`<${Icon} name="check" size=${16} />Installed`
                : phase === 'error'
                  ? html`<${Icon} name="alert-triangle" size=${16} />Retry`
                  : html`<${Icon} name="package" size=${16} />${reset ? tt('modpacks.resetAndInstallButton') : tt('modpacks.installModpack')}`}
          </button>
        </div>
      </div>
    </div>
    <//>
    <//>
  `;
}

export function ModpacksTab({ uuid, server = null }) {
  const tt = useT('server');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sort, setSort] = useState(MODPACK_SORTS[0].value);
  const [sortOpen, setSortOpen] = useState(false);
  const sortMenu = usePresence(sortOpen);
  const [picked, setPicked] = useState(null);
  const filters = useMarketplaceFilters(uuid, 'modpack');
  const { page, setPage, search, loading, refreshing, error } = useMarketplaceSearch({
    uuid,
    kind: 'modpack',
    filters,
    query: debounced,
    sort,
    limit: MODPACK_PAGE_SIZE,
    present: presentSearch,
    failed: tt('modpacks.noModpacksFound'),
  });
  const sortMeta = MODPACK_SORTS.find((row) => row.value === sort) || MODPACK_SORTS[0];

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const close = () => setSortOpen(false);
    if (sortOpen) document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [sortOpen]);

  const items = search?.items || [];
  const pages = totalPages(search);
  const showPager = items.length > 0 && !error;
  const mixed = mixesSources(items);

  return html`
    <div class="mcsh-mp">
      <div class="mcsh-mp-head">
        <span class="mcsh-mp-mark"><${Icon} name="package" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('serverDetail.tabModpacks')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('modpacks.browseAndInstall')}</p>
        </div>
      </div>
      <${ManagementBanner} uuid=${uuid} owner=${server?.is_owner !== false} />

      <div class="mcsh-mp-toolbar">
        <label class="mcsh-mp-search">
          <${Icon} name="search" size=${16} class="mcsh-mp-search-icon" />
          <input
            class="mcsh-mp-search-input"
            type="search"
            maxlength="200"
            value=${query}
            placeholder=${tt('modpacks.searchPlaceholder')}
            onInput=${(e) => setQuery(e.target.value)}
          />
        </label>
        <div class="mcsh-mp-sort-wrap">
          <button
            type="button"
            class="mcsh-mp-sort"
            title=${tt('modpacks.sort')}
            onClick=${(e) => {
              e.stopPropagation();
              setSortOpen((open) => !open);
            }}
          >
            <${Icon} name=${sortMeta.icon} size=${16} class="mcsh-mp-sort-icon" />
            <span class="mcsh-mp-sort-label">${sortLabel(tt, sort)}</span>
            <${Icon} name="chevron-down" size=${14} class="mcsh-mp-sort-chevron" />
          </button>
          ${sortMenu.shown
            && html`
              <div class=${leavingClass('mcsh-mp-sort-menu', sortMenu.leaving)}>
                ${MODPACK_SORTS.map(
                  (row) => html`
                    <button
                      type="button"
                      key=${row.value}
                      class=${sort === row.value ? 'mcsh-mp-sort-item mcsh-mp-sort-item--on' : 'mcsh-mp-sort-item'}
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
        <${MarketplaceFilters} filters=${filters} idPrefix="mcsh-mp-filter" />
      </div>

      <div class=${showPager ? '' : 'mcsh-pager-hold'} aria-hidden=${showPager ? undefined : 'true'}>
        <${Pager} tt=${tt} page=${showPager ? page : 1} pages=${showPager ? pages : 1} onPage=${setPage} />
      </div>

      ${loading
        ? html`<${MarketplaceSkeleton} grid="mcsh-mp-grid" label=${tt('modpacks.loadingModpacks')} />`
        : error
          ? html`
              <div class="mcsh-mp-empty">
                <span class="mcsh-mp-empty-mark"><${Icon} name="package" size=${28} /></span>
                <h3>${tt('modpacks.noModpacksFound')}</h3>
                <p>${error}</p>
              </div>
            `
          : items.length === 0
            ? html`
                <div class="mcsh-mp-empty">
                  <span class="mcsh-mp-empty-mark"><${Icon} name="package" size=${28} /></span>
                  <h3>${tt('modpacks.noModpacksFound')}</h3>
                  <p>${tt('modpacks.tryAdjustingSearch')}</p>
                </div>
              `
            : html`
                <div class=${refreshing ? 'mcsh-mp-grid mcsh-market-refreshing' : 'mcsh-mp-grid'} aria-busy=${refreshing ? 'true' : undefined}>
                  ${items.map(
                    (item) => html`
                      <button
                        type="button"
                        key=${`${item.source_uuid}-${item.identifier}`}
                        class="mcsh-mp-card"
                        onClick=${() => setPicked({ ...item, serverUuid: uuid })}
                      >
                        <${PackIcon} item=${item} />
                        <span class="mcsh-mp-card-body">
                          <span class="mcsh-mp-card-name">${item.name}</span>
                          <span class="mcsh-mp-card-desc">${item.description}</span>
                          <span class="mcsh-mp-card-meta">
                            <span class="mcsh-mp-pill">
                              <${Icon} name="download" size=${12} />${formatDownloads(item.downloads)}
                            </span>
                            ${item.follows > 0 && html`
                              <span class="mcsh-mp-pill">
                                <${Icon} name="users" size=${12} />${formatDownloads(item.follows)}
                              </span>
                            `}
                            ${item.loaders.slice(0, 2).map(
                              (loader) => html`<span class="mcsh-mp-pill" key=${`loader-${loader}`}>${loader}</span>`,
                            )}
                            ${item.categories.slice(0, 2).map(
                              (cat) => html`<span class="mcsh-mp-pill" key=${cat}>${cat}</span>`,
                            )}
                            ${mixed && item.source_name && html`
                              <span class="mcsh-mp-pill mcsh-mp-pill--source">${item.source_name}</span>
                            `}
                          </span>
                        </span>
                      </button>
                    `,
                  )}
                </div>
              `}

      ${showPager && html`<${Pager} tt=${tt} page=${page} pages=${pages} onPage=${setPage} />`}

      ${items.length > 0
        && html`
          <${ProviderCredits}
            items=${items}
            fallback=${{ href: 'https://modrinth.com', host: 'modrinth.com' }}
            className="mcsh-mp-credit"
            linkClass="mcsh-mp-credit-link"
          />
        `}

      ${picked && html`
        <${InstallModal}
          uuid=${uuid}
          owner=${server?.is_owner !== false}
          item=${picked}
          server=${filters.server}
          serverName=${serverConfirmName(server)}
          onClose=${() => setPicked(null)}
        />
      `}
    </div>
  `;
}
