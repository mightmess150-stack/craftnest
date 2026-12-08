/**
 * Panel URLs are keyed by the container UUID. The original site used billing
 * ids (`/servers/35`); those have to be resolved before the portal API will
 * answer.
 */
import { api } from '../api.js';
import { isEndedService } from './service-state.js';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isServerUuid(value) {
  return UUID_RE.test(String(value || ''));
}

export function serverUuidOf(service) {
  return (
    service?.server_uuid
    || service?.config?.server_uuid
    || service?.resource?.uuid
    || service?.uuid
    || null
  );
}

/** 404 / 403, or a resolve that found no container UUID. */
export function isMissingServerError(err) {
  if (!err) return false;
  const status = Number(err.status);
  if (status === 404 || status === 403) return true;
  return String(err.message || '') === 'Server not found';
}

/**
 * The API's refusal of a server whose deletion is under way. Not missing and
 * not broken: the panel says it is being deleted.
 */
export function isServerDeletingError(err) {
  return Number(err?.status) === 409 && err?.detail?.reason === 'server_deleting';
}

/** Swap the first `/servers/:id` segment, keeping any suffix and query. */
export function rewriteServerPath(uuid) {
  const path = window.location.pathname || '';
  const next = path.replace(/^\/servers\/[^/]+/, `/servers/${encodeURIComponent(uuid)}`);
  return `${next}${window.location.search || ''}`;
}

export async function resolveServerUuid(id) {
  const raw = String(id || '');
  if (isServerUuid(raw)) return raw;
  const service = await api.get(`portal/services/${raw}`);
  if (isEndedService(service)) {
    const err = new Error('Server not found');
    err.status = 404;
    throw err;
  }
  const uuid = serverUuidOf(service);
  if (!uuid) {
    const err = new Error('Server not found');
    err.status = 404;
    throw err;
  }
  return String(uuid);
}
