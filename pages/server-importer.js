/**
 * Server Importer tab: SFTP/FTP form, live progress, and the result card.
 *
 * Layout matches the live panel: type toggle, host/port, credentials, base
 * path, truncate, then test / start. Progress and result replace the form
 * while a job is running or finished. Calls Coritan
 * `portal/servers/{uuid}/import/…`, never a third-party import host.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { bytes } from '../lib/format.js';
import { peek, publish } from '../lib/panel-resource.js';
import { matchesConfirmName } from '../lib/software.js';
import {
  PROTOCOLS,
  MAX_POLL_MISSES,
  OFFLINE_AFTER,
  buildPayload,
  canSubmit,
  conflictImportId,
  defaultPort,
  isActiveStatus,
  isAuthError,
  isConflict,
  isTerminalStatus,
  isTransientError,
  nextPollDelay,
  presentStatus,
  presentTest,
  progressPercent,
  resultKind,
  shouldKeepPolling,
  splitErrors,
  unwrapCurrent,
} from '../lib/importer.js';

const html = htm.bind(h);

/** The import this server last had, so a tab opened again while it runs shows its progress at once. */
const importKey = (uuid) => `${uuid}:importer:current`;

const ERRORS_LIST_ID = 'mcsh-imp-errors-list';
const SKIPPED_LIST_ID = 'mcsh-imp-skipped-list';

/** The words for where an import stands, which a screen reader hears when they change. */
function stageWords(tt, status) {
  const errorCount = (status.errors || []).length;
  switch (status.status) {
    case 'pending': return tt('importer.preparing');
    case 'in_progress': return tt('importer.transferringFiles');
    case 'cancelling': return tt('importer.cancellingImport');
    case 'completed':
      return errorCount === 0
        ? tt('importer.importCompleted')
        : tt('importer.completedWithErrors', { count: errorCount });
    case 'cancelled': return tt('importer.importCancelled');
    case 'failed': return tt('importer.importFailedTitle');
    default: return '';
  }
}

function ProgressView({ status, fileProgress, byteProgress, cancelling, onCancel }) {
  const tt = useT('server');
  const errors = status.errors || [];
  return html`
    <div class="mcsh-imp-progress">
      <div class="mcsh-imp-progress-head">
        <div class="mcsh-imp-progress-copy">
          <span class="mcsh-imp-progress-mark">
            <${Icon} name="download" size=${20} class="mcsh-imp-pulse" />
          </span>
          <div>
            <h3 class="mcsh-imp-progress-title" tabindex="-1" data-imp-heading>${tt('importer.importInProgress')}</h3>
            <p class="mcsh-imp-progress-sub">
              ${status.status === 'cancelling'
                ? tt('importer.cancellingImport')
                : status.status === 'pending'
                  ? tt('importer.preparing')
                  : tt('importer.transferringFiles')}
            </p>
          </div>
        </div>
        <button
          type="button"
          class="mcsh-imp-cancel"
          onClick=${onCancel}
          disabled=${cancelling}
        >
          ${cancelling
            ? html`<${Icon} name="loader" size=${14} class="mcsh-imp-spin" />`
            : html`<${Icon} name="x" size=${14} />`}
          ${tt('importer.cancel')}
        </button>
      </div>

      <div class="mcsh-imp-bars">
        <div class="mcsh-imp-bar-row">
          <div class="mcsh-imp-bar-meta">
            <span>${tt('importer.fileProgress')}</span>
            <span>${status.files_transferred} / ${status.total_files} (${fileProgress}%)</span>
          </div>
          <div
            class="mcsh-imp-track"
            role="progressbar"
            aria-label=${tt('importer.fileProgress')}
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow=${fileProgress}
          >
            <div class="mcsh-imp-fill mcsh-imp-fill--files" style=${`width:${fileProgress}%`}></div>
          </div>
        </div>
        <div class="mcsh-imp-bar-row">
          <div class="mcsh-imp-bar-meta">
            <span>${tt('importer.dataTransferred')}</span>
            <span>${bytes(status.bytes_transferred)} / ${bytes(status.total_bytes)} (${byteProgress}%)</span>
          </div>
          <div
            class="mcsh-imp-track"
            role="progressbar"
            aria-label=${tt('importer.dataTransferred')}
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow=${byteProgress}
          >
            <div class="mcsh-imp-fill mcsh-imp-fill--bytes" style=${`width:${byteProgress}%`}></div>
          </div>
        </div>
      </div>

      ${status.current_file
        && html`
          <div class="mcsh-imp-current">
            <${Icon} name="file-text" size=${14} />
            <span>${status.current_file}</span>
          </div>
        `}

      ${errors.length > 0
        && html`
          <div class="mcsh-imp-warn">
            <${Icon} name="alert-triangle" size=${14} />
            <span>${tt('importer.errorsWhileImporting', { count: errors.length })}</span>
          </div>
        `}
    </div>
  `;
}

