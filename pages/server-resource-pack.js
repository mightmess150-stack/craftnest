/**
 * Resource Pack tab: the pack the server offers players when they join.
 *
 * Nothing is downloaded onto the server: `server.properties` carries a URL and
 * a SHA-1 and each player's game fetches the zip. The tab sets those from a
 * pasted link or from a Modrinth / CurseForge pick, whose CDN URL and hash the
 * source publishes.
 *
 * Laid out like the other software tabs: header, then the pack the server
 * offers now (or the link form), then search, sort, filters and the card grid
 * straight on the page. A card opens the version picker, and "Use this
 * version" writes the pick to `server.properties` through
 * `software/resource-pack`. A resource pack is not an install job, so none of
 * this goes through `software/install`.
 *
 * Guarded like the other software tabs too: the API lists only packs and
 * builds published for this server's Minecraft version, and refuses a pick
 * for another version, so nothing here can hand players a pack their game
 * cannot read.
 */
import { Fragment, h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import {
  FALLBACK_MOD_ICON,
  MOD_PAGE_SIZE,
  MOD_SORTS,
  formatDownloads,
  presentSearch,
  presentVersions,
  totalPages,
  versionTypeClass,
} from '../lib/mods.js';
import { shortDate } from '../lib/format.js';
import { OverlayClose, leavingClass, useOverlay, usePresence } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import {
  MarketplaceFilters,
  MarketplaceSkeleton,
  useMarketplaceFilters,
  useMarketplaceSearch,
} from '../components/marketplace-filters.js';
import { useConfirm } from '../components/ui.js';
import { showToast } from '../components/toast.js';
import { ProviderCredits } from '../components/provider-credits.js';
import { useResource } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import { mixesSources, providerFor } from '../lib/providers.js';
import { ManagementBanner } from '../components/addon-inline.js';

const html = htm.bind(h);

const KIND = 'resourcepack';

function shortHash(hash) {
  const value = String(hash || '');
  return value ? `${value.slice(0, 8)}…${value.slice(-6)}` : '';
}

/** The success line and the API's warning, which is a full sentence of its own. */
function withWarning(message, warning) {
  if (!warning) return message;
  return `${message}${/[.!?…]$/.test(message) ? '' : '.'} ${warning}`;
}

/** The file the pack URL points at, or its host when the path has no name. */
function packLabel(state) {
  const url = String(state?.url || '');
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    if (name) return name;
  } catch {
    /* not a URL the browser parses; the host is the next best name */
  }
  return state?.host || url;
}

/** `presentVersion` keeps loaders and dates; game versions ride on the raw row. */
function gameVersionsOf(row) {
  return Array.isArray(row?.game_versions) ? row.game_versions.map(String) : [];
}

function sortLabel(tt, value) {
  if (value === 'updated') return tt('plugins.recentlyUpdated');
  if (value === 'follows') return tt('plugins.mostFollowed');
  if (value === 'relevance') return tt('plugins.mostRelevant');
  return tt('plugins.mostDownloaded');
}

