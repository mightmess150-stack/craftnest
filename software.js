/**
 * Shape helpers for the Server Software tab.
 *
 * Edition comes from software context, never a hardcoded egg id. Catalog
 * groups map onto `welcomeInstall.categories.*` where those keys exist;
 * proxies keep the API label because the locale has no proxies bucket.
 */

import { api } from '../api.js';
import { presentBedrockUpdate, presentUdpWindow } from './bedrock-dedicated.js';

export const EDITION_ICONS = {
  java: '/assets/images/software/java-edition.png',
  bedrock: '/assets/images/software/bedrock-edition.png',
};

/** Software MCJars does not carry, so the API sends no icon_url for it. */
export const SOFTWARE_ICONS = {
  'minecraft-bedrock': EDITION_ICONS.bedrock,
  'minecraft-geyser': '/assets/images/software/geyser.png',
};

/** Same Minecraft software list and order as Minehost's order form. */
export const MINEHOST_SOFTWARE_ORDER = [
  'minecraft-paper',
  'minecraft-vanilla',
  'minecraft-fabric',
  'minecraft-forge',
  'minecraft-purpur',
  'minecraft-neoforge',
  // Experimental: the checkout marks it (`group` is `experimental`).
  'minecraft-pumpkin',
  'minecraft-velocity',
  'minecraft-waterfall',
  'minecraft-bungeecord',
  'minecraft-bedrock',
  'minecraft-geyser',
];

export function asSpecializationList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.specializations)) return data.specializations;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

export function specKey(row) {
  return String(row?.slug || row?.id || '');
}

/** Keep Minehost's curated order; drop anything it does not sell. */
export function presentStorefrontSoftware(list) {
  const rows = asSpecializationList(list);
  const bySlug = new Map(rows.map((row) => [specKey(row), row]));
  const ordered = MINEHOST_SOFTWARE_ORDER.map((slug) => bySlug.get(slug)).filter(Boolean);
  const visible = ordered.length ? ordered : rows;
  return visible.map((row) => ({ ...row, icon_url: softwareIcon(row) }));
}

const _softwareCache = new Map();
const _softwareInflight = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function softwareCacheKey(productSlug) {
  return productSlug || '';
}

/** Plans-page cache so checkout does not start from an empty list. */
export async function loadStorefrontSoftware({ productSlug = '', force = false } = {}) {
  const key = softwareCacheKey(productSlug);
  if (!force && _softwareCache.has(key)) return _softwareCache.get(key);
  if (!force && _softwareInflight.has(key)) return _softwareInflight.get(key);

  const started = (async () => {
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const query = productSlug ? { product_slug: productSlug } : {};
        const data = await api.get('storefront/specializations', { query, public: true });
        let rows = presentStorefrontSoftware(asSpecializationList(data));
        if (!rows.length && productSlug) {
          const fallback = await api.get('storefront/specializations', { public: true });
          rows = presentStorefrontSoftware(asSpecializationList(fallback));
        }
        if (rows.length) _softwareCache.set(key, rows);
        return rows;
      } catch (err) {
        lastError = err;
        if (productSlug) {
          try {
            const fallback = await api.get('storefront/specializations', { public: true });
            const rows = presentStorefrontSoftware(asSpecializationList(fallback));
            if (rows.length) {
              _softwareCache.set(key, rows);
              return rows;
            }
          } catch {
            /* keep retrying the product-scoped call */
          }
        }
        const transient = Boolean(err?.transient || err?.status === 429 || err?.status === 0);
        if (transient && attempt < 2) {
          const wait = err?.retryAfter ? Number(err.retryAfter) * 1000 : 400 * (attempt + 1);
          await sleep(Number.isFinite(wait) ? Math.min(wait, 2000) : 400);
          continue;
        }
        break;
      }
    }
    throw lastError || new Error('Failed to load software');
  })().finally(() => {
    _softwareInflight.delete(key);
  });

  _softwareInflight.set(key, started);
  return started;
}

export const BEDROCK_OVERWRITE_DIRS = [
  'config/',
  'behavior_packs/',
  'resource_packs/',
  'definitions/',
  'data/',
];

