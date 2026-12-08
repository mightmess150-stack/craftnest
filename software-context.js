/**
 * What a server's software context says, read once for every tab that wants it.
 *
 * The plugin, mod, modpack, datapack, resource pack and add-on pages, Advanced
 * Settings and the Software tab all start from the same answer: the edition,
 * the loader, the game version and which kinds of add-on the server loads.
 * They share one key, so a tab opened after another draws from it at once and
 * asks again in the background, and a change made in one tab (crossplay, the
 * software, safe mode) reaches the others through `reloadSoftwareContext`.
 */
import { api } from '../api.js';
import { fetchInto, markStale, peek, useResource, warm } from './panel-resource.js';

/** The key the software context lives under: one per server. */
export const softwareContextKey = (uuid) => `${uuid}:software:context`;

/** Ask the API for the context. */
export const loadSoftwareContext = (uuid) => api.get(`portal/servers/${uuid}/software/context`);

/** The held context, or null when nothing has read it yet. */
export function heldSoftwareContext(uuid) {
  return peek(softwareContextKey(uuid))?.data ?? null;
}

/** Read the context ahead of the tab that will want it. Never throws. */
export function warmSoftwareContext(uuid) {
  return warm(softwareContextKey(uuid), () => loadSoftwareContext(uuid));
}

/**
 * Ask again now and put the answer under the shared key. The tabs that show
 * it keep drawing the old one until the new one lands. Resolves to the new
 * context, or null when the API refused.
 */
export function reloadSoftwareContext(uuid) {
  return fetchInto(softwareContextKey(uuid), () => loadSoftwareContext(uuid), { force: true }).catch(() => null);
}

/** Say the context may have changed: the next tab to use it asks again. */
export function staleSoftwareContext(uuid) {
  markStale(softwareContextKey(uuid));
}

/**
 * `{ data, error, reload, setData }` for the context. `data` is null until the
 * first answer, and keeps the last one while a newer one is on its way.
 */
export function useSoftwareContext(uuid) {
  return useResource(softwareContextKey(uuid), () => loadSoftwareContext(uuid));
}
