/**
 * Buckets for an Object Storage service: the list inside the service's panel,
 * and a bucket's own page at /account/object-storage/:id/buckets/:bucketId
 * with the object browser.
 *
 * The browser keeps the folder in `?prefix=`, so back, forward and a shared
 * link land in the same place. Uploads ask the API for a presigned PUT and send
 * the bytes straight to the regional endpoint; downloads are a presigned GET
 * that answers as an attachment. A folder is a prefix: it exists while an
 * object is under it.
 *
 * Versioning, Object Lock, CORS and lifecycle show as labels only. Changing
 * them is not part of the portal yet.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import { markStale, useResource } from '../lib/panel-resource.js';
import htm from '../vendor/htm.mjs';
import { formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { navigate, useLocationHref } from '../router.js';
import { showToast } from '../components/toast.js';
import { Alert, CopyValue, EmptyState, ErrorState, Field, Modal, Spinner, useConfirm } from '../components/ui.js';
import { OverlayCancel } from '../components/presence.js';
import { Select } from '../components/select.js';
import { SettingLabels, problemText, regionId, useRegions, useServiceSummary } from '../components/object-storage-parts.js';
import { bytes, relative, shortDate } from '../lib/format.js';
import { buildTitle, setDocumentMeta } from '../lib/seo.js';
import {
  bucketNameProblem, encodePrefix, isActiveStatus, objectName, prefixCrumbs, putPresigned, qualifyBucketName, startDownload, storageApi, storageRead,
} from '../lib/object-storage-api.js';

const html = htm.bind(h);

const BASE = '/account/object-storage';
const PAGE = 200;
const EXPAND_PAGE_CAP = 10;

const n = (v) => Number(v || 0).toLocaleString();

// -------------------------------------------------------------- the list

function CreateBucketModal({ id, summary, onClose, onCreated }) {
  const t = useT('account');
  const tc = useT('common');
  const regions = useRegions();
  const prefix = summary.bucket_prefix || '';
  const [typed, setTyped] = useState('');
  const [locationId, setLocationId] = useState(summary.location_id != null ? String(summary.location_id) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const full = qualifyBucketName(prefix, typed);
  const problem = typed.trim() ? bucketNameProblem(full) : null;

  useEffect(() => {
    if (regions && regions.length && locationId === '') setLocationId(String(regionId(regions[0])));
  }, [regions]);

  async function submit() {
    if (!typed.trim() || problem || busy) return;
    setBusy(true);
    setError('');
    try {
      const body = { name: full };
      if (locationId !== '') body.location_id = Number(locationId);
      const created = await storageApi.createBucket(id, body);
      showToast(t('objectStorage.buckets.createdToast', { defaultValue: '{{name}} created', name: created.name || full }));
      onCreated();
      onClose();
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const options = (regions || []).map((r) => ({ value: String(regionId(r)), label: `${r.name || r.code}${r.country_code ? ` (${r.country_code})` : ''}` }));
  const footer = html`
    <${OverlayCancel} class="mcsh-btn mcsh-btn-ghost">${tc('actions.cancel', { defaultValue: 'Cancel' })}<//>
    <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy || !typed.trim() || Boolean(problem) || locationId === ''} onClick=${submit}>
      ${busy ? html`<${Spinner} size=${14} />` : t('objectStorage.buckets.create', { defaultValue: 'Create bucket' })}
    </button>
  `;
  return html`
    <${Modal} title=${t('objectStorage.buckets.createTitle', { defaultValue: 'Create a bucket' })} onClose=${onClose} footer=${footer}>
      <div class="mcsh-stack">
        <${Field} label=${t('objectStorage.buckets.name', { defaultValue: 'Name' })} id="mcsh-os-bucket-name" error=${problemText(t, problem)}
          hint=${typed.trim() ? t('objectStorage.buckets.fullName', { defaultValue: 'Full name: {{name}}', name: full }) : t('objectStorage.buckets.nameHint', { defaultValue: 'Lowercase letters, digits, hyphens and dots. The prefix is part of every bucket name.' })}>
          <div class="mcsh-os-prefixed">
            ${prefix && html`<span class="mcsh-os-prefixed__prefix mcsh-mono" title=${prefix}>${prefix}</span>`}
            <input id="mcsh-os-bucket-name" class="mcsh-input mcsh-mono" maxlength="63" autocomplete="off" spellcheck="false" placeholder="assets"
              aria-invalid=${problem ? 'true' : 'false'} value=${typed} onInput=${(e) => setTyped(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') submit(); }} />
          </div>
        <//>
        <div class="mcsh-ips-field">
          <span class="mcsh-ips-field__label">${t('objectStorage.order.region', { defaultValue: 'Region' })}</span>
          ${regions === null ? html`<div class="mcsh-quiet">${t('objectStorage.loading', { defaultValue: 'Loading…' })}</div>` : html`
            <${Select} value=${locationId} onChange=${(v) => setLocationId(String(v))} options=${options} aria-label=${t('objectStorage.order.region', { defaultValue: 'Region' })} />
          `}
          <p class="mcsh-ips-field__hint">${t('objectStorage.buckets.regionHint', { defaultValue: 'The bucket uses the endpoint of this region. You cannot move it later.' })}</p>
        </div>
        ${error && html`<${Alert} tone="error">${error}<//>`}
      </div>
    <//>
  `;
}

function DeleteBucketModal({ id, bucket, onClose, onDeleted }) {
  const t = useT('account');
  const tc = useT('common');
  const holds = Number(bucket.object_count) > 0 || Number(bucket.used_bytes) > 0;
  const keeps = bucket.versioning && bucket.versioning !== 'off';
  const needsForce = holds || keeps;
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function remove() {
    setBusy(true);
    setError('');
    try {
      const res = await storageApi.deleteBucket(id, bucket.id, force);
      showToast(res.objects_destroyed
        ? t('objectStorage.buckets.deletedWith', { defaultValue: '{{name}} deleted with {{count}} objects', name: res.bucket || bucket.name, count: n(res.objects_destroyed) })
        : t('objectStorage.buckets.deleted', { defaultValue: '{{name}} deleted', name: res.bucket || bucket.name }));
      onDeleted();
      onClose();
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const footer = html`
    <${OverlayCancel} class="mcsh-btn mcsh-btn-ghost">${tc('actions.cancel', { defaultValue: 'Cancel' })}<//>
    <button type="button" class="mcsh-btn mcsh-btn-danger" disabled=${busy || (needsForce && !force)} onClick=${remove}>
      ${busy ? html`<${Spinner} size=${14} />` : needsForce ? t('objectStorage.buckets.deleteAll', { defaultValue: 'Delete bucket and contents' }) : t('objectStorage.buckets.delete', { defaultValue: 'Delete bucket' })}
    </button>
  `;
  return html`
    <${Modal} title=${t('objectStorage.buckets.deleteTitle', { defaultValue: 'Delete {{name}}?', name: bucket.name })} onClose=${onClose} footer=${footer}>
      <div class="mcsh-stack">
        <p>${holds
          ? t('objectStorage.buckets.deleteFull', { defaultValue: 'This bucket holds {{count}} objects ({{size}}). Deleting it destroys them. There is no undo and no copy.', count: n(bucket.object_count), size: bytes(bucket.used_bytes) })
          : keeps
            ? t('objectStorage.buckets.deleteVersions', { defaultValue: 'This bucket keeps versions, so it can hold older versions of deleted objects. Deleting it destroys them. There is no undo and no copy.' })
            : t('objectStorage.buckets.deleteEmpty', { defaultValue: 'The bucket is empty, so you lose nothing.' })}</p>
        ${needsForce && html`
          <label class="mcsh-check">
            <input type="checkbox" checked=${force} onChange=${(e) => setForce(e.target.checked)} />
            <span>${t('objectStorage.buckets.forceTick', { defaultValue: 'Also destroy everything in this bucket' })}</span>
          </label>
        `}
        ${error && html`<${Alert} tone="error">${error}<//>`}
      </div>
    <//>
  `;
}

export function BucketsTab({ id, summary, reload }) {
  const t = useT('account');
  const read = storageRead.buckets(id);
  const { data, error: loadError, reload: load } = useResource(read.key, read.load, {
    words: (err) => formatApiError(err) || 'Could not load',
  });
  const error = data ? '' : loadError;
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const writable = isActiveStatus(summary.status);

  const refresh = () => { load(); reload?.(); };

  if (error) return html`<${ErrorState} message=${error} onRetry=${load} />`;
  if (!data) return html`<div class="mcsh-skel mcsh-os-body--wait"></div>`;

  const items = data.items || [];
  const max = data.max_buckets ?? summary.max_buckets;
  const atLimit = max != null && items.length >= max;
  const createButton = html`
    <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!writable || atLimit} onClick=${() => setCreating(true)}
      title=${atLimit ? t('objectStorage.buckets.limit', { defaultValue: 'This service is at its limit of {{max}} buckets', max }) : undefined}>
      <${Icon} name="plus" size=${14} /> ${t('objectStorage.buckets.create', { defaultValue: 'Create bucket' })}
    </button>
  `;

  return html`
    <div>
      <div class="mcsh-os-bar">
        <p class="mcsh-quiet">${max != null ? t('objectStorage.buckets.of', { defaultValue: '{{used}} of {{max}} buckets used', used: n(items.length), max: n(max) }) : ''}</p>
        ${createButton}
      </div>
      ${!writable && html`<${Alert} tone="info">${t('objectStorage.buckets.inactive', { defaultValue: 'You can create and delete buckets while the service is active.' })}<//>`}
      ${items.length === 0 ? html`
        <${EmptyState} icon="database" title=${t('objectStorage.buckets.none', { defaultValue: 'No buckets yet' })}>
          ${t('objectStorage.buckets.noneHint', { defaultValue: 'A bucket holds your objects under one name.' })}
        <//>
      ` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table mcsh-os-table">
          <thead><tr>
            <th>${t('objectStorage.buckets.col.bucket', { defaultValue: 'Bucket' })}</th>
            <th>${t('objectStorage.col.region', { defaultValue: 'Region' })}</th>
            <th class="mcsh-os-num">${t('objectStorage.stat.objects', { defaultValue: 'Objects' })}</th>
            <th class="mcsh-os-num">${t('objectStorage.buckets.col.size', { defaultValue: 'Size' })}</th>
            <th>${t('objectStorage.buckets.col.settings', { defaultValue: 'Settings' })}</th>
            <th></th>
          </tr></thead>
          <tbody>${items.map((b) => html`
            <tr key=${b.id}>
              <td class="mcsh-os-name"><a class="mcsh-mono" href=${`${BASE}/${id}/buckets/${b.id}`} onClick=${go(`${BASE}/${id}/buckets/${b.id}`)}>${b.name}</a>
                <div class="mcsh-quiet mcsh-xs">${t('objectStorage.buckets.createdOn', { defaultValue: 'Created {{date}}', date: shortDate(b.created_at) })}</div></td>
              <td data-label=${t('objectStorage.col.region', { defaultValue: 'Region' })}>${b.location_name || String(b.region || '').toUpperCase() || '—'}</td>
              <td class="mcsh-os-num" data-label=${t('objectStorage.stat.objects', { defaultValue: 'Objects' })}>${n(b.object_count)}</td>
              <td class="mcsh-os-num" data-label=${t('objectStorage.buckets.col.size', { defaultValue: 'Size' })}>${bytes(b.used_bytes)}</td>
              <td data-label=${t('objectStorage.buckets.col.settings', { defaultValue: 'Settings' })}><${SettingLabels} bucket=${b} /></td>
              <td class="mcsh-os-act">
                <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${`${BASE}/${id}/buckets/${b.id}`} onClick=${go(`${BASE}/${id}/buckets/${b.id}`)}>${t('objectStorage.buckets.browse', { defaultValue: 'Browse' })}</a>
                <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${!writable} onClick=${() => setDeleting(b)}>${t('objectStorage.buckets.deleteShort', { defaultValue: 'Delete' })}</button>
              </td>
            </tr>`)}
          </tbody>
        </table></div>
        <p class="mcsh-ips-card__hint mcsh-os-note">${t('objectStorage.buckets.settingsNote', { defaultValue: 'Versioning, Object Lock, CORS and lifecycle settings show here as labels. You cannot change them from this page.' })}</p>
        <p class="mcsh-ips-card__hint">${t('objectStorage.buckets.measured', { defaultValue: 'We measure sizes every hour, so a bucket you just filled shows its last measurement.' })}</p>
      `}
      ${creating && html`<${CreateBucketModal} id=${id} summary=${summary} onClose=${() => setCreating(false)} onCreated=${refresh} />`}
      ${deleting && html`<${DeleteBucketModal} id=${id} bucket=${deleting} onClose=${() => setDeleting(null)} onDeleted=${refresh} />`}
    </div>
  `;
}

// ------------------------------------------------------ the object browser

/** Every key under a prefix, flat, up to a cap of pages: what deleting a folder removes. */
async function expandPrefix(id, bucketId, prefix) {
  const keys = [];
  let token = null;
  for (let page = 0; page < EXPAND_PAGE_CAP; page += 1) {
    const res = await storageApi.objects(id, bucketId, { prefix, token, max_keys: 1000, flat: true });
    for (const item of res.items || []) if (!item.is_prefix && item.key) keys.push(item.key);
    token = res.next_token;
    if (!token) return keys;
  }
  return keys;
}