const CATEGORY_KEYS = {
  recommended: 'welcomeInstall.categories.recommended',
  established: 'welcomeInstall.categories.established',
  experimental: 'welcomeInstall.categories.experimental',
  miscellaneous: 'welcomeInstall.categories.miscellaneous',
  other: 'welcomeInstall.categories.miscellaneous',
  limbos: 'welcomeInstall.categories.limbos',
};

const GROUP_ORDER = [
  'recommended',
  'established',
  'experimental',
  'proxies',
  'limbos',
  'other',
  'miscellaneous',
];

export function normalizeEdition(value) {
  return String(value || '').toLowerCase() === 'bedrock' ? 'bedrock' : 'java';
}

export function presentContext(data) {
  const row = data && typeof data === 'object' ? data : {};
  const family = String(row.loader_family || '').toLowerCase();
  const edition = normalizeEdition(row.edition || (family === 'bedrock' ? 'bedrock' : 'java'));
  return {
    edition,
    loader: row.loader || '',
    loader_family: row.loader_family || '',
    mcjars_type: row.mcjars_type || '',
    game_version: row.game_version || '',
    specialization_slug: row.specialization_slug || '',
    specialization_name: row.specialization_name || '',
    installed_software: row.installed_software || null,
    needs_software_change: Boolean(row.needs_software_change),
    startup_mismatch: Boolean(row.startup_mismatch),
    active_installs: Array.isArray(row.active_installs) ? row.active_installs : [],
    install_busy: Boolean(row.install_busy),
    runtime_template_slug: row.runtime_template_slug || '',
    runtime_template_name: row.runtime_template_name || '',
    runtime_java: row.runtime_java ?? runtimeJava(row.runtime_template_slug),
    loader_build: row.loader_build || '',
    // Bedrock crossplay (Geyser + Floodgate) on a Java server: state, whether it
    // can be offered here and why not, and where Bedrock players join.
    bedrock_bridge: row.bedrock_bridge && typeof row.bedrock_bridge === 'object' ? row.bedrock_bridge : null,
    // ViaVersion and ViaBackwards: on unless the owner turned them off, what
    // is installed, and why a server that cannot load plugins goes without.
    via_plugins: row.via_plugins && typeof row.via_plugins === 'object' ? row.via_plugins : null,
    // Bedrock Dedicated Server only (null elsewhere): the newer version on
    // offer, and how many UDP ports its players have between them.
    bedrock_update: presentBedrockUpdate(row.bedrock_update),
    bedrock_udp_window: presentUdpWindow(row.bedrock_udp_window),
  };
}

/** `ViaVersion 5.12.0 · ViaBackwards 5.12.0`, whichever halves are known. */
export function viaVersions(via) {
  return [
    via?.viaversion_version && `ViaVersion ${via.viaversion_version}`,
    via?.viabackwards_version && `ViaBackwards ${via.viabackwards_version}`,
  ].filter(Boolean).join(' · ');
}

/**
 * `Geyser 2.9.1 · Floodgate 2.2.4`, whichever halves are known. A development
 * build is named as GitHub lists it: its branch and build number,
 * `Geyser feature/26.3 #2261`.
 */
export function bridgeVersions(bridge) {
  const development = bridge?.geyser_channel === 'development' && bridge?.geyser_build;
  return [
    bridge?.geyser_version && (development ? `Geyser ${bridge.geyser_version} #${bridge.geyser_build}` : `Geyser ${bridge.geyser_version}`),
    bridge?.floodgate_version && `Floodgate ${bridge.floodgate_version}`,
  ].filter(Boolean).join(' · ');
}

/**
 * Which edition cards How to Join shows, from the software context as the API
 * sends it.
 *
 * Bedrock clients dial a Bedrock Dedicated Server and a standalone Geyser
 * alike (`crossplay`, as `BEDROCK_EDITIONS` in app/modules/container/ports.py
 * has it), so both list Bedrock alone. A Java server lists Java. It lists
 * Bedrock beside it, on the port the edge answers Bedrock on, only while
 * crossplay is on and has not failed. The Software tab applies the same test
 * before it says where Bedrock players join. No edition (not Minecraft, or the
 * context not read yet) keeps both cards, as the dialog always did, rather
 * than guess.
 */
