/**
 * The marketplace providers a search result can come from, keyed by the
 * API's `adapter_type`, with the site each credit line links to.
 *
 * A tab fans out over every configured source, so one page of mods can hold
 * Modrinth and CurseForge results side by side. The credit under the grid
 * names each provider that is on the page. Both terms of use ask for
 * attribution, and crediting one while listing the other's projects would be
 * wrong on both counts.
 */
export const PROVIDERS = {
  modrinth: { host: 'modrinth.com', href: 'https://modrinth.com' },
  curseforge: { host: 'curseforge.com', href: 'https://www.curseforge.com' },
  spiget: { host: 'spigotmc.org', href: 'https://www.spigotmc.org' },
};

/** The provider behind one result, or null for a source with no public site (a pasted link). */
export function providerFor(item) {
  return PROVIDERS[String(item?.adapter_type || '').toLowerCase()] || null;
}

/**
 * The providers to credit for a page of results, in order of first
 * appearance and without repeats. `fallback` is what a page credits when the
 * results do not say where they came from.
 */
export function creditsFor(items, fallback = null) {
  const out = [];
  const seen = new Set();
  (Array.isArray(items) ? items : []).forEach((item) => {
    const provider = providerFor(item);
    if (!provider || seen.has(provider.host)) return;
    seen.add(provider.host);
    out.push(provider);
  });
  if (!out.length && fallback?.host && fallback?.href) out.push(fallback);
  return out;
}

/** Whether a page of results spans more than one source, so each card should name its own. */
export function mixesSources(items) {
  return new Set((Array.isArray(items) ? items : []).map((item) => item?.source_uuid).filter(Boolean)).size > 1;
}
