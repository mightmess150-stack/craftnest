/**
 * File Manager: the live panel's Files | SFTP hub.
 *
 * List, drop-to-upload, breadcrumbs, selection, context menu, the live
 * full-screen editor, and SFTP connection details. Backups stay on their
 * own tab; the live hub nests them here and we are not rebuilding that
 * in this change.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError, isAbortError } from '../api.js';
import { Field, Modal, useConfirm } from '../components/ui.js';
import { showToast } from '../components/toast.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { isFreeServer } from '../lib/server-power.js';
import { allows } from '../lib/subusers.js';
import { brandName, useBranding } from '../lib/branding.js';
import { closeTo, navigate } from '../router.js';
import { upgradeHref } from '../lib/upgrade-intent.js';
import {
  breadcrumbs,
  canAttemptOpen,
  capabilityAllowed,
  directoryHref,
  editorHref,
  entryName,
  fileIconClass,
  formatFileSize,
  formatFileTime,
  isArchive,
  isDirectory,
  isRestrictedName,
  itemCountLabel,
  joinPath,
  listingEntries,
  normalizePath,
  parentPath,
  resolveListing,
  SFTP_PORT,
  sftpConnectionString,
  sftpHost,
  sftpUsername,
  sortEntries,
} from '../lib/file-manager.js';
import {
  bindBeforeUnload,
  bindWakeReload,
  createDeadline,
  createFileBroadcast,
  createListingCache,
  createRequestGate,
  createSingleFlight,
  fileAccess,
  forgetPull,
  isTransientError,
  readPullJournal,
  registerLeaveGuard,
  rememberPull,
  retryTransient,
  sleep,
  timedOutError,
  validateFileName,
  writesBlocked,
} from '../lib/file-session.js';
import { isMachineAwayError } from '../lib/server-outage.js';
import { OutageTab } from '../components/outage-notice.js';
import { useFileTransfers, normalizePullDownloads } from '../lib/file-transfers.js';
import { FileTransferDock } from '../components/file-transfer-dock.js';
import { FileEditor } from './server-file-editor.js';

const html = htm.bind(h);

/**
 * How long a listing may take before we stop waiting on it and retry.
 *
 * Generous, because a directory of ten thousand region files on a busy node is
 * slow rather than broken. Short enough that a dead link is reported instead of
 * spinning forever.
 */
const LIST_TIMEOUT_MS = 20000;

/**
 * The community guide the SFTP hub's steps summarise. Same storefront, so a
 * site-relative path follows the brand to whichever host is serving it.
 */
const SFTP_GUIDE_PATH = '/community/guides/how-to-use-sftp-with-mcserverhost';

/**
 * Rows painted before the list asks you to narrow it.
 *
 * A world's `region` directory runs to thousands of `.mca` files. Preact will
 * build every one of those rows, and on a modest machine that is seconds of
 * frozen tab for a listing nobody reads top to bottom. The count and the
 * escape hatch are both on screen, so the rows past the budget are deferred
 * rather than hidden.
 */
const ROW_BUDGET = 500;

function failMessage(err, fallback) {
  return formatApiError(err) || fallback;
}

async function dropHasDirectories(dataTransfer) {
  const items = dataTransfer?.items;
  if (!items?.length) return false;
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) return true;
  }
  return false;
}

function NameModal({ title, label, placeholder, initial = '', hint, cancelLabel, confirmLabel, onConfirm, onClose, danger = false, maxlength = 255 }) {
  const [value, setValue] = useState(initial);
  const trimmed = value.trim();
  const blocked = !trimmed || trimmed === initial;
  return html`
    <${Modal} title=${title} onClose=${onClose}>
      <form
        onSubmit=${(e) => {
          e.preventDefault();
          if (!blocked) onConfirm(trimmed);
        }}
      >
        <${Field} label=${label} hint=${hint}>
          <input
            class="mcsh-input"
            maxlength=${maxlength}
            value=${value}
            placeholder=${placeholder}
            autofocus
            onInput=${(e) => setValue(e.target.value)}
          />
        <//>
        <div class="mcsh-fm-modal-actions">
          <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose}>${cancelLabel}</button>
          <button
            type="submit"
            class=${danger ? 'mcsh-btn mcsh-btn-danger' : 'mcsh-btn mcsh-btn-accent'}
            disabled=${blocked}
          >
            ${confirmLabel}
          </button>
        </div>
      </form>
    <//>
  `;
}

function PullModal({ t, onConfirm, onClose }) {
  const [url, setUrl] = useState('');
  const [filename, setFilename] = useState('');
  const ready = /^https?:\/\//i.test(url.trim());
  return html`
    <${Modal} title=${t('fileOps.pullTitle')} onClose=${onClose}>
      <form
        onSubmit=${(e) => {
          e.preventDefault();
          if (ready) onConfirm(url.trim(), filename.trim());
        }}
      >
        <${Field} label=${t('fileOps.fileUrl')}>
          <input class="mcsh-input" maxlength="2048" value=${url} placeholder="https://" autofocus onInput=${(e) => setUrl(e.target.value)} />
        <//>
        <${Field} label=${t('fileOps.fileNameOptional')} hint=${t('fileOps.leaveEmptyForOriginal')}>
          <input class="mcsh-input" maxlength="255" value=${filename} onInput=${(e) => setFilename(e.target.value)} />
        <//>
        <div class="mcsh-fm-modal-actions">
          <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose}>${t('fileOps.cancel')}</button>
          <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${!ready}>${t('fileOps.download')}</button>
        </div>
      </form>
    <//>
  `;
}

function ChmodModal({ t, names, onConfirm, onClose }) {
  const [mode, setMode] = useState('0644');
  const valid = /^0?[0-7]{3}$/.test(mode.trim());
  return html`
    <${Modal} title=${t('fileOps.permissionsTitle')} onClose=${onClose}>
      <form
        onSubmit=${(e) => {
          e.preventDefault();
          if (valid) onConfirm(mode.trim().length === 3 ? `0${mode.trim()}` : mode.trim());
        }}
      >
        <${Field} label=${t('fileOps.numeric')} hint=${t('fileOps.symbolic')}>
          <input class="mcsh-input" maxlength="16" value=${mode} autofocus onInput=${(e) => setMode(e.target.value)} />
        <//>
        <p class="mcsh-quiet mcsh-sm">${itemCountLabel(t, names.length)}</p>
        <div class="mcsh-fm-modal-actions">
          <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose}>${t('fileOps.cancel')}</button>
          <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${!valid}>${t('fileOps.save')}</button>
        </div>
      </form>
    <//>
  `;
}

