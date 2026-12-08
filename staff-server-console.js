/**
 * The live console on the staff server page.
 *
 * The same socket the customer's console uses (`lib/console-socket.js`), with
 * the staff ticket route handing out the connection. Lines render through the
 * same ANSI painter, so what staff see is what the customer sees; commands go
 * down the socket and are queued while it reconnects. The widget sits in a
 * flush panel: the connection state is a pill in its bar, the live figures
 * sit under it, and the two actions (copy the log, reconnect) are buttons.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { MAX_LINES, openConsole } from '../lib/console-socket.js';
import { renderConsoleLine, stripAnsi } from '../lib/console-ansi.js';
import { useFollowLog } from '../lib/console-follow.js';
import { bytes } from '../lib/format.js';
import { Spinner } from './ui.js';
import { showToast } from './toast.js';
import { Button, Panel, StatusPill, cx, describe } from './staff-ui.js';
import { outageConsole, outagePill, outageReason } from '../lib/staff-node-outage.js';

const html = htm.bind(h);

const HISTORY_MAX = 50;

export function useStaffConsole(uuid, { onStatus } = {}) {
  const [lines, setLines] = useState([]);
  const [phase, setPhase] = useState('connecting');
  const [stats, setStats] = useState(null);
  const [status, setStatus] = useState('');
  const ref = useRef(null);

  useEffect(() => {
    setLines([]);
    setStats(null);
    const session = openConsole({
      getTicket: () => staffApi.get(`staff/servers/${uuid}/websocket`),
      onLines: (next) => setLines((prev) => {
        const merged = prev.concat(next);
        return merged.length > MAX_LINES ? merged.slice(merged.length - MAX_LINES) : merged;
      }),
      onStatus: (s) => { setStatus(s); onStatus?.(s); },
      onStats: setStats,
      onPhase: (next) => setPhase(next),
    });
    ref.current = session;
    return () => { session.close(); ref.current = null; };
  }, [uuid]);

  return {
    lines,
    phase,
    stats,
    status,
    command: (line) => ref.current?.command(line) ?? false,
    power: (signal) => ref.current?.power(signal) ?? false,
    reconnect: () => ref.current?.reconnect(),
  };
}

function statValue(stats, key) {
  const u = stats?.utilization || stats || {};
  return u[key];
}

export function LiveStats({ stats, server, class: cls = '' }) {
  if (!stats) return null;
  const cpu = statValue(stats, 'cpu_absolute');
  const mem = statValue(stats, 'memory_bytes');
  const memLimit = statValue(stats, 'memory_limit_bytes') || (server?.memory_mb ? server.memory_mb * 1024 * 1024 : null);
  const disk = statValue(stats, 'disk_bytes');
  const uptime = statValue(stats, 'uptime');
  return html`
    <div class=${cx('mcsh-staff-live', cls)}>
      <span title="CPU"><${Icon} name="cpu" size=${13} />${cpu != null ? `${Number(cpu).toFixed(1)}%` : '—'}</span>
      <span title="Memory"><${Icon} name="memory" size=${13} />${mem != null ? bytes(mem) : '—'}${memLimit ? html`<em> / ${bytes(memLimit)}</em>` : ''}</span>
      <span title="Disk"><${Icon} name="hard-drive" size=${13} />${disk != null ? bytes(disk) : '—'}</span>
      ${uptime ? html`<span title="Up for"><${Icon} name="clock" size=${13} />${upFor(uptime)}</span>` : ''}
    </div>
  `;
}

function upFor(ms) {
  const s = Math.floor(Number(ms) / 1000);
  if (!Number.isFinite(s) || s <= 0) return '—';
  const d = Math.floor(s / 86400);
  const hrs = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${hrs}h`;
  if (hrs) return `${hrs}h ${m}m`;
  return `${m}m`;
}

/** The socket's phase as a pill: tone from the status table, text in plain words. */
const PHASES = {
  connected: { status: 'online', label: 'Connected' },
  connecting: { status: 'pending', label: 'Connecting…' },
  reconnecting: { status: 'pending', label: 'Reconnecting…' },
  paused: { status: 'paused', label: 'Paused' },
  idle: { status: 'closed', label: 'Idle' },
  ended: { status: 'closed', label: 'Closed' },
  error: { status: 'failed', label: 'Unreachable' },
};