export function joinEditions(ctx) {
  const family = String(ctx?.loader_family || '').toLowerCase();
  const edition = String(ctx?.edition || (family === 'bedrock' ? 'bedrock' : '')).toLowerCase();
  if (!edition) return { java: true, bedrock: true, bedrockPort: null };
  if (edition === 'bedrock' || edition === 'crossplay') {
    return { java: false, bedrock: true, bedrockPort: null };
  }
  const bridge = ctx?.bedrock_bridge && typeof ctx.bedrock_bridge === 'object' ? ctx.bedrock_bridge : null;
  const crossplay = Boolean(bridge?.enabled) && String(bridge.state || '') !== 'failed';
  return {
    java: true,
    bedrock: crossplay,
    bedrockPort: crossplay ? Number(bridge.join?.port) || null : null,
  };
}

/**
 * What How to Join and the crossplay cards add for Bedrock players on a Java
 * server. `direct` is Geyser's own `host:port` for players who join the IP
 * directly: null on a free server, with crossplay off or failed, and while
 * Geyser is still installing. `installing` is true while it is, when no
 * Bedrock address is shown yet.
 *
 * @param {object|null} ctx the software context as the API sends it
 * @returns {{ direct: string|null, installing: boolean }}
 */
export function bedrockJoinDetails(ctx) {
  const bridge = ctx?.bedrock_bridge && typeof ctx.bedrock_bridge === 'object' ? ctx.bedrock_bridge : null;
  const live = Boolean(bridge?.enabled) && String(bridge.state || '') !== 'failed';
  const installing = live && String(bridge.state || '') === 'installing';
  const direct = typeof bridge?.join?.direct === 'string' ? bridge.join.direct.trim() : '';
  return { direct: live && !installing && direct ? direct : null, installing };
}

export function softwareIcon(row) {
  if (row?.icon_url) return row.icon_url;
  const slug = specKey(row) || String(row?.specialization_slug || row?.key || '');
  if (SOFTWARE_ICONS[slug]) return SOFTWARE_ICONS[slug];
  if (normalizeEdition(row?.edition) === 'bedrock') return EDITION_ICONS.bedrock;
  return '';
}

export function presentCatalogItem(item) {
  const row = item && typeof item === 'object' ? item : {};
  const family = String(row.loader_family || '').toLowerCase();
  const group = row.group === 'miscellaneous' ? 'other' : row.group || 'other';
  return {
    key: String(row.key || row.specialization_slug || ''),
    name: row.name || row.key || '',
    description: row.description || '',
    icon_url: softwareIcon(row),
    color: row.color || '',
    edition: normalizeEdition(row.edition || (family === 'bedrock' ? 'bedrock' : '')),
    is_current: Boolean(row.is_current),
    group,
    experimental: Boolean(row.experimental),
    deprecated: Boolean(row.deprecated),
    version_count: Number(row.version_count) || 0,
    categories: Array.isArray(row.categories) ? row.categories.map(String) : [],
    required_variables: Array.isArray(row.required_variables)
      ? row.required_variables.map((entry) => ({
          name: entry?.name || String(entry || ''),
          default: entry?.default || '',
        }))
      : [],
    variables: askedVariables(row),
    specialization_slug: row.specialization_slug || row.key || '',
    mcjars_type: String(row.mcjars_type || '').toUpperCase(),
  };
}

export function presentCatalog(data) {
  const groups = Array.isArray(data?.groups) ? data.groups : [];
  const presented = groups.map((group) => ({
    key: group.key === 'miscellaneous' ? 'other' : group.key,
    label: group.label || '',
    items: (group.items || []).map(presentCatalogItem),
  }));
  return {
    current: data?.current && typeof data.current === 'object' ? data.current : {},
    groups: presented,
    items: presented.flatMap((group) => group.items),
  };
}

export function filterCatalogItems(items, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return items || [];
  return (items || []).filter((item) => {
    const hay = [item.name, item.description, item.key, ...(item.categories || [])]
      .join(' ')
      .toLowerCase();
    return hay.includes(needle);
  });
}

export function groupCatalogItems(items) {
  const grouped = {};
  for (const item of items || []) {
    const key = item.group === 'miscellaneous' ? 'other' : item.group || 'other';
    (grouped[key] ||= []).push(item);
  }
  return GROUP_ORDER.filter((key) => grouped[key]?.length).map((key) => ({
    key,
    items: grouped[key],
  }));
}