/** A pack's icon is decorative next to its name; a dead link falls back to the stock one. */
function PackIcon({ item, sizeClass = 'mcsh-mod-card-icon' }) {
  const [broken, setBroken] = useState(false);
  const src = !broken && item?.icon_url ? item.icon_url : FALLBACK_MOD_ICON;
  return html`
    <span class=${sizeClass} aria-hidden="true">
      <img src=${src} alt="" loading="lazy" onError=${() => setBroken(true)} />
    </span>
  `;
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
      <button type="button" class="mcsh-mod-page" disabled=${page <= 1} title=${tt('plugins.firstPage')} onClick=${() => onPage(1)}>
        <${Icon} name="chevrons-left" size=${16} />
      </button>
      <button type="button" class="mcsh-mod-page" disabled=${page <= 1} title=${tt('plugins.previousPage')} onClick=${() => onPage(page - 1)}>
        <${Icon} name="chevron-left" size=${16} />
      </button>
      <form class="mcsh-mod-page-form" onSubmit=${commit}>
        <input class="mcsh-mod-page-input" maxlength="10" value=${draft} onInput=${(e) => setDraft(e.target.value)} onBlur=${commit} />
        <span class="mcsh-mod-page-total">/ ${pages.toLocaleString()}</span>
      </form>
      <button type="button" class="mcsh-mod-page" disabled=${page >= pages} title=${tt('plugins.nextPage')} onClick=${() => onPage(page + 1)}>
        <${Icon} name="chevron-right" size=${16} />
      </button>
      <button type="button" class="mcsh-mod-page" disabled=${page >= pages} title=${tt('plugins.lastPage')} onClick=${() => onPage(pages)}>
        <${Icon} name="chevrons-right" size=${16} />
      </button>
    </div>
  `;
}

/**
 * The version step, in the install modal's shape. The API lists the builds
 * published for this server's Minecraft version, as it does for a mod, and
 * refuses any other on the way in. "Use this version" is a PUT of the pick:
 * the API resolves the source's CDN URL and SHA-1 and writes them to
 * server.properties.
 */
function VersionModal({ uuid, item, required: initialRequired, onClose, onApplied }) {
  // The versions are read after the dialog opens; the form under them slides if it moves.
  useGlide({ root: '.mcsh-mod-modal' });
  // Opening the dialog was the press that began this change: tell the glide, which only
  // slides what follows a press made after it mounted.
  useEffect(() => { window.dispatchEvent(new Event('pointerdown')); }, []);
  const tt = useT('server');
  const [versions, setVersions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [required, setRequired] = useState(Boolean(initialRequired));
  const [phase, setPhase] = useState('idle');
  const [error, setError] = useState('');
  const busy = phase === 'saving';
  const { leaving, close } = useOverlay(onClose, { busy });

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setSelected(null);
    api
      .get(`portal/servers/${uuid}/software/versions/${item.source_uuid}/${item.identifier}`, {
        query: { kind: KIND, limit: 40 },
      })
      .then((data) => {
        if (!alive) return;
        const raw = Array.isArray(data?.versions) ? data.versions : Array.isArray(data) ? data : [];
        const games = Object.fromEntries(raw.map((row) => [String(row.version_id || row.id || ''), gameVersionsOf(row)]));
        setVersions(presentVersions(data).map((v) => ({ ...v, game_versions: games[v.version_id] || [] })));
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
  }, [uuid, item.source_uuid, item.identifier]);

  async function apply() {
    if (!selected?.version_id) return;
    setPhase('saving');
    setError('');
    try {
      const result = await api.put(`portal/servers/${uuid}/software/resource-pack`, {
        source_uuid: item.source_uuid,
        identifier: item.identifier,
        version: selected.version_id,
        required,
      });
      setPhase('success');
      const warning = Array.isArray(result?.warnings) && result.warnings[0];
      showToast(withWarning(tt('resourcePack.set'), warning), 'ok');
      onApplied(result);
      setTimeout(onClose, 1200);
    } catch (err) {
      const message = formatApiError(err) || tt('resourcePack.failed');
      setPhase('idle');
      setError(message);
      showToast(message, 'error');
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
          <${PackIcon} item=${item} sizeClass="mcsh-mod-modal-icon" />
          <div>
            <h2 class="mcsh-mod-modal-title">${item.name}</h2>
            <p class="mcsh-mod-modal-sub">${item.author ? `${tt('modpacks.by')} ${item.author}` : tt('resourcePack.title')}</p>
          </div>
          <button type="button" class="mcsh-mod-modal-close" onClick=${close} disabled=${busy} aria-label=${tt('resourcePack.close')}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-mod-modal-body">
          ${(item.description || item.project_url) && html`
            <div class="mcsh-mod-modal-box">
              ${item.description && html`<p class="mcsh-mod-modal-lead">${item.description}</p>`}
              ${item.project_url && html`
                <a class="mcsh-mod-project-link" href=${item.project_url} target="_blank" rel="noopener noreferrer">
                  ${tt('marketplace.viewOnProvider', { provider: item.source_name || providerFor(item)?.host || '' })}
                  <${Icon} name="arrow-up-right" size=${12} />
                </a>
              `}
            </div>
          `}
          <div>
            <p class="mcsh-mod-ver-label">
              <${Icon} name="package" size=${16} class="mcsh-mod-ver-mark" />
              ${tt('resourcePack.pickVersion')}
            </p>
            <div class="mcsh-mod-versions">
              ${loading
                ? html`
                    <div class="mcsh-mod-ver-empty">
                      <${Icon} name="loader" size=${16} class="mcsh-spin-icon" />
                      ${tt('resourcePack.loading')}
                    </div>
                  `
                : versions.length === 0
                  ? html`<div class="mcsh-mod-ver-empty">${tt('resourcePack.noVersions')}</div>`
                  : versions.map((ver) => {
                      const on = selected?.version_id === ver.version_id;
                      // A build the source will not hand out (a CurseForge
                      // author's opt-out) is listed with its reason rather
                      // than failing after the button.
                      const held = !ver.installable;
                      return html`
                        <button
                          type="button"
                          key=${ver.version_id}
                          class=${on ? 'mcsh-mod-ver mcsh-mod-ver--on' : held ? 'mcsh-mod-ver mcsh-mod-ver--held' : 'mcsh-mod-ver'}
                          disabled=${held || busy}
                          title=${held ? (ver.reason_text || tt('marketplace.notInstallable')) : ''}
                          onClick=${() => setSelected(ver)}
                        >
                          <span class="mcsh-mod-ver-name">
                            <span>${ver.name}</span>
                            <span class=${versionTypeClass(ver.version_type)}>${ver.version_type}</span>
                            ${ver.game_versions.slice(0, 3).map((g) => html`<span class="mcsh-mod-pill" key=${g}>${g}</span>`)}
                            ${ver.game_versions.length > 3 && html`<span class="mcsh-mod-pill">+${ver.game_versions.length - 3}</span>`}
                            ${held && html`<span class="mcsh-mod-ver-held">${ver.reason_text || tt('marketplace.notInstallable')}</span>`}
                          </span>
                          <span class="mcsh-mod-ver-meta">
                            ${ver.release_date && html`<span class="mcsh-mod-ver-date">${shortDate(ver.release_date)}</span>`}
                            ${on && html`<${Icon} name="check" size=${16} class="mcsh-mod-ver-check" />`}
                          </span>
                        </button>
                      `;
                    })}
            </div>
          </div>
          <label class="mcsh-rp-toggle">
            <input type="checkbox" checked=${required} disabled=${busy} onChange=${(e) => setRequired(e.target.checked)} />
            ${tt('resourcePack.requireToggle')}
          </label>
          <div class="mcsh-mod-modal-box">
            <p>${tt('resourcePack.pickSubtitle')}</p>
          </div>
          ${error && html`<div class="mcsh-mod-modal-err"><${Icon} name="alert-triangle" size=${16} /><p>${error}</p></div>`}
        </div>
        <div class="mcsh-mod-modal-foot">
          <button type="button" class="mcsh-mod-ghost" disabled=${busy} onClick=${close}>${tt('resourcePack.cancel')}</button>
          <button
            type="button"
            class=${phase === 'success' ? 'mcsh-mod-go mcsh-mod-go--ok' : 'mcsh-mod-go'}
            disabled=${!selected || busy || phase === 'success'}
            onClick=${apply}
          >
            ${phase === 'saving'
              ? html`<${Icon} name="loader" size=${16} class="mcsh-spin-icon" />${tt('resourcePack.saving')}`
              : phase === 'success'
                ? html`<${Icon} name="check" size=${16} />${tt('resourcePack.applied')}`
                : html`<${Icon} name="image" size=${16} />${tt('resourcePack.usePack')}`}
          </button>
        </div>
      </div>
    </div>
    <//>
    <//>
  `;
}