export function StaffConsole({ uuid, console: con, server, canWrite = true }) {
  const [command, setCommand] = useState('');
  const [history, setHistory] = useState([]);
  const [histIndex, setHistIndex] = useState(-1);
  const logRef = useRef(null);
  const inputRef = useRef(null);
  // The customer console's follow logic, for the same reasons: keyed on the
  // line count, the old effect stopped once the buffer was full, and a scroll
  // handler measuring after the fact read a burst as scrolling away.
  const follow = useFollowLog(logRef, con.lines);

  const visible = con.lines
    .map((line, index) => ({ line, index, plain: stripAnsi(line).trim() }))
    .filter((row) => row.plain);

  // While the node is down a command cannot reach the server by the socket or by HTTP, so the box is off and says why.
  const nodeOff = outageReason(server);

  const submit = async (e) => {
    e?.preventDefault();
    const line = command.trim();
    if (!line || nodeOff) return;
    setHistory((prev) => [line, ...prev.filter((c) => c !== line)].slice(0, HISTORY_MAX));
    setHistIndex(-1);
    setCommand('');
    follow.pin();
    if (!con.command(line)) {
      // The socket is gone for good: fall back to the HTTP route so the
      // command still lands.
      try {
        await staffApi.post(`staff/servers/${uuid}/command`, { command: line });
      } catch (err) {
        showToast(`Could not send the command to ${server?.name || 'the server'} · ${describe(err)}`, 'error');
      }
    }
  };

  const onKey = (e) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(histIndex + 1, history.length - 1);
      if (next >= 0 && history[next] != null) { setHistIndex(next); setCommand(history[next]); }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = histIndex - 1;
      setHistIndex(Math.max(-1, next));
      setCommand(next >= 0 ? history[next] : '');
    }
  };

  const copyLog = async () => {
    try {
      await navigator.clipboard.writeText(con.lines.map(stripAnsi).join('\n'));
      showToast(`Console of ${server?.name || 'the server'} copied`);
    } catch {
      showToast('Could not copy the console · the browser blocked the clipboard; select the text and copy it', 'error');
    }
  };

  const ended = con.phase === 'ended';
  const failed = con.phase === 'error';
  const connecting = con.phase === 'connecting' || con.phase === 'reconnecting';
  // While the node is down the console cannot open, and the socket only looks
  // again once a minute. The card says that in place of "Reconnecting…" and
  // offers no Reconnect, which could not help.
  const down = outageConsole(server);
  const overlay = Boolean(down) || (connecting && !visible.length) || ended || failed;
  const phase = (down && outagePill(server)) || PHASES[con.phase] || { status: con.phase, label: con.phase };

  return html`
    <${Panel} flush=${true} class="mcsh-staff-conpanel">
      <div class="mcsh-con-card mcsh-staff-con">
        <div class="mcsh-con-card__bar">
          <div class="mcsh-con-card__row">
            <div class="mcsh-con-card__title">
              <${Icon} name="terminal" size=${16} />
              <span>Console</span>
              <${StatusPill} status=${phase.status} label=${phase.label} size="sm" title=${down ? down.body : `Socket ${con.phase}`} />
              ${con.status && html`<${StatusPill} status=${con.status} size="sm" title="What the node reports" />`}
            </div>
            <div class="mcsh-con-tools">
              ${!down && (ended || failed) && html`<${Button} size="sm" variant="accent" icon="rotate-cw" onClick=${() => con.reconnect?.()}>Reconnect<//>`}
              <${Button} size="sm" icon="copy" disabled=${!visible.length} title="Copy every line on screen" onClick=${copyLog}>Copy log<//>
            </div>
          </div>
          <${LiveStats} stats=${con.stats} server=${server} class="mcsh-mt-sm" />
        </div>
        <div class="mcsh-con-stage mcsh-staff-con__stage">
          <div class="mcsh-con-log" ref=${logRef} tabIndex=${0} onScroll=${follow.onScroll} onKeyDown=${follow.onKeyDown}>
            ${!visible.length && !overlay
              ? html`<div class="mcsh-con-empty"><${Icon} name="terminal" size=${40} /><p>No output yet</p><p class="mcsh-quiet">Lines appear as the server writes them.</p></div>`
              : visible.map((row) => html`<div key=${row.index} class="mcsh-con-log__line">${renderConsoleLine(row.line)}</div>`)}
            ${!follow.pinned && visible.length > 0 && html`
              <div class="mcsh-con-jump-anchor">
                <${Button} size="sm" variant="glass" class="mcsh-con-jump" icon="arrow-down" onClick=${follow.pin}>Jump to bottom<//>
              </div>
            `}
          </div>
          ${overlay && html`
            <div class="mcsh-con-overlay">
              ${down
                ? html`<span class="mcsh-con-overlay__mark is-bad"><${Icon} name="terminal" size=${24} /></span><p>${down.title}</p><p class="mcsh-quiet mcsh-sm">${down.body}</p>`
                : ended
                ? html`<span class="mcsh-con-overlay__mark is-bad"><${Icon} name="terminal" size=${24} /></span><p>Console closed</p><p class="mcsh-quiet mcsh-sm">The session ended or the server is not reachable from here. Checking again every minute.</p>
                    <${Button} variant="accent" size="sm" icon="rotate-cw" onClick=${() => con.reconnect?.()}>Reconnect<//>`
                : failed
                  ? html`<span class="mcsh-con-overlay__mark is-bad"><${Icon} name="terminal" size=${24} /></span><p>Could not reach the console</p><p class="mcsh-quiet mcsh-sm">Retrying. Power and one-shot commands still work.</p>
                    <${Button} variant="accent" size="sm" icon="rotate-cw" onClick=${() => con.reconnect?.()}>Reconnect<//>`
                  : html`<div class="mcsh-staff-wait mcsh-staff-wait--stack"><${Spinner} size=${28} /><p>${con.phase === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}</p></div>`}
            </div>
          `}
        </div>
        ${canWrite && html`
          <form class="mcsh-con-input" onSubmit=${submit}>
            <div class="mcsh-con-input__box">
              <span class="mcsh-con-input__prompt">${'>>'}</span>
              <input
                maxlength="1000"
                ref=${inputRef}
                class="mcsh-con-input__field"
                value=${command}
                placeholder=${nodeOff ? `${nodeOff}. Commands cannot reach the server.` : ended ? 'Commands still reach the server while the console is closed' : 'say Restarting in 5 minutes'}
                disabled=${Boolean(nodeOff)}
                title=${nodeOff || undefined}
                aria-label="Console command"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                onInput=${(e) => { setCommand(e.target.value); setHistIndex(-1); }}
                onKeyDown=${onKey}
              />
            </div>
          </form>
        `}
      </div>
    <//>
  `;
}

export { html };
