/**
 * Server snapshots: take, restore anywhere, download, lock, delete.
 *
 * A sibling of the backups tab rather than a rewrite of it, because the two
 * differ in ways that reach the screen:
 *
 * - **The limit is space, not slots.** A snapshot occupies an allowance shared
 *   with every other server on the account, so the header carries a bar and a
 *   byte figure instead of "3 / 5".
 * - **Restore has a target.** The archive belongs to the account, so it can
 *   land on a different server. That is what makes it useful after the one
 *   it came from is gone.
 * - **Free servers are included.** The platform snapshots an abandoned world
 *   before the reclaim ladder deletes it, so withholding the feature would
 *   leave the servers most likely to be deleted with no way back. What free
 *   servers do not get is the download.
 *
 * Two views of the same table, switched at the top: **this server's** snapshots
 * and **every snapshot on the account**, each judged for restoring onto this
 * server. The second is how somebody standing on their new Ashburn server
 * finds the snapshot they took in Frankfurt without leaving the panel.
 *
 * Everything else is shared with backups through `lib/backups.js` rather than
 * reimplemented: the status rules, the one-job-per-server discipline, and the
 * polling that survives a logout or an API reboot.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { upgradeHref } from '../lib/upgrade-intent.js';
import { getQuery, navigate } from '../router.js';
import { bytes, shortDate } from '../lib/format.js';
import { refreshSnapshotAllowance, snapshotAllowanceStore } from '../lib/snapshot-allowance.js';
import { markStale, useResource, warm } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import { useSnapshotAllowance } from '../lib/use-snapshot-allowance.js';
import { OverlayClose, leavingClass, useOverlay } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import { EntitlementLock, UnlockWithBoosts, boostUnlockOffer, findEntitlement } from '../components/entitlement-lock.js';
import { allows } from '../lib/subusers.js';
import { ErrorState, Spinner, StatusPill, useConfirm } from '../components/ui.js';
import { DailySnapshotsRow, SPACE_HREF } from '../components/daily-snapshots-row.js';
// The panel paints its own listbox. A native browser dropdown looks nothing
// like the rest of this UI, and test_dropdowns_are_custom_listboxes keeps it
// that way across every page.
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import {
  COMPAT_INCOMPATIBLE,
  COMPAT_SAME,
  COMPAT_SAME_GAME,
  allowancePercent,
  allowanceRemaining,
  backupBytes,
  canCancelSnapshot,
  canDeleteBackup,
  compatibilityLevel,
  compatibilityReason,
  defaultBackupName,
  isRestorable,
  isUnsettled,
  parseExcludes,
  restoreBlocked,
  restoreNeedsAcknowledgement,
  restoreTargets,
  snapshotDownloadAllowed,
  snapshotId,
  snapshotLabel,
  snapshotsAllowed,
  softwareInferred,
  softwareLabel,
  sourceOf,
  systemOrigin,
} from '../lib/backups.js';

const html = htm.bind(h);

const POLL_MS = 5000;
const IDLE_POLL_MS = 20000;

export const SCOPE_THIS = 'this';
export const SCOPE_ACCOUNT = 'account';

/** The scope the URL asks for. Anything but `account` is this server. */
export function scopeFromQuery(query) {
  return String(query?.scope || '').toLowerCase() === SCOPE_ACCOUNT ? SCOPE_ACCOUNT : SCOPE_THIS;
}

/** Where "new server from this snapshot" goes: the plan picker, carrying the uuid. */
export function newServerHref(snapshot) {
  const id = snapshotId(snapshot);
  return id ? `/products?snapshot=${encodeURIComponent(id)}` : '/products';
}

/**
 * What the tab reads: this server's snapshots and, beside them, every snapshot
 * on the account (the second may be refused, and then the tab has one view).
 * One key, so a tab seen before draws both at once.
 */
export const snapshotsKey = (uuid) => `snapshots:${uuid}`;

/** The account view's list. Every snapshot key starts with `snapshots`, so one `markStale('snapshots')` reaches them all. */
export const ACCOUNT_SNAPSHOTS_KEY = 'snapshots:account';

const asList = (data) => (Array.isArray(data) ? data : data?.snapshots || []);

export async function loadSnapshots(uuid) {
  const [mine, everything] = await Promise.all([
    api.get(`portal/servers/${uuid}/snapshots`),
    api.get(`portal/servers/${uuid}/snapshots`, { query: { scope: 'account' } }).catch(() => null),
  ]);
  return { mine: asList(mine), account: everything ? asList(everything) : null };
}

/** Read the snapshots ahead of the tab, so the first visit finds them. */
export function warmSnapshots(uuid) {
  return warm(snapshotsKey(uuid), () => loadSnapshots(uuid));
}

function channelName(uuid) {
  return uuid ? `coritan-snapshots:game:${uuid}` : '';
}

function announceChange(uuid) {
  const name = channelName(uuid);
  if (!name || typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(name);
    ch.postMessage({ type: 'changed' });
    ch.close();
  } catch {
    /* Safari private mode, or an embed without BroadcastChannel. */
  }
}

/** Add snapshot space is offered from 80% of the allowance, and when it is full. */
export const SPACE_LINK_PERCENT = 80;