/**
 * The marketplace grid, as the mods tab lays it out. The API narrows the
 * search to packs with a build for this server's Minecraft version, as it
 * does plugins, mods and datapacks; the caption beside the search says so,
 * and there is no dropdown to widen past it.
 */
function PackBrowser({ uuid, required, onApplied }) {
  const tt = useT('server');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sort, setSort] = useState(MOD_SORTS[0].value);
  const [sortOpen, setSortOpen] = useState(false);
  const sortMenu = usePresence(sortOpen);
  const [picked, setPicked] = useState(null);
  const filters = useMarketplaceFilters(uuid, KIND);
  const { page, setPage, search, loading, refreshing, error } = useMarketplaceSearch({
    uuid,
    kind: KIND,
    filters,
    query: debounced,
    sort,
    limit: MOD_PAGE_SIZE,
    present: presentSearch,
    failed: tt('resourcePack.noneFound'),
  });
  const sortMeta = MOD_SORTS.find((row) => row.value === sort) || MOD_SORTS[0];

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
  // Once a page mixes Modrinth and CurseForge each card names its own
  // provider; picking one in the filter clears the pills again.
  const mixed = mixesSources(items);

  return html`
    <${Fragment}>
      <div class="mcsh-mod-toolbar">
        <label class="mcsh-mod-search">
          <${Icon} name="search" size=${16} class="mcsh-mod-search-icon" />
          <input
            maxlength="200"
            class="mcsh-mod-search-input"
            type="search"
            value=${query}
            placeholder=${tt('resourcePack.searchPlaceholder')}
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
        <${MarketplaceFilters} filters=${filters} idPrefix="mcsh-rp-filter" />
      </div>

      <div class=${showPager ? '' : 'mcsh-pager-hold'} aria-hidden=${showPager ? undefined : 'true'}>
        <${Pager} tt=${tt} page=${showPager ? page : 1} pages=${showPager ? pages : 1} onPage=${setPage} />
      </div>

      ${loading
        ? html`<${MarketplaceSkeleton} grid="mcsh-mod-grid" label=${tt('resourcePack.loading')} />`
        : error
          ? html`
              <div class="mcsh-mod-empty">
                <span class="mcsh-mod-empty-mark"><${Icon} name="image" size=${28} /></span>
                <h3>${tt('resourcePack.noneFound')}</h3>
                <p>${error}</p>
              </div>
            `
          : items.length === 0
            ? html`
                <div class="mcsh-mod-empty">
                  <span class="mcsh-mod-empty-mark"><${Icon} name="image" size=${28} /></span>
                  <h3>${tt('resourcePack.noneFound')}</h3>
                  <p>${tt('resourcePack.noneDesc')}</p>
                </div>
              `
            : html`
                <div class=${refreshing ? 'mcsh-mod-grid mcsh-market-refreshing' : 'mcsh-mod-grid'} aria-busy=${refreshing ? 'true' : undefined}>
                  ${items.map(
                    (item) => html`
                      <button
                        type="button"
                        key=${`${item.source_uuid}-${item.identifier}`}
                        class="mcsh-mod-card"
                        onClick=${() => setPicked(item)}
                      >
                        <${PackIcon} item=${item} />
                        <span class="mcsh-mod-card-body">
                          <span class="mcsh-mod-card-name"><span>${item.name}</span></span>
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
            className="mcsh-mod-credit"
            linkClass="mcsh-mod-credit-link"
          />
        `}

      ${picked
        && html`
          <${VersionModal}
            uuid=${uuid}
            item=${picked}
            required=${required}
            onClose=${() => setPicked(null)}
            onApplied=${onApplied}
          />
        `}
    <//>
  `;
}

export function ResourcePackTab({ uuid, owner = true }) {
  const tt = useT('server');
  const { confirm, modal } = useConfirm();
  const { data: state, error: loadError, setData } = useResource(
    `${uuid}:resource-pack`,
    () => api.get(`portal/servers/${uuid}/software/resource-pack`),
    { words: (err) => formatApiError(err) || tt('resourcePack.failed') },
  );
  const loading = !state && !loadError;
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');
  const [sha1, setSha1] = useState('');
  const [prompt, setPrompt] = useState(state?.prompt || '');
  const [required, setRequired] = useState(Boolean(state?.required));

  // What the server holds is what the form starts from, whenever a new answer
  // lands (the first read, or a save).
  useEffect(() => {
    if (!state) return;
    setRequired(Boolean(state.required));
    setPrompt(state.prompt || '');
  }, [state]);

  const show = useCallback((data) => {
    setData(data);
  }, [setData]);

  async function apply(body) {
    setBusy(true);
    try {
      const result = await api.put(`portal/servers/${uuid}/software/resource-pack`, body);
      show(result);
      setEditing(false);
      const warning = Array.isArray(result?.warnings) && result.warnings[0];
      showToast(withWarning(tt('resourcePack.set'), warning), 'ok');
    } catch (err) {
      showToast(formatApiError(err) || tt('resourcePack.failed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    const ok = await confirm({
      title: tt('resourcePack.removeConfirmTitle'),
      body: tt('resourcePack.removeConfirmBody'),
      confirmLabel: tt('resourcePack.remove'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      show(await api.delete(`portal/servers/${uuid}/software/resource-pack`));
      showToast(tt('resourcePack.cleared'), 'ok');
    } catch (err) {
      showToast(formatApiError(err) || tt('resourcePack.failed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const configured = Boolean(state?.configured);
  const unsupported = Boolean(state) && state.supported === false;

  return html`
    <div class="mcsh-mod mcsh-rp">
      <div class="mcsh-mod-head">
        <span class="mcsh-mod-mark"><${Icon} name="image" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('resourcePack.title')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('resourcePack.subtitle')}</p>
        </div>
      </div>
      <${ManagementBanner} uuid=${uuid} owner=${owner} />

      ${unsupported
        ? html`<div class="mcsh-alert mcsh-alert--warn">${state.unsupported_reason || tt('resourcePack.unsupported')}</div>`
        : html`
            <section class=${configured ? 'mcsh-rp-card mcsh-rp-card--set' : 'mcsh-rp-card'}>
              ${loading
                ? html`<div class="mcsh-skel mcsh-rp-skel" aria-hidden="true"></div>`
                : loadError
                  ? html`<div class="mcsh-alert mcsh-alert--warn">${loadError}</div>`
                  : html`
                      <div class="mcsh-rp-row">
                        <span class="mcsh-rp-mark"><${Icon} name="image" size=${18} /></span>
                        <div class="mcsh-rp-body">
                          ${configured
                            ? html`
                                <div class="mcsh-rp-current">
                                  <span class="mcsh-rp-label">${tt('resourcePack.pack')}</span>
                                  <code title=${state.url}>${packLabel(state)}</code>
                                </div>
                                <p class="mcsh-rp-meta">
                                  ${state.host && html`<span>${state.host}</span>`}
                                  <span>${state.sha1 ? tt('resourcePack.sha1', { hash: shortHash(state.sha1) }) : tt('resourcePack.noSha1')}</span>
                                  ${state.prompt && html`<span>${tt('resourcePack.prompt', { prompt: state.prompt })}</span>`}
                                </p>
                              `
                            : html`
                                <strong class="mcsh-rp-title">${tt('resourcePack.none')}</strong>
                                <p class="mcsh-rp-desc">${tt('resourcePack.desc')}</p>
                              `}
                        </div>
                        ${!editing
                          && html`
                            <div class="mcsh-rp-actions">
                              ${configured
                                && html`
                                  <label class="mcsh-rp-toggle">
                                    <input
                                      type="checkbox"
                                      checked=${required}
                                      disabled=${busy}
                                      onChange=${(e) => {
                                        setRequired(e.target.checked);
                                        apply({ url: state.url, sha1: state.sha1, required: e.target.checked });
                                      }}
                                    />
                                    ${tt('resourcePack.requireToggle')}
                                  </label>
                                `}
                              <button
                                type="button"
                                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                                disabled=${busy}
                                onClick=${() => {
                                  setUrl(state?.url || '');
                                  setSha1(state?.sha1 || '');
                                  setEditing(true);
                                }}
                              >
                                <${Icon} name="link" size=${14} />
                                ${configured ? tt('resourcePack.editLink') : tt('resourcePack.useLink')}
                              </button>
                              ${configured
                                && html`
                                  <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-ai-remove" disabled=${busy} onClick=${remove}>
                                    <${Icon} name="trash" size=${14} />
                                    ${tt('resourcePack.remove')}
                                  </button>
                                `}
                            </div>
                          `}
                      </div>

                      ${editing
                        && html`
                          <form
                            class="mcsh-rp-form"
                            onSubmit=${(e) => {
                              e.preventDefault();
                              apply({ url: url.trim(), sha1: sha1.trim(), required, prompt });
                            }}
                          >
                            <div class="mcsh-rp-field mcsh-rp-field--wide">
                              <label class="mcsh-label" for="mcsh-rp-url">${tt('resourcePack.urlLabel')}</label>
                              <input id="mcsh-rp-url" class="mcsh-input" maxlength="2048" value=${url} placeholder=${tt('resourcePack.urlPlaceholder')} onInput=${(e) => setUrl(e.target.value)} required />
                            </div>
                            <div class="mcsh-rp-field">
                              <label class="mcsh-label" for="mcsh-rp-sha1">${tt('resourcePack.sha1Label')}</label>
                              <input id="mcsh-rp-sha1" class="mcsh-input" maxlength="40" value=${sha1} placeholder=${tt('resourcePack.sha1Placeholder')} onInput=${(e) => setSha1(e.target.value)} />
                            </div>
                            <div class="mcsh-rp-field">
                              <label class="mcsh-label" for="mcsh-rp-prompt">${tt('resourcePack.promptLabel')}</label>
                              <input id="mcsh-rp-prompt" class="mcsh-input" maxlength="1000" value=${prompt} placeholder=${tt('resourcePack.promptPlaceholder')} onInput=${(e) => setPrompt(e.target.value)} />
                            </div>
                            <div class="mcsh-rp-form-foot">
                              <label class="mcsh-rp-toggle">
                                <input type="checkbox" checked=${required} onChange=${(e) => setRequired(e.target.checked)} />
                                ${tt('resourcePack.requireToggle')}
                              </label>
                              <div class="mcsh-rp-actions">
                                <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => setEditing(false)}>${tt('resourcePack.cancel')}</button>
                                <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy || !url.trim()}>
                                  ${busy ? tt('resourcePack.saving') : tt('resourcePack.save')}
                                </button>
                              </div>
                            </div>
                          </form>
                        `}

                      ${configured && html`<p class="mcsh-ai-note">${tt('resourcePack.restartNote')}</p>`}
                    `}
            </section>

            <${PackBrowser} uuid=${uuid} required=${required} onApplied=${show} />
          `}
      ${modal}
    </div>
  `;
}
