/**
 * MCServerHost floating-IP APIs: pools, order, attach/detach, PTR, and the
 * DDoS protection of one address (`portal/shield`, keyed by the same service
 * id as `portal/ips/{id}`).
 */
import { api } from '../api.js';

export const networkingApi = {
  pools(params = {}) {
    const q = new URLSearchParams();
    if (params.version) q.set('version', params.version);
    if (params.prefix_len != null) q.set('prefix_len', String(params.prefix_len));
    if (params.region) q.set('region', params.region);
    const qs = q.toString();
    return api.get(`portal/ips/pools${qs ? `?${qs}` : ''}`);
  },
  list() { return api.get('portal/ips'); },
  get(id) { return api.get(`portal/ips/${id}`); },
  hosts(id) { return api.get(`portal/ips/${id}/hosts`); },
  attachTargets() { return api.get('portal/ips/attach-targets'); },
  orders() { return api.get('portal/ips/orders'); },
  orderByKey(key) { return api.get(`portal/ips/orders/${encodeURIComponent(key)}`); },
  cancelOrder(key) { return api.post(`portal/ips/orders/${encodeURIComponent(key)}/cancel`, {}); },
  order(body) { return api.post('portal/ips/order', body); },
  attach(id, body) { return api.post(`portal/ips/${id}/attach`, body); },
  detach(id, body = {}) { return api.post(`portal/ips/${id}/detach`, body); },
  getPtr(id, params = {}) {
    const q = new URLSearchParams();
    if (params.host_address) q.set('host_address', params.host_address);
    if (params.host_inventory_id != null) q.set('host_inventory_id', String(params.host_inventory_id));
    const qs = q.toString();
    return api.get(`portal/ips/${id}/ptr${qs ? `?${qs}` : ''}`);
  },
  setPtr(id, body) { return api.patch(`portal/ips/${id}/ptr`, body); },
  shieldProfile(id) { return api.get(`portal/shield/subjects/${id}/profile`); },
  /** An empty patch gives the address a profile of its own and changes nothing else. */
  tuneShield(id, patch = {}) { return api.patch(`portal/shield/subjects/${id}/profile`, patch); },
  addShieldRule(id, rule) { return api.post(`portal/shield/subjects/${id}/rules`, rule); },
  deleteShieldRule(id, ruleId) { return api.delete(`portal/shield/subjects/${id}/rules/${ruleId}`); },
  blockedSources(id) { return api.get(`portal/shield/subjects/${id}/blocked-sources`); },
  blockSource(id, body) { return api.post(`portal/shield/subjects/${id}/blocked-sources`, body); },
  unblockSource(id, blockId) { return api.delete(`portal/shield/subjects/${id}/blocked-sources/${blockId}`); },
  shieldEvents(id, limit = 5) { return api.get(`portal/shield/events?ip_service_id=${id}&limit=${limit}`); },
};

/**
 * The customer's addresses and open orders, named once for `useResource`
 * (`lib/panel-resource.js`). The Networking tab of the servers page and the
 * floating IP card of a server's Network tab both read this pair, so the cache
 * holds one answer in one shape for both. Each of them once wrote the key with
 * a loader of its own, an object here and a bare list there, and the page
 * opened second threw on the other's answer.
 *
 * The orders are read with the addresses because they stand above the list:
 * one that arrived afterwards would push it down.
 */
export const IPS = {
  key: 'networking:ips',
  load: () => Promise.all([
    networkingApi.list(),
    networkingApi.orders().catch(() => ({ items: [] })),
  ]).then(([list, orders]) => ({ items: list.items || [], orders: orders.items || [] })),
};
