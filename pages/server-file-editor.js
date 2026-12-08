/**
 * Full-screen file editor: live MCServerHost's overlay, not an inline card.
 *
 * OneDark highlight under a transparent textarea, a line gutter that tracks
 * the scroll, a file-tree sidebar open on desktop (Ctrl+B toggles; a drawer
 * behind the panel button below sm), find (Ctrl+F) and replace (Ctrl+H). The
 * original paints this with createPortal onto document.body.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { createPortal } from '../vendor/compat.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { api, formatApiError } from '../api.js';
import { showToast } from '../components/toast.js';
import { useConfirm } from '../components/ui.js';
import { useScrollLock } from '../components/scroll-lock.js';
import { Icon } from '../lib/icons.js';
import { highlight, languageOf } from '../lib/file-highlight.js';
import { isLoggedIn, onAuthStorageChange } from '../auth.js';
import {
  canAttemptOpen,
  editorTargetFromSearch,
  fileIconClass,
  isDirectory,
  joinPath,
  listingEntries,
  looksBinary,
  normalizePath,
  sortEntries,
} from '../lib/file-manager.js';
import { registerLeaveGuard, validateFileName } from '../lib/file-session.js';
import {
  ancestorDirs,
  byDepth,
  fillRows,
  forgetFolded,
  patchRows,
  relistRows,
  visibleDirs,
} from '../lib/file-tree.js';
import {
  LOCK_HEARTBEAT_MS,
  MAX_OPEN_BUFFERS,
  acquireEditorLock,
  bufferId,
  clearDraft,
  conflictDetail,
  contentRevision,
  debounce,
  heartbeatEditorLock,
  isAbortError,
  isAuthError,
  isFileConflict,
  isNotFoundError,
  isSha256,
  isTransientError,
  loadDraft,
  newTabId,
  nextUntitledName,
  openEditorChannel,
  releaseEditorLock,
  saveDraft,
  withRetry,
} from '../lib/file-editor-session.js';
import { isMachineAwayError } from '../lib/server-outage.js';

const html = htm.bind(h);

/**
 * What `withRetry` may run again. A call the machine the server lives on did
 * not answer is not one: it comes back with a sentence for the customer, and
 * asking again on a timer would only ask a machine that is away.
 */
const worthRetrying = (err) => !isMachineAwayError(err) && isTransientError(err);
const ts = useT('server');

// Below sm the tree has no column of its own: it is a drawer over the
// editor, closed until the panel button (or Ctrl+B) opens it, and closed
// again by a pick, a tap on the backdrop or Escape. The sheet hides the
// slot below this width unless the drawer is open.
const TREE_DRAWER = '(max-width: 639px)';
function treeIsDrawer() {
  return typeof matchMedia === 'function' && matchMedia(TREE_DRAWER).matches;
}

function failMessage(err, fallback) {
  return formatApiError(err) || fallback;
}

function asList(data) {
  return listingEntries(data);
}

function TreeRows({ entries, depth, expanded, currentPath, onClick }) {
  return html`
    <${Fragment}>
      ${(entries || []).map((entry) => html`
        <${TreeRow}
          key=${entry.path}
          entry=${entry}
          depth=${depth}
          expanded=${expanded}
          currentPath=${currentPath}
          onClick=${onClick}
        />
      `)}
    <//>
  `;
}

function TreeRow({ entry, depth, expanded, currentPath, onClick }) {
  const open = expanded.has(entry.path);
  const current = entry.path === currentPath;
  const usable = entry.isDirectory || canAttemptOpen(entry);
  return html`
    <div>
      <button
        type="button"
        class=${`mcsh-fm-tree-row${current ? ' is-on' : ''}${usable ? '' : ' is-mute'}`}
        style=${`padding-left:${8 + depth * 12}px`}
        title=${entry.path}
        data-path=${entry.path}
        onClick=${() => onClick(entry)}
      >
        ${entry.isDirectory
          ? html`
              ${entry.loading
                ? html`<${Icon} name="refresh-cw" size=${12} class="mcsh-spin-icon" />`
                : html`<${Icon} name=${open ? 'chevron-down' : 'chevron-right'} size=${12} />`}
              <${Icon} name="folder" size=${14} class="mcsh-fm-tree-folder" />
            `
          : html`
              <span class="mcsh-fm-tree-pad"></span>
              <span class=${fileIconClass(entry.name, false)}><${Icon} name="file-text" size=${14} /></span>
            `}
        <span class="mcsh-fm-tree-name">${entry.name}</span>
        ${current && html`<span class="mcsh-fm-tree-dot"></span>`}
      </button>
      ${entry.isDirectory && open && entry.children?.length
        ? html`
            <${TreeRows}
              entries=${entry.children}
              depth=${depth + 1}
              expanded=${expanded}
              currentPath=${currentPath}
              onClick=${onClick}
            />
          `
        : null}
    </div>
  `;
}

