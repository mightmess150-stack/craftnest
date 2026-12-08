/**
 * Every snapshot the account holds, grouped by the server it came from.
 *
 * The orphan recovery path. A snapshot belongs to the account rather than to
 * the server that made it, and the point of that is the customer whose service
 * ended: their world survives them. The per-server tab filters on `source_id`,
 * so a snapshot from a deleted server appeared on no screen at all, while the
 * four retention emails all linked to `/snapshots`.
 *
 * It lives on `/servers?tab=snapshots` now, as the third view of the server
 * list, because "which server was this" is the first question anyone standing
 * here has and the answer is a server card. `/snapshots` still resolves (the
 * emails link there) and redirects.
 *
 * Snapshot storage is sold here for the same reason. Every one of those emails
 * says "add snapshot storage"; the customer arrives holding the problem, so the
 * remedy belongs beside it rather than on an add-ons page nobody visits.
 *
 * The retention warning itself ("the oldest will be removed on …") is not
 * rendered here. `/servers` shows it above its tabs, so a customer who opens
 * the server list for any reason sees the clock running, rather than only the
 * one who happens to open this tab. The meter it reads is the shared
 * `snapshot-allowance` store, which this view refreshes after every change.
 *
 * Deliberately thin on its own logic: the header, the status rules and the
 * labels are the same `lib/backups.js` helpers and the same `SnapshotsHead`,
 * `RestoreModal` and badges the per-server tab uses, so the two screens cannot
 * drift into describing the same archive differently.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { isolateLtr, useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { getQuery, navigate } from '../router.js';
import { bytes, shortDate } from '../lib/format.js';
import { formatPrimary, useDisplayCurrency } from '../lib/display-currency.js';
import { refreshSnapshotAllowance, snapshotAllowanceStore } from '../lib/snapshot-allowance.js';
import { markStale, useResource, warm } from '../lib/panel-resource.js';
import { useSnapshotAllowance } from '../lib/use-snapshot-allowance.js';
import { EmptyCard, ErrorState, Spinner, StatusPill, useConfirm } from '../components/ui.js';
import { PageSkeleton } from '../components/skeleton.js';
import { useGlide } from '../lib/panel-glide.js';
import { beginCheckout, orderPlaced, productItem } from '../lib/tag-items.js';
import { showToast } from '../components/toast.js';
import { ACCOUNT_SNAPSHOTS_KEY, RestoreModal, SnapshotsHead, SoftwareBadge, newServerHref } from './server-snapshots.js';
import {
  SNAPSHOT_FILTERS,
  backupBytes,
  canCancelSnapshot,
  filterSnapshots,
  groupBySource,
  isRestorable,
  isUnsettled,
  restoreTargets,
  snapshotId,
  snapshotLabel,
  systemOrigin,
} from '../lib/backups.js';

const html = htm.bind(h);

/** Snapshot storage SKUs, whatever the reseller called them. */
export function isStorageProduct(p) {
  const meta = p?.metadata || p?.metadata_ || {};
  const mod = (p?.module_name || meta.module_name || '').toLowerCase();
  return mod === 'storage';
}

/** GB a storage SKU sells, from the schema its platform product carries. */
export function storageGbOf(product) {
  const meta = product?.metadata || product?.metadata_ || {};
  const direct = Number(meta.storage_gb);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const schema = product?.config_schema || product?.linked_config_schema || {};
  const fromSchema = Number(schema?.properties?.storage_gb?.default);
  if (Number.isFinite(fromSchema) && fromSchema > 0) return fromSchema;
  const flat = typeof schema?.storage_gb === 'number' ? schema.storage_gb : NaN;
  return Number.isFinite(flat) && flat > 0 ? flat : 0;
}

/**
 * The smallest tier that covers the shortfall, or the largest on offer.
 *
 * A customer 12 GB over should be shown 50 GB, not 2 TB. Ordering by size and
 * taking the first that fits is the whole rule.
 */
export function suggestedTier(products, shortfallBytes) {
  const tiers = (products || [])
    .filter(isStorageProduct)
    .map((p) => ({ product: p, gb: storageGbOf(p) }))
    .filter((t) => t.gb > 0)
    .sort((a, b) => a.gb - b.gb);
  if (!tiers.length) return null;
  const needGb = Math.max(0, Number(shortfallBytes) || 0) / 1024 ** 3;
  return (tiers.find((t) => t.gb >= needGb) || tiers[tiers.length - 1]).product;
}

export function sizeLabel(gb) {
  return isolateLtr(gb >= 1024 ? `${gb / 1024} TB` : `${gb} GB`);
}