function NewFolderModal({ prefix, onClose, onCreate }) {
  const t = useT('account');
  const tc = useT('common');
  const [name, setName] = useState('');
  const clean = name.trim().replace(/^\/+|\/+$/g, '');
  const bad = /\\/.test(clean);
  const footer = html`
    <${OverlayCancel} class="mcsh-btn mcsh-btn-ghost">${tc('actions.cancel', { defaultValue: 'Cancel' })}<//>
    <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${!clean || bad} onClick=${() => onCreate(clean)}>${t('objectStorage.browser.openFolder', { defaultValue: 'Open folder' })}</button>
  `;
  return html`
    <${Modal} title=${t('objectStorage.browser.newFolder', { defaultValue: 'New folder' })} onClose=${onClose} footer=${footer}>
      <${Field} label=${t('objectStorage.browser.folderName', { defaultValue: 'Folder name' })} id="mcsh-os-folder-name"
        error=${bad ? t('objectStorage.browser.folderBad', { defaultValue: 'Use a name without backslashes' }) : ''}
        hint=${t('objectStorage.browser.folderHint', { defaultValue: 'A folder appears once an object is in it. Open it, then upload a file.' })}>
        <input id="mcsh-os-folder-name" class="mcsh-input mcsh-mono" placeholder="photos" maxlength="200" autocomplete="off" spellcheck="false" autofocus
          value=${name} onInput=${(e) => setName(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && clean && !bad) onCreate(clean); }} />
      <//>
      ${clean && !bad && html`<p class="mcsh-quiet mcsh-xs mcsh-mono">${prefix}${clean}/</p>`}
    <//>
  `;
}

