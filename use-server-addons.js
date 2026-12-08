/**
 * What a server's add-ons offer and hold, for every place on a page that sells
 * or shows one.
 *
 * The answer to `GET portal/servers/{uuid}/addons` is kept in the panel's
 * resource cache under `addonsKey(uuid)`, so the placements on one page (the
 * CPU chip, the plan line, the Snapshots row, a Management banner) share one
 * request, and an order, a cancel or a keep asks again for all of them at once.
 * Only the server's owner can read it: a shared customer gets a 403, so a page
 * that knows the customer is not the owner passes `owner: false` and asks
 * nothing.
 */
import { useMemo } from '../vendor/hooks.mjs';
import { api } from '../api.js';
import { fetchInto, markStale, useResource } from './panel-resource.js';
import { refreshServices } from './services-store.js';
import { fetchManagedServers, resetManagedServers } from './support-data.js';
import {
  addonsKey,
  addonsPath,
  autoBackupsKey,
  autoBackupsPath,
  shapeAttached,
  shapeOffers,
  shapeServer,
} from './server-addons.js';

const NONE = Promise.resolve(null);

/**
 * `offers`, `attached` and `server` are empty until the answer lands.
 * `ready` is true once there is an answer to draw from; `loading` while there
 * is not yet one and no failure. A failed read or a 403 leaves everything empty,
 * so a placement draws nothing and the page works as it did.
 */
export function useServerAddons(uuid, { owner = true } = {}) {
  const asked = owner !== false;
  const found = useResource(
    asked ? addonsKey(uuid) : `${uuid}:addons:off`,
    () => (asked ? api.get(addonsPath(uuid)) : NONE),
    { words: (err) => err },
  );
  const data = asked ? found.data : null;
  const forbidden = asked && !data && found.error?.status === 403;
  const offers = useMemo(() => shapeOffers(data), [data]);
  const attached = useMemo(() => shapeAttached(data), [data]);
  const server = useMemo(() => shapeServer(data), [data]);
  return {
    offers,
    attached,
    server,
    free: server.free,
    ready: Boolean(data),
    loading: asked && !data && !found.error,
    forbidden,
    error: asked && !data && found.error && !forbidden ? found.error : null,
    reload: found.reload,
  };
}

/** Say that a server's add-ons changed, wherever they are held, without asking for any of it yet. */
export function markAddonsStale(uuid) {
  resetManagedServers();
  markStale(addonsKey(uuid));
  markStale(autoBackupsKey(uuid));
}

/**
 * Ask again for everything an add-on change touches: the server's add-ons and
 * Daily snapshots (a placement that is on screen listens to its key and redraws
 * when the answer lands), the customer's services and the servers that have
 * Server Management. Without a server uuid only the last two are asked.
 */
export function refreshAddons(uuid) {
  resetManagedServers();
  const asks = [refreshServices(), fetchManagedServers()];
  if (uuid) {
    asks.push(fetchInto(addonsKey(uuid), () => api.get(addonsPath(uuid)), { force: true }));
    asks.push(fetchInto(autoBackupsKey(uuid), () => api.get(autoBackupsPath(uuid)), { force: true }));
  }
  return Promise.allSettled(asks).then(() => undefined);
}