function priceOf(product) {
  const list = product?.pricing || [];
  return list.find((p) => p.billing_cycle === 'monthly') || list[0] || null;
}

function StorageOffer({ tt, products, shortfallBytes, busy, onOrder }) {
  useDisplayCurrency();
  const tiers = useMemo(
    () => (products || [])
      .filter(isStorageProduct)
      .map((p) => ({ product: p, gb: storageGbOf(p) }))
      .filter((t) => t.gb > 0)
      .sort((a, b) => a.gb - b.gb),
    [products],
  );
  if (!tiers.length) return null;
  const suggested = suggestedTier(products, shortfallBytes);

  // The panel's section card, as on the Settings and Network tabs: an accent
  // icon beside the title, a hint under it, the content below.
  return html`
    <section class="mcsh-set-card mcsh-snap-offer">
      <div class="mcsh-set-card-title">
        <${Icon} name="plus-circle" size=${16} />
        <h3>${tt('snapshots.addStorageTitle')}</h3>
      </div>
      <p class="mcsh-set-hint">${tt('snapshots.addStorageDesc')}</p>
      <div class="mcsh-snap-tiers">
        ${tiers.map(({ product, gb }) => {
          const pricing = priceOf(product);
          const recommended = suggested && suggested.id === product.id;
          return html`
            <div key=${product.id} class=${`mcsh-snap-tier${recommended ? ' is-recommended' : ''}`}>
              <div class="mcsh-snap-tier-size">${sizeLabel(gb)}</div>
              ${pricing && html`
                <div class="mcsh-snap-tier-price">
                  ${formatPrimary(pricing.price)}<span class="mcsh-muted mcsh-sm">/mo</span>
                </div>
              `}
              ${recommended && html`
                <span class="mcsh-bk-kept">${tt('snapshots.coversShortfall')}</span>
              `}
              <button
                type="button"
                class=${`mcsh-btn mcsh-btn--sm ${recommended ? 'mcsh-btn-accent' : 'mcsh-btn-ghost'}`}
                disabled=${busy}
                onClick=${() => onOrder(product)}
              >${tt('snapshots.addTier').replace('{size}', sizeLabel(gb))}</button>
            </div>
          `;
        })}
      </div>
    </section>
  `;
}