function Transfers({ items, onCancel, onClear }) {
  const t = useT('account');
  if (!items.length) return null;
  const busy = items.some((i) => i.status === 'active');
  const statusText = (i) => (i.status === 'active' ? `${Math.round(i.pct)}%`
    : i.status === 'done' ? t('objectStorage.browser.done', { defaultValue: 'Done' })
      : i.status === 'cancelled' ? t('objectStorage.browser.cancelled', { defaultValue: 'Cancelled' }) : i.error);
  return html`
    <section class="mcsh-os-transfers" aria-live="polite">
      <div class="mcsh-os-transfers__head">
        <strong>${t('objectStorage.browser.uploads', { defaultValue: 'Uploads' })}</strong>
        ${!busy && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${onClear}>${t('objectStorage.browser.dismiss', { defaultValue: 'Dismiss' })}</button>`}
      </div>
      <ul>
        ${items.map((i) => html`
          <li key=${i.id} class=${`is-${i.status}`}>
            <span class="mcsh-os-transfers__name" title=${i.name}>${i.name}</span>
            <span class="mcsh-os-transfers__state">${statusText(i)}</span>
            <span class="mcsh-os-bar-track" aria-hidden="true"><span style=${`width:${Math.max(2, i.pct)}%`}></span></span>
            ${i.status === 'active' && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => onCancel(i.id)}>${t('objectStorage.browser.cancel', { defaultValue: 'Cancel' })}</button>`}
          </li>`)}
      </ul>
    </section>
  `;
}

