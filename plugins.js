/**
 * Shape helpers for the Spigot Plugins marketplace tab.
 *
 * Search results come from Coritan `software/search` (Spiget adapter).
 * Premium / external flags live on `flags`, not the live Spiget field names.
 */

export const PLUGIN_PAGE_SIZE = 20;

export const PLUGIN_SORTS = [
  { value: '-downloads', labelKey: 'plugins.mostPopular', icon: 'download' },
  { value: '-updateDate', labelKey: 'plugins.recentlyUpdated', icon: 'clock' },
  { value: '-rating', labelKey: 'plugins.highestRated', icon: 'star' },
];

export const FALLBACK_PLUGIN_ICON = '/assets/images/resource_icon.png';

export function formatDownloads(value) {
  const num = Number(value) || 0;
  if (num >= 1e6) return `${(num / 1e6).toFixed(1)}M`;
  if (num >= 1e3) return `${(num / 1e3).toFixed(1)}K`;
  return String(num);
}

export function presentPlugin(row) {
  const item = row && typeof row === 'object' ? row : {};
  const flags = item.flags && typeof item.flags === 'object' ? item.flags : {};
  const versions = Array.isArray(item.game_versions)
    ? item.game_versions.map(String)
    : [];
  return {
    identifier: String(item.identifier || item.id || ''),
    name: item.name || item.identifier || '',
    description: item.description || item.tag || '',
    icon_url: item.icon_url || '',
    downloads: Number(item.downloads) || 0,
    rating: Number(item.rating) || 0,
    game_versions: versions,
    project_url: item.project_url || '',
    source_uuid: item.source_uuid || '',
    source_name: item.source_name || '',
    adapter_type: item.adapter_type || '',
    kind: item.kind || 'plugin',
    premium: Boolean(flags.premium || item.premium),
    external: Boolean(flags.external || item.external),
  };
}

export function presentSearch(data) {
  const raw = Array.isArray(data?.items)
    ? data.items
    : Array.isArray(data?.results)
      ? data.results
      : [];
  const items = raw.map(presentPlugin);
  const page = Number(data?.page) > 0 ? Number(data.page) : 1;
  const limit = Number(data?.limit) > 0 ? Number(data.limit) : PLUGIN_PAGE_SIZE;
  const total = Number(data?.total) || items.length;
  return {
    items,
    page,
    limit,
    total,
    has_more: Boolean(data?.has_more) || total > page * limit,
  };
}

export function totalPages(search) {
  const limit = search?.limit || PLUGIN_PAGE_SIZE;
  const total = Number(search?.total) || 0;
  if (total > 0) return Math.max(1, Math.ceil(total / limit));
  if (search?.has_more) return (search.page || 1) + 1;
  return Math.max(1, search?.page || 1);
}

export function pickSpigetSource(sources) {
  const list = Array.isArray(sources) ? sources : [];
  return (
    list.find((row) => String(row.adapter_type || '').toLowerCase() === 'spiget')
    || list.find((row) => /spiget|spigot/i.test(String(row.slug || row.name || '')))
    || list[0]
    || null
  );
}

export function pluginIcon(item) {
  return item?.icon_url || FALLBACK_PLUGIN_ICON;
}

export function visibleVersions(versions, expanded, limit = 3) {
  const list = Array.isArray(versions) ? [...versions].reverse() : [];
  if (expanded) return list;
  return list.slice(0, limit);
}

export function installKind(item) {
  if (item?.premium) return 'premium';
  if (item?.external) return 'external';
  return 'install';
}