function ResultView({ status, showErrors, onToggleErrors, showSkipped, onToggleSkipped, onReset }) {
  const tt = useT('server');
  const errors = status.errors || [];
  const skipped = status.skipped || [];
  const kind = resultKind(status.status, errors.length);
  const failed = status.status === 'failed';
  const { reasons, files } = splitErrors(status.status, errors);

  const cardClass = `mcsh-imp-result-card mcsh-imp-result-card--${kind}`;
  const markClass = `mcsh-imp-result-mark mcsh-imp-result-mark--${kind}`;
  const titleClass = `mcsh-imp-result-title mcsh-imp-result-title--${kind}`;
  const icon = kind === 'ok' ? 'check' : kind === 'muted' ? 'x' : 'alert-triangle';
  const banner = failed ? (reasons.length > 0 ? reasons : errors.slice(0, 1).map((row) => row.error)) : [];

  return html`
    <div class="mcsh-imp-result">
      <div class=${cardClass}>
        <span class=${markClass}><${Icon} name=${icon} size=${20} /></span>
        <div>
          <h3 class=${titleClass} tabindex="-1" data-imp-heading>${stageWords(tt, status)}</h3>
          <p class="mcsh-imp-result-sum">
            ${tt('importer.transferSummary', {
              files: status.files_transferred,
              total: status.total_files,
              size: bytes(status.bytes_transferred),
            })}
          </p>
          ${status.stopped_server
            && html`<p class="mcsh-imp-result-sum">${tt('importer.leftStopped')}</p>`}
        </div>
      </div>

      ${files.length > 0
        && html`
          <div class="mcsh-imp-errors">
            <button
              type="button"
              class=${showErrors ? 'mcsh-imp-errors-toggle mcsh-imp-errors-toggle--open' : 'mcsh-imp-errors-toggle'}
              aria-expanded=${showErrors}
              aria-controls=${ERRORS_LIST_ID}
              onClick=${onToggleErrors}
            >
              <span>${tt('importer.transferErrors', { count: files.length })}</span>
              <${Icon} name="chevron-down" size=${16} />
            </button>
            <div class="mcsh-imp-errors-list" id=${ERRORS_LIST_ID} hidden=${!showErrors}>
              ${files.map(
                (row, i) => html`
                  <div class="mcsh-imp-error" key=${i}>
                    ${row.file && html`<p class="mcsh-imp-error-file">${row.file}</p>`}
                    <p class="mcsh-imp-error-msg">${row.error}</p>
                  </div>
                `,
              )}
            </div>
          </div>
        `}

      ${skipped.length > 0
        && html`
          <div class="mcsh-imp-errors mcsh-imp-skipped">
            <button
              type="button"
              class=${showSkipped ? 'mcsh-imp-errors-toggle mcsh-imp-errors-toggle--open' : 'mcsh-imp-errors-toggle'}
              aria-expanded=${showSkipped}
              aria-controls=${SKIPPED_LIST_ID}
              onClick=${onToggleSkipped}
            >
              <span>${tt('importer.skippedEntries', { count: skipped.length })}</span>
              <${Icon} name="chevron-down" size=${16} />
            </button>
            <div class="mcsh-imp-errors-list" id=${SKIPPED_LIST_ID} hidden=${!showSkipped}>
              ${skipped.map(
                (row, i) => html`
                  <p class="mcsh-imp-skip" key=${i}>
                    ${row.file
                      ? html`<span class="mcsh-imp-skip-file">${row.file}</span>: ${row.reason}`
                      : row.reason}
                  </p>
                `,
              )}
            </div>
          </div>
        `}

      ${banner.length > 0
        && html`
          <div class="mcsh-imp-banner mcsh-imp-banner--err">
            <${Icon} name="alert-triangle" size=${16} />
            <div>
              ${banner.map((line, i) => html`<p key=${i}>${line}</p>`)}
            </div>
          </div>
        `}

      <button type="button" class="mcsh-imp-another" onClick=${onReset}>
        <${Icon} name="download" size=${16} />
        ${tt('importer.importAnother')}
      </button>
    </div>
  `;
}