export function SnapshotsHead({ tt, allowance, actions, subtitleKey, reserve = false, spaceLink = false }) {
  const pct = allowancePercent(allowance);
  const nearFull = pct != null && (pct >= SPACE_LINK_PERCENT || allowance?.over || allowanceRemaining(allowance) <= 0);
  return html`
    <div class="mcsh-bk-head">
      <div class="mcsh-bk-head-copy">
        <span class="mcsh-bk-mark"><${Icon} name="hard-drive" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('snapshots.title')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt(subtitleKey || 'snapshots.subtitle')}</p>
          ${pct == null && reserve && html`
            <div class="mcsh-bk-allowance mcsh-bk-allowance--wait" aria-hidden="true">
              <div class="mcsh-bar mcsh-bar--disk"><span style="width:0"></span></div>
              <p class="mcsh-muted mcsh-sm">${'\u00a0'}</p>
            </div>
          `}
          ${pct != null && html`
            <div class="mcsh-bk-allowance">
              <div class=${`mcsh-bar mcsh-bar--${allowance?.over ? 'warn' : 'disk'}`}>
                <span style=${`width:${pct}%`}></span>
              </div>
              <p class="mcsh-muted mcsh-sm">
                ${bytes(allowance.used_bytes)} / ${bytes(allowance.allowance_bytes)}
                ${!allowance?.over && html`
                  ${' '}· ${bytes(allowanceRemaining(allowance))} ${tt('snapshots.left')}
                `}
                ${spaceLink && nearFull && html`
                  ${' '}<a class="mcsh-link mcsh-bk-space" href=${SPACE_HREF} onClick=${go(SPACE_HREF)}>${tt('snapshots.addSpace')}</a>
                `}
              </p>
            </div>
          `}
        </div>
      </div>
      ${actions}
    </div>
  `;
}

/**
 * The retention warning: a clock is running on the customer's data.
 *
 * One component for every surface that shows it (this tab, the account view
 * and the server list), because the sentence was written out three times and
 * three copies of "the oldest will be removed on …" are three chances to say
 * different things about the same date. `action` is the remedy the surface can
 * offer: the snapshot views have the offer and the delete buttons underneath,
 * so they pass nothing; the server list links to the view that has them.
 *
 * Nothing renders until the meter says the account is over, and nothing at all
 * when there is no meter: the absence of a warning is not a warning.
 */
export function RetentionNotice({ tt, allowance, action = null, class: className = '' }) {
  if (!allowance?.over) return null;
  const total = Number(allowance.allowance_bytes) || 0;
  const used = bytes(allowance.used_bytes);
  return html`
    <div class=${`mcsh-bk-note mcsh-bk-note--warn mcsh-bk-retention${className ? ` ${className}` : ''}`} role="status">
      <span class="mcsh-bk-retention__mark" aria-hidden="true"><${Icon} name="alert-triangle" size=${18} /></span>
      <p class="mcsh-bk-retention__text">
        ${total > 0
          ? tt('snapshots.overAllowance').replace('{used}', used).replace('{allowance}', bytes(total))
          : tt('snapshots.overNoPlan').replace('{used}', used)}
        ${allowance.cleanup_at && html`
          ${' '}${tt('snapshots.removalDate').replace('{date}', shortDate(allowance.cleanup_at))}
        `}
        ${' '}${tt('snapshots.serversUnaffected')}
      </p>
      ${action && html`<div class="mcsh-bk-retention__action">${action}</div>`}
    </div>
  `;
}

/** "Paper 1.21.4", with a hint when it was worked out after the fact. */
export function SoftwareBadge({ tt, snapshot }) {
  const label = softwareLabel(snapshot);
  if (!label) {
    return html`<span class="mcsh-sw-badge is-unknown" title=${tt('snapshots.softwareUnknownHint')}>
      ${tt('snapshots.softwareUnknown')}
    </span>`;
  }
  // The dashed border and the tooltip carry "probably". A "?" appended to the
  // label read as part of the version: "All the Mods 9 0.3.1?" looks like a
  // typo rather than a caveat.
  const inferred = softwareInferred(snapshot);
  return html`<span
    class=${`mcsh-sw-badge${inferred ? ' is-inferred' : ''}`}
    title=${inferred ? tt('snapshots.softwareInferredHint') : ''}
  >${label}</span>`;
}

/** Whether this snapshot can land on the server being viewed. */
export function CompatBadge({ tt, snapshot }) {
  const level = compatibilityLevel(snapshot);
  const reason = compatibilityReason(snapshot);
  if (level === COMPAT_SAME) {
    return html`<span class="mcsh-compat is-ok" title=${tt('snapshots.compatSameHint')}>
      <${Icon} name="check" size=${12} />${tt('snapshots.compatSame')}
    </span>`;
  }
  if (level === COMPAT_SAME_GAME) {
    return html`<span class="mcsh-compat is-warn" title=${reason}>
      <${Icon} name="alert-triangle" size=${12} />${tt('snapshots.compatSameGame')}
    </span>`;
  }
  if (level === COMPAT_INCOMPATIBLE) {
    return html`<span class="mcsh-compat is-bad" title=${reason}>
      <${Icon} name="x" size=${12} />${tt('snapshots.compatIncompatible')}
    </span>`;
  }
  return html`<span class="mcsh-compat is-unknown" title=${reason || tt('snapshots.compatUnknownHint')}>
    ${tt('snapshots.compatUnknown')}
  </span>`;
}