/** One server's snapshots, live or gone. */
function SourceGroup({ tt, group, busy, canAct, onRestore, onDownload, onLock, onDelete, onCancel, hasTargets }) {
  const count = group.rows.length;
  return html`
    <section class=${`mcsh-snap-group${group.deleted ? ' is-deleted' : ''}`}>
      <header class="mcsh-snap-group__head">
        <div class="mcsh-snap-group__id">
          <span class="mcsh-snap-group__mark">
            <${Icon} name=${group.deleted ? 'archive' : 'server'} size=${18} />
          </span>
          <div style="min-width:0">
            <h2 class="mcsh-snap-group__name">${group.name || tt('snapshots.unknownServer')}</h2>
            <div class="mcsh-snap-group__meta">
              ${group.deleted
                ? html`<span title=${tt('snapshots.outlivedHint')}>${tt('snapshots.serverDeleted')}</span>`
                : group.uuid && html`
                  <a href=${`/servers/${group.uuid}?tab=snapshots`} onClick=${go(`/servers/${group.uuid}?tab=snapshots`)}>
                    ${tt('snapshots.openServer')}
                  </a>
                `}
              ${group.software && html`<span>· ${group.software}</span>`}
              ${group.location && html`<span>· ${group.location}</span>`}
            </div>
          </div>
        </div>
        <div class="mcsh-snap-group__sum">
          <span>${count === 1
            ? tt('snapshots.groupCountOne')
            : tt('snapshots.groupCount').replace('{count}', String(count))}</span>
          <span>· ${bytes(group.bytes)}</span>
        </div>
      </header>
      <div class="mcsh-table-wrap mcsh-snap-wrap">
        <table class="mcsh-table mcsh-snap-table">
          <tbody>
            ${group.rows.map((s) => {
              const id = snapshotId(s);
              const working = isUnsettled(s);
              const held = Boolean(String(s.hold_reason || '').trim());
              const restorable = isRestorable(s);
              return html`
                <tr key=${id} class=${working ? 'mcsh-bk-row--pending' : ''}>
                  <td>
                    <div class="mcsh-bk-name">
                      <span>${snapshotLabel(s)}</span>
                      ${String(s.created_by || '') === 'system' && html`
                        <span class="mcsh-bk-kept" title=${systemOrigin(s, tt).hint}>
                          ${systemOrigin(s, tt).label}
                        </span>
                      `}
                      ${String(s.created_by || '') === 'schedule' && html`
                        <span
                          class="mcsh-bk-kept"
                          title=${s.schedule_name
                            ? tt('snapshots.scheduledBy').replace('{name}', s.schedule_name)
                            : tt('snapshots.scheduledHint')}
                        >${tt('snapshots.scheduled')}</span>
                      `}
                      ${Boolean(s.is_locked) && html`<span class="mcsh-bk-kept">${tt('snapshots.locked')}</span>`}
                    </div>
                  </td>
                  <td><${SoftwareBadge} tt=${tt} snapshot=${s} /></td>
                  <td class="mcsh-snap-fit"><${StatusPill} status=${s.status || 'unknown'} /></td>
                  ${/* These cards have no head row at any width, and on a
                       phone the row stacks: the sheet paints the label so
                       "14 GB" and a date are not two bare figures. */ ''}
                  <td class="mcsh-quiet mcsh-snap-fit" data-label=${tt('snapshots.size')}>
                    ${working ? '—' : bytes(backupBytes(s))}
                  </td>
                  <td class="mcsh-quiet mcsh-snap-fit" data-label=${tt('snapshots.created')}>
                    ${shortDate(s.created_at)}
                  </td>
                  <td class="mcsh-right">
                    <div class="mcsh-bk-row-actions">
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                        disabled=${busy || !restorable || !hasTargets}
                        title=${hasTargets ? '' : tt('snapshots.needAServer')}
                        onClick=${() => onRestore(s)}
                      >${tt('snapshots.restoreTo')}</button>
                      <a
                        class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                        href=${newServerHref(s)}
                        title=${tt('snapshots.newServerHint')}
                        aria-disabled=${restorable ? 'false' : 'true'}
                        onClick=${(e) => { if (!restorable) { e.preventDefault(); return; } go(newServerHref(s))(e); }}
                      >${tt('snapshots.newServer')}</a>
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                        disabled=${busy === `download:${id}` || !restorable}
                        onClick=${() => onDownload(s)}
                      >${busy === `download:${id}`
                        ? html`<${Spinner} size=${14} />`
                        : tt('snapshots.download')}</button>
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                        disabled=${working || busy === `lock:${id}`}
                        onClick=${() => onLock(s)}
                      >${s.is_locked ? tt('snapshots.unlock') : tt('snapshots.lock')}</button>
                      ${canCancelSnapshot(s)
                        ? html`<button
                            type="button"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${Boolean(busy)}
                            onClick=${() => onCancel(s)}
                          >${tt('snapshot.stopPending')}</button>`
                        : html`<button
                            type="button"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${Boolean(busy) || Boolean(s.is_locked) || held || !canAct(s)}
                            title=${held ? tt('snapshots.heldHint') : ''}
                            onClick=${() => onDelete(s)}
                          >${tt('snapshots.delete')}</button>`}
                    </div>
                  </td>
                </tr>
              `;
            })}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

const loadAccountSnapshots = () => api.get('portal/snapshots')
  .then((list) => (Array.isArray(list) ? list : (list?.snapshots || [])));

/** Read the account's snapshots ahead of the view, so the first visit finds them. */
export function warmAccountSnapshots() {
  return warm(ACCOUNT_SNAPSHOTS_KEY, loadAccountSnapshots);
}

/**
 * The account view. `embedded` is the /servers tab; the bare page is only a
 * redirect now, kept because the retention emails link to it.
 */
export function AccountSnapshots() {
  const tt = useT('server');
  const found = useResource(ACCOUNT_SNAPSHOTS_KEY, loadAccountSnapshots, { words: (err) => formatApiError(err) || '' });
  const rows = found.data ?? (found.error ? [] : null);
  const loadError = found.data ? '' : found.error;
  const allowance = useSnapshotAllowance();
  const [products, setProducts] = useState([]);
  // What can arrive above the list (the meter, the storage offer) is asked
  // for before the list is drawn, so none of it pushes the list down.
  const [meterAsked, setMeterAsked] = useState(() => snapshotAllowanceStore.loadedAt() > 0);
  const [productsAsked, setProductsAsked] = useState(false);
  const [targets, setTargets] = useState([]);
  const [busy, setBusy] = useState('');
  const [restoring, setRestoring] = useState(null);
  // A server's Add snapshot space link arrives with the offer already open.
  const [offerOpen, setOfferOpen] = useState(() => getQuery().add === '1');
  const [filter, setFilter] = useState('all');
  const { confirm, modal } = useConfirm();
  // A filter that narrows the list moves every group under it. They slide to
  // their new places instead of jumping.
  useGlide({ root: '.mcsh-snap-page' });

  const reloadRef = useRef(found.reload);
  reloadRef.current = found.reload;
  const load = useCallback(async () => {
    // The meter is context and the list is the recovery path; losing the
    // first must not cost the second. The store keeps its last reading.
    await Promise.all([
      reloadRef.current(),
      refreshSnapshotAllowance().catch(() => null),
    ]);
    setMeterAsked(true);
  }, []);

  useEffect(() => {
    refreshSnapshotAllowance().catch(() => null).finally(() => setMeterAsked(true));
  }, []);

  /** Something changed here: every snapshot list, this one and each server's, is read again next time. */
  const changed = useCallback(async () => {
    markStale('snapshots');
    await load();
  }, [load]);

  // A restore or a creation elsewhere keeps moving; the list follows it.
  const settling = (rows || []).some(isUnsettled);
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      load();
    }, settling ? 5000 : 30000);
    return () => clearInterval(id);
  }, [settling, load]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const data = await api.get('storefront/products', { public: true });
        if (!alive) return;
        const list = Array.isArray(data) ? data : (data?.products || []);
        setProducts(list.filter(isStorageProduct));
      } catch { /* the page works without the offer */ } finally {
        if (alive) setProductsAsked(true);
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const data = await api.get('portal/services');
        if (!alive) return;
        const list = Array.isArray(data) ? data : (data?.services || []);
        // No "current" server: on this page every target is somewhere else by
        // definition, which is the point of it.
        setTargets(restoreTargets(list, null));
      } catch {
        setTargets([]);
      }
    })();
    return () => { alive = false; };
  }, []);

  const list = rows || [];
  const loading = rows === null || !meterAsked || (Boolean(allowance?.over) && !productsAsked);
  const filtered = useMemo(() => filterSnapshots(list, filter), [list, filter]);
  const groups = useMemo(() => groupBySource(filtered), [filtered]);
  const shortfall = allowance?.over
    ? Math.max(0, (Number(allowance.used_bytes) || 0) - (Number(allowance.allowance_bytes) || 0))
    : 0;

  async function order(product) {
    const pricing = priceOf(product);
    if (!pricing) {
      showToast(tt('snapshots.tierUnpriced'), 'error');
      return;
    }
    setBusy('order');
    try {
      const items = [productItem(product, { price: Number(pricing.price), category: 'snapshot_storage' })];
      beginCheckout({ items, value: Number(pricing.price), currency: pricing.currency });
      const res = await api.post('storefront/order', {
        org_product_id: Number(product.id),
        org_pricing_id: Number(pricing.id),
      });
      orderPlaced(res, { items, currency: pricing.currency, source: 'snapshot_storage' });
      const invoiceId = res?.invoice_id || res?.invoice?.id;
      if (invoiceId) {
        navigate(`/account/invoices/${invoiceId}`);
        return;
      }
      showToast(tt('snapshots.storageAdded'), 'ok');
      await changed();
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.storageFailed'), 'error');
    } finally {
      setBusy('');
    }
  }

  async function runRestore(target, { allowMismatch = false } = {}) {
    const snapshot = restoring;
    if (!snapshot || !target) return;
    setBusy('restore');
    try {
      await api.post(`portal/snapshots/${snapshotId(snapshot)}/restore`, {
        target_server_uuid: target,
        allow_mismatch: Boolean(allowMismatch),
      });
      showToast(tt('snapshots.restoreSuccess'), 'ok');
      setRestoring(null);
      await changed();
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.restoreFailed'), 'error');
    } finally {
      setBusy('');
    }
  }

  async function remove(snapshot) {
    const ok = await confirm({
      title: tt('snapshot.deleteTitle'),
      body: `${tt('snapshot.deleteWarning')} ${bytes(backupBytes(snapshot))}`,
      confirmLabel: tt('snapshots.delete'),
      danger: true,
    });
    if (!ok) return;
    setBusy('delete');
    try {
      await api.delete(`portal/snapshots/${snapshotId(snapshot)}`);
      await changed();
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.failedToDelete'), 'error');
    } finally {
      setBusy('');
    }
  }

  async function cancel(snapshot) {
    if (!canCancelSnapshot(snapshot) || busy) return;
    const ok = await confirm({
      title: tt('snapshot.cancelTitle'),
      body: tt('snapshot.cancelWarning'),
      confirmLabel: tt('snapshot.cancelButton'),
      cancelLabel: tt('snapshot.keepGoing'),
      danger: true,
    });
    if (!ok) return;
    setBusy('cancel');
    try {
      await api.post(`portal/snapshots/${snapshotId(snapshot)}/cancel`, {});
      showToast(tt('snapshots.cancelled'), 'ok');
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.failedToCancel'), 'error');
    } finally {
      // A refusal usually means the snapshot finished meanwhile, so read it again too.
      await changed();
      setBusy('');
    }
  }

  async function toggleLock(snapshot) {
    const id = snapshotId(snapshot);
    setBusy(`lock:${id}`);
    try {
      await api.post(`portal/snapshots/${id}/lock`, {});
      await changed();
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.failedToToggleLock'), 'error');
    } finally {
      setBusy('');
    }
  }

  async function download(snapshot) {
    const id = snapshotId(snapshot);
    setBusy(`download:${id}`);
    try {
      const res = await api.get(`portal/snapshots/${id}/download`);
      if (res?.url) window.location.assign(res.url);
      else showToast(tt('snapshots.downloadFailed'), 'error');
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.downloadFailed'), 'error');
    } finally {
      setBusy('');
    }
  }

  const filterLabel = (key) => tt(`snapshots.filter${key.charAt(0).toUpperCase()}${key.slice(1)}`);

  return html`
    ${modal}
    <div class="mcsh-bk mcsh-snap-page">
      <${SnapshotsHead}
        tt=${tt}
        allowance=${allowance}
        reserve=${!meterAsked}
        subtitleKey="snapshots.accountSubtitle"
        actions=${html`
          <div class="mcsh-bk-actions">
            <button
              type="button"
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              onClick=${load}
            >${tt('snapshots.refresh')}</button>
            ${products.length > 0 && html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                onClick=${() => setOfferOpen(true)}
              >${tt('snapshots.addStorage')}</button>
            `}
          </div>
        `}
      />

      ${!loading && (offerOpen || allowance?.over) && html`
        <${StorageOffer}
          tt=${tt}
          products=${products}
          shortfallBytes=${shortfall}
          busy=${busy === 'order'}
          onOrder=${order}
        />
      `}

      ${loadError && html`<${ErrorState} message=${loadError} onRetry=${load} />`}

      ${loading && !loadError && html`<div class="mcsh-skel mcsh-bk-skel" aria-hidden="true"></div>`}

      ${/* The same empty card as the other three tabs, on the same surface.
           The per-server tab's dashed box belongs inside that panel; here it
           stood straight on the canvas, a darker block among cards. */ ''}
      ${!loading && !loadError && !list.length && html`
        <${EmptyCard}
          icon="hard-drive"
          title=${tt('snapshots.noneYet')}
          body=${tt('snapshots.accountNoneDesc')}
          action=${html`
            <a class="mcsh-btn mcsh-btn-accent" href="/servers" onClick=${go('/servers')}>
              ${tt('snapshots.goToServers')}
            </a>
          `}
        />
      `}

      ${!loading && !loadError && list.length > 0 && html`
        <div class="mcsh-snap-filters" role="tablist" aria-label=${tt('snapshots.filterLabel')}>
          ${SNAPSHOT_FILTERS.map((key) => html`
            <button
              key=${key}
              type="button"
              role="tab"
              aria-selected=${filter === key ? 'true' : 'false'}
              class=${filter === key ? 'is-active' : ''}
              onClick=${() => setFilter(key)}
            >${filterLabel(key)}${key === 'all' ? ` (${list.length})` : ''}</button>
          `)}
        </div>
        ${groups.length === 0
          ? html`<p class="mcsh-muted mcsh-sm">${tt('snapshots.filterEmpty')}</p>`
          : html`
            <div class="mcsh-snap-groups">
              ${groups.map((group) => html`
                <${SourceGroup}
                  key=${group.key}
                  tt=${tt}
                  group=${group}
                  busy=${busy}
                  hasTargets=${targets.length > 0}
                  canAct=${(s) => !isUnsettled(s)}
                  onRestore=${(s) => setRestoring(s)}
                  onDownload=${download}
                  onLock=${toggleLock}
                  onDelete=${remove}
                  onCancel=${cancel}
                />
              `)}
            </div>
          `}
      `}

      ${restoring && html`
        <${RestoreModal}
          tt=${tt}
          snapshot=${restoring}
          targets=${targets}
          currentUuid=""
          busy=${busy === 'restore'}
          onClose=${() => setRestoring(null)}
          onSubmit=${runRestore}
        />
      `}
    </div>
  `;
}

/** `/snapshots`: the retention emails link here. The view lives on /servers now. */
export function SnapshotsPage() {
  useEffect(() => {
    navigate('/servers?tab=snapshots', { replace: true });
  }, []);
  return html`<div class="mcsh-page"><${PageSkeleton} shape="list" /></div>`;
}
