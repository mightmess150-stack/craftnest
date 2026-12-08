/**
 * Console Viewer: the live panel's log, search, and quick commands.
 *
 * Layout and copy come from the running ServerDetailPage chunk. Lines stay
 * ANSI-coloured; the socket itself lives on the panel so leaving this tab
 * does not drop the stream.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { showToast } from '../components/toast.js';
import { writeClipboardText } from '../lib/clipboard.js';
import { renderConsoleLine, stripAnsi } from '../lib/console-ansi.js';
import { useFollowLog } from '../lib/console-follow.js';
import { Modal, Spinner } from '../components/ui.js';
import { useT } from '../lib/i18n.js';
import { deriveServerState } from '../lib/server-state.js';
import { allows } from '../lib/subusers.js';
import { POWER_LINES } from '../lib/panel-tabs.js';
import { useResource } from '../lib/panel-resource.js';
import { MACHINE_AWAY } from '../lib/console-reliability.js';
import { outageWords } from '../components/outage-notice.js';

const html = htm.bind(h);

const QUICK_PATH = '/.quick_commands';
/** What Copy Logs copies: the server's own log file, as the game writes it. */
const LOG_PATH = '/logs/latest.log';
const NOTHING_TO_COPY = Symbol('nothing to copy');
const HISTORY_MAX = 32;

function historyKey(uuid) {
  return `${uuid}:command_history`;
}

function parseQuickFile(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const cut = line.indexOf('|');
    if (cut > 0) out.push({ cmd: line.slice(0, cut).trim(), desc: line.slice(cut + 1).trim() });
    else out.push({ cmd: line, desc: '' });
  }
  return out;
}

function serializeQuickFile(rows) {
  return rows.map((row) => `${row.cmd}|${row.desc}`).join('\n');
}

/** Typing needs control.console; watching needs only the socket. Same matcher as every other gate. */
function canType(server) {
  return allows(server, 'control.console');
}

function chipTone(derived) {
  // A stale recorded reading is shown, with its age, in the muted tone: it is
  // the last thing the panel knew, not a verdict about right now.
  if (derived.kind === 'recorded' && derived.stale) return 'muted';
  return derived.tone;
}

function QuickEditor({ commands, saving, onSave, onClose }) {
  const tt = useT('server');
  const tc = useT('common');
  const [rows, setRows] = useState(() => commands.map((row) => ({ ...row })));
  const [drag, setDrag] = useState(null);
  const ready = rows.length > 0 && rows.every((row) => row.cmd.trim());

  function setField(index, field, value) {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  }

  function onDragOver(e, index) {
    e.preventDefault();
    if (drag == null || drag === index) return;
    setRows((prev) => {
      const next = [...prev];
      const [moved] = next.splice(drag, 1);
      next.splice(index, 0, moved);
      return next;
    });
    setDrag(index);
  }

  return html`
    <${Modal} title=${tt('console.editQuickCommands')} onClose=${onClose}>
      <form
        class="mcsh-con-edit"
        onSubmit=${(e) => {
          e.preventDefault();
          if (ready && !saving) onSave(rows.filter((row) => row.cmd.trim()));
        }}
      >
        <div class="mcsh-con-edit__list">
          ${!rows.length && html`<p class="mcsh-muted mcsh-sm mcsh-center">${tt('console.noQuickCommands')}</p>`}
          ${rows.map(
            (row, index) => html`
              <div
                key=${index}
                class=${`mcsh-con-edit__row${drag === index ? ' is-drag' : ''}`}
                draggable=${true}
                onDragStart=${() => setDrag(index)}
                onDragOver=${(e) => onDragOver(e, index)}
                onDragEnd=${() => setDrag(null)}
              >
                <span class="mcsh-con-edit__grip"><${Icon} name="grip" size=${16} /></span>
                <input
                  class="mcsh-input mcsh-con-edit__cmd"
                  maxlength="1000"
                  value=${row.cmd}
                  placeholder=${tt('console.commandPlaceholder')}
                  onInput=${(e) => setField(index, 'cmd', e.target.value)}
                />
                <input
                  class="mcsh-input"
                  maxlength="200"
                  value=${row.desc}
                  placeholder=${tt('console.descriptionPlaceholder')}
                  onInput=${(e) => setField(index, 'desc', e.target.value)}
                />
                <button type="button" class="mcsh-btn mcsh-btn-quiet" aria-label=${tc('actions.remove')} onClick=${() => setRows((prev) => prev.filter((_, i) => i !== index))}>
                  <${Icon} name="trash" size=${14} />
                </button>
              </div>
            `,
          )}
        </div>
        <div class="mcsh-con-edit__foot">
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => setRows((prev) => [...prev, { cmd: '', desc: '' }])}>
            <${Icon} name="plus" size=${14} />${tt('console.addCommand')}
          </button>
          <span class="mcsh-con-edit__actions">
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${onClose}>${tt('console.cancel')}</button>
            <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!ready || saving}>
              ${saving ? html`<${Spinner} size=${14} />` : html`<${Icon} name="check" size=${14} />`}
              ${tt('console.saveCommands')}
            </button>
          </span>
        </div>
      </form>
    <//>
  `;
}