function ConfirmModal({ title, body, cancelLabel, confirmLabel, danger, onConfirm, onClose }) {
  return html`
    <${Modal}
      title=${title}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose}>${cancelLabel}</button>
        <button
          type="button"
          class=${danger ? 'mcsh-btn mcsh-btn-danger' : 'mcsh-btn mcsh-btn-accent'}
          onClick=${onConfirm}
        >
          ${confirmLabel}
        </button>
      `}
    >
      <p>${body}</p>
    <//>
  `;
}

/** The entitlements 403 for a free server writing onto its own executable. */
export function isProtectedExecutableError(err) {
  const detail = err && err.detail;
  return Boolean(
    err && err.status === 403 && detail && typeof detail === 'object'
      && detail.feature === 'custom_executables' && detail.upgrade_required,
  );
}

function FreeRestrictionModal({ t, uuid, onClose }) {
  return html`
    <${Modal} title=${t('freeRestriction.title')} onClose=${onClose}>
      <div class="mcsh-fm-restrict">
        <span class="mcsh-fm-restrict-mark"><${Icon} name="alert-triangle" size=${28} /></span>
        <p>${t('freeRestriction.description')}</p>
        <div class="mcsh-fm-restrict-box">
          <p class="mcsh-quiet mcsh-sm">${t('freeRestriction.upgradeToUnlock')}</p>
          <ul>
            <li>${t('freeRestriction.fullFileAccess')}</li>
            <li>${t('freeRestriction.uploadCustomFiles')}</li>
            <li>${t('freeRestriction.enhancedPerformance')}</li>
          </ul>
        </div>
        <div class="mcsh-fm-modal-actions mcsh-fm-modal-actions--stack">
          <button
            type="button"
            class="mcsh-btn mcsh-btn-accent mcsh-btn--block"
            onClick=${() => {
              navigate(upgradeHref(uuid));
              onClose();
            }}
          >
            ${t('freeRestriction.viewPaidPlans')}
            <${Icon} name="arrow-right" size=${14} />
          </button>
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--block" onClick=${onClose}>
            ${t('freeRestriction.close')}
          </button>
        </div>
      </div>
    <//>
  `;
}

function ContextMenu({ x, y, directory, archive, capabilities, t, onRename, onMove, onCopy, onDownload, onArchive, onDecompress, onDelete, onClose }) {
  const ref = useRef(null);
  // Held back for the frame it takes to measure. Painting at the click point
  // and then correcting it near an edge is a visible hop of the whole menu.
  const [pos, setPos] = useState(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    let nextX = x;
    let nextY = y;
    if (nextX + rect.width > window.innerWidth - 8) nextX = window.innerWidth - rect.width - 8;
    if (nextY + rect.height > window.innerHeight - 8) nextY = window.innerHeight - rect.height - 8;
    setPos({ x: Math.max(8, nextX), y: Math.max(8, nextY) });
  }, [x, y]);

  useEffect(() => {
    const close = () => onClose();
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const item = (icon, label, action, danger = false) => html`
    <button
      type="button"
      class=${danger ? 'mcsh-fm-menu-item mcsh-fm-menu-item--danger' : 'mcsh-fm-menu-item'}
      onClick=${(e) => {
        e.stopPropagation();
        action();
      }}
    >
      <${Icon} name=${icon} size=${14} />
      ${label}
    </button>
  `;

  return html`
    <div
      ref=${ref}
      class="mcsh-fm-menu"
      style=${pos ? `left:${pos.x}px;top:${pos.y}px` : `left:${x}px;top:${y}px;visibility:hidden`}
      onClick=${(e) => e.stopPropagation()}
      onContextMenu=${(e) => e.preventDefault()}
    >
      ${capabilities.update && item('pencil', t('fileContext.rename'), onRename)}
      ${capabilities.update && item('arrow-right', t('fileContext.move'), onMove)}
      ${!directory && capabilities.create && item('copy', t('fileContext.copy'), onCopy)}
      ${!directory && item('download', t('fileContext.download'), onDownload)}
      ${capabilities.archive && html`<div class="mcsh-fm-menu-rule"></div>`}
      ${capabilities.archive
        && (archive
          ? item('archive', t('fileContext.decompress'), onDecompress)
          : item('archive', t('fileContext.archive'), onArchive))}
      ${capabilities.delete && html`<div class="mcsh-fm-menu-rule"></div>`}
      ${capabilities.delete && item('trash', t('fileContext.delete'), onDelete, true)}
    </div>
  `;
}

function SftpPanel({ uuid, server, t }) {
  const branding = useBranding();
  const [details, setDetails] = useState(null);
  const [email, setEmail] = useState('');
  const [copied, setCopied] = useState('');

  // The panel builds the username, because Wings checks its shape before it
  // authenticates anything. `auth/me` is only the fallback for an older API.
  useEffect(() => {
    let alive = true;
    api
      .get(`portal/servers/${uuid}/sftp`)
      .then((d) => {
        if (alive && d?.username) setDetails(d);
      })
      .catch(() => {});
    api
      .get('auth/me')
      .then((me) => {
        if (alive) setEmail(String(me?.email || '').trim());
      })
      .catch(() => {
        if (alive) setEmail('');
      });
    return () => {
      alive = false;
    };
  }, [uuid]);

  const host = details?.host || sftpHost(server);
  const port = String(details?.port || SFTP_PORT);
  const username = details?.username || sftpUsername(email, server, uuid);
  const connection = sftpConnectionString(username, host, port);

  const copy = async (value, key) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      setTimeout(() => setCopied(''), 1600);
    } catch {
      showToast(t('files.clipboardBlocked'), 'error');
    }
  };

  const copyBtn = (value, key) => html`
    <button type="button" class="mcsh-fm-sftp-copy" onClick=${() => copy(value, key)}>
      <${Icon} name=${copied === key ? 'check' : 'copy'} size=${14} />
    </button>
  `;

  const cell = (label, value, key, mono = true) => html`
    <div class="mcsh-fm-sftp-cell">
      <div class="mcsh-fm-sftp-cell-top">
        <span>${label}</span>
        ${key && copyBtn(value, key)}
      </div>
      <p class=${mono ? 'mcsh-mono' : ''}>${value || '—'}</p>
    </div>
  `;

  // No heading of its own: both halves of the hub share the one above the
  // switch that chooses between them.
  return html`
    <div class="mcsh-fm-sftp">
      <section class="mcsh-fm-sftp-card">
        <h3>
          <${Icon} name="info" size=${16} />
          ${t('files.sftpWhatIs')}
        </h3>
        <p>${t('files.sftpWhatIsDesc')}</p>
      </section>

      <div>
        <h3 class="mcsh-fm-sftp-heading">${t('files.sftpRecommendedClients')}</h3>
        <div class="mcsh-fm-sftp-grid">
          <article class="mcsh-fm-sftp-card">
            <div class="mcsh-fm-sftp-client">
              <img class="mcsh-fm-sftp-logo" src="/assets/images/filezilla.png" alt="FileZilla" width="40" height="40" />
              <div>
                <h4>FileZilla</h4>
                <span>${t('files.windowsMacLinux')}</span>
              </div>
            </div>
            <p>${t('files.sftpFileZillaDesc')}</p>
            <a
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              href="https://filezilla-project.org/download.php?type=client"
              target="_blank"
              rel="noopener noreferrer"
            >
              <${Icon} name="external-link" size=${13} />
              ${t('files.sftpDownload')} FileZilla
            </a>
          </article>
          <article class="mcsh-fm-sftp-card">
            <div class="mcsh-fm-sftp-client">
              <img class="mcsh-fm-sftp-logo" src="/assets/images/winscp.png" alt="WinSCP" width="40" height="40" />
              <div>
                <h4>WinSCP</h4>
                <span>${t('files.windows')}</span>
              </div>
            </div>
            <p>${t('files.sftpWinSCPDesc')}</p>
            <a
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              href="https://winscp.net/eng/download.php"
              target="_blank"
              rel="noopener noreferrer"
            >
              <${Icon} name="external-link" size=${13} />
              ${t('files.sftpDownload')} WinSCP
            </a>
          </article>
          <article class="mcsh-fm-sftp-card">
            <div class="mcsh-fm-sftp-client">
              <img class="mcsh-fm-sftp-logo" src="/assets/images/termius.png" alt="Termius" width="40" height="40" />
              <div>
                <h4>Termius</h4>
                <span>${t('files.androidIos')}</span>
              </div>
            </div>
            <p>${t('files.sftpTermiusDesc')}</p>
            <a
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              href="https://termius.com/download"
              target="_blank"
              rel="noopener noreferrer"
            >
              <${Icon} name="external-link" size=${13} />
              ${t('files.sftpDownload')} Termius
            </a>
          </article>
          <article class="mcsh-fm-sftp-card">
            <div class="mcsh-fm-sftp-client">
              <img class="mcsh-fm-sftp-logo" src="/assets/images/fe-file-explorer.png" alt="FE File Explorer" width="40" height="40" />
              <div>
                <h4>FE File Explorer</h4>
                <span>${t('files.ios')}</span>
              </div>
            </div>
            <p>${t('files.sftpFeDesc')}</p>
            <a
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              href="https://apps.apple.com/app/fe-file-explorer-file-manager/id510282524"
              target="_blank"
              rel="noopener noreferrer"
            >
              <${Icon} name="external-link" size=${13} />
              ${t('files.sftpDownload')} FE File Explorer
            </a>
          </article>
        </div>
      </div>

      <div>
        <h3 class="mcsh-fm-sftp-heading">${t('files.sftpConnectionDetails')}</h3>
        <p class="mcsh-quiet mcsh-xs mcsh-fm-sftp-lede">${t('files.sftpConnectionDetailsDesc')}</p>
        <div class="mcsh-fm-sftp-fields">
          <div class="mcsh-fm-sftp-row">
            ${cell(t('files.host'), host, 'host')}
            ${cell(t('files.port'), port, 'port')}
          </div>
          <div class="mcsh-fm-sftp-row">
            ${cell(t('files.username'), username, 'user')}
            ${cell(t('files.sftpPassword'), t('files.sftpPasswordValue'), null, false)}
          </div>
          <div class="mcsh-fm-sftp-cell mcsh-fm-sftp-cell--full">
            <div class="mcsh-fm-sftp-cell-top">
              <span>${t('files.connectionString')}</span>
              ${copyBtn(connection, 'conn')}
            </div>
            <p class="mcsh-mono">${connection || '—'}</p>
          </div>
          ${/* An sftp:// link hands the connection to whichever client owns
               the scheme (FileZilla, WinSCP and Termius all register it), so
               the details above never have to be typed in. Until the
               username has resolved there is nothing to hand over. */ ''}
          <div class="mcsh-fm-sftp-launch">
            <p class="mcsh-fm-sftp-note">
              <span class="mcsh-fm-sftp-note-tag">${t('files.sftpNote')}</span>
              <span>${t('files.sftpLaunchNote', { brand: brandName(branding) })}</span>
            </p>
            ${connection
              ? html`
                  <a class="mcsh-btn mcsh-btn-accent mcsh-fm-sftp-launch-btn" href=${connection}>
                    <${Icon} name="external-link" size=${14} />
                    ${t('files.sftpLaunch')}
                  </a>
                `
              : html`
                  <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-fm-sftp-launch-btn" disabled>
                    <${Icon} name="external-link" size=${14} />
                    ${t('files.sftpLaunch')}
                  </button>
                `}
          </div>
        </div>
      </div>

      <section class="mcsh-fm-sftp-card">
        <h3>${t('files.sftpHowToConnect')}</h3>
        <ol class="mcsh-fm-sftp-steps">
          <li><span class="mcsh-fm-sftp-num">1</span><span>${t('files.sftpStep1')}</span></li>
          <li><span class="mcsh-fm-sftp-num">2</span><span>${t('files.sftpStep2')}</span></li>
          <li><span class="mcsh-fm-sftp-num">3</span><span>${t('files.sftpStep3')}</span></li>
          <li><span class="mcsh-fm-sftp-num">4</span><span>${t('files.sftpStep4')}</span></li>
          <li><span class="mcsh-fm-sftp-num">5</span><span>${t('files.sftpStep5')}</span></li>
        </ol>
        <a
          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
          href=${SFTP_GUIDE_PATH}
          target="_blank"
          rel="noopener noreferrer"
        >
          <${Icon} name="book-open" size=${13} />
          ${t('files.sftpGuideLink')}
        </a>
      </section>

      <div class="mcsh-fm-sftp-tip">
        <${Icon} name="zap" size=${16} />
        <div>
          <h4>${t('files.sftpTip')}</h4>
          <p>${t('files.sftpTipDesc')}</p>
        </div>
      </div>
    </div>
  `;
}

/**
 * `editorTarget` is the editor the address asks for: `{ path, isNew }` from
 * `?edit=` / `?new=1`, or `null`. The panel reads it from the router's
 * location. The editor is a full-screen overlay portalled to the body, so it
 * cannot be local state here: a Back that changed the address left it on
 * screen, over whichever tab the address now named.
 *
 * `outage` is the server's outage block. While the outage is confirmed the
 * tab behaves as it does behind another tab: the listing is not read (first
 * visit, tab switch and window wake alike), and it says why where the listing
 * would be. The moment the block is gone the tab is active again, and reads.
 */
export function FilesTab({ uuid, server, outage = null, initialPath = '/', panelActive: onScreen = true, editorTarget = null }) {
  const t = useT('server');
  const away = outage?.active === true;
  const panelActive = onScreen && !away;
  const [hub, setHub] = useState('files');
  const [path, setPath] = useState(normalizePath(initialPath));
  // The rows and the directory they were read from, together. Held apart and
  // the manager will happily paint one directory's files under another's
  // breadcrumb for a whole round trip, and act on the row you clicked as
  // though it lived in the folder you had just moved to.
  const [listing, setListing] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [selected, setSelected] = useState(() => new Set());
  const [menu, setMenu] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [renameOf, setRenameOf] = useState(null);
  const [deleteOf, setDeleteOf] = useState(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [moveOf, setMoveOf] = useState(null);
  const [pullOpen, setPullOpen] = useState(false);
  const [chmodOf, setChmodOf] = useState(null);
  const [restricted, setRestricted] = useState(false);
  const { confirm: confirmDialog, modal: confirmModal } = useConfirm();
  const editor = editorTarget || null;
  const [filter, setFilter] = useState('');
  const [listNotice, setListNotice] = useState('');
  const [showAllRows, setShowAllRows] = useState(false);
  const fileRef = useRef(null);
  const cardRef = useRef(null);
  const dragCount = useRef(0);
  const listGate = useRef(createRequestGate());
  const flight = useRef(createSingleFlight());
  const cache = useRef(createListingCache());
  const ownedRef = useRef(null);
  const pathRef = useRef(path);
  const recoveredPullsRef = useRef(false);
  const broadcastRef = useRef(null);
  const transfersApi = useFileTransfers({ uuid });
  const { startTransfer, hasActive } = transfersApi;

  const free = isFreeServer(server);
  const access = fileAccess(server);
  const canCreate = access.create && capabilityAllowed(server, 'file_create');
  const canUpdate = access.update && capabilityAllowed(server, 'file_update');
  const canDelete = access.delete && capabilityAllowed(server, 'file_delete');
  const canArchive = access.archive && capabilityAllowed(server, 'file_archive');
  const blockedWrites = writesBlocked(server);
  pathRef.current = path;

  // What to paint under the breadcrumb, and whether it may be touched. Reading
  // the cache here rather than in an effect matters: an effect runs after the
  // paint, so a remembered listing would arrive a frame late and the step into
  // a directory you have already seen would still flash.
  const { rows: held, own, inert } = resolveListing({
    dir: path,
    listing,
    remembered: cache.current.read(path),
  });
  const rows = held || [];
  // A read for this directory is out, or is a frame away from being: the effect
  // that starts it runs after the paint, so not holding this directory's rows
  // is itself the signal, and `busy` alone would be a frame late.
  const reading = busy || !own;
  // Whether anybody is actually waiting. Serving what we already hold and
  // revalidating behind it is not a wait, and dressing it as one makes an
  // instant step read as a slow one: a progress bar over rows that are already
  // this directory's, or loading shapes over a directory we know to be empty.
  // The Refresh button's own spinner covers a revalidation.
  const stalled = !own;

  useEffect(() => {
    setPath(normalizePath(initialPath));
  }, [initialPath]);

  // A different directory is a different set of names, and a failure belongs
  // to the directory it happened in. Carrying a selection across meant the
  // bulk bar's Delete named files in a folder they were never chosen from, and
  // the browser's Back button alone could get you there.
  useEffect(() => {
    setSelected(new Set());
    setMenu(null);
    setShowAllRows(false);
    setError('');
    setListNotice('');
  }, [path]);

  const goPath = useCallback(
    (next) => {
      const normalized = normalizePath(next);
      setPath(normalized);
      // Cleared here as well as in the effect above, which runs after the
      // paint: without this the frame straight after the click still shows the
      // old folder's ticks on rows that are on their way out.
      setSelected(new Set());
      setMenu(null);
      navigate(directoryHref(uuid, normalized));
    },
    [uuid],
  );

  // Every file the editor shows is a place of its own, one Back away from the
  // one before it and, at the bottom, from the listing it was opened over.
  // Opening a file (from the listing or from inside the editor) pushes its
  // address, so Back returns to the previous file; closing pops back through
  // all of them to the listing, so the Back after closing goes where the
  // customer expects rather than to a second copy of the listing.
  const openEditor = useCallback(
    (target, options) => navigate(editorHref(uuid, pathRef.current, target), options),
    [uuid],
  );
  const closeEditor = useCallback(
    () => closeTo(directoryHref(uuid, pathRef.current)),
    [uuid],
  );

  const pull = useCallback(async () => {
    const dir = path;
    const { signal, isCurrent } = listGate.current.next();
    setBusy(true);
    try {
      const data = await retryTransient(
        async () => {
          const deadline = createDeadline(LIST_TIMEOUT_MS, signal);
          try {
            return await api.get(`portal/servers/${uuid}/files/list`, {
              query: { directory: dir },
              signal: deadline.signal,
            });
          } catch (err) {
            if (deadline.expired()) throw timedOutError('Reading the directory');
            throw err;
          } finally {
            deadline.done();
          }
        },
        { signal, attempts: 3 },
      );
      if (!isCurrent()) return;
      const next = sortEntries(listingEntries(data));
      cache.current.write(dir, next);
      setListing({ dir, rows: next });
      setError('');
      setListNotice('');
      const names = new Set(next.map((row) => row.name));
      setSelected((prev) => new Set([...prev].filter((name) => names.has(name))));
    } catch (err) {
      if (isAbortError(err) || !isCurrent()) return;
      const message = formatApiError(err);
      // A blip on a refresh keeps the rows already on screen; a blip on the way
      // into a directory has nothing true to show, so it says so.
      if (isTransientError(err) && ownedRef.current === dir) {
        setListNotice(message);
        setError('');
        showToast(t('files.keepLastListing'), 'error');
      } else {
        setError(message);
        setListNotice('');
        setListing({ dir, rows: [] });
        cache.current.invalidate(dir);
      }
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }, [uuid, path, t]);

  // Whose rows are on screen, for the failure branch above. Read from a
  // rejected request rather than from a render, so it has to be a ref.
  ownedRef.current = own ? path : null;

  // Rows served from the cache become the listing, so that after a frame the
  // screen is tied to its directory by state and not only by a cache entry.
  useEffect(() => {
    if (own && listing?.dir !== path) setListing({ dir: path, rows });
  }, [own, path, rows, listing]);

  // First visit, a directory change, and Console / Dashboard → Files.
  // The tab stays mounted behind the others so the cache can paint at once;
  // this is the revalidation behind that paint. Ungated, a hidden Files tab
  // would keep reading a directory nobody is looking at.
  useEffect(() => {
    if (!panelActive || hub !== 'files') return;
    pull();
  }, [panelActive, hub, pull]);
  useEffect(() => () => listGate.current.abort(), []);
  useEffect(() => () => cache.current.clear(), [uuid]);

  useEffect(() => {
    const bc = createFileBroadcast(uuid);
    broadcastRef.current = bc;
    const unsub = bc.subscribe((msg) => {
      if (msg.type === 'invalidate') {
        const target = normalizePath(msg.dir || '/');
        const showing = normalizePath(pathRef.current) === target;
        // The directory on screen is re-read, never dropped. See `applied`.
        if (!showing) cache.current.invalidate(target);
        if (showing || target === '/') pull();
      }
      if (msg.type === 'editor-open') {
        showToast(t('files.openInAnotherTab'), 'error');
      }
    });
    return () => {
      unsub();
      bc.close();
      broadcastRef.current = null;
    };
  }, [uuid, pull]);

  // Only while the tab is the one on screen. Bound unconditionally, a hidden
  // Files tab woke up and read the directory again every time the window came
  // back. That was a request nobody was waiting for, on a link where requests
  // are costly.
  useEffect(() => {
    if (!panelActive || hub !== 'files') return undefined;
    // Re-read, not dropped: the same rule as `applied`.
    return bindWakeReload(() => pull());
  }, [panelActive, hub, pull]);
  useEffect(() => bindBeforeUnload(() => hasActive), [hasActive]);
  // Only leaving the panel tears this tab down and its transfers with it. A
  // tab switch or a Back within the panel keeps it mounted behind the others,
  // so it asked "Leave this page?" about a move that would have lost nothing.
  useEffect(
    () => registerLeaveGuard((move) => (hasActive && move.leavingPanel ? 'transfers' : false)),
    [hasActive],
  );

  useEffect(() => {
    if (recoveredPullsRef.current) return;
    recoveredPullsRef.current = true;
    readPullJournal(uuid).forEach((row) => {
      if (!row?.id) return;
      startTransfer({
        id: `pull-resume-${row.id}`,
        kind: 'pull',
        label: row.filename || row.url || 'Pull',
        persist: row,
        run: async ({ signal, onProgress }) => {
          let idle = 0;
          let seen = false;
          while (!signal.aborted) {
            await sleep(1200, signal);
            let status;
            try {
              status = await retryTransient(
                () => api.get(`portal/servers/${uuid}/files/pull/status`, { signal }),
                { signal, attempts: 2 },
              );
            } catch (err) {
              // The machine did not answer: asking again every second will not change that.
              if (isAbortError(err) || isMachineAwayError(err)) throw err;
              idle += 1;
              if (idle > 20) throw err;
              continue;
            }
            const mine = normalizePullDownloads(status).find((d) => d.id === row.id);
            if (mine) {
              seen = true;
              idle = 0;
              onProgress({ pct: mine.pct });
              continue;
            }
            if (seen || idle > 6) break;
            idle += 1;
          }
          cache.current.invalidate(normalizePath(row.dir || '/'));
          if (normalizePath(pathRef.current) === normalizePath(row.dir || '/')) {
            await pull();
          }
          forgetPull(uuid, row.id);
        },
      }).promise.catch((err) => {
        if (!isAbortError(err)) showToast(failMessage(err, t('files.failedToUpload')), 'error');
      });
    });
  }, [uuid, startTransfer, pull, t]);

  /**
   * Anything written here makes the remembered rows for `dir` a lie.
   *
   * The directory on screen is re-read rather than dropped. Rows served from
   * the cache are tied to their directory by that entry alone until the read
   * behind them lands, so dropping it inside that window leaves the list
   * showing the folder behind it. The read replaces them regardless, and that
   * is what dropping it was for.
   */
  const applied = async (dir) => {
    const target = normalizePath(dir);
    if (normalizePath(pathRef.current) === target) await pull();
    else cache.current.invalidate(target);
    broadcastRef.current?.emit('invalidate', { dir: target });
  };

  const runTracked = (kind, label, fn) => {
    if (blockedWrites && kind !== 'download') {
      showToast(t('files.writesPaused'), 'error');
      return Promise.resolve(false);
    }
    const dest = path;
    const { promise } = startTransfer({
      kind,
      label,
      run: async ({ signal }) => {
        await fn(signal);
        await applied(dest);
      },
    });
    promise.catch((err) => {
      if (isAbortError(err)) return;
      // The API's own copy of the free-tier rule: a write onto the executable
      // the startup runs answers 403 with the entitlement shape. The modal
      // says what the toast could not.
      if (isProtectedExecutableError(err)) {
        setRestricted(true);
        return;
      }
      showToast(failMessage(err, t('files.failedToUpload')), 'error');
    });
    return promise;
  };

  /**
   * One press, one request.
   *
   * The bulk bar and the context menu stay put while the request is out, and on
   * a slow link a second press was a second archive, a second delete or a
   * second folder. Keyed by what the press would do, so two different actions
   * still run side by side.
   */
  const once = (key, fn) => flight.current.run(key, fn);

  const uploadFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (!canCreate || blockedWrites) {
      showToast(t('files.writesPaused'), 'error');
      return;
    }
    if (free && files.some((file) => isRestrictedName(file.name))) {
      setRestricted(true);
      return;
    }
    const known = new Set(rows.map((row) => row.name));
    const collisions = files.filter((file) => known.has(file.name));
    if (collisions.length) {
      const ok = await confirmDialog({
        title: t('files.overwriteTitle'),
        body: html`
          <p>${t('files.overwriteBody', { count: collisions.length })}</p>
          <ul class="mcsh-fm-overwrite-list">
            ${collisions.slice(0, 12).map((f) => html`<li key=${f.name}><code>${f.name}</code></li>`)}
            ${collisions.length > 12 && html`<li>${t('files.overwriteMore', { count: collisions.length - 12 })}</li>`}
          </ul>
        `,
        confirmLabel: t('files.overwriteAction'),
        danger: true,
      });
      if (!ok) return;
    }
    const dest = path;
    const body = new FormData();
    for (const file of files) body.append('files', file);
    const { promise } = startTransfer({
      kind: 'upload',
      label: files.length === 1 ? files[0].name : `${files.length} files`,
      pct: 0,
      run: async ({ signal, onProgress }) => {
        await api.uploadWithProgress(`portal/servers/${uuid}/files/upload`, body, {
          query: { directory: dest },
          signal,
          onProgress,
        });
        await applied(dest);
      },
    });
    promise.catch((err) => {
      if (!isAbortError(err)) showToast(failMessage(err, t('files.failedToUpload')), 'error');
    });
  };

  const downloadEntry = async (entry) => {
    const dest = joinPath(path, entry.name);
    const { promise } = startTransfer({
      kind: 'download',
      label: entry.name,
      pct: entry.size ? 0 : null,
      run: async ({ signal, onProgress }) => {
        await api.downloadWithProgress(`portal/servers/${uuid}/files/download`, {
          query: { path: dest },
          signal,
          onProgress,
          knownSize: entry.size,
          filenameHint: entry.name,
        });
      },
    });
    promise.catch((err) => {
      if (!isAbortError(err)) showToast(t('files.failedToDownload'), 'error');
    });
  };

  const copyEntry = (entry) => once(`copy:${path}:${entry.name}`, () => runTracked(
    'copy',
    entry.name,
    (signal) => api.post(`portal/servers/${uuid}/files/copy`, {
      location: joinPath(path, entry.name),
    }, { signal }),
  ));

  const archiveNames = (names) => once(`compress:${path}:${[...names].sort().join('|')}`, () => runTracked(
    'compress',
    `${names.length} items`,
    (signal) => api.post(`portal/servers/${uuid}/files/compress`, { root: path, files: names }, { signal }),
  ).then((ok) => { if (ok) setSelected(new Set()); return ok; }));

  const decompressEntry = (entry) => once(`extract:${path}:${entry.name}`, () => runTracked(
    'extract',
    entry.name,
    (signal) => api.post(`portal/servers/${uuid}/files/decompress`, { root: path, file: entry.name }, { signal }),
  ));

  const deleteNames = async (names) => once(`delete:${path}:${[...names].sort().join('|')}`, async () => {
    const ok = await runTracked(
      'delete',
      `${names.length} items`,
      (signal) => api.post(`portal/servers/${uuid}/files/delete`, { root: path, files: names }, { signal }),
    );
    if (ok) {
      setSelected(new Set());
      setDeleteOf(null);
    }
    return ok;
  });

  const renameEntry = async (entry, next) => once(`rename:${path}:${entry.name}:${next}`, async () => {
    const invalid = validateFileName(next);
    if (invalid) {
      showToast(invalid, 'error');
      return false;
    }
    if (free && isRestrictedName(next)) {
      setRenameOf(null);
      setRestricted(true);
      return false;
    }
    const ok = await runTracked(
      'rename',
      next,
      (signal) => api.post(`portal/servers/${uuid}/files/rename`, {
        root: path,
        files: [{ from: entry.name, to: next }],
      }, { signal }),
    );
    if (ok) setRenameOf(null);
    return ok;
  });

  const moveNames = async (names, dest) => once(`move:${path}:${dest}:${[...names].sort().join('|')}`, async () => {
    const ok = await runTracked(
      'move',
      `${names.length} items`,
      (signal) => api.post(`portal/servers/${uuid}/files/rename`, {
        root: path,
        files: names.map((from) => ({
          from,
          to: names.length === 1 ? dest : joinPath(dest, from),
        })),
      }, { signal }),
    );
    // A move lands somewhere else as well, and that directory's remembered
    // rows no longer hold what it holds.
    if (ok) {
      cache.current.invalidate(parentPath(normalizePath(dest)));
      cache.current.invalidate(normalizePath(dest));
      setMoveOf(null);
      setSelected(new Set());
    }
    return ok;
  });

  const createDir = async (name) => once(`mkdir:${path}:${name}`, async () => {
    const invalid = validateFileName(name);
    if (invalid) {
      showToast(invalid, 'error');
      return false;
    }
    const ok = await runTracked(
      'action',
      name,
      (signal) => api.post(`portal/servers/${uuid}/files/mkdir`, { root: path, name }, { signal }),
    );
    if (ok) setMkdirOpen(false);
    return ok;
  });

  const startPull = (url, filename) => {
    const dest = path;
    const { promise } = startTransfer({
      kind: 'pull',
      label: filename || url,
      pct: null,
      run: async ({ signal, onProgress }) => {
        let pullId = null;
        try {
          const res = await api.post(`portal/servers/${uuid}/files/pull`, {
            url,
            destination_path: dest,
            filename: filename || undefined,
          }, { signal });
          pullId = res?.identifier || res?.Identifier || null;
          if (pullId) rememberPull(uuid, { id: pullId, url, dir: dest, filename, startedAt: Date.now() });
          let idle = 0;
          let seen = false;
          while (!signal.aborted) {
            await sleep(1200, signal);
            let status;
            try {
              status = await retryTransient(
                () => api.get(`portal/servers/${uuid}/files/pull/status`, { signal }),
                { signal, attempts: 2 },
              );
            } catch (err) {
              // The machine did not answer: asking again every second will not change that.
              if (isAbortError(err) || isMachineAwayError(err)) throw err;
              idle += 1;
              if (idle > 20) throw new Error('Lost contact with the node while pulling the file');
              continue;
            }
            const downloads = normalizePullDownloads(status);
            if (!pullId && downloads.length === 1) pullId = downloads[0].id;
            const mine = pullId ? downloads.find((d) => d.id === pullId) : null;
            if (mine) {
              seen = true;
              idle = 0;
              onProgress({ pct: mine.pct });
              continue;
            }
            if (seen && pullId) break;
            idle += 1;
            if (idle > 8) break;
          }
          await applied(dest);
          if (pullId) forgetPull(uuid, pullId);
        } catch (err) {
          if (isAbortError(err) && pullId) {
            try {
              await api.post(`portal/servers/${uuid}/files/pull/cancel`, null, {
                query: { download_id: pullId },
              });
            } catch { /* ignore */ }
            forgetPull(uuid, pullId);
          }
          throw err;
        }
      },
    });
    promise.catch((err) => {
      if (!isAbortError(err)) showToast(failMessage(err, t('files.failedToUpload')), 'error');
    });
    setPullOpen(false);
    return promise;
  };

  const applyChmod = async (names, mode) => once(`chmod:${path}:${mode}:${[...names].sort().join('|')}`, async () => {
    const ok = await runTracked(
      'chmod',
      `${names.length} items`,
      (signal) => api.post(`portal/servers/${uuid}/files/chmod`, {
        root: path,
        files: names.map((file) => ({ file, mode })),
      }, { signal }),
    );
    if (ok) setChmodOf(null);
    return ok;
  });

  const openEntry = (entry) => {
    if (inert) return;
    if (isDirectory(entry)) {
      goPath(joinPath(path, entryName(entry)));
      return;
    }
    const dest = joinPath(path, entryName(entry));
    // Never auto-download on click. Download stays on the context menu.
    if (!canAttemptOpen(entry)) {
      showToast(t('files.tooLargeToEdit'), 'error');
      return;
    }
    openEditor({ path: dest, isNew: false });
    broadcastRef.current?.emit('editor-open', { path: dest });
  };

  const toggle = (name) => {
    if (inert) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => String(row.name || '').toLowerCase().includes(q));
  }, [rows, filter]);

  // Select All ticks what the filter is showing, so the box and the count it
  // sits beside are talking about the same rows.
  const toggleAll = () => {
    if (inert || !visible.length) return;
    const names = visible.map((entry) => entry.name);
    setSelected((prev) =>
      names.every((name) => prev.has(name)) ? new Set() : new Set(names),
    );
  };

  // Bound once. Rebinding on every render meant a listener added and removed
  // about as often as the Wings socket pushes a stats frame, for a handler
  // whose only need is to see the latest state.
  const keyHandler = useRef(null);
  keyHandler.current = (e) => {
    const overlayOpen = Boolean(renameOf || deleteOf || mkdirOpen || moveOf || pullOpen || chmodOf || restricted || editor);
    if (overlayOpen || inert || hub !== 'files' || !panelActive) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && visible.length) {
      e.preventDefault();
      setSelected(new Set(visible.map((row) => row.name)));
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && canDelete && selected.size) {
      e.preventDefault();
      setDeleteOf({ names: [...selected] });
    } else if (e.key === 'Enter' && selected.size === 1) {
      const entry = visible.find((row) => row.name === [...selected][0]);
      if (entry) openEntry(entry);
    } else if (e.key === 'F2' && selected.size === 1) {
      const entry = visible.find((row) => row.name === [...selected][0]);
      if (entry) setRenameOf(entry);
    } else if (e.key === 'Escape') {
      setSelected(new Set());
      setMenu(null);
    }
  };

  useEffect(() => {
    const onKey = (e) => keyHandler.current?.(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A shorter listing would shorten the page under a visitor who has scrolled
  // down the longer one, and the footer would come up into view. While the page
  // is scrolled, the card keeps the height of the tallest listing it has shown;
  // back at the top the page is a window tall anyway, and the card lets go.
  const heldHeight = useRef({ path, tallest: 0 });
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !own) return;
    const hold = heldHeight.current;
    if (hold.path !== path) {
      hold.path = path;
      if (window.scrollY > 0 && hold.tallest > 0) card.style.minHeight = `${hold.tallest}px`;
    }
    if (card.offsetHeight > hold.tallest) hold.tallest = card.offsetHeight;
  });
  useEffect(() => {
    const onScroll = () => {
      const card = cardRef.current;
      if (window.scrollY > 8 || !card || !card.style.minHeight) return;
      card.style.minHeight = '';
      heldHeight.current.tallest = 0;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Walking into a directory keeps your place on the page (see `sameModule`
  // in the router). If the shorter listing has taken the card off screen
  // altogether, bring it back, and only then.
  useEffect(() => {
    const card = cardRef.current;
    if (!card || !own) return;
    const box = card.getBoundingClientRect();
    const offScreen = box.bottom < 0 || box.top > window.innerHeight;
    if (offScreen) card.scrollIntoView({ block: 'nearest' });
  }, [own, path]);

  const crumbs = breadcrumbs(path);
  const shown = showAllRows ? visible : visible.slice(0, ROW_BUDGET);
  const overBudget = visible.length - shown.length;
  const allOn = visible.length > 0 && visible.every((row) => selected.has(row.name));
  const someOn = selected.size > 0 && !allOn;

  // The SFTP details are file.sftp on the API; without it the hub has one
  // side, and the switch to the other is never drawn.
  const canSftp = allows(server, 'file.sftp');
  const sftp = canSftp && hub === 'sftp';

  return html`
    <div class="mcsh-fm">
      <div class="mcsh-fm-top">
        <div class="mcsh-fm-head">
          <span class="mcsh-fm-mark mcsh-fm-mark--blue">
            <${Icon} name=${sftp ? 'hard-drive' : 'folder'} size=${20} />
          </span>
          <div>
            <h1 class="mcsh-h4">${sftp ? t('files.sftpTitle') : t('files.title')}</h1>
            ${/* Both lines are drawn in one cell, one unseen, so the head is as tall for either and the hub under it stays put. */ ''}
            <div class="mcsh-fm-head-sub">
              <p class=${`mcsh-muted mcsh-sm${sftp ? ' is-off' : ''}`} aria-hidden=${sftp ? 'true' : undefined}>${t('files.subtitle')}</p>
              <p class=${`mcsh-muted mcsh-sm${sftp ? '' : ' is-off'}`} aria-hidden=${sftp ? undefined : 'true'}>${t('files.sftpSubtitle')}</p>
            </div>
          </div>
        </div>
        <div class="mcsh-fm-hub">
          <button
            type="button"
            class=${`mcsh-fm-hub-btn${sftp ? '' : ' is-on'}`}
            onClick=${() => setHub('files')}
          >
            <${Icon} name="folder" size=${16} />
            ${t('tabs.files')}
          </button>
          ${canSftp && html`
            <button
              type="button"
              class=${`mcsh-fm-hub-btn mcsh-fm-hub-sftp${sftp ? ' is-on' : ''}`}
              onClick=${() => setHub('sftp')}
            >
              <${Icon} name="hard-drive" size=${16} />
              SFTP
            </button>
          `}
        </div>
      </div>

      <${FileTransferDock}
        transfers=${transfersApi.transfers}
        onCancel=${transfersApi.cancelTransfer}
        onDismiss=${transfersApi.dismissTransfer}
      />

      ${sftp && html`<${SftpPanel} uuid=${uuid} server=${server} t=${t} />`}
      ${away && !sftp && html`<${OutageTab} holder=${{ outage }} />`}
      <div hidden=${sftp}>
        ${!away && html`
            ${blockedWrites && html`
              <div class="mcsh-fm-banner" role="status">
                ${t('files.writesPaused')}
              </div>
            `}
            ${listNotice && html`
              <div class="mcsh-fm-banner mcsh-fm-banner--warn" role="status">
                ${listNotice}
                <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => pull()}>
                  ${t('fileView.retry')}
                </button>
              </div>
            `}
            <div
              ref=${cardRef}
              class=${`mcsh-fm-card${dragging ? ' is-hot' : ''}`}
              aria-busy=${reading ? 'true' : undefined}
              onDragEnter=${(e) => {
                e.preventDefault();
                e.stopPropagation();
                dragCount.current += 1;
                setDragging(true);
              }}
              onDragOver=${(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onDragLeave=${(e) => {
                e.preventDefault();
                e.stopPropagation();
                dragCount.current -= 1;
                if (dragCount.current <= 0) {
                  dragCount.current = 0;
                  setDragging(false);
                }
              }}
              onDrop=${async (e) => {
                e.preventDefault();
                e.stopPropagation();
                dragCount.current = 0;
                setDragging(false);
                if (await dropHasDirectories(e.dataTransfer)) {
                  showToast(t('files.folderUploadUnsupported'), 'error');
                  return;
                }
                if (canCreate) uploadFiles(e.dataTransfer.files);
              }}
            >
              ${dragging
                && html`
                  <div class="mcsh-fm-drop">
                    <${Icon} name="upload" size=${28} />
                    <strong>${t('files.dropToUpload')}</strong>
                    <span>${t('files.dropToUploadHint', { path })}</span>
                  </div>
                `}

              <div class="mcsh-fm-bar">
                <input
                  ref=${fileRef}
                  type="file"
                  multiple
                  class="mcsh-fm-file"
                  onChange=${(e) => {
                    uploadFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <label class="mcsh-fm-search">
                  <${Icon} name="search" size=${15} />
                  <input
                    maxlength="200"
                    class="mcsh-input mcsh-fm-filter"
                    type="search"
                    placeholder=${t('files.filter')}
                    value=${filter}
                    aria-label=${t('files.filter')}
                    onInput=${(e) => setFilter(e.target.value)}
                  />
                  ${filter
                    && html`
                      <button
                        type="button"
                        class="mcsh-fm-search-clear"
                        aria-label=${t('fileOps.cancel')}
                        onClick=${() => setFilter('')}
                      >
                        <${Icon} name="x" size=${13} />
                      </button>
                    `}
                </label>
                <div class="mcsh-fm-actions">
                  ${canCreate
                    && html`
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-outline mcsh-btn--sm"
                        disabled=${blockedWrites}
                        onClick=${() => fileRef.current?.click()}
                      >
                        <${Icon} name="upload" size=${14} />
                        ${t('files.upload')}
                      </button>
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-outline mcsh-btn--sm"
                        disabled=${blockedWrites}
                        onClick=${() => openEditor({ path: '', isNew: true })}
                      >
                        <${Icon} name="file-text" size=${14} />
                        ${t('files.newFile')}
                      </button>
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-outline mcsh-btn--sm"
                        disabled=${blockedWrites}
                        onClick=${() => setMkdirOpen(true)}
                      >
                        <${Icon} name="plus" size=${14} />
                        ${t('files.newFolder')}
                      </button>
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-outline mcsh-btn--sm"
                        disabled=${blockedWrites}
                        onClick=${() => setPullOpen(true)}
                      >
                        <${Icon} name="download" size=${14} />
                        ${t('fileOps.pullTitle')}
                      </button>
                    `}
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-outline mcsh-btn--sm"
                    disabled=${busy}
                    onClick=${() => pull()}
                  >
                    <${Icon} name="refresh-cw" size=${14} class=${busy ? 'mcsh-spin-icon' : ''} />
                    ${t('files.refresh')}
                  </button>
                </div>
              </div>

              <div class="mcsh-fm-crumbs">
                <button type="button" class="mcsh-fm-crumb-btn" onClick=${() => goPath('/')} title="/">
                  <${Icon} name="home" size=${14} />
                </button>
                ${path !== '/'
                  && html`
                    <button type="button" class="mcsh-fm-crumb-btn" onClick=${() => goPath(parentPath(path))}>
                      ..
                    </button>
                  `}
                <div class="mcsh-fm-crumb-path">
                  <span class="mcsh-quiet">/</span>
                  ${crumbs.slice(1).map(
                    (crumb, i, all) => html`
                      <span key=${crumb.path} class="mcsh-fm-crumb-seg">
                        <button type="button" class="mcsh-fm-crumb" onClick=${() => goPath(crumb.path)}>
                          ${crumb.label}
                        </button>
                        ${i < all.length - 1 && html`<span class="mcsh-quiet">/</span>`}
                      </span>
                    `,
                  )}
                </div>
                ${stalled && html`<span class="mcsh-fm-wait" role="presentation"></span>`}
              </div>

              ${stalled && !rows.length
                ? html`
                    <div class="mcsh-fm-select mcsh-fm-select--skel">
                      <span class="mcsh-fm-skel-box"></span>
                      <span class="mcsh-fm-skel-line mcsh-fm-skel-line--short"></span>
                    </div>
                    <div class="mcsh-fm-list">
                      ${[0, 1, 2, 3, 4, 5, 6, 7].map(
                        (n) => html`
                          <div key=${n} class="mcsh-fm-skel">
                            <span class="mcsh-fm-skel-box"></span>
                            <span class="mcsh-fm-skel-box mcsh-fm-skel-box--icon"></span>
                            <span class="mcsh-fm-skel-line"></span>
                          </div>
                        `,
                      )}
                    </div>
                  `
                : error && !rows.length
                  ? html`
                      <div class="mcsh-fm-empty">
                        <${Icon} name="alert-triangle" size=${28} />
                        <p>${error}</p>
                        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${pull}>
                          ${t('fileView.retry')}
                        </button>
                      </div>
                    `
                  : !rows.length
                    ? html`
                        <div class="mcsh-fm-empty">
                          <${Icon} name="folder" size=${40} />
                          <p>${t('files.emptyDirectory')}</p>
                        </div>
                      `
                    : html`
                        <div class="mcsh-fm-select">
                          <label class="mcsh-fm-select-all">
                            <input
                              type="checkbox"
                              class="mcsh-fm-check"
                              checked=${allOn}
                              disabled=${inert}
                              ref=${(el) => {
                                if (el) el.indeterminate = someOn;
                              }}
                              onChange=${toggleAll}
                            />
                            <span>${t('files.selectAll')}</span>
                          </label>
                          ${selected.size > 0
                            && html`
                              <div class="mcsh-fm-bulk">
                                <span>${itemCountLabel(t, selected.size)}</span>
                                ${canUpdate
                                  && html`
                                    <button
                                      type="button"
                                      class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                                      onClick=${() => setMoveOf([...selected])}
                                    >
                                      ${t('fileContext.move')}
                                    </button>
                                  `}
                                ${canArchive
                                  && html`
                                    <button
                                      type="button"
                                      class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                                      onClick=${() => archiveNames([...selected])}
                                    >
                                      ${t('fileContext.archive')}
                                    </button>
                                  `}
                                ${canUpdate
                                  && html`
                                    <button
                                      type="button"
                                      class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                                      disabled=${blockedWrites}
                                      onClick=${() => setChmodOf([...selected])}
                                    >
                                      ${t('fileOps.permissionsTitle')}
                                    </button>
                                  `}
                                ${canDelete
                                  && html`
                                    <button
                                      type="button"
                                      class="mcsh-btn mcsh-btn-danger mcsh-btn--sm"
                                      disabled=${blockedWrites}
                                      onClick=${() => setDeleteOf({ names: [...selected] })}
                                    >
                                      ${t('fileContext.delete')}
                                    </button>
                                  `}
                              </div>
                            `}
                        </div>
                        <div class=${`mcsh-fm-list${inert ? ' is-waiting' : ''}`}>
                          ${shown.map((entry) => {
                            const dir = isDirectory(entry);
                            const on = selected.has(entry.name);
                            const openable = dir || canAttemptOpen(entry);
                            const sizeLabel = !dir ? formatFileSize(entry.size, t) : '';
                            const timeLabel = formatFileTime(entry.modified_at || entry.modified, t);
                            return html`
                              <div
                                key=${entry.name}
                                class=${`mcsh-fm-row${on ? ' is-on' : ''}`}
                                onContextMenu=${(e) => {
                                  e.preventDefault();
                                  if (inert) return;
                                  setMenu({ x: e.clientX, y: e.clientY, entry });
                                }}
                              >
                                <input
                                  type="checkbox"
                                  class="mcsh-fm-check"
                                  checked=${on}
                                  disabled=${inert}
                                  onClick=${(e) => e.stopPropagation()}
                                  onChange=${() => toggle(entry.name)}
                                />
                                <button
                                  type="button"
                                  class=${`mcsh-fm-row-main${openable && !inert ? ' is-open' : ''}`}
                                  onClick=${() => openEntry(entry)}
                                >
                                  <span class=${fileIconClass(entry.name, dir)}>
                                    <${Icon} name=${dir ? 'folder' : 'file-text'} size=${16} />
                                  </span>
                                  <span class="mcsh-fm-who">
                                    <span class="mcsh-fm-name">${entry.name}</span>
                                    <span class="mcsh-fm-meta">
                                      ${sizeLabel && html`<span>${sizeLabel}</span>`}
                                      ${timeLabel && html`<span>${timeLabel}</span>`}
                                    </span>
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  class="mcsh-fm-more"
                                  onClick=${(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    if (inert) return;
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    setMenu({ x: rect.right, y: rect.bottom, entry });
                                  }}
                                >
                                  <${Icon} name="more-vertical" size=${16} />
                                </button>
                                ${dir && html`<${Icon} name="chevron-right" size=${18} class="mcsh-fm-chevron" />`}
                              </div>
                            `;
                          })}
                        </div>
                        ${overBudget > 0
                          && !inert
                          && html`
                            <div class="mcsh-fm-more-rows">
                              <span>${t('files.showingSome', { shown: shown.length, total: visible.length })}</span>
                              <button
                                type="button"
                                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                                onClick=${() => setShowAllRows(true)}
                              >
                                ${t('files.showAll', { total: visible.length })}
                              </button>
                            </div>
                          `}
                      `}
            </div>
          `}
      </div>

      ${menu
        && html`
          <${ContextMenu}
            x=${menu.x}
            y=${menu.y}
            directory=${isDirectory(menu.entry)}
            archive=${isArchive(menu.entry.name)}
            capabilities=${{ update: canUpdate, create: canCreate, delete: canDelete, archive: canArchive }}
            t=${t}
            onClose=${() => setMenu(null)}
            onRename=${() => {
              setRenameOf(menu.entry);
              setMenu(null);
            }}
            onMove=${() => {
              setMoveOf([menu.entry.name]);
              setMenu(null);
            }}
            onCopy=${() => {
              copyEntry(menu.entry);
              setMenu(null);
            }}
            onDownload=${() => {
              downloadEntry(menu.entry);
              setMenu(null);
            }}
            onArchive=${() => {
              archiveNames([menu.entry.name]);
              setMenu(null);
            }}
            onDecompress=${() => {
              decompressEntry(menu.entry);
              setMenu(null);
            }}
            onDelete=${() => {
              setDeleteOf({ names: [menu.entry.name], label: menu.entry.name });
              setMenu(null);
            }}
          />
        `}

      ${renameOf
        && html`
          <${NameModal}
            title=${t('fileOps.renameTitle')}
            label=${t('fileOps.newName')}
            placeholder=${t('fileOps.enterNewName')}
            initial=${renameOf.name}
            cancelLabel=${t('fileOps.cancel')}
            confirmLabel=${t('fileOps.rename')}
            onClose=${() => setRenameOf(null)}
            onConfirm=${(next) => renameEntry(renameOf, next)}
          />
        `}

      ${mkdirOpen
        && html`
          <${NameModal}
            title=${t('fileOps.createDirectoryTitle')}
            label=${t('fileOps.directoryName')}
            placeholder=${t('fileOps.enterDirectoryName')}
            cancelLabel=${t('fileOps.cancel')}
            confirmLabel=${t('fileOps.create')}
            onClose=${() => setMkdirOpen(false)}
            onConfirm=${createDir}
          />
        `}

      ${deleteOf
        && html`
          <${ConfirmModal}
            title=${t('fileOps.deleteTitle')}
            body=${t('fileOps.deleteConfirm', {
              fileName: deleteOf.label || itemCountLabel(t, deleteOf.names.length),
            })}
            cancelLabel=${t('fileOps.cancel')}
            confirmLabel=${t('fileOps.delete')}
            danger=${true}
            onClose=${() => setDeleteOf(null)}
            onConfirm=${() => deleteNames(deleteOf.names)}
          />
        `}

      ${moveOf
        && html`
          <${NameModal}
            title=${moveOf.length > 1 ? t('fileOps.moveFiles') : t('fileOps.moveFile')}
            label=${t('fileOps.newLocation')}
            placeholder=${t('fileOps.enterNewPath')}
            hint=${moveOf.length > 1
              ? t('fileOps.movingItems', { count: moveOf.length })
              : t('fileOps.moveHelpText')}
            maxlength=${1024}
            cancelLabel=${t('fileOps.cancel')}
            confirmLabel=${t('fileOps.move')}
            onClose=${() => setMoveOf(null)}
            onConfirm=${(dest) => moveNames(moveOf, dest)}
          />
        `}

      ${pullOpen && html`
        <${PullModal}
          t=${t}
          onClose=${() => setPullOpen(false)}
          onConfirm=${(url, filename) => startPull(url, filename)}
        />
      `}
      ${chmodOf && html`
        <${ChmodModal}
          t=${t}
          names=${chmodOf}
          onClose=${() => setChmodOf(null)}
          onConfirm=${(mode) => applyChmod(chmodOf, mode)}
        />
      `}
      ${restricted && html`<${FreeRestrictionModal} t=${t} uuid=${uuid} onClose=${() => setRestricted(false)} />`}
      ${editor && html`
        <${FileEditor}
          uuid=${uuid}
          path=${editor.path}
          isNew=${editor.isNew}
          directory=${path}
          t=${t}
          active=${panelActive && hub !== 'sftp'}
          onClose=${closeEditor}
          onGoTo=${openEditor}
          onSaved=${() => applied(path)}
        />
      `}
      ${confirmModal}
    </div>
  `;
}