/** This server / all my snapshots. */
function ScopeSwitch({ tt, scope, onChange, accountCount }) {
  return html`
    <div class="mcsh-scope" role="tablist" aria-label=${tt('snapshots.scopeLabel')}>
      <button
        type="button"
        role="tab"
        aria-selected=${scope === SCOPE_THIS ? 'true' : 'false'}
        class=${scope === SCOPE_THIS ? 'is-active' : ''}
        onClick=${() => onChange(SCOPE_THIS)}
      ><${Icon} name="server" size=${14} />${tt('snapshots.scopeThis')}</button>
      <button
        type="button"
        role="tab"
        aria-selected=${scope === SCOPE_ACCOUNT ? 'true' : 'false'}
        class=${scope === SCOPE_ACCOUNT ? 'is-active' : ''}
        onClick=${() => onChange(SCOPE_ACCOUNT)}
      >
        <${Icon} name="layers" size=${14} />${tt('snapshots.scopeAccount')}
        ${accountCount != null && html`<span class="mcsh-scope__count">${accountCount}</span>`}
      </button>
    </div>
  `;
}

function CreateModal({ tt, busy, onClose, onSubmit, uuid }) {
  const [name, setName] = useState(defaultBackupName());
  const [keep, setKeep] = useState(false);
  const [excludes, setExcludes] = useState('');
  // Fetched when the dialog opens rather than with the list, because it is a
  // live read off Wings. Null while unknown, so the line is blank rather
  // than showing a zero the customer would read as "this is free". The line
  // holds its height while it waits, so the form does not move when it lands;
  // `false` means the read failed and the line is dropped.
  const [estimate, setEstimate] = useState(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await api.get(`portal/servers/${uuid}/snapshots/estimate`);
        if (alive) setEstimate(res);
      } catch {
        /* the dialog works without it */
        if (alive) setEstimate(false);
      }
    })();
    return () => { alive = false; };
  }, [uuid]);
  const { leaving, close } = useOverlay(onClose, { busy });

  function submit(e) {
    e?.preventDefault?.();
    if (busy) return;
    onSubmit({
      name: name.trim() || defaultBackupName(),
      is_locked: keep,
      ignored_files: parseExcludes(excludes),
    });
  }

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-db-modal-scrim', leaving)}
      onClick=${(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <form class="mcsh-db-modal" role="dialog" aria-modal="true" onSubmit=${submit}>
        <div class="mcsh-db-modal-head">
          <div class="mcsh-db-modal-head-main">
            <span class="mcsh-db-modal-mark mcsh-db-modal-mark--orange">
              <${Icon} name="hard-drive" size=${20} />
            </span>
            <h2 class="mcsh-db-modal-title">${tt('snapshot.createTitle')}</h2>
          </div>
          <button type="button" class="mcsh-db-modal-close" onClick=${close} disabled=${busy}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-db-modal-body">
          ${estimate !== false && html`
            <p
              class=${`mcsh-bk-note mcsh-bk-estimate${estimate ? (estimate.fits ? '' : ' mcsh-bk-note--warn') : ' mcsh-bk-estimate--wait'}`}
              aria-hidden=${estimate ? undefined : 'true'}
            >
              <span class="mcsh-bk-estimate__size" aria-hidden="true">${tt('snapshot.estimateShort')}</span>
              <span class="mcsh-bk-estimate__size" aria-hidden="true">${tt('snapshot.estimateFits')}</span>
              <span class="mcsh-bk-estimate__text">
                ${estimate && (estimate.fits
                  ? tt('snapshot.estimateFits')
                    .replace('{size}', bytes(estimate.estimated_bytes))
                    .replace('{remaining}', bytes(estimate.remaining_bytes))
                  : tt('snapshot.estimateShort')
                    .replace('{size}', bytes(estimate.estimated_bytes))
                    .replace('{remaining}', bytes(estimate.remaining_bytes))
                    .replace('{short}', bytes(estimate.shortfall_bytes)))}
              </span>
            </p>
          `}
          <label class="mcsh-label" for="mcsh-sn-name">${tt('snapshot.snapshotName')}</label>
          <input
            id="mcsh-sn-name"
            class="mcsh-input"
            value=${name}
            maxlength="191"
            placeholder=${tt('snapshot.snapshotNamePlaceholder')}
            onInput=${(e) => setName(e.target.value)}
          />
          <label class="mcsh-bk-check">
            <input type="checkbox" checked=${keep} onChange=${(e) => setKeep(e.target.checked)} />
            <span>${tt('snapshot.lockSnapshot')}</span>
          </label>
          <label class="mcsh-label" for="mcsh-sn-ignore">${tt('snapshot.ignoredFilesLabel')}</label>
          <textarea
            maxlength="4096"
            id="mcsh-sn-ignore"
            class="mcsh-textarea"
            rows="3"
            placeholder=${'logs/\n*.tmp'}
            value=${excludes}
            onInput=${(e) => setExcludes(e.target.value)}
          ></textarea>
          <p class="mcsh-muted mcsh-sm">${tt('snapshot.ignoredFilesHelp')}</p>
        </div>
        <div class="mcsh-db-modal-foot">
          <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${close}>
            ${tt('snapshot.cancel')}
          </button>
          <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${busy}>
            ${busy ? tt('snapshot.creating') : tt('snapshot.createButton')}
          </button>
        </div>
      </form>
    </div>
    <//>
    <//>
  `;
}

/**
 * Where to restore, asked before the confirmation rather than after.
 *
 * A separate step because choosing a target and confirming a destructive
 * action are different decisions, and folding them together is how somebody
 * overwrites the wrong server while reading the warning about the right one.
 *
 * When the snapshot's software does not match the target's, the API refuses
 * unless told the customer knows. The dialog says what differs and asks for
 * the tick, rather than offering a button that will bounce.
 */
export function RestoreModal({ tt, snapshot, targets, currentUuid, busy, onClose, onSubmit, lockTarget = false }) {
  // On the account view there is no current server, so the first live one is
  // the starting point, and every target reads as "elsewhere". That is
  // correct: nothing on that screen is the server being overwritten.
  const [target, setTarget] = useState(currentUuid || targets[0]?.uuid || '');
  const [acknowledged, setAcknowledged] = useState(false);
  const { leaving, close } = useOverlay(onClose, { busy });
  // Another target changes what the dialog says and asks (a warning, a tick
  // box), and a dialog cannot hold a slot for each: what sits below the
  // picker slides to its new place.
  useGlide({ root: '.mcsh-db-modal' });
  const elsewhere = Boolean(target && target !== currentUuid);
  const targetRow = targets.find((t) => t.uuid === target);
  const targetName = targetRow?.name || target;
  // The compatibility verdict is about *this* server; once the customer aims
  // elsewhere we only know both sides' software labels, so we show those.
  const needsAck = !elsewhere && restoreNeedsAcknowledgement(snapshot);
  const blocked = !elsewhere && restoreBlocked(snapshot);
  const snapSoftware = softwareLabel(snapshot);
  const targetSoftware = elsewhere ? String(targetRow?.software || '') : '';
  const mismatchElsewhere = Boolean(
    elsewhere && snapSoftware && targetSoftware && snapSoftware !== targetSoftware,
  );

  useEffect(() => { setAcknowledged(false); }, [target]);

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-db-modal-scrim mcsh-db-modal-scrim--top', leaving)}
      onClick=${(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <form
        class="mcsh-db-modal"
        role="dialog"
        aria-modal="true"
        onSubmit=${(e) => {
          e.preventDefault();
          if (busy || blocked) return;
          if ((needsAck || mismatchElsewhere) && !acknowledged) return;
          onSubmit(target, { allowMismatch: acknowledged });
        }}
      >
        <div class="mcsh-db-modal-head">
          <div class="mcsh-db-modal-head-main">
            <span class="mcsh-db-modal-mark mcsh-db-modal-mark--orange">
              <${Icon} name="rotate-cw" size=${20} />
            </span>
            <h2 class="mcsh-db-modal-title">${tt('snapshot.restoreTitle')}</h2>
          </div>
          <button type="button" class="mcsh-db-modal-close" onClick=${close} disabled=${busy}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-db-modal-body">
          <p class="mcsh-muted mcsh-sm">
            <strong>${snapshotLabel(snapshot)}</strong> · ${shortDate(snapshot?.created_at)}
            ${snapSoftware && html` · ${snapSoftware}`}
          </p>
          ${!lockTarget && targets.length > 1 && html`
            <label class="mcsh-label" for="mcsh-sn-target">${tt('snapshot.restoreOnto')}</label>
            <${Select}
              id="mcsh-sn-target"
              value=${target}
              disabled=${busy}
              aria-label=${tt('snapshot.restoreOnto')}
              options=${targets.map((t) => ({
                value: t.uuid,
                label: `${t.uuid === currentUuid ? `${t.name} (${tt('snapshot.thisServer')})` : t.name}${t.software ? ` · ${t.software}` : ''}`,
              }))}
              onChange=${setTarget}
            />
          `}
          ${blocked
            ? html`<p class="mcsh-bk-note mcsh-bk-note--warn">${compatibilityReason(snapshot)}</p>`
            : html`
              <p class="mcsh-bk-note">
                ${elsewhere
                  ? tt('snapshot.restoreElsewhereWarning').replace('{server}', targetName)
                  : tt('snapshot.restoreConfirm')}
              </p>
            `}
          ${(needsAck || mismatchElsewhere) && !blocked && html`
            <label class="mcsh-bk-check mcsh-bk-check--warn">
              <input
                type="checkbox"
                checked=${acknowledged}
                onChange=${(e) => setAcknowledged(e.target.checked)}
              />
              <span>
                ${needsAck
                  ? compatibilityReason(snapshot)
                  : tt('snapshots.mismatchElsewhere')
                    .replace('{snapshot}', snapSoftware)
                    .replace('{target}', targetSoftware)}
                ${' '}${tt('snapshots.acknowledgeMismatch')}
              </span>
            </label>
          `}
        </div>
        <div class="mcsh-db-modal-foot">
          <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${close}>
            ${tt('snapshot.cancel')}
          </button>
          <button
            type="submit"
            class="mcsh-btn mcsh-btn-danger"
            disabled=${busy || blocked || ((needsAck || mismatchElsewhere) && !acknowledged)}
          >
            ${busy ? html`<${Spinner} size=${14} />` : ''}
            ${tt('snapshot.restoreButton')}
          </button>
        </div>
      </form>
    </div>
    <//>
    <//>
  `;
}

export function SnapshotsTab({ uuid, server }) {
  const tt = useT('server');
  const owner = server?.is_owner !== false;
  const [scope, setScope] = useState(() => scopeFromQuery(getQuery()));
  // This server's snapshots and the account's, read together and kept for the
  // next visit. A read that fails keeps what is on screen.
  const found = useResource(snapshotsKey(uuid), () => loadSnapshots(uuid), { words: (err) => formatApiError(err) || '' });
  const rows = found.data ? found.data.mine : (found.error ? [] : null);
  const accountRows = found.data ? found.data.account : null;
  // Shared with the server list and the account view, so a delete here moves
  // the retention warning there as well.
  const allowance = useSnapshotAllowance();
  // Whether the meter has been asked for at least once. Until it has, the
  // header holds its place and the list waits, so a warning or a bar arriving
  // later does not push the list down.
  const [meterAsked, setMeterAsked] = useState(() => snapshotAllowanceStore.loadedAt() > 0);
  const [targets, setTargets] = useState([]);
  const loadError = found.data ? '' : found.error;
  const [ops, setOps] = useState(() => new Set());
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(null);
  const { confirm, modal } = useConfirm();

  const begin = (op) => setOps((s) => new Set(s).add(op));
  const end = (op) => setOps((s) => {
    const next = new Set(s);
    next.delete(op);
    return next;
  });
  const anyBusy = ops.size > 0;

  const loadAllowance = useCallback(async () => {
    try {
      await refreshSnapshotAllowance();
    } catch {
      // A missing meter must not hide the snapshots themselves. The store
      // keeps whatever it last read, and the list loads regardless.
    } finally {
      setMeterAsked(true);
    }
  }, []);

  const reloadRef = useRef(found.reload);
  reloadRef.current = found.reload;
  const load = useCallback(() => reloadRef.current(), []);
  const loadRef = useRef(load);
  loadRef.current = load;
  /** Something changed here, so the account view reads its list again next time. */
  const changed = useCallback(async () => {
    markStale(ACCOUNT_SNAPSHOTS_KEY);
    await load();
  }, [load]);
  const allowanceRef = useRef(loadAllowance);
  allowanceRef.current = loadAllowance;

  useEffect(() => { loadAllowance(); }, [loadAllowance]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const data = await api.get('portal/services');
        if (!alive) return;
        const list = Array.isArray(data) ? data : data?.services || [];
        setTargets(restoreTargets(list, { uuid, name: server?.name }));
      } catch {
        // Without the list the picker collapses to this server, which is
        // what backups always did.
        setTargets([{ uuid, name: server?.name || tt('snapshots.thisServer') }]);
      }
    })();
    return () => { alive = false; };
  }, [uuid, server?.name]);

  const list = rows || [];
  const everything = accountRows || [];
  const visible = scope === SCOPE_ACCOUNT ? everything : list;
  const settling = list.some(isUnsettled) || everything.some(isUnsettled);

  useEffect(() => {
    const ms = settling ? POLL_MS : IDLE_POLL_MS;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadRef.current({ silent: true });
      allowanceRef.current();
    }, ms);
    return () => clearInterval(id);
  }, [settling]);

  useEffect(() => {
    function onVis() {
      if (document.visibilityState === 'visible') loadRef.current({ silent: true });
    }
    function onShow() {
      loadRef.current({ silent: true });
    }
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', onShow);
    window.addEventListener('online', onShow);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('online', onShow);
    };
  }, []);

  useEffect(() => {
    const name = channelName(uuid);
    if (!name || typeof BroadcastChannel === 'undefined') return undefined;
    let ch;
    try { ch = new BroadcastChannel(name); } catch { return undefined; }
    ch.onmessage = (ev) => {
      if (ev?.data?.type === 'changed') loadRef.current({ silent: true });
    };
    return () => ch.close();
  }, [uuid]);

  function changeScope(next) {
    setScope(next);
    // Kept in the URL so a refresh, a shared link, or the back button lands
    // on the same view.
    const params = new URLSearchParams(window.location.search);
    params.set('tab', 'snapshots');
    if (next === SCOPE_ACCOUNT) params.set('scope', SCOPE_ACCOUNT);
    else params.delete('scope');
    navigate(`${window.location.pathname}?${params.toString()}`, { replace: true });
  }

  const entitlement = findEntitlement(server, 'snapshots');
  const allowed = snapshotsAllowed(server);
  // Two different reasons a download may be missing: the plan does not
  // include it (a note explains, and points at plans), or this viewer's keys
  // do not cover it (the button is simply not theirs, like the others).
  const downloadEntitled = snapshotDownloadAllowed(server);
  const downloadEntitlement = findEntitlement(server, 'snapshot_download');
  const downloadBoost = boostUnlockOffer(server, downloadEntitlement);
  // The owner may do everything; a subuser only what their `snapshot.*` keys
  // say. The API enforces the same keys. This check keeps a button off a
  // screen where pressing it could only fail. Lock and unlock ride the
  // delete key, as they do on the API: keeping a copy is a decision about
  // deleting it.
  const canCreate = allows(server, 'snapshot.create');
  const canRestore = allows(server, 'snapshot.restore');
  const canDelete = allows(server, 'snapshot.delete');
  const canDownload = downloadEntitled && allows(server, 'snapshot.download');
  // Over allowance, taking a new one has nowhere to go. Deleting and
  // restoring must stay available, since deleting is the way back under.
  const noRoom = Boolean(allowance) && allowanceRemaining(allowance) <= 0;
  const serverBusy = settling || anyBusy;

  async function create(draft) {
    begin('create');
    try {
      await api.post(`portal/servers/${uuid}/snapshots`, draft);
      showToast(tt('snapshots.started'), 'ok');
      setCreating(false);
      announceChange(uuid);
      await changed();
      await loadAllowance();
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.failedToCreate'), 'error');
    } finally {
      end('create');
    }
  }

  async function runRestore(target, { allowMismatch = false } = {}) {
    const snapshot = restoring;
    if (!snapshot) return;
    begin('restore');
    try {
      await api.post(
        `portal/servers/${target || uuid}/snapshots/${snapshotId(snapshot)}/restore`,
        { allow_mismatch: Boolean(allowMismatch) },
      );
      showToast(tt('snapshots.restoreSuccess'), 'ok');
      setRestoring(null);
      announceChange(uuid);
      if (target && target !== uuid) announceChange(target);
      await changed();
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.restoreFailed'), 'error');
    } finally {
      end('restore');
    }
  }

  /** Server-scoped for this server's own rows; account-scoped for the rest. */
  function pathFor(snapshot, suffix = '') {
    const id = snapshotId(snapshot);
    const mine = String(snapshot?.source_uuid || '') === String(uuid);
    return mine
      ? `portal/servers/${uuid}/snapshots/${id}${suffix}`
      : `portal/snapshots/${id}${suffix}`;
  }

  async function remove(snapshot) {
    if (!canDeleteBackup(snapshot, { serverBusy, anyBusy })) return;
    const ok = await confirm({
      title: tt('snapshot.deleteTitle'),
      body: `${tt('snapshot.deleteWarning')} ${bytes(backupBytes(snapshot))}`,
      confirmLabel: tt('snapshot.deleteButton'),
      danger: true,
    });
    if (!ok) return;
    begin('delete');
    try {
      await api.delete(pathFor(snapshot));
      announceChange(uuid);
      await changed();
      await loadAllowance();
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.failedToDelete'), 'error');
    } finally {
      end('delete');
    }
  }

  async function cancel(snapshot) {
    if (!canCancelSnapshot(snapshot) || anyBusy) return;
    const ok = await confirm({
      title: tt('snapshot.cancelTitle'),
      body: tt('snapshot.cancelWarning'),
      confirmLabel: tt('snapshot.cancelButton'),
      cancelLabel: tt('snapshot.keepGoing'),
      danger: true,
    });
    if (!ok) return;
    begin('cancel');
    try {
      await api.post(pathFor(snapshot, '/cancel'), {});
      showToast(tt('snapshots.cancelled'), 'ok');
      announceChange(uuid);
      await loadAllowance();
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.failedToCancel'), 'error');
    } finally {
      // A refusal usually means the snapshot finished meanwhile, so read it again too.
      await changed();
      end('cancel');
    }
  }

  async function toggleLock(snapshot) {
    if (isUnsettled(snapshot)) return;
    const op = `lock:${snapshotId(snapshot)}`;
    begin(op);
    try {
      await api.post(pathFor(snapshot, '/lock'), {});
      announceChange(uuid);
      await changed();
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.failedToToggleLock'), 'error');
    } finally {
      end(op);
    }
  }

  async function download(snapshot) {
    const op = `download:${snapshotId(snapshot)}`;
    begin(op);
    try {
      const res = await api.get(pathFor(snapshot, '/download'));
      if (res?.url) window.location.assign(res.url);
      else showToast(tt('snapshots.downloadFailed'), 'error');
    } catch (err) {
      showToast(formatApiError(err) || tt('snapshots.downloadFailed'), 'error');
    } finally {
      end(op);
    }
  }

  // Locked rather than hidden, and note the absent `isFreeServer` check the
  // backups tab has: free servers do get snapshots. What lands here is a plan
  // that explicitly withholds them, or the platform-wide switch being off.
  if (!allowed) {
    // The API's own summary when it has one, because the two cases need
    // different sentences and only the API knows which it is. The hardcoded
    // title said "not included on this plan", which blames the customer's
    // plan for a switch nobody has turned on yet.
    const lockTitle = entitlement?.summary || tt('snapshots.lockedTitle');
    return html`
      <div class="mcsh-bk">
        <${SnapshotsHead} tt=${tt} allowance=${null} />
        <${EntitlementLock}
          entitlement=${entitlement}
          title=${lockTitle}
          onUpgrade=${go(upgradeHref(uuid))}
          server=${server}
        />
      </div>
    `;
  }

  const loading = rows === null || !meterAsked;
  const accountScope = scope === SCOPE_ACCOUNT;

  return html`
    ${modal}
    <div class="mcsh-bk">
      <${SnapshotsHead}
        tt=${tt}
        allowance=${allowance}
        reserve=${!meterAsked}
        spaceLink=${owner}
        actions=${html`
          <div class="mcsh-bk-actions">
            <button
              type="button"
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              onClick=${() => { load(); loadAllowance(); }}
            >${tt('snapshots.refresh')}</button>
            ${canCreate && html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                disabled=${serverBusy || noRoom || loading}
                title=${noRoom ? tt('snapshots.noRoomHint') : ''}
                onClick=${() => setCreating(true)}
              >
                ${ops.has('create') ? html`<${Spinner} size=${14} />` : html`<${Icon} name="plus" size=${13} />`}
                ${tt('snapshots.createSnapshot')}
              </button>
            `}
          </div>
        `}
      />

      <${DailySnapshotsRow} uuid=${uuid} owner=${owner} />

      <${ScopeSwitch}
        tt=${tt}
        scope=${scope}
        onChange=${changeScope}
        accountCount=${accountRows ? everything.length : null}
      />

      <${RetentionNotice} tt=${tt} allowance=${allowance} />

      ${!allowance?.over && noRoom && html`
        <p class="mcsh-bk-note">${tt('snapshots.noRoom')}</p>
      `}

      ${loadError && html`<${ErrorState} message=${loadError} onRetry=${() => { load(); loadAllowance(); }} />`}

      ${loading && !loadError && html`<div class="mcsh-skel mcsh-bk-skel" aria-hidden="true"></div>`}

      ${!loading && !loadError && !visible.length && !accountScope && html`
        <div class="mcsh-bk-empty">
          <${Icon} name="hard-drive" size=${48} />
          <h3>${tt('snapshots.noneYet')}</h3>
          <p>${tt('snapshots.noneDesc')}</p>
          ${canCreate && html`
            <button
              type="button"
              class="mcsh-btn mcsh-btn-accent"
              disabled=${serverBusy || noRoom}
              onClick=${() => setCreating(true)}
            >${tt('snapshot.createFirst')}</button>
          `}
          ${everything.length > 0 && html`
            <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${() => changeScope(SCOPE_ACCOUNT)}>
              ${tt('snapshots.seeAccount').replace('{count}', String(everything.length))}
            </button>
          `}
        </div>
      `}

      ${!loading && !loadError && !visible.length && accountScope && html`
        <div class="mcsh-bk-empty">
          <${Icon} name="layers" size=${48} />
          <h3>${tt('snapshots.noneOnAccount')}</h3>
          <p>${tt('snapshots.noneOnAccountDesc')}</p>
        </div>
      `}

      ${!loading && !loadError && visible.length > 0 && html`
        <div key=${scope} class="mcsh-table-wrap mcsh-snap-wrap">
          <table class=${`mcsh-table mcsh-snap-table${accountScope ? ' mcsh-snap-table--account' : ''}`}>
            <thead>
              <tr>
                <th>${tt('snapshot.snapshotName')}</th>
                ${accountScope && html`<th>${tt('snapshots.fromLabel')}</th>`}
                <th>${tt('snapshots.software')}</th>
                <th class="mcsh-snap-fit">${tt('common:labels.status')}</th>
                <th class="mcsh-snap-fit">${tt('snapshots.size')}</th>
                <th class="mcsh-snap-fit">${tt('snapshots.created')}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${visible.map((s) => {
                const id = snapshotId(s);
                const working = isUnsettled(s);
                const mutateBlocked = serverBusy || working;
                // Taken by the platform before it stopped or removed the
                // server. Shown as ours so nobody is puzzled by allowance
                // they did not choose to spend.
                const bySystem = String(s.created_by || '') === 'system';
                const held = Boolean(String(s.hold_reason || '').trim());
                const source = sourceOf(s);
                const isMine = String(s.source_uuid || '') === String(uuid);
                const blocked = accountScope && restoreBlocked(s);
                // Taken by one of this server's schedules. Named, and a way to
                // the schedule, so a row is never mistaken for a manual one.
                const bySchedule = String(s.created_by || '') === 'schedule';
                const scheduleHint = s.schedule_name
                  ? tt('snapshots.scheduledBy').replace('{name}', s.schedule_name)
                  : tt('snapshots.scheduledHint');
                return html`
                  <tr key=${id} class=${working ? 'mcsh-bk-row--pending' : ''}>
                    <td>
                      <div class="mcsh-bk-name">
                        <span>${snapshotLabel(s)}</span>
                        ${bySystem && html`
                          <span class="mcsh-bk-kept" title=${systemOrigin(s, tt).hint}>
                            ${systemOrigin(s, tt).label}
                          </span>
                        `}
                        ${bySchedule && html`
                          <a
                            class="mcsh-bk-kept mcsh-bk-kept--link"
                            href=${`/servers/${uuid}?tab=schedules`}
                            title=${scheduleHint}
                            onClick=${go(`/servers/${uuid}?tab=schedules`)}
                          >${tt('snapshots.scheduled')}</a>
                        `}
                        ${Boolean(s.is_locked) && html`
                          <span class="mcsh-bk-kept">${tt('snapshots.locked')}</span>
                        `}
                      </div>
                      ${bySchedule && s.schedule_name && html`
                        <p class="mcsh-muted mcsh-sm">${scheduleHint}</p>
                      `}
                      ${!accountScope && source.name && !isMine && html`
                        <p class="mcsh-muted mcsh-sm">
                          ${tt('snapshots.fromServer').replace('{server}', source.name)}
                        </p>
                      `}
                    </td>
                    ${accountScope && html`
                      <td class="mcsh-quiet" data-label=${tt('snapshots.fromLabel')}>
                        ${isMine
                          ? html`<span class="mcsh-bk-kept">${tt('snapshots.thisServerBadge')}</span>`
                          : source.deleted
                            ? html`<span class="mcsh-snap-source" title=${tt('snapshots.outlivedHint')}>
                                <span>${source.name}</span>
                                <span class="mcsh-snap-source__gone">· ${tt('snapshots.serverDeleted')}</span>
                              </span>`
                            : source.name}
                      </td>
                    `}
                    <td>
                      <div class="mcsh-snap-sw">
                        <${SoftwareBadge} tt=${tt} snapshot=${s} />
                        ${accountScope && !isMine && html`<${CompatBadge} tt=${tt} snapshot=${s} />`}
                      </div>
                    </td>
                    <td class="mcsh-snap-fit"><${StatusPill} status=${s.status || 'unknown'} /></td>
                    ${/* The column heads, repeated on the cells that are bare
                         figures without them: on a phone the table stacks into
                         cards and the head row goes, so the sheet paints these
                         as small labels in its place. */ ''}
                    <td class="mcsh-quiet mcsh-snap-fit" data-label=${tt('snapshots.size')}>
                      ${working ? '—' : bytes(backupBytes(s))}
                    </td>
                    <td class="mcsh-quiet mcsh-snap-fit" data-label=${tt('snapshots.created')}>
                      ${shortDate(s.created_at)}
                    </td>
                    <td class="mcsh-right">
                      <div class="mcsh-bk-row-actions">
                        ${canRestore && html`
                          <button
                            type="button"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${mutateBlocked || !isRestorable(s) || blocked}
                            title=${blocked ? compatibilityReason(s) : ''}
                            onClick=${() => setRestoring(s)}
                          >${accountScope && !isMine ? tt('snapshots.restoreHere') : tt('snapshots.restore')}</button>
                        `}
                        <a
                          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                          href=${newServerHref(s)}
                          title=${tt('snapshots.newServerHint')}
                          aria-disabled=${!isRestorable(s) ? 'true' : 'false'}
                          onClick=${(e) => { if (!isRestorable(s)) { e.preventDefault(); return; } go(newServerHref(s))(e); }}
                        >${tt('snapshots.newServer')}</a>
                        ${canDownload && html`
                          <button
                            type="button"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${working || ops.has(`download:${id}`)}
                            onClick=${() => download(s)}
                          >${tt('snapshots.download')}</button>
                        `}
                        ${canDelete && html`
                          <button
                            type="button"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${working || ops.has(`lock:${id}`)}
                            onClick=${() => toggleLock(s)}
                          >${s.is_locked ? tt('snapshots.unlock') : tt('snapshots.lock')}</button>
                          ${canCancelSnapshot(s)
                            ? html`<button
                                type="button"
                                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                                disabled=${anyBusy}
                                onClick=${() => cancel(s)}
                              >${tt('snapshot.stopPending')}</button>`
                            : html`<button
                                type="button"
                                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                                disabled=${!canDeleteBackup(s, { serverBusy, anyBusy }) || held}
                                title=${held ? tt('snapshots.heldHint') : ''}
                                onClick=${() => remove(s)}
                              >${tt('snapshots.delete')}</button>`}
                        `}
                      </div>
                    </td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        </div>
      `}

      ${!downloadEntitled && visible.length > 0 && html`
        <p class="mcsh-muted mcsh-sm mcsh-bk-note">${tt('snapshots.downloadLocked')}</p>
        ${downloadBoost && html`
          <div class="mcsh-row">
            <${UnlockWithBoosts} server=${server} entitlement=${downloadEntitlement} />
          </div>
        `}
      `}

      ${creating && html`
        <${CreateModal}
          tt=${tt}
          uuid=${uuid}
          busy=${ops.has('create')}
          onClose=${() => setCreating(false)}
          onSubmit=${create}
        />
      `}

      ${restoring && html`
        <${RestoreModal}
          tt=${tt}
          snapshot=${restoring}
          targets=${targets}
          currentUuid=${uuid}
          busy=${ops.has('restore')}
          lockTarget=${accountScope && String(restoring.source_uuid || '') !== String(uuid)}
          onClose=${() => setRestoring(null)}
          onSubmit=${runRestore}
        />
      `}
    </div>
  `;
}
