/**
 * Org-portal Object Storage API for the client area.
 * Paths are relative; api.js prefixes the org slug.
 *
 * A service is S3-compatible storage in one region. Under it a customer makes
 * buckets, issues access keys and browses objects. The bytes never pass
 * through the API: the browser asks for a presigned URL and talks to the
 * regional endpoint directly, so `putPresigned` is the only transfer code.
 */
import { api } from '../api.js';
import { getCode, getRate, isReady } from './display-currency.js';
import { currencyPlaces, pageLocale } from './format.js';

function q(params) {
  const sp = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== '' && v != null && v !== false) sp.set(k, String(v));
  });
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const storageApi = {
  services: () => api.get(`portal/object-storage/services`),
  regions: () => api.get(`portal/object-storage/regions`),
  summary: (id) => api.get(`portal/object-storage/${id}`),
  usage: (id, days = 30) => api.get(`portal/object-storage/${id}/usage${q({ days })}`),
  requests: (id, days = 30) => api.get(`portal/object-storage/${id}/requests${q({ days })}`),
  buckets: (id) => api.get(`portal/object-storage/${id}/buckets`),
  bucket: (id, bucketId) => api.get(`portal/object-storage/${id}/buckets/${bucketId}`),
  createBucket: (id, body) => api.post(`portal/object-storage/${id}/buckets`, body),
  deleteBucket: (id, bucketId, force = false) => api.delete(`portal/object-storage/${id}/buckets/${bucketId}${q({ force })}`),
  objects: (id, bucketId, params) => api.get(`portal/object-storage/${id}/buckets/${bucketId}/objects${q(params)}`),
  presign: (id, bucketId, body) => api.post(`portal/object-storage/${id}/buckets/${bucketId}/objects/presign`, body),
  deleteObjects: (id, bucketId, keys) => api.delete(`portal/object-storage/${id}/buckets/${bucketId}/objects`, { body: JSON.stringify({ keys }) }),
  keys: (id) => api.get(`portal/object-storage/${id}/keys`),
  issueKey: (id, body) => api.post(`portal/object-storage/${id}/keys`, body),
  revokeKey: (id, keyId) => api.delete(`portal/object-storage/${id}/keys/${keyId}`),
};

/**
 * What each page reads, as `{ key, load }` for `useResource` (`lib/panel-resource.js`):
 * a key names the service and the thing, so a tab that was open before draws
 * its last answer at once and asks again in the background, and a bucket's
 * page and the buckets tab share one answer. A write marks a key stale or
 * puts its change in.
 */
export const storageRead = {
  services: { key: 'storage:services', load: () => storageApi.services() },
  regions: { key: 'storage:regions', load: () => storageApi.regions() },
  summary: (id) => ({ key: `storage:${id}`, load: () => storageApi.summary(id) }),
  buckets: (id) => ({ key: `storage:${id}:buckets`, load: () => storageApi.buckets(id) }),
  bucket: (id, bucketId) => ({ key: `storage:${id}:bucket:${bucketId}`, load: () => storageApi.bucket(id, bucketId) }),
  keys: (id) => ({
    key: `storage:${id}:keys`,
    load: () => Promise.all([storageApi.keys(id), storageApi.buckets(id).catch(() => ({ items: [] }))])
      .then(([keys, buckets]) => ({ keys: keys.items || [], buckets: buckets.items || [] })),
  }),
  usage: (id, days) => ({
    key: `storage:${id}:usage:${days}`,
    load: () => Promise.all([storageApi.usage(id, days), storageApi.requests(id, days)]).then(([usage, requests]) => ({ usage, requests, days })),
  }),
  objects: (id, bucketId, prefix, max) => ({
    key: `storage:${id}:objects:${bucketId}:${prefix}`,
    load: () => storageApi.objects(id, bucketId, { prefix, max_keys: max }),
  }),
};

/**
 * The portal's ID for a service just ordered. The order answers with the
 * service's ID in the brand's own list (`org_service_id`), which the portal
 * routes do not take: they take `service_id`, the platform service, which
 * exists once provisioning has linked it. Asks the service list until it
 * names the order, or gives up and returns null.
 */