function FileTree({ uuid, currentPath, onSelect, collapsed, onToggle, bust }) {
  const [entries, setEntries] = useState([]);
  const [expanded, setExpanded] = useState(() => new Set(['/']));
  const [loading, setLoading] = useState(true);
  const cache = useRef(new Map());
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const seenBust = useRef(bust);

  const normalize = useCallback((raw, dir) => {
    const hidden = new Set(['.mcsh-version.json']);
    return sortEntries(asList(raw).filter((row) => !hidden.has(row.name))).map((row) => {
      const directory = isDirectory(row);
      const path = dir === '/' ? `/${row.name}` : `${dir}/${row.name}`;
      return {
        name: row.name,
        path,
        isDirectory: directory,
        size: row.size,
        loaded: false,
        loading: false,
        children: directory ? [] : undefined,
      };
    });
  }, []);

  // One request per folder, however many places ask for it at once: the
  // promise is what is cached. A failed one is dropped so the next ask retries.
  const loadDir = useCallback((dir) => {
    const hit = cache.current.get(dir);
    if (hit) return hit;
    const pending = api
      .get(`portal/servers/${uuid}/files/list`, { query: { directory: dir } })
      .then((data) => normalize(data, dir));
    pending.catch(() => {
      if (cache.current.get(dir) === pending) cache.current.delete(dir);
    });
    cache.current.set(dir, pending);
    return pending;
  }, [uuid, normalize]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    cache.current.clear();
    loadDir('/')
      .then((rows) => {
        if (alive) {
          setEntries(rows);
          setLoading(false);
        }
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [uuid, loadDir]);

  // A save changed a listing somewhere. Re-list what is on screen, in place,
  // and forget the rest: every folder the customer has open stays open, with
  // fresh contents, and nothing folds. Folders hidden under a folded one are
  // forgotten with it, so a stale "open" cannot come back without a listing.
  useEffect(() => {
    if (seenBust.current === bust) return;
    seenBust.current = bust;
    cache.current.clear();
    const open = visibleDirs(expandedRef.current);
    setExpanded(open);
    setEntries((rows) => forgetFolded(rows, open));
    let alive = true;
    (async () => {
      for (const dir of [...open].sort(byDepth)) {
        try {
          const fresh = await loadDir(dir);
          if (!alive) return;
          setEntries((rows) => relistRows(rows, dir, fresh));
        } catch {
          /* a folder that has gone drops out of its parent's fresh listing */
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [bust, loadDir]);

  // Reveal the current file: open the folders above it, and list the ones
  // that have no listing yet. One that has a listing is left alone, because
  // replacing its children with the cached listing folded its other open
  // subfolders.
  useEffect(() => {
    if (!currentPath || currentPath === '/' || loading) return;
    const dirs = ancestorDirs(currentPath);
    setExpanded((prev) => {
      if (dirs.every((dir) => prev.has(dir)) && prev.has('/')) return prev;
      const next = new Set(prev);
      dirs.forEach((dir) => next.add(dir));
      next.add('/');
      return next;
    });
    let alive = true;
    (async () => {
      for (const dir of dirs) {
        try {
          const children = await loadDir(dir);
          if (!alive) return;
          setEntries((rows) => fillRows(rows, dir, children));
        } catch {
          /* leave the folder empty, same as a failed click */
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [currentPath, loading, loadDir]);

  const toggle = async (entry) => {
    if (expanded.has(entry.path)) {
      setExpanded((prev) => {
        const next = new Set(prev);
        next.delete(entry.path);
        return next;
      });
      return;
    }
    setExpanded((prev) => new Set(prev).add(entry.path));
    if (entry.loaded) return;
    setEntries((rows) => patchRows(rows, entry.path, (row) => ({ ...row, loading: true })));
    try {
      const children = await loadDir(entry.path);
      setEntries((rows) => patchRows(rows, entry.path, (row) => ({
        ...row,
        children,
        loaded: true,
        loading: false,
      })));
    } catch {
      setEntries((rows) => patchRows(rows, entry.path, (row) => ({ ...row, loading: false })));
    }
  };

  const refresh = async () => {
    setLoading(true);
    cache.current.clear();
    try {
      setEntries(await loadDir('/'));
      setExpanded(new Set(['/']));
    } catch {
      /* keep whatever is on screen */
    } finally {
      setLoading(false);
    }
  };

  const click = (entry) => {
    if (entry.isDirectory) toggle(entry);
    else if (canAttemptOpen(entry)) onSelect(entry.path);
  };

  if (collapsed) {
    return html`
      <div class="mcsh-fm-tree mcsh-fm-tree--min">
        <button type="button" class="mcsh-fm-icon-btn" title=${ts('fileEditor.expandFileTree')} onClick=${onToggle}>
          <${Icon} name="chevrons-right" size=${16} />
        </button>
      </div>
    `;
  }

  return html`
    <div class="mcsh-fm-tree">
      <div class="mcsh-fm-tree-head">
        <span>${ts('fileEditor.files')}</span>
        <span class="mcsh-fm-tree-head-actions">
          <button type="button" class="mcsh-fm-icon-btn" title=${ts('fileEditor.refresh')} disabled=${loading} onClick=${refresh}>
            <${Icon} name="refresh-cw" size=${12} class=${loading ? 'mcsh-spin-icon' : ''} />
          </button>
          <button type="button" class="mcsh-fm-icon-btn" title=${ts('fileEditor.collapse')} onClick=${onToggle}>
            <${Icon} name="chevrons-left" size=${12} />
          </button>
        </span>
      </div>
      <div class="mcsh-fm-tree-body">
        ${loading
          ? [0, 1, 2, 3, 4, 5].map((i) => html`
              <div key=${i} class="mcsh-fm-tree-skel">
                <span></span>
                <span style=${`width:${40 + ((i * 17) % 40)}%`}></span>
              </div>
            `)
          : html`
              <${TreeRows}
                entries=${entries}
                depth=${0}
                expanded=${expanded}
                currentPath=${currentPath}
                onClick=${click}
              />
            `}
      </div>
    </div>
  `;
}

const BRAND = 'mcsh';

function makeBuffer(partial) {
  const isNew = Boolean(partial.isNew);
  const path = partial.path || '';
  return {
    id: partial.id || bufferId(path, isNew),
    path,
    isNew,
    content: partial.content ?? '',
    saved: partial.saved ?? (isNew ? '' : ''),
    hash: partial.hash ?? '',
    loading: Boolean(partial.loading),
    error: partial.error || '',
    missing: Boolean(partial.missing),
    conflict: partial.conflict || null,
    draftOffer: partial.draftOffer || null,
    peer: Boolean(partial.peer),
    retrying: Boolean(partial.retrying),
  };
}

/**
 * `path` / `isNew` say which file the address names; the editor opens or
 * focuses it. Every file the customer moves to from inside the editor (a
 * pick in the tree, a click on a buffer tab) is asked for through `onGoTo`,
 * which gives it an address of its own, so Back returns to the file they were
 * on before. Saving a new file under a name is the same place renamed and
 * goes through `onGoTo` with `replace`.
 */
export function FileEditor({ uuid, path, isNew, directory, t, onClose, onGoTo, onSaved }) {
  const [buffers, setBuffers] = useState([]);
  const [activeId, setActiveId] = useState('');
  const [saving, setSaving] = useState(false);
  const { confirm: confirmDialog, modal: confirmModal } = useConfirm();
  const confirmDiscard = useCallback(
    () => confirmDialog({
      title: t('fileView.unsavedTitle'),
      body: html`<p>${t('fileView.unsavedChangesConfirm')}</p>`,
      confirmLabel: t('fileView.discardChanges'),
      cancelLabel: t('fileView.keepEditing'),
      danger: true,
    }),
    [confirmDialog, t],
  );
  const [findOpen, setFindOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [matches, setMatches] = useState([]);
  const [matchAt, setMatchAt] = useState(-1);
  const [justSaved, setJustSaved] = useState(false);
  // Open beside the editor on desktop; a closed drawer on a phone, where an
  // open one would sit over the file the customer came to read.
  const [drawer, setDrawer] = useState(treeIsDrawer);
  const [sidebar, setSidebar] = useState(() => !treeIsDrawer());
  useEffect(() => {
    if (typeof matchMedia !== 'function') return undefined;
    const mq = matchMedia(TREE_DRAWER);
    const onChange = () => {
      setDrawer(mq.matches);
      setSidebar(!mq.matches);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const [askName, setAskName] = useState(false);
  const [newName, setNewName] = useState('');
  const [signedOut, setSignedOut] = useState(() => !isLoggedIn());
  const [offline, setOffline] = useState(() => (typeof navigator !== 'undefined' ? !navigator.onLine : false));
  const [treeBust, setTreeBust] = useState(0);
  const areaRef = useRef(null);
  const gutterRef = useRef(null);
  const paintRef = useRef(null);
  const findRef = useRef(null);
  const gen = useRef(0);
  const abortRef = useRef(null);
  const tabIdRef = useRef(newTabId());
  const buffersRef = useRef([]);
  const activeIdRef = useRef('');
  const channelRef = useRef(null);
  const savedTimerRef = useRef(0);
  const openedPropRef = useRef('');

  buffersRef.current = buffers;
  activeIdRef.current = activeId;

  const active = buffers.find((b) => b.id === activeId) || null;
  const stillNew = Boolean(active?.isNew);
  const filePath = active?.path || path;
  const content = active?.content || '';
  const saved = active?.saved || '';
  const loading = Boolean(active?.loading);
  const error = active?.error || '';
  const name = stillNew ? t('files.newFile') : (filePath.split('/').pop() || 'file');
  const language = languageOf(name);
  const dirty = content !== saved;
  const lines = useMemo(() => {
    let n = 1;
    for (let i = 0; i < content.length; i++) if (content[i] === '\n') n += 1;
    return n;
  }, [content]);
  const painted = useMemo(() => highlight(content, language), [content, language]);

  const persistDraft = useMemo(() => debounce((buf) => {
    if (!uuid || !buf) return;
    saveDraft(BRAND, {
      uuid,
      path: buf.path || `/untitled/${buf.id}`,
      content: buf.content,
      original: buf.saved,
      hash: buf.hash,
      isNew: buf.isNew,
    });
  }, 400), [uuid]);

  const flushDrafts = useCallback(() => {
    for (const buf of buffersRef.current) persistDraft.flush(buf);
  }, [persistDraft]);

  const patchActive = useCallback((fn) => {
    setBuffers((rows) => rows.map((row) => (row.id === activeIdRef.current ? fn(row) : row)));
  }, []);

  const setContent = useCallback((value) => {
    const next = typeof value === 'function'
      ? value(buffersRef.current.find((b) => b.id === activeIdRef.current)?.content || '')
      : value;
    patchActive((row) => ({ ...row, content: next }));
    const buf = buffersRef.current.find((b) => b.id === activeIdRef.current);
    persistDraft({ ...(buf || {}), content: next });
  }, [patchActive, persistDraft]);

  const load = useCallback(async (buf, { ignoreDraft = false } = {}) => {
    const target = buf || buffersRef.current.find((b) => b.id === activeIdRef.current);
    if (!target) return;
    const ticket = ++gen.current;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    if (target.isNew) {
      const draft = ignoreDraft ? null : loadDraft(BRAND, uuid, target.path || `/untitled/${target.id}`);
      setBuffers((rows) => rows.map((row) => (
        row.id === target.id
          ? { ...row, content: draft?.content ?? row.content, saved: '', loading: false, error: '' }
          : row
      )));
      return;
    }
    setBuffers((rows) => rows.map((row) => (
      row.id === target.id ? { ...row, loading: true, error: '', retrying: false, missing: false } : row
    )));
    try {
      const data = await withRetry(
        (attempt) => {
          if (attempt > 0) {
            setBuffers((rows) => rows.map((row) => (
              row.id === target.id ? { ...row, retrying: true } : row
            )));
          }
          return api.get(`portal/servers/${uuid}/files/contents`, {
            query: { path: target.path },
            signal: ac.signal,
          });
        },
        { signal: ac.signal, isRetryable: worthRetrying },
      );
      if (gen.current !== ticket) return;
      const text = data?.content ?? data ?? '';
      const next = typeof text === 'string' ? text : '';
      if (looksBinary(next)) {
        setBuffers((rows) => rows.map((row) => (
          row.id === target.id
            ? {
              ...row,
              content: '',
              saved: '',
              loading: false,
              retrying: false,
              error: t('fileView.binaryFile'),
              missing: false,
              draftOffer: null,
              conflict: null,
            }
            : row
        )));
        return;
      }
      const hash = isSha256(data?.hash) ? data.hash : await contentRevision(next);
      const draft = ignoreDraft ? null : loadDraft(BRAND, uuid, target.path);
      const offer = draft && draft.content !== next ? draft : null;
      if (draft && draft.content === next) clearDraft(BRAND, uuid, target.path);
      setBuffers((rows) => rows.map((row) => (
        row.id === target.id
          ? {
            ...row,
            content: offer ? offer.content : next,
            saved: next,
            hash,
            loading: false,
            retrying: false,
            error: '',
            missing: false,
            draftOffer: offer,
            conflict: null,
          }
          : row
      )));
    } catch (err) {
      if (gen.current !== ticket || isAbortError(err)) return;
      if (isNotFoundError(err)) {
        setBuffers((rows) => rows.map((row) => (
          row.id === target.id
            ? {
              ...row,
              loading: false,
              retrying: false,
              missing: true,
              error: t('fileView.fileMissingHelp'),
            }
            : row
        )));
        return;
      }
      if (isAuthError(err)) {
        setSignedOut(true);
        flushDrafts();
        return;
      }
      setBuffers((rows) => rows.map((row) => (
        row.id === target.id
          ? { ...row, loading: false, retrying: false, error: failMessage(err, t('fileView.failedToLoadFile')) }
          : row
      )));
    }
  }, [uuid, t, flushDrafts]);

  const openOrFocus = useCallback((dest, opts = {}) => {
    const fresh = Boolean(opts.isNew);
    // `?new=1` names whichever untitled buffer is open, not another one: Back
    // and Forward pass through that address as often as the customer does.
    if (fresh && !dest) {
      const untitled = buffersRef.current.find((b) => b.isNew);
      if (untitled) {
        setActiveId(untitled.id);
        return untitled;
      }
    }
    const normalized = fresh ? (dest || `/untitled/${Date.now().toString(36)}`) : normalizePath(dest);
    const id = bufferId(normalized, fresh);
    const existing = buffersRef.current.find((b) => b.id === id || (!fresh && b.path === normalized));
    if (existing) {
      setActiveId(existing.id);
      acquireEditorLock(BRAND, { uuid, path: existing.path, tabId: tabIdRef.current });
      return existing;
    }
    if (buffersRef.current.length >= MAX_OPEN_BUFFERS) {
      const clean = buffersRef.current.find((b) => b.content === b.saved && b.id !== activeIdRef.current);
      if (clean) {
        releaseEditorLock(BRAND, { uuid, path: clean.path, tabId: tabIdRef.current });
        setBuffers((rows) => rows.filter((row) => row.id !== clean.id));
      } else {
        showToast(t('fileView.tooManyTabs'), 'error');
        return null;
      }
    }
    const buf = makeBuffer({
      id,
      path: normalized,
      isNew: fresh,
      content: '',
      loading: !fresh,
    });
    setBuffers((rows) => [...rows, buf]);
    setActiveId(buf.id);
    acquireEditorLock(BRAND, { uuid, path: buf.path, tabId: tabIdRef.current });
    load(buf);
    return buf;
  }, [uuid, load, t]);

  useEffect(() => {
    const key = `${isNew ? 'new' : 'file'}:${path || ''}`;
    if (openedPropRef.current !== key) {
      openedPropRef.current = key;
      openOrFocus(path, { isNew });
    }
  }, [path, isNew, openOrFocus]);

  useScrollLock();

  useEffect(() => {
    const channel = openEditorChannel(BRAND, (msg) => {
      if (!msg || msg.tabId === tabIdRef.current || msg.uuid !== uuid) return;
      if (msg.type === 'saved') {
        setBuffers((rows) => rows.map((row) => {
          if (row.path !== msg.path) return row;
          if (row.content !== row.saved) {
            return { ...row, conflict: { kind: 'peer', remoteHash: msg.hash || '' } };
          }
          return { ...row, hash: msg.hash || row.hash };
        }));
      }
      if (msg.type === 'open' || msg.type === 'lock') {
        setBuffers((rows) => rows.map((row) => (row.path === msg.path ? { ...row, peer: true } : row)));
      }
      if (msg.type === 'close') {
        setBuffers((rows) => rows.map((row) => (row.path === msg.path ? { ...row, peer: false } : row)));
      }
    });
    channelRef.current = channel;
    const beat = setInterval(() => {
      const buf = buffersRef.current.find((b) => b.id === activeIdRef.current);
      if (!buf?.path) return;
      const got = heartbeatEditorLock(BRAND, { uuid, path: buf.path, tabId: tabIdRef.current });
      if (got.peer) {
        setBuffers((rows) => rows.map((row) => (row.id === buf.id ? { ...row, peer: true } : row)));
      }
      channel.post({ type: 'lock', uuid, path: buf.path, tabId: tabIdRef.current });
    }, LOCK_HEARTBEAT_MS);
    const onOff = () => setOffline(true);
    const onOn = () => setOffline(false);
    window.addEventListener('offline', onOff);
    window.addEventListener('online', onOn);
    const stopAuth = onAuthStorageChange({
      onLogout: () => { setSignedOut(true); flushDrafts(); },
      onLogin: () => setSignedOut(false),
    });
    return () => {
      clearInterval(beat);
      channel.close();
      window.removeEventListener('offline', onOff);
      window.removeEventListener('online', onOn);
      stopAuth();
      abortRef.current?.abort();
      persistDraft.cancel();
      clearTimeout(savedTimerRef.current);
      for (const buf of buffersRef.current) {
        releaseEditorLock(BRAND, { uuid, path: buf.path, tabId: tabIdRef.current });
        channel.post({ type: 'close', uuid, path: buf.path, tabId: tabIdRef.current });
      }
    };
  }, [uuid, flushDrafts, persistDraft]);

  useEffect(() => {
    const warn = (e) => {
      if (!buffersRef.current.some((b) => b.content !== b.saved)) return;
      flushDrafts();
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [flushDrafts]);

  // A route change is not an unload, so `beforeunload` never fires for it. The
  // router asks the leave guards before it takes the panel away. Since the
  // editor lives at its own address, it also asks before a Back closes it. A
  // move to another file's address keeps the editor and every buffer in it,
  // so that one is not asked about. Any other move closes the editor, so it is
  // asked about while something is unsaved. The reason picks the question.
  useEffect(() => registerLeaveGuard((move) => {
    if (!buffersRef.current.some((b) => b.content !== b.saved)) return false;
    const staysOpen = !move.leavingPanel && Boolean(editorTargetFromSearch(move.to.split('?')[1]));
    if (staysOpen) return false;
    flushDrafts();
    return 'editor';
  }), [flushDrafts]);

  // Held in a ref so the callbacks below key on their own inputs and not on
  // the parent's closure.
  const onGoToRef = useRef(onGoTo);
  onGoToRef.current = onGoTo;
  const goTo = useCallback((target, options) => onGoToRef.current?.(target, options), []);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState !== 'visible') {
        flushDrafts();
        return;
      }
      setSignedOut(!isLoggedIn());
      setOffline(!navigator.onLine);
      const buf = buffersRef.current.find((b) => b.id === activeIdRef.current);
      if (!buf || buf.isNew || buf.loading || !buf.path) return;
      api.get(`portal/servers/${uuid}/files/contents`, { query: { path: buf.path } }).then(async (data) => {
        const text = typeof (data?.content ?? data) === 'string' ? (data?.content ?? data) : '';
        const hash = isSha256(data?.hash) ? data.hash : await contentRevision(text);
        setBuffers((rows) => rows.map((row) => {
          if (row.id !== buf.id) return row;
          if (row.hash && hash === row.hash) return { ...row, missing: false };
          if (row.content === row.saved) {
            return { ...row, content: text, saved: text, hash, conflict: null, missing: false };
          }
          return { ...row, conflict: { kind: 'remote', remoteHash: hash } };
        }));
      }).catch((err) => {
        if (isAbortError(err)) return;
        if (isNotFoundError(err)) {
          setBuffers((rows) => rows.map((row) => (
            row.id === buf.id ? { ...row, missing: true, conflict: { kind: 'missing' } } : row
          )));
        } else if (isAuthError(err)) setSignedOut(true);
      });
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, [uuid, flushDrafts]);

  useEffect(() => {
    if (findOpen) findRef.current?.focus();
  }, [findOpen]);

  const write = useCallback(async (dest, { force = false } = {}) => {
    const buf = buffersRef.current.find((b) => b.id === activeIdRef.current);
    if (!buf || saving) return false;
    const snapshot = buf.content;
    const expected = force || !isSha256(buf.hash) ? undefined : (buf.isNew ? '' : buf.hash);
    setSaving(true);
    try {
      const result = await withRetry(
        () => api.post(`portal/servers/${uuid}/files/write`, {
          path: dest,
          content: snapshot,
          ...(expected !== undefined ? { expected_hash: expected } : {}),
        }),
        { retries: 3, baseDelay: 500, isRetryable: worthRetrying },
      );
      const hash = isSha256(result?.hash) ? result.hash : await contentRevision(snapshot);
      const nextId = bufferId(dest, false);
      setBuffers((rows) => rows.map((row) => (
        row.id === buf.id
          ? {
            ...row,
            id: nextId,
            path: dest,
            isNew: false,
            saved: snapshot,
            hash,
            conflict: null,
            missing: false,
            error: '',
          }
          : row
      )));
      setActiveId(nextId);
      // A new file now has a name: the same place, renamed in the address.
      if (buf.isNew) goTo({ path: dest, isNew: false }, { replace: true });
      clearDraft(BRAND, uuid, dest);
      clearDraft(BRAND, uuid, buf.path);
      channelRef.current?.post({ type: 'saved', uuid, path: dest, hash, tabId: tabIdRef.current });
      setJustSaved(true);
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => setJustSaved(false), 1500);
      setTreeBust((n) => n + 1);
      onSaved?.();
    } catch (err) {
      if (isFileConflict(err)) {
        const detail = conflictDetail(err);
        patchActive((row) => ({
          ...row,
          conflict: { kind: detail.missing ? 'missing' : 'remote', remoteHash: detail.current_hash || '' },
          missing: Boolean(detail.missing),
        }));
        showToast(t('fileView.conflictTitle'), 'error');
        return false;
      }
      if (isAuthError(err)) {
        setSignedOut(true);
        flushDrafts();
        showToast(t('fileView.sessionExpired'), 'error');
        return false;
      }
      showToast(failMessage(err, t('fileView.failedToSaveFile')), 'error');
      return false;
    } finally {
      setSaving(false);
    }
    return true;
  }, [uuid, content, t, onSaved, saving, patchActive, flushDrafts]);

  const save = useCallback(() => {
    if (saving || signedOut || offline) return;
    const buf = buffersRef.current.find((b) => b.id === activeIdRef.current);
    if (!buf) return;
    if (buf.isNew) {
      setAskName(true);
      return;
    }
    write(buf.path);
  }, [saving, signedOut, offline, write]);

  const createNamed = async (raw) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return;
    const invalid = validateFileName(trimmed);
    if (invalid) {
      showToast(invalid, 'error');
      return;
    }
    const dest = joinPath(directory || '/', trimmed);
    setAskName(false);
    await write(dest);
  };

  const download = useCallback(async () => {
    const buf = buffersRef.current.find((b) => b.id === activeIdRef.current);
    if (!buf) return;
    if (buf.isNew || buf.content !== buf.saved) {
      const blob = new Blob([buf.content], { type: 'text/plain;charset=utf-8' });
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
      return;
    }
    try {
      const blob = await api.getBlob(
        `portal/servers/${uuid}/files/download?path=${encodeURIComponent(buf.path)}`,
      );
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
    } catch {
      showToast(t('fileView.failedToDownloadFile'), 'error');
    }
  }, [uuid, name, t]);

  const leave = useCallback(async () => {
    if (buffersRef.current.some((b) => b.content !== b.saved) && !(await confirmDiscard())) return;
    flushDrafts();
    onClose();
  }, [onClose, confirmDiscard, flushDrafts]);

  /** A pick in the tree: opened at once, and given an address of its own. */
  const openPath = useCallback((next) => {
    setFindOpen(false);
    setReplaceOpen(false);
    setFind('');
    setMatches([]);
    setMatchAt(-1);
    const buf = openOrFocus(next, { isNew: false });
    if (buf) goTo({ path: buf.path, isNew: false });
  }, [openOrFocus, goTo]);

  /** A click on a buffer tab: the same, for a file already open. */
  const showBuffer = useCallback((buf) => {
    setActiveId(buf.id);
    goTo(buf.isNew ? { path: '', isNew: true } : { path: buf.path, isNew: false });
  }, [goTo]);

  const runFind = useCallback(() => {
    if (!find) {
      setMatches([]);
      setMatchAt(-1);
      return;
    }
    const hay = content.toLowerCase();
    const needle = find.toLowerCase();
    const found = [];
    let from = 0;
    while (from < hay.length) {
      const at = hay.indexOf(needle, from);
      if (at === -1) break;
      found.push(at);
      from = at + Math.max(needle.length, 1);
    }
    setMatches(found);
    if (found.length) {
      setMatchAt(0);
      const area = areaRef.current;
      if (area) {
        area.focus();
        area.setSelectionRange(found[0], found[0] + find.length);
      }
    } else {
      setMatchAt(-1);
    }
  }, [find, content]);

  const jump = (delta) => {
    if (!matches.length) return;
    let next = matchAt + delta;
    if (next < 0) next = matches.length - 1;
    if (next >= matches.length) next = 0;
    setMatchAt(next);
    const area = areaRef.current;
    if (area) {
      area.focus();
      area.setSelectionRange(matches[next], matches[next] + find.length);
    }
  };

  const replaceOne = () => {
    if (matchAt < 0 || !matches.length) return;
    const at = matches[matchAt];
    setContent(content.slice(0, at) + replace + content.slice(at + find.length));
    setTimeout(runFind, 0);
  };

  const replaceAll = () => {
    if (!find || !matches.length) return;
    const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    setContent(content.replace(re, replace));
    setFind('');
    setMatches([]);
    setMatchAt(-1);
  };

  const syncScroll = () => {
    const area = areaRef.current;
    if (!area) return;
    if (gutterRef.current) gutterRef.current.scrollTop = area.scrollTop;
    if (paintRef.current) {
      paintRef.current.scrollTop = area.scrollTop;
      paintRef.current.scrollLeft = area.scrollLeft;
    }
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        save();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'h') {
        e.preventDefault();
        setFindOpen(true);
        setReplaceOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        setFindOpen(true);
        setReplaceOpen(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'b') {
        e.preventDefault();
        setSidebar((v) => !v);
      } else if (e.key === 'Escape') {
        if (findOpen) {
          setFindOpen(false);
          setReplaceOpen(false);
          setFind('');
          setMatches([]);
        } else if (drawer && sidebar) {
          setSidebar(false);
        } else {
          leave();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save, findOpen, leave, drawer, sidebar]);

  const banner = signedOut
    ? { title: t('fileView.signedOut'), body: t('fileView.sessionExpiredHelp') }
    : offline
      ? { title: t('fileView.offline'), body: t('fileView.offlineHelp') }
      : active?.peer
        ? { title: t('fileView.alsoOpenElsewhere'), body: t('fileView.peerSaved') }
        : active?.conflict
          ? { title: t('fileView.conflictTitle'), body: t('fileView.conflictBody') }
          : active?.draftOffer
            ? { title: t('fileView.draftFound'), body: t('fileView.savedLocally') }
            : active?.retrying
              ? { title: t('fileView.reconnecting'), body: t('fileView.retrying') }
              : active?.missing
                ? { title: t('fileView.fileMissing'), body: t('fileView.fileMissingHelp') }
                : null;

  const body = html`
    <div class="mcsh-fm-editor">
      <div class=${`mcsh-fm-editor-bar${justSaved ? ' is-saved' : ''}`}>
        <div class="mcsh-fm-editor-who">
          <button
            type="button"
            class="mcsh-fm-icon-btn"
            title="Ctrl+B"
            onClick=${() => setSidebar((v) => !v)}
          >
            <${Icon} name="panel-left" size=${16} />
          </button>
          <${Icon} name="file-text" size=${16} class="mcsh-fm-editor-file-mark" />
          <span class="mcsh-fm-editor-name">${name}</span>
          <span class="mcsh-fm-editor-path mcsh-mono">${stillNew ? (directory || '/') : filePath}</span>
          ${dirty && html`<span class="mcsh-fm-unsaved">${t('fileView.unsaved')}</span>`}
          ${justSaved && html`<span class="mcsh-fm-saved">${t('fileEditor.saved')}</span>`}
        </div>
        <div class="mcsh-fm-editor-actions">
          <button
            type="button"
            class="mcsh-fm-icon-btn"
            title="Ctrl+F"
            onClick=${() => {
              setFindOpen((v) => !v);
              setReplaceOpen(false);
            }}
          >
            <${Icon} name="search" size=${16} />
          </button>
          <button
            type="button"
            class="mcsh-fm-icon-btn"
            title=${t('fileView.refresh')}
            disabled=${loading || stillNew}
            onClick=${async () => {
              if (dirty && !(await confirmDiscard())) return;
              if (active) load(active, { ignoreDraft: true });
            }}
          >
            <${Icon} name="refresh-cw" size=${16} class=${loading ? 'mcsh-spin-icon' : ''} />
          </button>
          <button
            type="button"
            class="mcsh-fm-icon-btn"
            title=${t('fileView.download')}
            disabled=${stillNew && !content}
            onClick=${download}
          >
            <${Icon} name="download" size=${16} />
          </button>
          <button
            type="button"
            class=${`mcsh-fm-icon-btn${dirty ? ' is-accent' : ''}`}
            title="Ctrl+S"
            disabled=${saving || signedOut || offline}
            onClick=${save}
          >
            <${Icon} name="check" size=${16} class=${saving ? 'mcsh-spin-icon' : ''} />
          </button>
          <span class="mcsh-fm-editor-rule"></span>
          <button type="button" class="mcsh-fm-icon-btn" title=${t('fileView.backToFileManager')} onClick=${leave}>
            <${Icon} name="x" size=${16} />
          </button>
        </div>
      </div>

      ${buffers.length > 0
        ? html`
          <div class="mcsh-fm-editor-tabs">
            ${buffers.map((buf) => html`
              <button
                key=${buf.id}
                type="button"
                class=${`mcsh-fm-editor-tab${buf.id === activeId ? ' is-on' : ''}${buf.content !== buf.saved ? ' is-dirty' : ''}`}
                onClick=${() => showBuffer(buf)}
              >
                ${buf.isNew ? t('files.newFile') : (buf.path.split('/').pop() || 'file')}
              </button>
            `)}
          </div>
        `
        : html`
          <div class="mcsh-fm-editor-tabs" aria-hidden="true">
            <button type="button" class="mcsh-fm-editor-tab" tabindex="-1" disabled style="visibility:hidden">${'\u00a0'}</button>
          </div>
        `}

      <div class="mcsh-fm-editor-body">
        <div
          class=${`mcsh-fm-tree-slot${sidebar ? ' is-open' : ''}`}
          onClick=${(e) => {
            // The slot is the drawer's backdrop: a tap beside the tree closes it.
            if (drawer && e.target === e.currentTarget) setSidebar(false);
          }}
        >
          <${FileTree}
            uuid=${uuid}
            currentPath=${stillNew ? '' : filePath}
            onSelect=${(next) => {
              openPath(next);
              if (drawer) setSidebar(false);
            }}
            collapsed=${!sidebar}
            onToggle=${() => setSidebar((v) => !v)}
            bust=${treeBust}
          />
        </div>
        <div class="mcsh-fm-editor-main">
          ${error
            ? html`
                <div class="mcsh-fm-editor-error">
                  <p>${error}</p>
                  <button type="button" class="mcsh-fm-find-btn" onClick=${() => load()}>
                    ${t('fileView.retry')}
                  </button>
                </div>
              `
            : loading
              ? html`
                  <div class="mcsh-fm-editor-error">
                    <span class="mcsh-fm-editor-spin"></span>
                  </div>
                `
              : html`
                  <div class="mcsh-fm-editor-pane">
                    <div ref=${gutterRef} class="mcsh-fm-editor-gutter" aria-hidden="true">
                      <div class="mcsh-fm-editor-gutter-inner">
                        ${Array.from({ length: lines }, (_, i) => html`
                          <div key=${i} class="mcsh-fm-editor-ln">${i + 1}</div>
                        `)}
                      </div>
                    </div>
                    <div class="mcsh-fm-editor-code">
                      <pre
                        ref=${paintRef}
                        class="mcsh-fm-editor-paint"
                        aria-hidden="true"
                        dangerouslySetInnerHTML=${{ __html: painted }}
                      />
                      <textarea
                        ref=${areaRef}
                        class="mcsh-fm-editor-text"
                        spellcheck=${false}
                        wrap="off"
                        maxlength="8388608"
                        value=${content}
                        onInput=${(e) => setContent(e.target.value)}
                        onScroll=${syncScroll}
                        onKeyDown=${(e) => {
                          if (e.key === 'Tab') {
                            e.preventDefault();
                            const el = e.currentTarget;
                            const start = el.selectionStart;
                            const end = el.selectionEnd;
                            const next = content.slice(0, start) + '  ' + content.slice(end);
                            setContent(next);
                            requestAnimationFrame(() => {
                              el.selectionStart = el.selectionEnd = start + 2;
                            });
                          }
                        }}
                      ></textarea>
                    </div>
                  </div>
                `}
          ${banner && html`
            <div class="mcsh-fm-editor-banner">
              <div>
                <strong>${banner.title}</strong>
                <p>${banner.body}</p>
              </div>
              <div class="mcsh-fm-editor-banner-actions">
                ${active?.draftOffer && html`
                  <button type="button" class="mcsh-fm-find-btn" onClick=${() => {
                    patchActive((row) => ({ ...row, content: row.draftOffer.content, draftOffer: null }));
                  }}>${t('fileView.restoreDraft')}</button>
                  <button type="button" class="mcsh-fm-find-btn" onClick=${() => {
                    clearDraft(BRAND, uuid, active.path);
                    patchActive((row) => ({ ...row, content: row.saved, draftOffer: null }));
                  }}>${t('fileView.discardDraft')}</button>
                `}
                ${active?.conflict && html`
                  <button type="button" class="mcsh-fm-find-btn" onClick=${() => active && load(active, { ignoreDraft: true })}>
                    ${t('fileView.reloadRemote')}
                  </button>
                  <button type="button" class="mcsh-fm-find-btn" disabled=${saving || signedOut} onClick=${() => write(active.path, { force: true })}>
                    ${t('fileView.overwriteRemote')}
                  </button>
                `}
              </div>
            </div>
          `}
          ${findOpen
            && html`
              <div class="mcsh-fm-editor-find">
                <div class="mcsh-fm-editor-find-row">
                  <input
                    ref=${findRef}
                    class="mcsh-input"
                    maxlength="2000"
                    value=${find}
                    placeholder=${t('fileView.findPlaceholder')}
                    onInput=${(e) => setFind(e.target.value)}
                    onKeyDown=${(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        matches.length ? jump(1) : runFind();
                      }
                    }}
                  />
                  <button type="button" class="mcsh-fm-find-btn" disabled=${!find} onClick=${runFind}>
                    ${t('fileView.search')}
                  </button>
                  ${matches.length > 0
                    && html`
                      <span class="mcsh-quiet mcsh-xs">
                        ${t('fileView.matchesCount', { current: matchAt + 1, total: matches.length })}
                      </span>
                    `}
                  <button type="button" class="mcsh-fm-icon-btn" disabled=${!matches.length} onClick=${() => jump(-1)}>
                    <${Icon} name="chevron-left" size=${16} />
                  </button>
                  <button type="button" class="mcsh-fm-icon-btn" disabled=${!matches.length} onClick=${() => jump(1)}>
                    <${Icon} name="chevron-right" size=${16} />
                  </button>
                  <button
                    type="button"
                    class=${`mcsh-fm-icon-btn${replaceOpen ? ' is-accent' : ''}`}
                    title="Ctrl+H"
                    onClick=${() => setReplaceOpen((v) => !v)}
                  >
                    <${Icon} name="arrow-up-down" size=${16} />
                  </button>
                  <button
                    type="button"
                    class="mcsh-fm-icon-btn"
                    onClick=${() => {
                      setFindOpen(false);
                      setReplaceOpen(false);
                      setFind('');
                      setMatches([]);
                    }}
                  >
                    <${Icon} name="x" size=${16} />
                  </button>
                </div>
                ${replaceOpen
                  && html`
                    <div class="mcsh-fm-editor-find-row">
                      <input
                        class="mcsh-input"
                        maxlength="2000"
                        value=${replace}
                        placeholder=${t('fileView.replaceWithPlaceholder')}
                        onInput=${(e) => setReplace(e.target.value)}
                      />
                      <button type="button" class="mcsh-fm-find-btn" disabled=${matchAt < 0} onClick=${replaceOne}>
                        ${t('fileView.replace')}
                      </button>
                      <button type="button" class="mcsh-fm-find-btn" disabled=${!matches.length} onClick=${replaceAll}>
                        ${t('fileView.replaceAll')}
                      </button>
                    </div>
                  `}
              </div>
            `}
        </div>
      </div>

      <div class="mcsh-fm-editor-foot">
        <span>${language}</span>
        <span>${t('fileView.lines')}: ${lines}</span>
        <span class="mcsh-fm-editor-foot-wide">${t('fileView.characters')}: ${content.length}</span>
        <span class="mcsh-fm-editor-hint">
          <kbd>Ctrl+S</kbd> ${t('fileView.toSave')}
          <kbd>Ctrl+F</kbd> ${t('fileView.toSearch')}
          <kbd>Ctrl+B</kbd> sidebar
        </span>
      </div>

      ${askName
        && html`
          <div class="mcsh-fm-editor-ask">
            <form
              class="mcsh-fm-editor-ask-card"
              onSubmit=${(e) => {
                e.preventDefault();
                createNamed(newName || nextUntitledName());
              }}
            >
              <h2>${t('fileOps.createFileTitle')}</h2>
              <label>
                <span>${t('fileOps.fileName')}</span>
                <input
                  class="mcsh-input"
                  maxlength="255"
                  value=${newName}
                  placeholder=${t('fileOps.enterFileName')}
                  autofocus
                  onInput=${(e) => setNewName(e.target.value)}
                />
              </label>
              <div class="mcsh-fm-modal-actions">
                <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${() => setAskName(false)}>
                  ${t('fileOps.cancel')}
                </button>
                <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${!newName.trim() || saving}>
                  ${t('fileView.save')}
                </button>
              </div>
            </form>
          </div>
        `}
      ${confirmModal}
    </div>
  `;

  return createPortal(body, document.body);
}

