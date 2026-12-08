/**
 * SQL, as a conversation with the database.
 *
 * The console of old was a gutter of line numbers, one box and one table
 * under it. Here you type into a composer at the bottom and press Enter; the
 * answer lands above it as a card that keeps the statement, a pill saying
 * what came back and how fast, and the rows. Ask again and the next card
 * lands under the last. Cards stay for the session (per database), so
 * switching to Tables and back, or refreshing, does not lose what you have
 * seen; Clear empties them.
 *
 * The API answers per statement, and a MariaDB error is one of those answers
 * rather than a failed request: the card says in plain words what went wrong,
 * with the server's own message as small print, and the statement stays in
 * the composer so it can be fixed.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { isolateLtr } from '../lib/i18n.js';
import { Icon } from '../lib/icons.js';
import { highlight } from '../lib/file-highlight.js';
import { relative } from '../lib/format.js';
import { showToast } from '../components/toast.js';

const html = htm.bind(h);

const STARTER = 'SHOW TABLES;';
/** Cards kept per database, and rows kept per result when a card is stored. */
export const FEED_MAX = 30;
export const STORED_ROWS_MAX = 100;
/** Rows a card shows before it folds and offers the rest. */
export const FOLD_ROWS = 8;

/** The chord on the Run button, spelled the way this keyboard spells it. */
export function runChord(platform = (typeof navigator !== 'undefined' ? navigator.platform : '')) {
  return /mac|iphone|ipad/i.test(String(platform || '')) ? '⌘↵' : 'Ctrl+↵';
}

function draftKey(uuid, dbId) {
  return `mcsh-dbq:${uuid}:${dbId}`;
}

function feedKey(uuid, dbId) {
  return `mcsh-dbq-feed:${uuid}:${dbId}`;
}

export function readDraft(uuid, dbId) {
  try {
    return sessionStorage.getItem(draftKey(uuid, dbId)) || '';
  } catch {
    return '';
  }
}

function writeDraft(uuid, dbId, sql) {
  try {
    if (sql) sessionStorage.setItem(draftKey(uuid, dbId), sql);
    else sessionStorage.removeItem(draftKey(uuid, dbId));
  } catch { /* private mode / quota */ }
}