export async function findOrderedService(orgServiceId, { tries = 8, delay = 1500 } = {}) {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const list = await storageApi.services().catch(() => null);
    const hit = (list?.items || []).find((s) => Number(s.org_service_id) === Number(orgServiceId));
    if (hit) return hit.service_id ?? hit.id;
    if (attempt < tries - 1) await new Promise((resolve) => { setTimeout(resolve, delay); });
  }
  return null;
}

// ── the product on the storefront ────────────────────────────────────────────

function productMeta(p) {
  return p?.metadata || p?.metadata_ || {};
}

export function isObjectStorageProduct(p) {
  const mod = String(p?.module_name || productMeta(p).module_name || '').toLowerCase();
  const kind = String(productMeta(p).product_kind || '').toLowerCase();
  return mod === 'object_storage' || kind === 'object_storage';
}

const RATE_KEYS = ['storage_gb_month', 'class_a_million', 'class_b_million', 'egress_gb'];
const FREE_KEYS = ['storage_gb_month', 'class_a', 'class_b'];

/** `{ key: number | null }` for the keys `raw` holds as non-negative numbers, or null when it holds none. */
function numbers(raw, keys) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  let any = false;
  for (const key of keys) {
    const n = raw[key] == null || raw[key] === '' ? NaN : Number(raw[key]);
    out[key] = Number.isFinite(n) && n >= 0 ? n : null;
    if (out[key] != null) any = true;
  }
  return any ? out : null;
}

/**
 * What the brand charges, from a catalogue product (`metadata.object_storage`,
 * the block the brand's owner sets) or from a portal service (`rates`,
 * `currency` and `free`): `{ rates, free, currency }`, or null when it carries
 * no rate. Only a figure the answer holds is returned, so a page never shows a
 * price it was not given, and no other field is read: a catalogue entry's
 * `metadata.rates` is the platform's list price, which a brand's customer never sees.
 * `free` is null when the answer names no free amount.
 */
export function termsOf(source) {
  const meta = productMeta(source);
  const nested = meta.object_storage && typeof meta.object_storage === 'object' ? meta.object_storage : {};
  const rates = numbers(source?.rates || nested.rates, RATE_KEYS);
  if (!rates) return null;
  // A brand does not price downloads: its customers pay nothing for them.
  if (rates.egress_gb == null && !source?.rates && nested.rates) rates.egress_gb = 0;
  const code = String(source?.currency || nested.currency || '').trim().toUpperCase();
  return { rates, free: numbers(source?.free || nested.free, FREE_KEYS), currency: /^[A-Z]{3}$/.test(code) ? code : 'USD' };
}

/** The rates alone, for a caller that wants nothing else. */
export const ratesOf = (source) => termsOf(source)?.rates || null;

/**
 * `$0.015`, `$4.50`, `€0,015`: a rate with two to four decimals (up to two for
 * a currency without cents, and none above ten). A rate in dollars shows in the display
 * currency once its rates are known and in dollars before; a rate in any other
 * currency has nothing to convert by and prints as it is. It is read at draw
 * time, so a page that shows it calls `useDisplayCurrency()`.
 */
export function rateText(value, currency = 'USD', locale) {
  const n = Number(value);
  if (value == null || value === '' || !Number.isFinite(n)) return '';
  const own = String(currency || 'USD').toUpperCase();
  const shown = own === 'USD' && isReady() && getRate(getCode()) != null ? getCode() : own;
  const amount = shown === own ? n : n * getRate(shown);
  const least = Math.min(2, currencyPlaces(shown));
  // A currency with no cents keeps two decimals only for an amount under ten, where they carry the rate.
  const most = least > 0 ? 4 : Math.abs(amount) >= 10 ? 0 : 2;
  try {
    return new Intl.NumberFormat(locale || pageLocale(), { style: 'currency', currency: shown, minimumFractionDigits: least, maximumFractionDigits: most }).format(amount);
  } catch {
    return `${amount} ${shown}`;
  }
}

/** The product's monthly price row, or the first one. */
export function pricingOf(product) {
  const rows = product?.pricing || [];
  return rows.find((r) => r.billing_cycle === 'monthly') || rows[0] || null;
}

// ── names ────────────────────────────────────────────────────────────────────

export const BUCKET_NAME_MIN = 3;
export const BUCKET_NAME_MAX = 63;
const BUCKET_NAME_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const IP_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** What the customer typed, lower-cased, with the account prefix if it is missing. */
export function qualifyBucketName(prefix, typed) {
  const raw = String(typed || '').trim().toLowerCase();
  if (!raw) return '';
  return prefix && !raw.startsWith(prefix) ? `${prefix}${raw}` : raw;
}

