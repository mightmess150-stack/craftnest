/**
 * A log a customer shared into a ticket, read in the console: line numbers,
 * errors and warnings picked out, a search that steps between matches, and
 * the first error one click away. A Minecraft log is read looking for the one
 * line that matters; this is that without a download and a text editor.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { ORG_SLUG } from '../api.js';
import { getStaffToken } from '../staff-auth.js';
import { downloadWithToken } from './staff-invoice-actions.js';
import { SkeletonRows } from './skeleton.js';
import { Button, IconButton, LoadError, SearchField, StaffModal, cx, describe } from './staff-ui.js';

const html = htm.bind(h);

/** A shared text file the viewer opens rather than downloads. */
export function isLogFile(attachment) {
  const name = String(attachment?.file_name || attachment?.filename || '').toLowerCase();
  return name.endsWith('.log') || (String(attachment?.mime_type || '') === 'text/plain' && name.endsWith('.txt'));
}

/** Where a line sits: the error a crash starts from, a warning, or ordinary output. */
export function levelOf(line) {
  if (/\/(ERROR|FATAL|SEVERE)\]|\b(ERROR|FATAL|SEVERE)\b|Exception|^Caused by:|^\s+at [\w$.]+\(/.test(line)) return 'error';
  if (/\/WARN\]|\bWARN(ING)?\b/.test(line)) return 'warn';
  return '';
}

async function fetchText(path) {
  const res = await fetch(`/api/v1/orgs/${ORG_SLUG}/${path}`, {
    headers: { Authorization: `Bearer ${getStaffToken()}`, 'Cache-Control': 'no-cache' },
    cache: 'no-store',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail?.message || err.detail || `Could not open the log (${res.status})`);
  }
  return res.text();
}

export function LogViewer({ path, fileName, onClose }) {
  const [text, setText] = useState(null);
  const [error, setError] = useState('');
  const [needle, setNeedle] = useState('');
  const [hit, setHit] = useState(0);
  const boxRef = useRef(null);

  useEffect(() => {
    let alive = true;
    setText(null);
    setError('');
    fetchText(path).then((body) => { if (alive) setText(body); }).catch((err) => { if (alive) setError(describe(err)); });
    return () => { alive = false; };
  }, [path]);

  const lines = useMemo(() => (text == null ? [] : text.replace(/\n$/, '').split(/\r?\n/)), [text]);
  const levels = useMemo(() => lines.map(levelOf), [lines]);
  const firstError = levels.indexOf('error');
  const counts = useMemo(() => ({
    errors: levels.filter((l) => l === 'error').length,
    warnings: levels.filter((l) => l === 'warn').length,
  }), [levels]);
  const matches = useMemo(() => {
    const n = needle.trim().toLowerCase();
    if (!n) return [];
    const out = [];
    lines.forEach((line, i) => { if (line.toLowerCase().includes(n)) out.push(i); });
    return out;
  }, [lines, needle]);
  const matched = useMemo(() => new Set(matches), [matches]);
  const current = matches.length ? matches[hit % matches.length] : -1;

  const jump = (i) => boxRef.current?.querySelector(`[data-line="${i}"]`)?.scrollIntoView({ block: 'center' });
  useEffect(() => { if (current >= 0) jump(current); }, [current]);

  const subtitle = text == null
    ? (error ? 'Could not be opened' : undefined)
    : `${lines.length.toLocaleString()} line${lines.length === 1 ? '' : 's'} · ${counts.errors} error line${counts.errors === 1 ? '' : 's'} · ${counts.warnings} warning${counts.warnings === 1 ? '' : 's'}`;

  return html`
    <${StaffModal} title=${fileName} subtitle=${subtitle} icon="file-text" size="xl" onClose=${onClose}
      footer=${html`
        <${Button} icon="download" onClick=${() => downloadWithToken(path, fileName)}>Download<//>
        <${Button} variant="accent" onClick=${onClose}>Close<//>
      `}
    >
      <div class="mcsh-staff-logview">
        <div class="mcsh-staff-logview__bar">
          <${SearchField} size="sm" value=${needle} onChange=${(v) => { setNeedle(v); setHit(0); }} placeholder="Find in the log" ariaLabel="Find in the log" />
          ${needle.trim() && html`<span class="mcsh-quiet mcsh-xs">${matches.length ? `${(hit % matches.length) + 1} of ${matches.length}` : 'No match'}</span>`}
          ${matches.length > 1 && html`<${IconButton} icon="chevron-down" label="Next match" variant="ghost" onClick=${() => setHit((n) => n + 1)} />`}
          ${firstError >= 0 && html`<${Button} size="sm" variant="outline" icon="alert-triangle" onClick=${() => jump(firstError)}>First error<//>`}
        </div>
        ${error && html`<${LoadError} message=${error} />`}
        ${text == null && !error && html`<${SkeletonRows} rows=${8} height="1.25rem" panel=${false} />`}
        <ol class="mcsh-staff-logview__lines" ref=${boxRef} aria-label=${fileName} hidden=${text == null}>
          ${lines.map((line, i) => html`
            <li key=${i} data-line=${i} class=${cx(levels[i] && `is-${levels[i]}`, matched.has(i) && 'is-match', i === current && 'is-current')}>
              <span class="mcsh-staff-logview__no" aria-hidden="true">${i + 1}</span><code>${line || ' '}</code>
            </li>`)}
        </ol>
      </div>
    <//>
  `;
}