export function readFeed(uuid, dbId) {
  try {
    const raw = sessionStorage.getItem(feedKey(uuid, dbId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** A card as stored: the same shape, with long results cut so the store stays small. */
export function trimForStorage(item) {
  return {
    ...item,
    results: (item.results || []).map((block) => {
      const rows = Array.isArray(block.rows) ? block.rows : [];
      if (rows.length <= STORED_ROWS_MAX) return block;
      return { ...block, rows: rows.slice(0, STORED_ROWS_MAX), stored_rows: rows.length };
    }),
  };
}

function writeFeed(uuid, dbId, feed) {
  try {
    if (!feed.length) sessionStorage.removeItem(feedKey(uuid, dbId));
    else sessionStorage.setItem(feedKey(uuid, dbId), JSON.stringify(feed.slice(-FEED_MAX).map(trimForStorage)));
  } catch { /* quota: the cards live on in memory for this visit */ }
}

/** What one statement's answer is called: rows, rows changed, or just OK. */
export function blockLabel(tt, block) {
  if (!block) return '';
  if (block.kind === 'rows') return tt('databases.queryRows', { count: Number(block.row_count) || 0 });
  const affected = Number(block.affected_rows) || 0;
  if (affected > 0) return tt('databases.queryAffected', { count: affected });
  return tt('databases.queryOk');
}

/** The sentence under a run that did not reach the end of the script. */
export function stopNotice(tt, outcome) {
  if (!outcome?.stopped_early) return '';
  const reason = outcome.stop_reason;
  if (reason === 'row_limit') return tt('databases.queryStoppedRows', { max: outcome.max_rows });
  if (reason === 'time_limit') return tt('databases.queryStoppedTime');
  if (reason === 'statement_limit') return tt('databases.queryStoppedStatements', { count: outcome.results?.length || 0 });
  return '';
}

/** The pill on a card: what the whole run amounted to. */
export function runSummary(tt, item) {
  const results = item.results || [];
  if (item.error) return { tone: 'bad', text: tt('databases.queryErrorCode', { code: item.error.code || '?' }) };
  if (results.length === 1) return { tone: 'ok', text: blockLabel(tt, results[0]) };
  return { tone: 'ok', text: tt('databases.querySummary', { count: Number(item.statement_count) || results.length, ms: Number(item.total_duration_ms) || 0 }) };
}

/** When a card happened, in a word or two. */
export function whenLabel(tt, at, now = Date.now()) {
  const ms = now - Number(at || 0);
  if (!Number.isFinite(ms) || ms < 45_000) return tt('databases.queryJustNow');
  return relative(new Date(Number(at)));
}

/**
 * Starting points for someone who has never written SQL. `your_table` is
 * selected after inserting, so typing replaces it; with exactly one table in
 * the database its name is filled in instead.
 */
export const SNIPPETS = [
  { key: 'tables', sql: 'SHOW TABLES;' },
  { key: 'rows', sql: 'SELECT * FROM your_table LIMIT 50;' },
  { key: 'count', sql: 'SELECT COUNT(*) FROM your_table;' },
  { key: 'find', sql: "SELECT * FROM your_table WHERE your_column LIKE '%text%' LIMIT 50;" },
  { key: 'columns', sql: 'SHOW COLUMNS FROM your_table;' },
];

/** The text after inserting a snippet, and where the placeholder to select sits. */
export function insertSnippet(current, snippet, tables = []) {
  let text = snippet;
  if (tables.length === 1) text = text.replace('your_table', tables[0].name || tables[0]);
  const prefix = current.trim() ? `${current.replace(/\s+$/, '')}\n` : '';
  const next = prefix + text;
  const at = text.indexOf('your_table');
  const selection = at >= 0 ? [prefix.length + at, prefix.length + at + 'your_table'.length] : [next.length, next.length];
  return { text: next, selection };
}

function csvOf(block) {
  const quote = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [(block.columns || []).map(quote).join(',')];
  for (const row of block.rows || []) lines.push(row.map(quote).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

function downloadText(text, filename) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

let nextId = 1;
function newId() {
  nextId += 1;
  return `${Date.now().toString(36)}-${nextId}`;
}

// --- the cards ---------------------------------------------------------------------

function Cell({ value, kind }) {
  const cls = `mcsh-dbq-cell${kind === 'number' ? ' mcsh-dbq-cell--number' : ''}`;
  if (value === null || value === undefined) {
    return html`<td class=${cls}><span class="mcsh-dbq-null">NULL</span></td>`;
  }
  const text = typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
  return html`<td class=${cls} title=${text}>${text}</td>`;
}

function ResultGrid({ block, tt }) {
  const [open, setOpen] = useState(false);
  const columns = block.columns || [];
  const kinds = block.column_kinds || [];
  const rows = block.rows || [];
  const foldable = rows.length > FOLD_ROWS;
  const shown = foldable && !open ? rows.slice(0, FOLD_ROWS) : rows;
  return html`
    <div class="mcsh-dbq-result">
      <div class="mcsh-table-wrap mcsh-dbq-grid">
        <table class="mcsh-table">
          <thead>
            <tr>
              <th class="mcsh-dbq-rowno" aria-label="#"></th>
              ${columns.map((name, i) => html`
                <th key=${`${i}-${name}`} class=${kinds[i] === 'number' ? 'mcsh-dbq-cell--number' : ''}>${name}</th>
              `)}
            </tr>
          </thead>
          <tbody>
            ${rows.length === 0
              ? html`
                <tr>
                  <td class="mcsh-dbq-cell mcsh-dbq-cell--empty" colspan=${columns.length + 1}>
                    ${tt('databases.queryNoRows')}
                  </td>
                </tr>
              `
              : shown.map((row, r) => html`
                <tr key=${r}>
                  <td class="mcsh-dbq-rowno">${r + 1}</td>
                  ${row.map((value, c) => html`<${Cell} key=${c} value=${value} kind=${kinds[c]} />`)}
                </tr>
              `)}
          </tbody>
        </table>
      </div>
      ${foldable && html`
        <button type="button" class="mcsh-dbq-fold" onClick=${() => setOpen((v) => !v)}>
          <${Icon} name=${open ? 'chevron-up' : 'chevron-down'} size=${14} />
          ${open ? tt('databases.queryCollapse') : tt('databases.queryShowAll', { count: rows.length })}
        </button>
      `}
      ${block.stored_rows && html`
        <p class="mcsh-dbq-note mcsh-dbq-note--quiet">${tt('databases.queryStoredRows', { kept: rows.length, total: block.stored_rows })}</p>
      `}
      ${block.truncated && html`
        <p class="mcsh-dbq-note">
          <${Icon} name="alert-triangle" size=${14} />
          ${tt('databases.queryTruncated', { max: block.row_count })}
        </p>
      `}
      ${!block.truncated && block.truncated_cells > 0 && html`
        <p class="mcsh-dbq-note mcsh-dbq-note--quiet">${tt('databases.queryTruncatedCells')}</p>
      `}
    </div>
  `;
}

function Pill({ tone, children }) {
  return html`<span class=${`mcsh-dbq-pill mcsh-dbq-pill--${tone}`}>${children}</span>`;
}

function Statement({ sql, folded = true }) {
  const [open, setOpen] = useState(!folded);
  const lines = String(sql || '').split('\n').length;
  const long = lines > 4;
  const painted = useMemo(() => highlight(sql, 'sql'), [sql]);
  return html`
    <div class=${`mcsh-dbq-stmt${long && !open ? ' is-folded' : ''}`}>
      <pre class="mcsh-dbq-stmt-code" dangerouslySetInnerHTML=${{ __html: painted }} />
      ${long && html`
        <button type="button" class="mcsh-dbq-stmt-more" onClick=${() => setOpen((v) => !v)}>
          ${open ? '−' : `+${lines - 4}`}
        </button>
      `}
    </div>
  `;
}

function RunCard({ item, tt, onEdit, onRerun, busy }) {
  const results = item.results || [];
  const error = item.error || null;
  const summary = runSummary(tt, item);
  const notice = stopNotice(tt, item);
  const single = results.length === 1 && !error;
  const [copied, setCopied] = useState(false);
  const csvBlock = single && results[0].kind === 'rows' && (results[0].rows || []).length ? results[0] : null;

  async function copySql() {
    if (!(await copyText(item.script))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return html`
    <article class=${`mcsh-dbq-card${error ? ' mcsh-dbq-card--error' : ''}`}>
      <header class="mcsh-dbq-card-head">
        <${Statement} sql=${item.script} />
        <div class="mcsh-dbq-card-side">
          <${Pill} tone=${summary.tone}>${summary.text}</${Pill}>
          <span class="mcsh-dbq-when" title=${new Date(Number(item.at)).toLocaleString()}>${whenLabel(tt, item.at)}</span>
        </div>
      </header>

      ${results.map((block, i) => html`
        <div key=${i} class="mcsh-dbq-answer">
          ${!single && html`
            <div class="mcsh-dbq-answer-head">
              <code class="mcsh-dbq-answer-sql" title=${block.statement}>${block.statement}</code>
              <${Pill} tone="quiet">${blockLabel(tt, block)} · ${isolateLtr(`${Number(block.duration_ms) || 0} ms`)}</${Pill}>
            </div>
          `}
          ${block.kind === 'rows'
            ? html`<${ResultGrid} block=${block} tt=${tt} />`
            : html`
              <p class="mcsh-dbq-ok">
                <${Icon} name="check-circle" size=${14} />
                ${blockLabel(tt, block)}
                ${block.last_insert_id ? html` · ${tt('databases.queryLastInsertId', { id: block.last_insert_id })}` : ''}
              </p>
            `}
        </div>
      `)}

      ${error && html`
        <div class="mcsh-dbq-fail" role="alert">
          ${!single && results.length > 0 && error.statement && html`
            <code class="mcsh-dbq-answer-sql" title=${error.statement}>${error.statement}</code>
          `}
          <p class="mcsh-dbq-fail-hint">
            <${Icon} name="alert-triangle" size=${14} />
            ${error.hint || error.message}
          </p>
          ${error.hint && html`<pre class="mcsh-dbq-fail-detail">${error.message}</pre>`}
        </div>
      `}
      ${notice && html`<p class="mcsh-dbq-note"><${Icon} name="alert-triangle" size=${14} /> ${notice}</p>`}

      <footer class="mcsh-dbq-card-foot">
        <button type="button" class="mcsh-dbq-act" disabled=${busy} onClick=${() => onRerun(item.script)}>
          <${Icon} name="refresh-cw" size=${13} />
          ${tt('databases.queryRerun')}
        </button>
        <button type="button" class="mcsh-dbq-act" onClick=${() => onEdit(item.script)}>
          <${Icon} name="pencil" size=${13} />
          ${tt('databases.queryEdit')}
        </button>
        <button type="button" class="mcsh-dbq-act" onClick=${copySql}>
          <${Icon} name=${copied ? 'check' : 'copy'} size=${13} />
          ${copied ? tt('databases.copied') : tt('databases.queryCopySql')}
        </button>
        ${csvBlock && html`
          <button type="button" class="mcsh-dbq-act" onClick=${() => downloadText(csvOf(csvBlock), 'result.csv')}>
            <${Icon} name="download" size=${13} />
            ${tt('databases.queryDownloadCsv')}
          </button>
        `}
      </footer>
    </article>
  `;
}

// --- the view ----------------------------------------------------------------------

/**
 * @param {{ uuid: string, dbId: string, row: object|null, listLoading: boolean,
 *           tt: Function, tables?: object[] }} props
 */
export function DatabaseQueryView({ uuid, dbId, row, listLoading, tt, tables = [] }) {
  const [sql, setSql] = useState(() => readDraft(uuid, dbId));
  const [feed, setFeed] = useState(() => readFeed(uuid, dbId));
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState('');
  const [focused, setFocused] = useState(false);
  const areaRef = useRef(null);
  const paintRef = useRef(null);
  const endRef = useRef(null);
  const sqlRef = useRef(sql);
  sqlRef.current = sql;
  const feedRef = useRef(feed);
  feedRef.current = feed;

  // Pointed at another database while mounted (`?db=` changed): start from
  // that one's draft and cards. Not on mount: `useState` already read them,
  // and an effect that re-read them would overwrite a keystroke or a Run that
  // landed before the first effects flushed.
  const shownRef = useRef(`${uuid}:${dbId}`);
  useEffect(() => {
    const next = `${uuid}:${dbId}`;
    if (shownRef.current === next) return;
    shownRef.current = next;
    setSql(readDraft(uuid, dbId));
    setFeed(readFeed(uuid, dbId));
    setFail('');
  }, [uuid, dbId]);

  useEffect(() => { writeDraft(uuid, dbId, sql); }, [uuid, dbId, sql]);
  useEffect(() => { writeFeed(uuid, dbId, feed); }, [uuid, dbId, feed]);

  // After a card lands (and once on arrival), the feed shows its newest end.
  // An effect, not a callback: it runs after the card has been painted, so
  // the end it scrolls to is the real one.
  useEffect(() => {
    if (!feed.length) return;
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    // The feed scrolls inside its own box. Asking the end marker to scroll
    // itself into view would move the page too, when the feed sits partly off
    // the screen, and the page would jump under the Run button.
    const box = endRef.current?.parentElement;
    box?.scrollTo({ top: box.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
  }, [feed.length]);

  const painted = useMemo(() => highlight(sql, 'sql'), [sql]);
  const lines = useMemo(() => {
    let n = 1;
    for (let i = 0; i < sql.length; i++) if (sql[i] === '\n') n += 1;
    return n;
  }, [sql]);
  const rows = Math.min(Math.max(lines, 2), 12);

  const ready = Boolean(row) && String(row.status || 'ready') === 'ready';
  const missing = !listLoading && !row;

  const run = useCallback(async (text) => {
    const script = String(text ?? sqlRef.current).trim();
    if (!script || busy || !ready) return;
    setBusy(true);
    setFail('');
    try {
      const data = await api.post(`portal/servers/${uuid}/databases/${dbId}/query`, { sql: script });
      const item = { id: newId(), at: Date.now(), script, ...(data && typeof data === 'object' ? data : {}) };
      setFeed((cur) => [...cur, item].slice(-FEED_MAX));
      // A statement that ran is done with; one the server refused stays, so
      // it can be fixed rather than typed again.
      if (!item.error && script === sqlRef.current.trim()) setSql('');
    } catch (err) {
      setFail(formatApiError(err) || tt('databases.queryFailed'));
    } finally {
      setBusy(false);
      requestAnimationFrame(() => areaRef.current?.focus({ preventScroll: true }));
    }
  }, [uuid, dbId, busy, ready, tt]);

  function syncScroll(e) {
    const el = e.currentTarget;
    if (paintRef.current) {
      paintRef.current.scrollTop = el.scrollTop;
      paintRef.current.scrollLeft = el.scrollLeft;
    }
  }

  function onKeyDown(e) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
      e.preventDefault();
      run();
      return;
    }
    if (e.key === 'ArrowUp' && !sqlRef.current && feedRef.current.length) {
      e.preventDefault();
      setSql(feedRef.current[feedRef.current.length - 1].script);
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${sql.slice(0, start)}  ${sql.slice(end)}`;
      setSql(next);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  }

  function applySnippet(snippet) {
    const { text, selection } = insertSnippet(sqlRef.current, snippet.sql, tables);
    setSql(text);
    requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(selection[0], selection[1]);
    });
  }

  function edit(script) {
    setSql(script);
    requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(script.length, script.length);
      el.scrollIntoView({ block: 'nearest' });
    });
  }

  function clearFeed() {
    setFeed([]);
    showToast(tt('databases.queryCleared'));
  }

  const chord = runChord();

  return html`
    <div class="mcsh-dbq">
      ${missing && html`<p class="mcsh-db-error">${tt('databases.queryNotFound')}</p>`}
      ${row && !ready && html`<p class="mcsh-db-error">${tt('databases.queryNotReady')}</p>`}

      <section class="mcsh-dbq-feed" aria-live="polite" aria-label=${tt('databases.queryHistory')}>
        ${feed.length === 0
          ? html`
            <div class="mcsh-dbq-welcome">
              <span class="mcsh-dbq-welcome-mark"><${Icon} name="sparkles" size=${22} /></span>
              <h3>${tt('databases.queryWelcomeTitle')}</h3>
              <p>${tt('databases.queryWelcomeDesc')}</p>
              <button
                type="button"
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-dbq-starter"
                disabled=${busy || !ready}
                onClick=${() => { setSql(STARTER); run(STARTER); }}
              >
                <${Icon} name="zap" size=${14} />
                ${tt('databases.queryShowTables')}
              </button>
            </div>
          `
          : html`
            <div class="mcsh-dbq-feed-head">
              <span class="mcsh-dbq-feed-title">
                <${Icon} name="history" size=${13} />
                ${tt('databases.queryHistory')}
              </span>
              <button type="button" class="mcsh-dbq-act" onClick=${clearFeed}>
                <${Icon} name="x" size=${13} />
                ${tt('databases.queryClearHistory')}
              </button>
            </div>
            ${feed.map((item) => html`
              <${RunCard} key=${item.id} item=${item} tt=${tt} busy=${busy} onEdit=${edit} onRerun=${(script) => run(script)} />
            `)}
          `}
        <div ref=${endRef} class="mcsh-dbq-feed-end"></div>
      </section>

      ${fail && html`
        <p class="mcsh-db-error" role="alert">
          <${Icon} name="alert-triangle" size=${16} />
          ${fail}
        </p>
      `}

      <section
        class=${`mcsh-dbq-composer${focused ? ' is-focused' : ''}${busy ? ' is-busy' : ''}`}
        aria-label=${tt('databases.queryTitle')}
      >
        <div class="mcsh-dbq-composer-body">
          <pre ref=${paintRef} class="mcsh-fm-editor-paint mcsh-dbq-paint" aria-hidden="true" dangerouslySetInnerHTML=${{ __html: painted }} />
          ${!sql && html`
            <div class="mcsh-dbq-placeholder" aria-hidden="true">
              ${row?.name
                ? tt('databases.queryComposerPlaceholder', { name: row.name })
                : tt('databases.queryComposerPlaceholderUnnamed')}
            </div>
          `}
          <textarea
            maxlength="65536"
            ref=${areaRef}
            class="mcsh-fm-editor-text mcsh-dbq-text"
            rows=${rows}
            spellcheck=${false}
            autocomplete="off"
            aria-label=${tt('databases.queryTitle')}
            value=${sql}
            disabled=${busy}
            onFocus=${() => setFocused(true)}
            onBlur=${() => setFocused(false)}
            onInput=${(e) => setSql(e.target.value)}
            onScroll=${syncScroll}
            onKeyDown=${onKeyDown}
          ></textarea>
        </div>
        <div class="mcsh-dbq-composer-bar">
          <div class="mcsh-dbq-snippets" role="group" aria-label=${tt('databases.querySnippets')}>
            ${SNIPPETS.map((snippet) => html`
              <button
                key=${snippet.key}
                type="button"
                class="mcsh-dbq-chip"
                disabled=${busy}
                title=${snippet.sql}
                onClick=${() => applySnippet(snippet)}
              >
                ${tt(`databases.querySnippet_${snippet.key}`)}
              </button>
            `)}
          </div>
          <div class="mcsh-dbq-composer-actions">
            <span class="mcsh-dbq-composer-hint">
              <kbd>↵</kbd> ${tt('databases.queryToRun')}
              <kbd>⇧↵</kbd> ${tt('databases.queryNewLine')}
            </span>
            <button
              type="button"
              class="mcsh-btn mcsh-btn-accent mcsh-btn--sm mcsh-dbq-run"
              disabled=${busy || !ready || !sql.trim()}
              title=${chord}
              onClick=${() => run()}
            >
              ${busy
                ? html`<${Icon} name="refresh-cw" size=${14} class="mcsh-db-spin" />`
                : html`<${Icon} name="send" size=${14} />`}
              <span class="mcsh-dbq-run__label">
                <span aria-hidden="true">${tt('databases.queryRunning')}</span>
                <span>${busy ? tt('databases.queryRunning') : tt('databases.queryRun')}</span>
              </span>
            </button>
          </div>
        </div>
      </section>
    </div>
  `;
}