/**
 * Why a bucket name is not allowed, as `{ key, n? }` for the page to word, or
 * null when it is. The rules are the API's, so the form refuses what the API
 * would refuse instead of round-tripping to find out.
 */
export function bucketNameProblem(fullName) {
  const name = String(fullName || '');
  if (!name) return { key: 'empty' };
  if (name.length < BUCKET_NAME_MIN) return { key: 'short', n: BUCKET_NAME_MIN };
  if (name.length > BUCKET_NAME_MAX) return { key: 'long', n: BUCKET_NAME_MAX };
  if (!BUCKET_NAME_RE.test(name)) return { key: 'chars' };
  if (name.includes('..') || name.includes('.-') || name.includes('-.')) return { key: 'next' };
  if (IP_RE.test(name)) return { key: 'ip' };
  return null;
}

/** The typed first-bucket name on the order form, which has no account prefix yet. */
export function firstBucketProblem(typed) {
  const name = String(typed || '').trim().toLowerCase();
  if (!name) return null;
  if (name.length > 48) return { key: 'long', n: 48 };
  if (!BUCKET_NAME_RE.test(name)) return { key: 'chars' };
  if (name.includes('..') || name.includes('.-') || name.includes('-.')) return { key: 'next' };
  return null;
}

// ── objects ──────────────────────────────────────────────────────────────────

/** `photos/2026/` into `[{ name: 'photos', prefix: 'photos/' }, { name: '2026', prefix: 'photos/2026/' }]`. */
export function prefixCrumbs(prefix) {
  const parts = String(prefix || '').split('/').filter(Boolean);
  return parts.map((name, idx) => ({ name, prefix: `${parts.slice(0, idx + 1).join('/')}/` }));
}

/** The last path segment of a key, or the folder name of a prefix. */
export function objectName(key) {
  const clean = String(key || '');
  const trimmed = clean.endsWith('/') ? clean.slice(0, -1) : clean;
  const idx = trimmed.lastIndexOf('/');
  return idx === -1 ? trimmed : trimmed.slice(idx + 1);
}

/** `photos/2026/` for a query string, with its slashes left readable. */
export const encodePrefix = (prefix) => encodeURIComponent(prefix).replace(/%2F/g, '/');

/**
 * PUT a file to a presigned URL, with progress. Resolves when the gateway
 * answers 2xx; rejects with an Error carrying `status` otherwise. `signal`
 * aborts it.
 */
export function putPresigned(url, file, { headers = {}, onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    Object.entries(headers).forEach(([k, v]) => { if (v) xhr.setRequestHeader(k, v); });
    xhr.upload.onprogress = (e) => {
      if (onProgress && e.lengthComputable) onProgress((e.loaded / e.total) * 100);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve();
        return;
      }
      const err = new Error(`Upload failed (${xhr.status})`);
      err.status = xhr.status;
      reject(err);
    };
    xhr.onerror = () => reject(new Error('Upload failed'));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal) {
      if (signal.aborted) { xhr.abort(); return; }
      signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(file);
  });
}

/** Hand a presigned download to the browser. The URL answers as an attachment. */
export function startDownload(url, name) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  if (name) a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** A ready `~/.aws` profile for a freshly issued key. */
export function awsProfile({ accessKeyId, secretKey, endpoint, region }) {
  return {
    credentials: `[default]\naws_access_key_id = ${accessKeyId}\naws_secret_access_key = ${secretKey}\n`,
    config: `[default]\nregion = ${region || 'us-east-1'}\nendpoint_url = ${endpoint || ''}\ns3 =\n    addressing_style = path\n`,
  };
}

/** The first thing to try with a service's endpoint. */
export function listCommand(endpoint) {
  return `aws s3 ls --endpoint-url ${endpoint || 'https://ENDPOINT'}`;
}

/** Whether the service takes new buckets, keys and objects. */
export const isActiveStatus = (status) => String(status || '').toLowerCase() === 'active';

/** A service the platform is still setting up. */
export const isSettingUp = (status) => ['pending', 'provisioning', 'installing'].includes(String(status || '').toLowerCase());
