/**
 * The reads and writes behind the billing pages that more than one place
 * needs, and the one hook they share. The logic that needs no network is in
 * `staff-billing.js`.
 */
import { useEffect, useState } from '../vendor/hooks.mjs';
import { staffApi } from '../staff-api.js';
import { refundContextCard } from './staff-billing.js';
import { can } from './staff-view.js';

const enc = encodeURIComponent;

/** The API's sentence for a failure. */
export function reasonOf(err) {
  const detail = err?.detail ?? err?.message;
  if (typeof detail === 'string' && detail) return detail;
  if (detail && typeof detail === 'object') return detail.message || detail.detail || 'The request was refused';
  return 'The request was refused';
}

/**
 * The time `data` last changed to something: what "Updated 3m ago" counts
 * from. Every reload answers a new object, so a refresh moves it.
 */
export function useUpdatedAt(...parts) {
  const [at, setAt] = useState(null);
  const ready = parts.length > 0 && parts.every((p) => p != null);
  useEffect(() => { if (ready) setAt(new Date()); }, parts);
  return at;
}

/**
 * What stands beside a refund request when it is decided: the customer's
 * lifetime figures and open disputes from their hub, their earlier requests
 * and, for Tier 3 support and up, the accounts that look related. Each read
 * may fail on its own; one that did is left out of the card. Resolves `null`
 * when the customer cannot be read at all.
 */
export async function loadRefundContext(request, me) {
  const id = request?.customer_id;
  if (id == null || id === '') return null;
  const email = request.customer_email || request.customer?.email || '';
  const [hub, requests, related] = await Promise.allSettled([
    staffApi.get(`staff/customers/${enc(id)}`),
    email ? staffApi.get(`staff/refund-requests?status=all&limit=8&q=${enc(email)}`) : Promise.resolve(null),
    can(me, 'support') ? staffApi.get(`staff/customers/${enc(id)}/related`) : Promise.resolve(null),
  ]);
  if (hub.status !== 'fulfilled' || !hub.value) return null;
  const items = requests.status === 'fulfilled' && Array.isArray(requests.value?.items) ? requests.value.items : [];
  return refundContextCard({
    hub: hub.value,
    earlier: items.filter((r) => String(r.customer_id) === String(id)),
    related: related.status === 'fulfilled' ? related.value : null,
    currency: request.currency,
    requestId: request.id,
  });
}

/**
 * Queue provisioning again for each order, one after the other so the
 * provisioning job is not asked for them all at once. Resolves
 * `{ done: [id], failed: [{ id, reason }] }`; one refusal does not stop the rest.
 */
export async function retryProvisions(orders) {
  const done = [];
  const failed = [];
  for (const order of Array.isArray(orders) ? orders : []) {
    try {
      await staffApi.post(`staff/services/${enc(order.id)}/retry-provision`);
      done.push(order.id);
    } catch (err) {
      failed.push({ id: order.id, reason: reasonOf(err) });
    }
  }
  return { done, failed };
}