export function javaItems(items) {
  return (items || []).filter((item) => normalizeEdition(item.edition) !== 'bedrock');
}

export function bedrockItems(items) {
  return (items || []).filter((item) => normalizeEdition(item.edition) === 'bedrock');
}

export function pickEditionItem(items, edition) {
  const pool = normalizeEdition(edition) === 'bedrock' ? bedrockItems(items) : javaItems(items);
  return pool.find((item) => item.is_current) || pool[0] || null;
}

export function currentCatalogItem(items, context) {
  const slug = context?.specialization_slug || '';
  return (
    (items || []).find((item) => item.is_current)
    || (slug && (items || []).find((item) => item.key === slug || item.specialization_slug === slug))
    || null
  );
}

export function categoryLocaleKey(groupKey) {
  return CATEGORY_KEYS[groupKey] || null;
}

export function groupHeading(groupKey, catalogGroups, fallbackLabel) {
  const key = categoryLocaleKey(groupKey);
  if (key) return { kind: 'locale', key };
  const fromApi = (catalogGroups || []).find((group) => group.key === groupKey);
  return { kind: 'text', text: fromApi?.label || fallbackLabel || groupKey };
}

export function presentVersions(data) {
  const versions = Array.isArray(data?.versions) ? data.versions : [];
  return {
    versions: versions.map((row) => ({
      version_id: String(row.version_id || row.name || ''),
      name: row.name || row.version_id || '',
      required_java: row.required_java ?? null,
      supported: row.supported !== false,
      build_number: row.build_number ?? null,
      recommended_runtime_name: row.recommended_runtime_name || '',
      recommended_runtime_slug: row.recommended_runtime_slug || '',
    })),
    defaults: data?.defaults && typeof data.defaults === 'object' ? data.defaults : {},
    current_version: data?.current_version || '',
    runtimes: presentRuntimes(data?.runtimes),
  };
}

