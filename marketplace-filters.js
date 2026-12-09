/**
 * Provider, loader and game-version filters for the plugin, mod, datapack,
 * modpack and resource pack tabs.
 *
 * Plugins, mods and datapacks are searched for this server only: the API
 * narrows those kinds to the server's own loader and game version whatever
 * the request says, so every card opens on a picker with a build in it. The
 * loader and version dropdowns are not offered for them, and a caption names
 * the scope instead. "All versions" used to list Xaero's Minimap on a Forge
 * 26.3 server for a 26.2 Forge build that the picker then could not show.
 *
 * A modpack brings its own loader and game version (the install switches the
 * server's platform), so that tab keeps both dropdowns and starts them on
 * "All": a Paper 1.21 server browsing for a Fabric 1.20.1 pack must see it,
 * and the modal says where the pack takes the server before the install. A
 * server resource pack is scoped like a datapack (the API narrows it to the
 * server's Minecraft version) and has no loader at all, so its caption names
 * the version alone.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { useT } from '../lib/i18n.js';
import { useResource } from '../lib/panel-resource.js';
import { useSoftwareContext } from '../lib/software-context.js';
import { Select } from './select.js';

const html = htm.bind(h);

/** Mirrors the adapter's lists so the menu offers what the facet accepts. */
export const PLUGIN_LOADERS = ['paper', 'spigot', 'purpur', 'folia', 'bukkit', 'velocity', 'bungeecord', 'waterfall', 'sponge'];
export const MOD_LOADERS = ['fabric', 'forge', 'neoforge', 'quilt'];

const LOADER_NAMES = {
  paper: 'Paper',
  spigot: 'Spigot',
  purpur: 'Purpur',
  folia: 'Folia',
  bukkit: 'Bukkit',
  velocity: 'Velocity',
  bungeecord: 'BungeeCord',
  waterfall: 'Waterfall',
  sponge: 'Sponge',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
};

/** Kinds the API searches for this server only; the dropdowns would only widen past what fits. */
export const SERVER_SCOPED_KINDS = ['plugin', 'mod', 'datapack', 'resourcepack'];

/** Bedrock packs have no loader and are not narrowed by game version at all. */
export const BEDROCK_KINDS = ['bedrock_addon', 'bedrock_resource_pack'];

/**
 * Kinds with a game version but no loader: a Java resource pack is read by
 * the player's client, whatever the server runs. The API narrows these to
 * the server's version alone, so the scope caption names the version and
 * never a loader, and no loader dropdown is offered.
 */
export const LOADERLESS_KINDS = ['resourcepack'];

export function isServerScoped(kind) {
  return SERVER_SCOPED_KINDS.includes(kind) || BEDROCK_KINDS.includes(kind);
}

export function isBedrockKind(kind) {
  return BEDROCK_KINDS.includes(kind);
}

export function hasLoader(kind) {
  return !LOADERLESS_KINDS.includes(kind) && !BEDROCK_KINDS.includes(kind);
}

export function loadersFor(kind) {
  return kind === 'plugin' ? PLUGIN_LOADERS : MOD_LOADERS;
}

export function loaderName(slug) {
  return LOADER_NAMES[String(slug || '').toLowerCase()] || slug;
}

/** Kinds whose dropdowns start on "All": the pack decides, the server follows. */
export const PLATFORM_DEFINING_KINDS = ['modpack'];

/** The server's loader when it is one the marketplace kind can filter on. */
export function defaultLoader(context, kind) {
  if (!hasLoader(kind)) return '';
  if (PLATFORM_DEFINING_KINDS.includes(kind)) return '';
  const loader = String(context?.loader || '').toLowerCase();
  return loadersFor(kind).includes(loader) ? loader : '';
}

/** `1.21.1` and friends; `latest` and empty mean "no default". */
export function defaultGameVersion(context) {
  const raw = String(context?.game_version || '').trim();
  if (!raw || raw.toLowerCase() === 'latest') return '';
  return raw;
}

/** The filter arguments for the search body, empty when nothing is narrowed. */
export function filterBody(filters) {
  const body = {};
  // The API scopes these kinds itself; sending a loader or version could
  // only ask for something it will not honour.
  if (isServerScoped(filters?.kind)) return body;
  if (filters?.loader) body.loaders = [filters.loader];
  if (filters?.gameVersion) body.game_versions = [filters.gameVersion];
  return body;
}

/**
 * "Paper 1.21.4", or just the loader when the version is not pinned; for a
 * kind with no loader, just the version.
 */
export function scopeLabel(t, context, kind = null) {
  const loader = hasLoader(kind) ? loaderName(context?.loader) || String(context?.loader || '') : '';
  const version = defaultGameVersion(context);
  if (!loader && !version) return '';
  if (loader && version) return t('marketplace.forServer', { loader, version });
  return t('marketplace.forServerLoader', { loader: loader || version });
}