function Crumbs({ id, bucket, prefix }) {
  const t = useT('account');
  const base = `${BASE}/${id}/buckets/${bucket.id}`;
  const steps = [{ name: bucket.name, prefix: '' }, ...prefixCrumbs(prefix)];
  const to = (p) => (p ? `${base}?prefix=${encodePrefix(p)}` : base);
  return html`
    <nav class="mcsh-os-crumbs" aria-label=${t('objectStorage.browser.path', { defaultValue: 'Folder path' })}>
      <ol>
        ${steps.map((step, idx) => html`
          <li key=${step.prefix || '/'}>
            ${idx === steps.length - 1
              ? html`<span class="mcsh-mono" aria-current="page">${step.name}</span>`
              : html`<a class="mcsh-mono" href=${to(step.prefix)} onClick=${go(to(step.prefix))}>${step.name}</a>`}
          </li>`)}
      </ol>
    </nav>
  `;
}

function ObjectBrowser({ id, bucket, writable, reloadBucket }) {
  const t = useT('account');
  const { confirm, modal } = useConfirm();
  const href = useLocationHref();
  const raw = new URLSearchParams(href.split('?')[1] || '').get('prefix') || '';
  const prefix = raw && !raw.endsWith('/') ? `${raw}/` : raw;
  const base = `${BASE}/${id}/buckets/${bucket.id}`;
  // The first page of a folder is one key (a folder opened before draws at
  // once); the pages after it are kept beside it.
  const firstRead = storageRead.objects(id, bucket.id, prefix, PAGE);
  const first = useResource(firstRead.key, firstRead.load, { words: (err) => formatApiError(err) || 'Could not load' });
  const [later, setLater] = useState({ key: firstRead.key, items: [], token: null });
  const laterHere = later.key === firstRead.key ? later : null;
  const state = {
    items: first.data ? [...(first.data.items || []), ...(laterHere ? laterHere.items : [])] : null,
    token: laterHere ? laterHere.token : (first.data?.next_token || null),
    error: first.data ? '' : first.error,
    more: Boolean(laterHere ? laterHere.token : first.data?.next_token),
  };
  const [selected, setSelected] = useState(() => new Set());
  const [transfers, setTransfers] = useState([]);
  const [folderOpen, setFolderOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = useRef(null);
  const controllers = useRef(new Map());
  const seq = useRef(0);

  const load = useCallback(async ({ append = false, token = null } = {}) => {
    if (!append) {
      setLater({ key: firstRead.key, items: [], token: null });
      await first.reload();
      return;
    }
    try {
      const res = await storageApi.objects(id, bucket.id, { prefix, token, max_keys: PAGE });
      setLater((s) => {
        const base = s.key === firstRead.key ? s : { key: firstRead.key, items: [], token: null };
        return { key: firstRead.key, items: [...base.items, ...(res.items || [])], token: res.next_token || null };
      });
    } catch (err) {
      showToast(formatApiError(err) || 'Could not load', 'error');
    }
  }, [id, bucket.id, prefix, firstRead.key, first.reload]);

  useEffect(() => {
    setSelected(new Set());
  }, [firstRead.key]);

  useEffect(() => () => controllers.current.forEach((c) => c.abort()), []);

  const items = state.items || [];
  const keysOf = (rows) => rows.map((r) => r.key);
  const allSelected = items.length > 0 && items.every((r) => selected.has(r.key));
  const toggle = (key) => setSelected((s) => { const next = new Set(s); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(keysOf(items)));
  const openFolder = (p) => navigate(`${base}?prefix=${encodePrefix(p)}`);

  const patchTransfer = (tid, patch) => setTransfers((rows) => rows.map((r) => (r.id === tid ? { ...r, ...patch } : r)));

  async function upload(files) {
    const list = [...files];
    if (!list.length || !writable) return;
    let sent = 0;
    for (const file of list) {
      seq.current += 1;
      const tid = seq.current;
      const ctrl = new AbortController();
      controllers.current.set(tid, ctrl);
      setTransfers((rows) => [...rows, { id: tid, name: file.name, pct: 0, status: 'active', error: '' }]);
      try {
        const pre = await storageApi.presign(id, bucket.id, { key: `${prefix}${file.name}`, op: 'put', content_type: file.type || undefined });
        await putPresigned(pre.url, file, { headers: pre.headers || {}, signal: ctrl.signal, onProgress: (pct) => patchTransfer(tid, { pct }) });
        patchTransfer(tid, { status: 'done', pct: 100 });
        sent += 1;
      } catch (err) {
        if (err?.name === 'AbortError') patchTransfer(tid, { status: 'cancelled' });
        else patchTransfer(tid, { status: 'error', error: err?.status === 403 ? t('objectStorage.browser.linkExpired', { defaultValue: 'The upload link expired' }) : formatApiError(err) || 'Upload failed' });
      } finally {
        controllers.current.delete(tid);
      }
    }
    if (sent) {
      load();
      reloadBucket?.();
    }
  }

  const cancelTransfer = (tid) => controllers.current.get(tid)?.abort();

  async function download(item) {
    try {
      const pre = await storageApi.presign(id, bucket.id, { key: item.key, op: 'get', download: true });
      startDownload(pre.url, objectName(item.key));
    } catch (err) {
      showToast(formatApiError(err) || 'Could not start the download', 'error');
    }
  }

  async function removeKeys(rows) {
    if (!rows.length) return;
    const folders = rows.filter((r) => r.is_prefix).length;
    const name = rows.length === 1 ? objectName(rows[0].key) : '';
    const ok = await confirm({
      title: rows.length === 1
        ? t('objectStorage.browser.deleteOne', { defaultValue: 'Delete {{name}}?', name })
        : t('objectStorage.browser.deleteMany', { defaultValue: 'Delete {{count}} selected items?', count: rows.length }),
      body: folders
        ? t('objectStorage.browser.deleteFolderBody', { defaultValue: 'Deleting a folder deletes everything in it. There is no undo and no copy.' })
        : t('objectStorage.browser.deleteBody', { defaultValue: 'There is no undo and no copy.' }),
      confirmLabel: t('objectStorage.browser.delete', { defaultValue: 'Delete' }),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      let keys = [];
      for (const row of rows) {
        if (row.is_prefix) keys = keys.concat(await expandPrefix(id, bucket.id, row.key));
        else keys.push(row.key);
      }
      let deleted = 0;
      for (let i = 0; i < keys.length; i += 1000) {
        const res = await storageApi.deleteObjects(id, bucket.id, keys.slice(i, i + 1000));
        deleted += Number(res?.deleted || 0);
      }
      showToast(t('objectStorage.browser.deleted', { defaultValue: 'Deleted {{count}} objects', count: n(deleted) }));
      setSelected(new Set());
      await load();
      reloadBucket?.();
    } catch (err) {
      showToast(formatApiError(err) || 'Could not delete', 'error');
    } finally {
      setBusy(false);
    }
  }

  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer?.files?.length) upload(e.dataTransfer.files);
  };

  const chosen = items.filter((r) => selected.has(r.key));
  const empty = state.items && items.length === 0;

  return html`
    <section class=${`mcsh-os-browser${dragging ? ' is-dragging' : ''}`}
      onDragOver=${(e) => { if (writable) { e.preventDefault(); setDragging(true); } }}
      onDragLeave=${(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop=${onDrop}>
      <h2 class="mcsh-sr-only">${t('objectStorage.browser.objects', { defaultValue: 'Objects' })}</h2>
      <div class="mcsh-os-bar">
        <${Crumbs} id=${id} bucket=${bucket} prefix=${prefix} />
        <div class="mcsh-os-bar__actions">
          ${chosen.length > 0 && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => removeKeys(chosen)}>
            <${Icon} name="trash" size=${14} /> ${t('objectStorage.browser.deleteSelected', { defaultValue: 'Delete selected: {{count}}', count: chosen.length })}</button>`}
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${!writable} onClick=${() => setFolderOpen(true)}>
            <${Icon} name="folder-plus" size=${14} /> ${t('objectStorage.browser.newFolder', { defaultValue: 'New folder' })}</button>
          <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!writable} onClick=${() => picker.current?.click()}>
            <${Icon} name="upload" size=${14} /> ${t('objectStorage.browser.upload', { defaultValue: 'Upload files' })}</button>
          <input ref=${picker} type="file" multiple hidden onChange=${(e) => { upload(e.target.files); e.target.value = ''; }} />
        </div>
      </div>
      <${Transfers} items=${transfers} onCancel=${cancelTransfer} onClear=${() => setTransfers([])} />
      ${state.error && !state.items ? html`<${ErrorState} message=${state.error} onRetry=${() => load()} />`
        : state.items === null ? html`<div class="mcsh-skel mcsh-os-body--wait"></div>`
          : empty ? html`
            <${EmptyState} icon=${prefix ? 'folder' : 'upload'} title=${prefix ? t('objectStorage.browser.emptyFolder', { defaultValue: 'This folder is empty' }) : t('objectStorage.browser.emptyBucket', { defaultValue: 'This bucket is empty' })}>
              ${writable ? t('objectStorage.browser.emptyHint', { defaultValue: 'Drop files here, or choose Upload files.' }) : ''}
            <//>
          ` : html`
            <div class="mcsh-table-wrap"><table class="mcsh-table mcsh-os-table mcsh-os-objects">
              <thead><tr>
                <th class="mcsh-os-check"><input type="checkbox" checked=${allSelected} onChange=${toggleAll} aria-label=${t('objectStorage.browser.selectAll', { defaultValue: 'Select all' })} /></th>
                <th>${t('objectStorage.browser.col.name', { defaultValue: 'Name' })}</th>
                <th class="mcsh-os-num">${t('objectStorage.buckets.col.size', { defaultValue: 'Size' })}</th>
                <th class="mcsh-os-when">${t('objectStorage.browser.col.modified', { defaultValue: 'Modified' })}</th>
                <th></th>
              </tr></thead>
              <tbody>${items.map((row) => {
                const name = objectName(row.key);
                return html`
                  <tr key=${row.key} class=${selected.has(row.key) ? 'is-selected' : ''}>
                    <td class="mcsh-os-check"><input type="checkbox" checked=${selected.has(row.key)} onChange=${() => toggle(row.key)} aria-label=${t('objectStorage.browser.select', { defaultValue: 'Select {{name}}', name })} /></td>
                    <td class="mcsh-os-name">
                      ${row.is_prefix
                        ? html`<a class="mcsh-os-obj" href=${`${base}?prefix=${encodePrefix(row.key)}`} onClick=${go(`${base}?prefix=${encodePrefix(row.key)}`)}><${Icon} name="folder" size=${16} /><span class="mcsh-mono">${name}/</span></a>`
                        : html`<span class="mcsh-os-obj"><${Icon} name="file" size=${16} /><span class="mcsh-mono">${name}</span></span>`}
                    </td>
                    <td class="mcsh-os-num">${row.is_prefix ? '—' : bytes(row.size)}</td>
                    <td class="mcsh-os-when">${row.is_prefix || !row.last_modified ? '—' : relative(row.last_modified)}</td>
                    <td class="mcsh-os-act">
                      ${row.is_prefix
                        ? html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => openFolder(row.key)}>${t('objectStorage.browser.open', { defaultValue: 'Open' })}</button>`
                        : html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => download(row)} aria-label=${t('objectStorage.browser.downloadName', { defaultValue: 'Download {{name}}', name })}><${Icon} name="download" size=${14} /><span class="mcsh-os-act__text"> ${t('objectStorage.browser.download', { defaultValue: 'Download' })}</span></button>`}
                      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${!writable || busy} onClick=${() => removeKeys([row])} aria-label=${t('objectStorage.browser.deleteName', { defaultValue: 'Delete {{name}}', name })}><${Icon} name="trash" size=${14} /></button>
                    </td>
                  </tr>`;
              })}</tbody>
            </table></div>
            ${state.more && html`<p class="mcsh-os-more"><button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${() => load({ append: true, token: state.token })}>${t('objectStorage.browser.more', { defaultValue: 'Show more' })}</button></p>`}
          `}
      ${dragging && html`<div class="mcsh-os-drop" aria-hidden="true">${t('objectStorage.browser.drop', { defaultValue: 'Drop files to upload them here' })}</div>`}
      ${folderOpen && html`<${NewFolderModal} prefix=${prefix} onClose=${() => setFolderOpen(false)} onCreate=${(name) => { setFolderOpen(false); openFolder(`${prefix}${name}/`); }} />`}
      ${modal}
    </section>
  `;
}

// -------------------------------------------------------- a bucket's page

export function ObjectStorageBucketPage({ id, bucketId }) {
  const t = useT('account');
  const { summary, error: summaryError, reload: reloadSummary } = useServiceSummary(id);
  const bucketKey = storageRead.bucket(id, bucketId);
  const bucketRead = useResource(bucketKey.key, bucketKey.load, {
    words: (err) => (err?.status === 404 ? 'missing' : formatApiError(err) || 'Could not load'),
  });
  const bucket = bucketRead.data;
  const error = bucket ? '' : bucketRead.error;
  const loadBucket = bucketRead.reload;

  useEffect(() => {
    if (bucket) setDocumentMeta({ title: buildTitle(bucket.name), robots: 'noindex' });
  }, [bucket && bucket.name]);

  const back = `${BASE}/${id}/buckets`;
  const wrap = (body) => html`
    <div class="mcsh-acct mcsh-ips mcsh-os-page">
      <div class="mcsh-wrap mcsh-acct-wrap mcsh-acct-wrap--measure">
        <div><a class="mcsh-acct-back" href=${back} onClick=${go(back)}><${Icon} name="chevron-left" size=${16} /><span>${t('objectStorage.browser.allBuckets', { defaultValue: 'All buckets' })}</span></a></div>
        ${body}
      </div>
    </div>
  `;
  if (error === 'missing') return wrap(html`<${EmptyState} icon="database" title=${t('objectStorage.browser.missing', { defaultValue: 'We could not find this bucket' })}>${t('objectStorage.browser.missingHint', { defaultValue: 'It may have been deleted.' })}<//>`);
  if ((error && !bucket) || (summaryError && !summary)) return wrap(html`<${ErrorState} message=${error || summaryError} onRetry=${() => { loadBucket(); reloadSummary(); }} />`);
  if (!bucket || !summary) return wrap(html`<div class="mcsh-skel mcsh-os-body--wait"></div>`);

  const url = bucket.url || `${bucket.endpoint || ''}/${bucket.name}`;
  return wrap(html`
    <div class="mcsh-ips-hero mcsh-ips-hero--detail">
      <div>
        <p class="mcsh-ips-kicker">${t('objectStorage.browser.bucket', { defaultValue: 'Bucket' })}</p>
        <h1 class="mcsh-ips-title mcsh-os-title">${bucket.name}</h1>
        <div class="mcsh-os-meta">
          <${SettingLabels} bucket=${bucket} />
          <span>${bucket.location_name || String(bucket.region || '').toUpperCase()}</span>
          <span>${t('objectStorage.browser.holds', { defaultValue: '{{count}} objects, {{size}}', count: n(bucket.object_count), size: bytes(bucket.used_bytes) })}</span>
        </div>
        ${bucket.endpoint && html`<div class="mcsh-os-meta"><${CopyValue} value=${url} label=${t('objectStorage.browser.url', { defaultValue: 'Bucket URL' })} /></div>`}
      </div>
    </div>
    <${ObjectBrowser} key=${bucket.id} id=${id} bucket=${bucket} writable=${isActiveStatus(summary.status)} reloadBucket=${loadBucket} />
  `);
}