/** The Java major a `java-N` runtime template slug names, or null. */
export function runtimeJava(slug) {
  const m = /^java-(\d+)$/.exec(String(slug || '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * The runtimes a server can run on, newest Java first. The catalog lists them
 * by slug, which puts `java-8` after `java-25`; a picker wants the number.
 */
export function presentRuntimes(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row && row.slug)
    .map((row) => ({
      slug: String(row.slug),
      name: row.name || row.slug,
      docker_image: row.docker_image || '',
      java: runtimeJava(row.slug),
    }))
    .sort((a, b) => (b.java ?? -1) - (a.java ?? -1) || a.slug.localeCompare(b.slug));
}

/** Loader families whose publisher builds are worth pinning: each is a loader version. */
export const BUILD_PICKABLE_TYPES = new Set(['FABRIC', 'FORGE', 'NEOFORGE', 'QUILT']);

export function buildsPickable(item, context) {
  const type = String(item?.mcjars_type || item?.software_identifier || item?.key || '').toUpperCase();
  if (BUILD_PICKABLE_TYPES.has(type)) return true;
  const slug = String(item?.slug || item?.key || item?.specialization_slug || '').toLowerCase();
  return /(^|-)(fabric|forge|neoforge|quilt)($|-)/.test(slug);
}

/**
 * The builds endpoint payload, newest first, with a label a customer can read.
 * `key` is what a picker must use as an option's value: the loader version.
 * `build_number` repeats within a game version (MCJars gives nearly every
 * Forge and Fabric build #1), so keyed on it every option is the same option.
 */
export function presentBuilds(data) {
  const rows = Array.isArray(data?.builds) ? data.builds : [];
  return {
    pickable: Boolean(data?.pickable),
    builds: rows
      .filter((row) => row && row.build_number != null)
      .map((row) => ({
        key: String(row.key || row.project_version || row.build_number),
        build_number: Number(row.build_number),
        project_version: row.project_version || '',
        label: row.project_version
          ? `${row.project_version} (#${row.build_number})`
          : `#${row.build_number}`,
        experimental: Boolean(row.experimental),
        installable: row.installable !== false,
        created: row.created || '',
      })),
  };
}

/**
 * Whether running `version` on `runtimeSlug` is below what the software asks
 * for. Older Java than required is the one combination that will not start;
 * newer is allowed, because that is exactly what a plugin needing Java 25 on
 * Paper's Java 21 line is about.
 */
export function runtimeBelowRequirement(runtimeSlug, version) {
  const have = runtimeJava(runtimeSlug);
  const need = Number(version?.required_java);
  if (have == null || !need) return false;
  return have < need;
}

export function filterVersions(versions, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return versions || [];
  return (versions || []).filter(
    (row) =>
      String(row.version_id).toLowerCase().includes(needle)
      || String(row.name || '').toLowerCase().includes(needle),
  );
}

/** How many versions the inline picker lays out before folding the rest. */
export const VERSION_PREVIEW = 12;

/**
 * The first fold of a version grid: the newest `limit`, plus any pinned ids
 * (the selection and the installed version) that would otherwise be hidden.
 * A "Current" tile the customer cannot see is a question they cannot answer.
 * `all` hands the whole list back untouched.
 */
export function previewVersions(rows, { limit = VERSION_PREVIEW, pinned = [], all = false } = {}) {
  const list = rows || [];
  if (all || list.length <= limit) return { rows: list, folded: false, hidden: 0 };
  const shown = list.slice(0, limit);
  const seen = new Set(shown.map((row) => row.version_id));
  for (const id of pinned) {
    if (!id || seen.has(id)) continue;
    const row = list.find((entry) => entry.version_id === id);
    if (!row) continue;
    shown.push(row);
    seen.add(id);
  }
  return { rows: shown, folded: true, hidden: list.length - shown.length };
}

/** The newest version still supported. That is what a "Latest" tag means. */
export function latestVersionId(versions) {
  return (versions || []).find((row) => row.supported)?.version_id || '';
}

/**
 * The Software tab's own URL state. `install` names the software whose
 * install panel is open; `reset` is the dashboard's Danger Zone arriving.
 * `basePath` is the page's current pathname, which may name the server by
 * something other than its uuid.
 */
export function softwareTabHref(basePath, { install = '', reset = false } = {}) {
  const query = new URLSearchParams({ tab: 'server-software' });
  if (install) query.set('install', install);
  if (reset) query.set('reset', '1');
  return `${basePath || '/'}?${query.toString()}`;
}

export function preferredVersionId(payload) {
  const list = payload?.versions || [];
  const preferred = payload?.defaults?.software_version;
  const match = list.find((row) => String(row.version_id) === String(preferred));
  if (match) return match.version_id;
  const current = payload?.current_version;
  const currentMatch = list.find((row) => String(row.version_id) === String(current));
  return currentMatch?.version_id || list[0]?.version_id || '';
}

export function serverConfirmName(server) {
  return String(server?.name || server?.hostname || '').trim();
}

/**
 * Whether what the customer typed names the server. Case does not count, so
 * `yorokobi` confirms a server called `Yorokobi`. The API compares
 * `confirm_server_name` the same way. A server with no name cannot be
 * confirmed.
 */
export function matchesConfirmName(typed, serverName) {
  const expected = String(serverName || '').trim().toLowerCase();
  return Boolean(expected) && String(typed || '').trim().toLowerCase() === expected;
}

/**
 * The variables a catalog row asks for, each with `required`. An older
 * payload lists only the required ones.
 */
export function askedVariables(row) {
  const listed = Array.isArray(row?.variables) && row.variables.length
    ? row.variables
    : (Array.isArray(row?.required_variables) ? row.required_variables : []).map((entry) => ({ ...entry, required: true }));
  return listed.map((entry) => ({
    name: entry?.name || String(entry || ''),
    default: entry?.default || '',
    required: entry?.required !== false,
  }));
}

/**
 * Starting values: a required variable's default, and nothing for an
 * optional one, so a reinstall does not write the recipe's default over
 * what the server has (its default shows as the placeholder).
 */
export function extraVariableDefaults(item) {
  const vars = {};
  for (const entry of item?.variables || askedVariables(item)) {
    if (entry.name) vars[entry.name] = entry.required === false ? '' : entry.default || '';
  }
  return vars;
}

export function missingVariableNames(item, values) {
  return (item?.variables || askedVariables(item))
    .filter((entry) => entry.required !== false)
    .map((entry) => entry.name)
    .filter((name) => name && !String(values?.[name] || '').trim());
}