/** Newest first, the server's own version on top, no duplicates. */
export function versionOptions(current, catalog) {
  const seen = new Set();
  const out = [];
  const push = (v) => {
    const key = String(v || '').trim();
    if (!key || key.toLowerCase() === 'latest' || seen.has(key)) return;
    seen.add(key);
    out.push(key);
  };
  push(current);
  (catalog || []).forEach((row) => push(typeof row === 'string' ? row : row?.version_id || row?.name));
  return out;
}

/** The enabled, configured sources that serve this kind, as the API lists them. */
export function sourcesForKind(rows, kind) {
  const list = Array.isArray(rows) ? rows : Array.isArray(rows?.sources) ? rows.sources : [];
  return list.filter((row) => {
    if (!row || !row.uuid) return false;
    if (row.configured === false) return false;
    // A provider with nothing to browse (a pasted link) answers every search
    // empty; it is an install path, not a choice in this picker.
    if (row.supports_search === false) return false;
    const kinds = Array.isArray(row.supported_kinds) ? row.supported_kinds : null;
    return !kinds || kinds.includes(kind);
  });
}

const NO_VERSIONS = [];

/**
 * State for one tab: defaults come from the software context, then the
 * customer owns the values. The context, the version list and the provider
 * list are read through the panel's shared cache, so a tab that was open
 * before knows its defaults in its first render and `ready` is true at once.
 * `ready` flips once the defaults and the source list are known so the first
 * search does not run unfiltered and then again narrowed. An empty
 * `sourceUuid` means every provider: the search route fans out, and each
 * result carries its own `source_uuid` for install.
 */
export function useMarketplaceFilters(uuid, kind) {
  // What the customer picked; null is "follow the server's own value".
  const [pickedLoader, setLoader] = useState(null);
  const [pickedVersion, setGameVersion] = useState(null);
  const [sourceUuid, setSourceUuid] = useState('');
  const contextRes = useSoftwareContext(uuid);
  const context = contextRes.data;
  const sourcesRes = useResource(
    `${uuid}:software:sources:${kind}`,
    () => api.get(`portal/servers/${uuid}/software/sources`, { query: { kind } }).then((rows) => sourcesForKind(rows, kind)),
  );
  const slug = context?.specialization_slug || '';
  const versionsRes = useResource(
    `${uuid}:software:versions:${slug}`,
    () => (slug
      ? api
        .get(`portal/servers/${uuid}/software/catalog/${encodeURIComponent(slug)}/versions`, { query: { limit: 200 } })
        .catch(() => null)
      : Promise.resolve(null)),
  );

  useEffect(() => {
    setLoader(null);
    setGameVersion(null);
    setSourceUuid('');
  }, [uuid, kind]);

  const loader = pickedLoader ?? defaultLoader(context, kind);
  const gameVersion = pickedVersion ?? (PLATFORM_DEFINING_KINDS.includes(kind) ? '' : defaultGameVersion(context));
  const current = defaultGameVersion(context);
  const catalog = Array.isArray(versionsRes.data?.versions) ? versionsRes.data.versions : NO_VERSIONS;
  const sources = sourcesRes.data || [];
  const server = useMemo(
    () => (context ? { loader: context.loader || '', game_version: context.game_version || '' } : null),
    [context],
  );
  const ready = Boolean(context || contextRes.error) && Boolean(sourcesRes.data || sourcesRes.error);
  const versions = useMemo(() => versionOptions(current, catalog), [current, catalog]);

  const scoped = isServerScoped(kind);

  return {
    ready,
    kind,
    scoped,
    // What the API narrows a scoped search to; the caption reads it.
    server,
    loader,
    setLoader,
    gameVersion,
    setGameVersion,
    sourceUuid,
    setSourceUuid,
    sources,
    versions,
    body: { ...filterBody({ kind, loader, gameVersion }), ...(sourceUuid ? { source_uuid: sourceUuid } : {}) },
    // One value the search effects can depend on instead of three.
    key: scoped ? sourceUuid : `${sourceUuid}|${loader}|${gameVersion}`,
  };
}

/**
 * The search a marketplace tab shows, for one query, sort and page. Every
 * answer is kept under a key of what was asked, so a tab seen before draws
 * its first page at once and asks again in the background, and a press on
 * a page, a sort or a filter keeps the results on screen until the new ones
 * land (`refreshing`), instead of swapping them for a loading box.
 *
 * Changing the query, the sort or a filter starts again at page 1 in the same
 * render, so the search for the old page is never sent.
 *
 * Returns `{ page, setPage, search, loading, refreshing, error }`: `search`
 * is whatever `present` made of the last answer, `loading` is true while
 * nothing has been read yet, `error` a sentence when the ask failed.
 */