export function ConsoleTab({ uuid, server, outage = null, status = '', live = '', intent = '', lines, phase, phaseReason = null, upstream = null, onCommand, onReconnect }) {
  const tt = useT('server');
  const tc = useT('common');
  const [command, setCommand] = useState('');
  const [history, setHistory] = useState([]);
  const [histIndex, setHistIndex] = useState(-1);
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState([]);
  const [hit, setHit] = useState(-1);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const logRef = useRef(null);
  const inputRef = useRef(null);
  const searchRef = useRef(null);
  const follow = useFollowLog(logRef, lines);
  const reconnecting = phase === 'reconnecting';
  const failed = phase === 'error';
  const ended = phase === 'ended';
  const paused = phase === 'paused';
  // Connected to the relay, but the relay is waiting on the daemon (a server
  // restart, a node blip): the console is not live and must not look it.
  const daemonAway = phase === 'connected' && upstream === false;
  // The machine the server lives on is confirmed away (the server's `outage`
  // block): there is no console to open, and the tab says why in the notice's
  // own words, with no button, because pressing one changes nothing. A ticket
  // the machine could not answer before that is confirmed says we are
  // checking, and keeps Reconnect.
  const away = outage?.active === true;
  const awayWords = away ? outageWords(tt, outage) : null;
  const unanswered = ended && phaseReason === MACHINE_AWAY;
  const overlay = away || (phase === 'connecting' && !lines.length) || failed || ended;
  // One word for the bar: what the connection is doing right now.
  const liveKey = paused ? 'paused' : daemonAway ? 'daemon' : phase;
  const writable = canType(server);
  const canSend = writable && !away && !ended && phase !== 'idle';
  // The server's own quick commands, kept for the next visit so the buttons
  // do not change from the defaults to the saved ones every time the tab opens.
  const quickFile = useResource(
    `${uuid}:console:quick`,
    () => api
      .get(`portal/servers/${uuid}/files/contents?path=${encodeURIComponent(QUICK_PATH)}`)
      .then((data) => {
        const parsed = parseQuickFile(data?.content ?? data);
        return parsed;
      })
      .catch((err) => {
        // Most servers never save quick commands. A missing file is an answer
        // (the defaults), so it is kept and the next mount does not ask again.
        if (err?.status === 404) return [];
        throw err;
      }),
  );
  const quick = quickFile.data && quickFile.data.length ? quickFile.data : null;
  const defaults = useMemo(
    () => [
      { cmd: 'list', desc: tt('console.listPlayers') },
      { cmd: 'stop', desc: tt('console.stopServer') },
      { cmd: 'whitelist add', desc: tt('console.addToWhitelist') },
      { cmd: 'op', desc: tt('console.grantOp') },
    ],
    [tt],
  );
  const commands = quick || defaults;
  // The one status model: the daemon's stream this page holds, else the power
  // action the customer just sent, else the recorded power block with its
  // age, and never the lifecycle column. This chip reading `server.status` is
  // how it said STOPPED under a header that said Running. `status` (the
  // page's merged word) is kept for callers that pass only that.
  const derived = deriveServerState({ server, live: live || (intent ? '' : status), localIntent: intent });

  useEffect(() => {
    if (!uuid) return;
    try {
      const raw = localStorage.getItem(historyKey(uuid));
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) setHistory(parsed.slice(-HISTORY_MAX));
    } catch {
      /* private mode */
    }
  }, [uuid]);

  useEffect(() => {
    if (!searchOpen || !query.trim()) {
      setHits([]);
      setHit(-1);
      return;
    }
    const needle = query.toLowerCase();
    const next = [];
    lines.forEach((line, i) => {
      if (stripAnsi(line).toLowerCase().includes(needle)) next.push(i);
    });
    setHits(next);
    setHit(next.length ? 0 : -1);
  }, [query, lines, searchOpen]);

  useEffect(() => {
    if (hit < 0 || !logRef.current) return;
    const el = logRef.current.querySelector(`[data-log-index="${hits[hit]}"]`);
    if (el) {
      // Unpin first: a line arriving mid-way through the smooth scroll must
      // not drag the view back down before it reaches the hit.
      follow.unpin();
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [hit, hits]);

  function remember(line) {
    const next = [...history.filter((item) => item !== line), line].slice(-HISTORY_MAX);
    setHistory(next);
    try {
      localStorage.setItem(historyKey(uuid), JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }

  function submit(e) {
    e.preventDefault();
    const line = command.trim();
    if (!line || !canSend) return;
    if (!onCommand(line)) return;
    remember(line);
    setCommand('');
    setHistIndex(-1);
    // The reply lands at the bottom; that is where the sender wants to be.
    follow.pin();
  }

  function onCommandKey(e) {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!history.length) return;
      const next = histIndex === -1 ? history.length - 1 : Math.max(0, histIndex - 1);
      setHistIndex(next);
      setCommand(history[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histIndex === -1) return;
      const next = histIndex + 1;
      if (next >= history.length) {
        setHistIndex(-1);
        setCommand('');
      } else {
        setHistIndex(next);
        setCommand(history[next]);
      }
    }
  }

  function onLogKey(e) {
    follow.onKeyDown(e);
    const chord = navigator.platform.toUpperCase().includes('MAC') ? e.metaKey : e.ctrlKey;
    if (chord && e.key === 'c') {
      const sel = window.getSelection();
      if (sel && sel.toString()) {
        navigator.clipboard.writeText(sel.toString());
        e.preventDefault();
        return;
      }
    }
    if (chord && e.key === 'f') {
      e.preventDefault();
      setSearchOpen((v) => !v);
      setTimeout(() => searchRef.current?.focus(), 50);
    }
  }

  function onSearchKey(e) {
    if (e.key === 'Escape') {
      setSearchOpen(false);
      setQuery('');
      setHits([]);
      setHit(-1);
    } else if (e.key === 'Enter' && hits.length) {
      setHit((i) => (i + 1) % hits.length);
    }
  }

  /**
   * What Copy Logs puts on the clipboard, and where it came from. The whole
   * of `logs/latest.log` when the server has one, because the console only
   * holds the last two thousand lines and support asks for the file. The
   * console buffer when it does not: Bedrock, a server that has never
   * started, or a subuser without file access. Never rejects, so the
   * clipboard write that is already waiting on it always has an answer.
   */
  async function logPayload() {
    if (uuid) {
      try {
        const data = await api.get(`portal/servers/${uuid}/files/contents`, { query: { path: LOG_PATH } });
        const text = typeof data === 'string' ? data : data?.content;
        if (typeof text === 'string' && text.trim()) return { text, source: 'file' };
      } catch {
        /* no such file, or no permission to read it */
      }
    }
    const text = lines.map((line) => stripAnsi(line)).join('\n');
    return { text, source: text.trim() ? 'console' : 'none' };
  }

  async function copyLogs() {
    if (copying) return;
    setCopying(true);
    const payload = logPayload();
    try {
      // An empty clipboard is worse than an untouched one.
      await writeClipboardText(payload.then((p) => (p.source === 'none' ? Promise.reject(NOTHING_TO_COPY) : p.text)));
      const { source } = await payload;
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      if (source === 'file') showToast(tt('console.copiedLogFile'), 'ok');
      else showToast(tt('console.copiedConsoleInstead'), 'info');
    } catch (err) {
      if (err === NOTHING_TO_COPY) showToast(tt('console.nothingToCopy'), 'info');
      else showToast(tt('console.copyFailed'), 'error');
    } finally {
      setCopying(false);
    }
  }

  async function saveQuick(rows) {
    setSaving(true);
    try {
      await api.post(`portal/servers/${uuid}/files/write`, {
        path: QUICK_PATH,
        content: serializeQuickFile(rows),
      });
      quickFile.setData(rows);
      setEditing(false);
    } catch (err) {
      showToast(formatApiError(err) || tt('console.failedToSaveCommands'), 'error');
    } finally {
      setSaving(false);
    }
  }

  function insertQuick(cmd) {
    if (!canSend) return;
    setCommand(cmd);
    setHistIndex(-1);
    inputRef.current?.focus();
  }

  const visible = lines
    .map((line, index) => ({ line, index, plain: stripAnsi(line).trim() }))
    .filter((row) => row.plain);

  return html`
    <div class="mcsh-con">
      <div class="mcsh-con__head">
        <span class="mcsh-con__mark"><${Icon} name="terminal" size=${20} /></span>
        <div>
          <h1 class="mcsh-h3">${tt('console.title')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('console.subtitle')}</p>
        </div>
        <span
          class=${`mcsh-con-chip mcsh-con-chip--${chipTone(derived)}`}
          data-kind=${derived.kind}
          title=${derived.kind === 'recorded' && derived.ageSeconds != null ? tt('status.asOf', { seconds: derived.ageSeconds }) : ''}
        >
          <span class="mcsh-con-chip__dot"></span>
          ${tt(derived.labelKey)}${derived.kind === 'recorded' && derived.stale && derived.ageSeconds != null
            ? html` <span class="mcsh-con-chip__age">${tt('status.asOf', { seconds: derived.ageSeconds })}</span>`
            : ''}
        </span>
      </div>

      <div class="mcsh-con-card">
        <div class="mcsh-con-card__bar">
          <div class="mcsh-con-card__row">
            <div class="mcsh-con-card__title">
              <${Icon} name="terminal" size=${16} />
              <span>${tt('console.consoleOutput')}</span>
              <span class=${`mcsh-con-live mcsh-con-live--${liveKey}`} title=${tt(`console.live.${liveKey}`)}></span>
              ${(paused || daemonAway || reconnecting || failed) && html`
                <span class="mcsh-con-live-note" data-live=${liveKey}>${tt(`console.live.${liveKey}`)}</span>
              `}
            </div>
            <div class="mcsh-con-tools">
              <button
                type="button"
                class="mcsh-con-tools__btn"
                aria-label=${tt('console.search')}
                onClick=${() => {
                  setSearchOpen((v) => !v);
                  setTimeout(() => searchRef.current?.focus(), 50);
                }}
              >
                <${Icon} name="search" size=${14} />
                <span>${tt('console.search')}</span>
              </button>
              <button
                type="button"
                class=${`mcsh-con-tools__btn${copied ? ' is-copied' : ''}`}
                disabled=${copying || (!uuid && !lines.length)}
                title=${tt('console.copyLogsHint')}
                onClick=${copyLogs}
              >
                ${copying ? html`<${Spinner} size=${14} />` : html`<${Icon} name=${copied ? 'check' : 'copy'} size=${14} />`}
                <span class="mcsh-con-tools__label">
                  <span aria-hidden="true">${tt('console.copyLogs')}</span>
                  <span>${copied ? tt('console.copied') : tt('console.copyLogs')}</span>
                </span>
              </button>
            </div>
          </div>
        </div>

        <div class="mcsh-con-stage">
          ${searchOpen
            && html`
              <div class="mcsh-con-search">
                <label class="mcsh-con-search__field">
                  <${Icon} name="search" size=${14} />
                  <input
                    ref=${searchRef}
                    class="mcsh-con-search__input"
                    type="text"
                    maxlength="200"
                    value=${query}
                    placeholder=${tt('console.searchPlaceholder')}
                    onInput=${(e) => setQuery(e.target.value)}
                    onKeyDown=${onSearchKey}
                  />
                  ${hits.length > 0 && html`<span class="mcsh-quiet mcsh-xs">${hit + 1}/${hits.length}</span>`}
                </label>
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-quiet"
                  aria-label=${tc('actions.close')}
                  onClick=${() => {
                    setSearchOpen(false);
                    setQuery('');
                    setHits([]);
                    setHit(-1);
                  }}
                >
                  <${Icon} name="x" size=${14} />
                </button>
              </div>
            `}
          <div
            class="mcsh-con-log"
            ref=${logRef}
            tabIndex=${0}
            onScroll=${follow.onScroll}
            onKeyDown=${onLogKey}
          >
            ${!visible.length && !overlay
              ? html`
                  <div class="mcsh-con-empty">
                    <${Icon} name="terminal" size=${48} />
                    <p>${tt('console.noOutput')}</p>
                    <p class="mcsh-quiet">${tt('console.waitingForLogs')}</p>
                  </div>
                `
              : visible.map((row) => {
                  const current = hits[hit] === row.index;
                  const marked = hits.includes(row.index);
                  return html`
                    <div
                      key=${row.index}
                      data-log-index=${row.index}
                      class=${`mcsh-con-log__line${current ? ' is-current' : marked ? ' is-hit' : ''}`}
                    >
                      ${renderConsoleLine(row.line)}
                    </div>
                  `;
                })}
            ${!follow.pinned
              && visible.length > 0
              && html`
                <div class="mcsh-con-jump-anchor">
                  <button type="button" class="mcsh-con-jump" onClick=${follow.pin}>
                    <${Icon} name="arrow-down" size=${14} />
                    <span>${tt('console.jumpToBottom')}</span>
                  </button>
                </div>
              `}
          </div>

          ${overlay
            && html`
              <div class=${`mcsh-con-overlay${away || ended || failed ? '' : ' mcsh-con-overlay--wait'}`}>
                ${away
                  ? html`
                      <span class="mcsh-con-overlay__mark is-bad"><${Icon} name=${awayWords.icon} size=${24} /></span>
                      <p>${awayWords.title}</p>
                      <p class="mcsh-quiet mcsh-sm">${[awayWords.state, tt('outage.actionsOff')].filter(Boolean).join(' ')}</p>
                    `
                  : ended
                  ? html`
                      <span class="mcsh-con-overlay__mark is-bad"><${Icon} name="terminal" size=${24} /></span>
                      <p>${tt(phaseReason === 'signed-out' ? 'console.signedOut' : 'console.notAvailable')}</p>
                      <p class="mcsh-quiet mcsh-sm">${unanswered ? tt('outage.checking') : tt(phaseReason === 'signed-out' ? 'console.signedOutDesc' : 'console.notAvailableDesc')}</p>
                      ${phaseReason !== 'signed-out' && html`
                        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" onClick=${onReconnect}>
                          <${Icon} name="rotate-cw" size=${14} />${tt('console.reconnect')}
                        </button>
                      `}
                    `
                  : failed
                    ? html`
                      <span class="mcsh-con-overlay__mark is-bad"><${Icon} name="terminal" size=${24} /></span>
                      <p>${tt('console.connectionFailed')}</p>
                      <p class="mcsh-quiet mcsh-sm">${tt('console.connectionFailedDesc')}</p>
                      <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" onClick=${onReconnect}>
                        <${Icon} name="rotate-cw" size=${14} />${tt('console.reconnect')}
                      </button>
                    `
                    : html`
                      <${Spinner} size=${32} />
                      <p>${tt(reconnecting ? 'console.reconnecting' : 'console.connecting')}</p>
                      <p class="mcsh-quiet mcsh-sm">${tt(reconnecting ? 'console.reconnectingDesc' : 'console.connectingDesc')}</p>
                    `}
              </div>
            `}
        </div>

        ${writable
          && html`
            <form class="mcsh-con-input" onSubmit=${submit}>
              <div class="mcsh-con-input__box">
                <span class="mcsh-con-input__prompt">>></span>
                <input
                  ref=${inputRef}
                  class="mcsh-con-input__field"
                  maxlength="1000"
                  value=${command}
                  placeholder=${away ? tt('status.unreachable') : unanswered ? tt('status.checking') : tt(canSend ? 'console.typeCommand' : ended ? 'console.signedOut' : 'console.connecting')}
                  disabled=${!canSend}
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="none"
                  onInput=${(e) => {
                    setCommand(e.target.value);
                    setHistIndex(-1);
                  }}
                  onKeyDown=${onCommandKey}
                />
              </div>
            </form>
          `}
      </div>

      ${writable
        && html`
          <div class="mcsh-con-quick">
            <div class="mcsh-con-quick__head">
              <h2>
                <${Icon} name="zap" size=${16} />
                ${tt('console.quickCommands')}
              </h2>
              <button type="button" class="mcsh-con-tools__btn" onClick=${() => setEditing(true)}>
                <${Icon} name="pencil" size=${12} />
                ${tt('console.edit')}
              </button>
            </div>
            <div class="mcsh-con-quick__grid">
              ${commands.map(
                (row, i) => html`
                  <button
                    key=${`${row.cmd}-${i}`}
                    type="button"
                    class="mcsh-con-quick__btn"
                    disabled=${!canSend}
                    onClick=${() => insertQuick(row.cmd)}
                  >
                    <code>${row.cmd}</code>
                    ${row.desc && html`<span>${row.desc}</span>`}
                  </button>
                `,
              )}
            </div>
            <p class="mcsh-quiet mcsh-xs">${tt('console.quickCommandHint')}</p>
          </div>
        `}

      ${editing
        && html`
          <${QuickEditor}
            commands=${commands}
            saving=${saving}
            onSave=${saveQuick}
            onClose=${() => setEditing(false)}
          />
        `}
    </div>
  `;
}

export { POWER_LINES, QUICK_PATH, parseQuickFile, serializeQuickFile };