export function ImporterTab({ uuid, serverName = '', canDelete = false }) {
  const tt = useT('server');
  const [type, setType] = useState('sftp');
  const [remoteHost, setRemoteHost] = useState('');
  const [remotePort, setRemotePort] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [basePath, setBasePath] = useState('/');
  const [truncate, setTruncate] = useState(false);
  const [skipExisting, setSkipExisting] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState(null);
  const seen = peek(importKey(uuid))?.data || null;
  const [importId, setImportId] = useState(seen?.importId || null);
  const [status, setStatus] = useState(seen?.status || null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [retryKind, setRetryKind] = useState(null);
  const [loadTick, setLoadTick] = useState(0);
  const [pollTick, setPollTick] = useState(0);
  const [offline, setOffline] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);
  const [hydrating, setHydrating] = useState(!seen);
  const openedRef = useRef(Boolean(seen));
  const uuidRef = useRef(null);
  const pollRef = useRef(null);
  const channelRef = useRef(null);
  const notFoundRef = useRef(0);
  const failRef = useRef(0);
  const rootRef = useRef(null);
  const focusRef = useRef(false);

  const active = isActiveStatus(status?.status);
  const done = isTerminalStatus(status?.status);
  const ready = canSubmit({ remoteHost, username, password });
  const wipe = canDelete && truncate;
  const skipping = skipExisting && !wipe;
  const nameOk = !wipe || matchesConfirmName(confirmName, serverName);
  const fileProgress = progressPercent(status?.files_transferred, status?.total_files);
  const byteProgress = progressPercent(status?.bytes_transferred, status?.total_bytes);
  const view = active && status ? 'progress' : done && status ? 'result' : 'form';

  function stopPoll() {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  }

  /** Tell the other tabs of this server. The panel's own cache is `publish`, from `panel-resource.js`. */
  function broadcast(nextId, nextStatus) {
    const channel = channelRef.current;
    if (!channel) return;
    try {
      channel.postMessage({ importId: nextId, status: nextStatus });
    } catch { /* private mode / closed */ }
  }

  function remember(nextId, nextStatus) {
    publish(importKey(uuid), { importId: nextId, status: nextStatus });
  }

  function applyRemote(raw, nextId) {
    const next = presentStatus(raw);
    const id = nextId || next.import_id || importId;
    if (id) setImportId(id);
    setStatus(next);
    remember(id || null, next);
    broadcast(id || null, next);
    return next;
  }

  function fail(message, kind = null) {
    setActionError(message);
    setRetryKind(kind);
  }

  function clearFail() {
    setActionError(null);
    setRetryKind(null);
  }

  function clearView() {
    setImportId(null);
    setStatus(null);
    clearFail();
    setOffline(false);
    setTest(null);
    setShowErrors(false);
    setShowSkipped(false);
  }

  useEffect(() => () => stopPoll(), []);

  useEffect(() => {
    if (!uuid) return undefined;
    let cancelled = false;
    // The first read behind a progress view that was already drawn is not a wait.
    if (!openedRef.current && uuidRef.current !== uuid) {
      setHydrating(true);
      setImportId(null);
      setStatus(null);
    }
    openedRef.current = false;
    uuidRef.current = uuid;
    (async () => {
      try {
        const raw = await api.get(`portal/servers/${uuid}/import/current`);
        if (cancelled) return;
        const current = unwrapCurrent(raw);
        if (current && (current.import_id || current.status)) {
          applyRemote(current, current.import_id);
        }
      } catch (err) {
        if (!cancelled && isAuthError(err)) {
          fail(formatApiError(err) || tt('importer.sessionLost'), 'load');
        }
      } finally {
        if (!cancelled) setHydrating(false);
      }
    })();
    return () => { cancelled = true; };
  }, [uuid, loadTick]);

  // A tab that leaves for the back-forward cache must not hold the channel open.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined' || !uuid) return undefined;
    const onMessage = (event) => {
      const data = event && event.data;
      if (!data || typeof data !== 'object' || !('status' in data)) return;
      if (data.status === null) {
        remember(null, null);
        clearView();
        return;
      }
      if (typeof data.status !== 'object') return;
      const next = presentStatus(data.status);
      const id = data.importId ? String(data.importId) : next.import_id || null;
      if (id) setImportId(id);
      setStatus(next);
      remember(id, next);
    };
    const open = () => {
      if (channelRef.current) return;
      const channel = new BroadcastChannel(`mcsh-importer:${uuid}`);
      channel.onmessage = onMessage;
      channelRef.current = channel;
    };
    const close = () => {
      const channel = channelRef.current;
      channelRef.current = null;
      if (channel) {
        try { channel.close(); } catch { /* ignore */ }
      }
    };
    const onShow = (event) => { if (event.persisted) open(); };
    open();
    window.addEventListener('pagehide', close);
    window.addEventListener('pageshow', onShow);
    return () => {
      window.removeEventListener('pagehide', close);
      window.removeEventListener('pageshow', onShow);
      close();
    };
  }, [uuid]);

  useEffect(() => {
    if (!importId || !uuid) return undefined;
    if (done) {
      stopPoll();
      return undefined;
    }

    let cancelled = false;
    let halted = false;
    let inflight = false;
    notFoundRef.current = 0;
    failRef.current = 0;
    setOffline(false);

    const schedule = () => {
      stopPoll();
      if (cancelled || halted) return;
      pollRef.current = setTimeout(pull, nextPollDelay(failRef.current));
    };

    async function pull() {
      if (cancelled || halted || inflight) return;
      inflight = true;
      stopPoll();
      let again = true;
      try {
        const raw = await api.get(`portal/servers/${uuid}/import/status/${importId}`);
        if (cancelled) return;
        notFoundRef.current = 0;
        failRef.current = 0;
        setOffline(false);
        const next = applyRemote(raw, importId);
        if (isTerminalStatus(next.status)) again = false;
      } catch (err) {
        if (cancelled) return;
        if (!shouldKeepPolling(err)) {
          fail(formatApiError(err) || tt('importer.sessionLost'), 'poll');
          again = false;
          return;
        }
        if (isTransientError(err)) {
          failRef.current += 1;
          if (failRef.current >= OFFLINE_AFTER) setOffline(true);
          return;
        }
        failRef.current = 0;
        setOffline(false);
        notFoundRef.current += 1;
        if (notFoundRef.current >= MAX_POLL_MISSES) {
          setStatus(presentStatus({
            status: 'failed',
            errors: [{ file: '', error: tt('importer.sessionLost') }],
          }));
          again = false;
        }
      } finally {
        inflight = false;
        if (again) schedule();
      }
    }

    pull();
    const onVisible = () => {
      if (document.visibilityState === 'visible') pull();
    };
    const onHide = () => {
      halted = true;
      stopPoll();
    };
    const onShow = (event) => {
      if (!event.persisted || !halted) return;
      halted = false;
      pull();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    return () => {
      cancelled = true;
      stopPoll();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
    };
  }, [importId, uuid, done, pollTick]);

  // A view that replaces the one holding focus would drop it on the page.
  // Poll refreshes change no view, so they never move focus.
  const viewRef = useRef(view);
  useEffect(() => {
    const before = viewRef.current;
    viewRef.current = view;
    if (before === view) return;
    const finished = before === 'progress' && view === 'result';
    if (!finished && !focusRef.current) return;
    focusRef.current = false;
    const root = rootRef.current;
    if (!root) return;
    const here = document.activeElement;
    if (here && here !== document.body && !root.contains(here)) return;
    const heading = root.querySelector(view === 'form' ? '[data-imp-top]' : '[data-imp-heading]');
    if (heading) heading.focus();
  }, [view]);

  function payload(extra) {
    return buildPayload({
      type,
      remoteHost,
      remotePort,
      username,
      password,
      basePath,
      ...extra,
    });
  }

  async function onTest() {
    setTesting(true);
    setTest(null);
    clearFail();
    try {
      const raw = await api.post(`portal/servers/${uuid}/import/test-connection`, payload());
      setTest(presentTest(raw));
    } catch (err) {
      setTest({
        success: false,
        files: 0,
        directories: 0,
        message: formatApiError(err) || tt('importer.connectionFailed'),
      });
    } finally {
      setTesting(false);
    }
  }

  async function onStart() {
    if (starting || hydrating || active || !ready || !nameOk) return;
    setStarting(true);
    clearFail();
    setStatus(null);
    setShowErrors(false);
    setShowSkipped(false);
    try {
      const raw = await api.post(
        `portal/servers/${uuid}/import/start`,
        payload({
          truncate: wipe,
          confirmServerName: confirmName,
          hostKeyFingerprint: test?.hostKey?.fingerprint,
          skipExisting: skipping,
        }),
      );
      focusRef.current = true;
      applyRemote(raw, raw.import_id);
    } catch (err) {
      const existing = conflictImportId(err);
      if (isConflict(err) && existing) {
        setImportId(existing);
        try {
          const raw = await api.get(`portal/servers/${uuid}/import/status/${existing}`);
          focusRef.current = true;
          applyRemote(raw, existing);
        } catch {
          fail(formatApiError(err) || tt('importer.importFailed'));
        }
      } else {
        fail(formatApiError(err) || tt('importer.importFailed'));
      }
    } finally {
      setStarting(false);
    }
  }

  async function onCancel() {
    if (!importId) return;
    setCancelling(true);
    try {
      await api.delete(`portal/servers/${uuid}/import/${importId}`);
    } catch (err) {
      fail(formatApiError(err) || tt('importer.cancelFailed'));
    } finally {
      setCancelling(false);
    }
  }

  function onReset() {
    focusRef.current = true;
    remember(null, null);
    broadcast(null, null);
    clearView();
  }

  function onRetry() {
    const kind = retryKind;
    clearFail();
    if (kind === 'load') setLoadTick((n) => n + 1);
    else setPollTick((n) => n + 1);
  }

  function pickType(next) {
    setType(next);
    setRemotePort('');
    setTest(null);
  }

  return html`
    <div class="mcsh-imp" ref=${rootRef}>
      <div class="mcsh-imp-head">
        <span class="mcsh-imp-mark"><${Icon} name="download" size=${20} /></span>
        <div>
          <h2 class="mcsh-imp-title" tabindex="-1" data-imp-top>${tt('importer.title')}</h2>
          <p class="mcsh-imp-sub">${tt('importer.subtitle')}</p>
          <p class="mcsh-imp-sub">${tt('importer.serverStoppedHint')}</p>
        </div>
      </div>

      <p class="mcsh-sr-only" role="status">${status ? stageWords(tt, status) : ''}</p>

      ${active && status
        ? html`
            <${ProgressView}
              key="progress"
              status=${status}
              fileProgress=${fileProgress}
              byteProgress=${byteProgress}
              cancelling=${cancelling || status.status === 'cancelling'}
              onCancel=${onCancel}
            />
          `
        : done && status
          ? html`
              <${ResultView}
                key="result"
                status=${status}
                showErrors=${showErrors}
                onToggleErrors=${() => setShowErrors(!showErrors)}
                showSkipped=${showSkipped}
                onToggleSkipped=${() => setShowSkipped(!showSkipped)}
                onReset=${onReset}
              />
            `
          : html`
              <div class="mcsh-imp-form" key="form">
                <div class="mcsh-imp-card">
                  <span class="mcsh-imp-label" id="mcsh-imp-type-label">${tt('importer.type')}</span>
                  <p class="mcsh-imp-hint" id="mcsh-imp-type-hint">${tt('importer.typeHint')}</p>
                  <div
                    class="mcsh-imp-types"
                    role="group"
                    aria-labelledby="mcsh-imp-type-label"
                    aria-describedby="mcsh-imp-type-hint"
                  >
                    ${PROTOCOLS.map(
                      (row) => html`
                        <button
                          type="button"
                          key=${row}
                          class=${type === row ? 'mcsh-imp-type mcsh-imp-type--on' : 'mcsh-imp-type'}
                          aria-pressed=${type === row}
                          onClick=${() => pickType(row)}
                        >
                          ${row}
                        </button>
                      `,
                    )}
                  </div>
                </div>

                <div class="mcsh-imp-card">
                  <div class="mcsh-imp-grid">
                    <div class="mcsh-imp-field">
                      <label class="mcsh-imp-label" for="mcsh-imp-host">${tt('importer.remoteHost')}</label>
                      <input
                        id="mcsh-imp-host"
                        class="mcsh-imp-input mcsh-imp-host"
                        type="text"
                        maxlength="255"
                        value=${remoteHost}
                        placeholder="files.example.com"
                        autocomplete="off"
                        onInput=${(e) => {
                          setRemoteHost(e.target.value);
                          setTest(null);
                        }}
                      />
                    </div>
                    <div class="mcsh-imp-field">
                      <label class="mcsh-imp-label" for="mcsh-imp-port">${tt('importer.remotePort')}</label>
                      <input
                        id="mcsh-imp-port"
                        class="mcsh-imp-input mcsh-imp-port"
                        type="number"
                        min="1"
                        max="65535"
                        value=${remotePort}
                        placeholder=${defaultPort(type)}
                        onInput=${(e) => {
                          setRemotePort(e.target.value);
                          setTest(null);
                        }}
                      />
                    </div>
                    <div class="mcsh-imp-field">
                      <label class="mcsh-imp-label" for="mcsh-imp-user">${tt('importer.username')}</label>
                      <input
                        id="mcsh-imp-user"
                        class="mcsh-imp-input mcsh-imp-user"
                        type="text"
                        maxlength="255"
                        value=${username}
                        placeholder=${tt('importer.usernamePlaceholder')}
                        autocomplete="off"
                        onInput=${(e) => {
                          setUsername(e.target.value);
                          setTest(null);
                        }}
                      />
                    </div>
                    <div class="mcsh-imp-field">
                      <label class="mcsh-imp-label" for="mcsh-imp-pass">${tt('importer.password')}</label>
                      <input
                        id="mcsh-imp-pass"
                        class="mcsh-imp-input mcsh-imp-pass"
                        type="password"
                        maxlength="4096"
                        value=${password}
                        placeholder="********"
                        autocomplete="new-password"
                        onInput=${(e) => {
                          setPassword(e.target.value);
                          setTest(null);
                        }}
                      />
                    </div>
                  </div>
                  <div class="mcsh-imp-field">
                    <label class="mcsh-imp-label" for="mcsh-imp-path">${tt('importer.basePath')}</label>
                    <input
                      id="mcsh-imp-path"
                      class="mcsh-imp-input mcsh-imp-path"
                      type="text"
                      maxlength="1024"
                      value=${basePath}
                      placeholder="/"
                      onInput=${(e) => {
                        setBasePath(e.target.value);
                        setTest(null);
                      }}
                    />
                    <p class="mcsh-imp-hint">${tt('importer.basePathHint')}</p>
                  </div>
                </div>

                <div class="mcsh-imp-card mcsh-imp-options">
                  ${canDelete
                    && html`
                      <div class="mcsh-imp-option">
                        <label class="mcsh-imp-truncate">
                          <input
                            class="mcsh-imp-check"
                            type="checkbox"
                            checked=${truncate}
                            onChange=${(e) => {
                              setTruncate(e.target.checked);
                              if (e.target.checked) setSkipExisting(false);
                              setConfirmName('');
                            }}
                          />
                          <span>
                            <span class="mcsh-imp-truncate-title">${tt('importer.truncate')}</span>
                            <span class="mcsh-imp-hint">${tt('importer.truncateHint')}</span>
                          </span>
                        </label>
                        ${truncate
                          && html`
                            <div class="mcsh-imp-field mcsh-imp-confirm">
                              <label class="mcsh-imp-label" for="mcsh-imp-confirm">
                                ${tt('serverSoftware.typeNameToConfirm')}
                              </label>
                              <input
                                id="mcsh-imp-confirm"
                                class="mcsh-imp-input mcsh-imp-confirm-input"
                                type="text"
                                maxlength="191"
                                value=${confirmName}
                                placeholder=${serverName}
                                autocomplete="off"
                                onInput=${(e) => setConfirmName(e.target.value)}
                              />
                            </div>
                          `}
                      </div>
                    `}
                  <label class=${wipe ? 'mcsh-imp-truncate mcsh-imp-skip-option mcsh-imp-truncate--off' : 'mcsh-imp-truncate mcsh-imp-skip-option'}>
                    <input
                      class="mcsh-imp-check mcsh-imp-skip-existing"
                      type="checkbox"
                      checked=${skipping}
                      disabled=${wipe}
                      onChange=${(e) => setSkipExisting(e.target.checked)}
                    />
                    <span>
                      <span class="mcsh-imp-truncate-title">${tt('importer.skipExisting')}</span>
                      <span class="mcsh-imp-hint">${tt('importer.skipExistingHint')}</span>
                      ${wipe && html`<span class="mcsh-imp-hint">${tt('importer.skipExistingWithWipe')}</span>`}
                    </span>
                  </label>
                </div>

                <div class="mcsh-imp-actions">
                  <button
                    type="button"
                    class="mcsh-imp-ghost mcsh-imp-test"
                    onClick=${onTest}
                    disabled=${!ready || testing}
                  >
                    ${testing
                      ? html`<${Icon} name="loader" size=${16} class="mcsh-imp-spin" />`
                      : html`<${Icon} name="link" size=${16} />`}
                    ${testing ? tt('importer.testing') : tt('importer.testConnection')}
                  </button>
                  <button
                    type="button"
                    class="mcsh-imp-primary mcsh-imp-start"
                    onClick=${onStart}
                    disabled=${!ready || !nameOk || starting || hydrating}
                  >
                    ${starting
                      ? html`<${Icon} name="loader" size=${16} class="mcsh-imp-spin" />`
                      : html`<${Icon} name="download" size=${16} />`}
                    ${starting ? tt('importer.starting') : tt('importer.startImport')}
                  </button>
                </div>
              </div>
            `}

      ${/* What a press says comes after the view, in a place of its own: a line that
           arrives never pushes the form, or the button just pressed, down. */ ''}
      <div key="notes" class=${`mcsh-imp-notes${view === 'form' ? ' mcsh-imp-notes--form' : ''}`} aria-live="polite">
        ${hydrating && html`<p class="mcsh-imp-hint">${tt('importer.checkingImport')}</p>`}
        ${offline && active
          && html`<p class="mcsh-imp-hint mcsh-imp-reconnecting">${tt('importer.reconnecting')}</p>`}
        ${actionError
          && html`
            <div class="mcsh-imp-banner mcsh-imp-banner--err">
              <${Icon} name="alert-triangle" size=${16} />
              <p>${actionError}</p>
              ${retryKind
                && html`
                  <button type="button" class="mcsh-imp-retry" onClick=${onRetry}>
                    ${tt('importer.tryAgain')}
                  </button>
                `}
            </div>
          `}
        ${test
          && html`
          <div
            class=${test.success
              ? 'mcsh-imp-banner mcsh-imp-banner--ok'
              : 'mcsh-imp-banner mcsh-imp-banner--err'}
          >
            <${Icon} name=${test.success ? 'check' : 'alert-triangle'} size=${16} />
            <div>
              <p>
                ${test.success
                  ? tt('importer.connectionSuccess')
                  : tt('importer.connectionFailed')}
              </p>
              ${test.success
                && html`
                  <p class="mcsh-imp-banner-sub">
                    ${tt('importer.foundItems', {
                      files: test.files,
                      directories: test.directories,
                    })}
                  </p>
                `}
              ${test.success && test.hostKey
                && html`
                  <div class="mcsh-imp-hostkey">
                    <span class="mcsh-imp-hostkey-label">${tt('importer.hostKey')}</span>
                    <code class="mcsh-imp-hostkey-value">${`${test.hostKey.algorithm} ${test.hostKey.fingerprint}`.trim()}</code>
                    <p class="mcsh-imp-banner-sub">${tt('importer.hostKeyHint')}</p>
                  </div>
                `}
              ${!test.success && test.message
                && html`<p class="mcsh-imp-banner-sub">${test.message}</p>`}
            </div>
          </div>
        `}

      </div>
    </div>
  `;
}