export function useMarketplaceSearch({ uuid, kind, filters, query, sort, limit, present, failed }) {
  const scope = `${query}|${sort}|${filters.key}`;
  const [at, setAt] = useState({ scope, page: 1 });
  const page = at.scope === scope ? at.page : 1;
  const setPage = (next) => setAt({ scope, page: next });
  const body = { query, kind, sort, page, limit, ...filters.body };
  const key = filters.ready ? `${uuid}:market:${kind}:${JSON.stringify(body)}` : `${uuid}:market:${kind}:waiting`;
  const res = useResource(
    key,
    () => (filters.ready
      ? api.post(`portal/servers/${uuid}/software/search`, body).then(present)
      : Promise.resolve(null)),
    { words: (err) => formatApiError(err) || failed },
  );
  const held = useRef(null);
  if (res.data) held.current = res.data;
  const search = res.data || (res.error ? null : held.current);
  return {
    page,
    setPage,
    search,
    loading: !search && !res.error,
    refreshing: Boolean(search) && !res.data && !res.error,
    error: res.data ? '' : res.error,
  };
}

/**
 * The grid a marketplace page shows while its first search is on its way:
 * cards of the real size in the tab's own grid, so what arrives takes their
 * place and moves nothing.
 */
export function MarketplaceSkeleton({ grid, label, count = 20 }) {
  return html`
    <div class=${grid} role="status" aria-label=${label} aria-busy="true">
      ${Array.from({ length: count }, (_, i) => html`<div key=${i} class="mcsh-skel mcsh-market-skel" aria-hidden="true"></div>`)}
    </div>
  `;
}

export function MarketplaceFilters({ filters, idPrefix = 'mcsh-mkt' }) {
  const t = useT('server');
  if (!filters.ready) {
    // The pickers wait for the server's own loader and version. Their place is
    // held at their usual size, so the search and the sort beside them do not
    // move when they arrive.
    // A Bedrock pack has one source worth searching and no scope caption, so
    // its group holds nothing at all once it is read.
    const bedrock = isBedrockKind(filters.kind);
    const pickers = bedrock ? 0 : filters.scoped ? 1 : 3;
    return html`
      <div class="mcsh-mkt-filters mcsh-mkt-filters--wait" aria-hidden="true">
        ${Array.from({ length: pickers }, (_, i) => html`<span key=${i} class="mcsh-skel mcsh-mkt-wait"></span>`)}
        ${filters.scoped && !bedrock && html`<span class="mcsh-skel mcsh-mkt-wait mcsh-mkt-wait--caption"></span>`}
      </div>
    `;
  }
  const providerOptions = [
    { value: '', label: t('marketplace.allProviders') },
    ...filters.sources.map((row) => ({ value: row.uuid, label: row.name || row.slug || row.adapter_type })),
  ];
  const providerSelect = filters.sources.length > 1
    && html`
      <${Select}
        id=${`${idPrefix}-provider`}
        class="mcsh-mkt-filter"
        aria-label=${t('marketplace.provider')}
        value=${filters.sourceUuid}
        options=${providerOptions}
        onChange=${filters.setSourceUuid}
      />
    `;

  if (filters.scoped) {
    // A Bedrock pack is not narrowed by anything, so there is no scope to caption.
    const label = isBedrockKind(filters.kind) ? '' : scopeLabel(t, filters.server, filters.kind);
    return html`
      <div class="mcsh-mkt-filters">
        ${providerSelect}
        ${label && html`<span class="mcsh-mkt-scope" title=${t('marketplace.forServerHint')}>${label}</span>`}
      </div>
    `;
  }

  const loaderOptions = [
    { value: '', label: t('marketplace.allLoaders') },
    ...loadersFor(filters.kind).map((slug) => ({ value: slug, label: loaderName(slug) })),
  ];
  const versionChoices = [
    { value: '', label: t('marketplace.allVersions') },
    ...filters.versions.map((v) => ({ value: v, label: v })),
  ];
  // A version the customer typed elsewhere (or an unusual current one) must
  // still be shown selected rather than falling back to "All versions".
  if (filters.gameVersion && !filters.versions.includes(filters.gameVersion)) {
    versionChoices.splice(1, 0, { value: filters.gameVersion, label: filters.gameVersion });
  }
  return html`
    <div class="mcsh-mkt-filters">
      ${providerSelect}
      ${hasLoader(filters.kind) && html`
        <${Select}
          id=${`${idPrefix}-loader`}
          class="mcsh-mkt-filter"
          aria-label=${t('marketplace.loader')}
          value=${filters.loader}
          options=${loaderOptions}
          onChange=${filters.setLoader}
        />
      `}
      <${Select}
        id=${`${idPrefix}-version`}
        class="mcsh-mkt-filter"
        aria-label=${t('marketplace.gameVersion')}
        value=${filters.gameVersion}
        options=${versionChoices}
        onChange=${filters.setGameVersion}
      />
    </div>
  `;
}
