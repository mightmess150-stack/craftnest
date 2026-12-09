/**
 * The Servers list's reading cells (Status, Players, Uptime and the three
 * usage figures), rendered on the staff kit the way the platform admin
 * console's Container Apps list renders them.
 *
 *   ● Running                2        3d 4h     22 / 200%
 *   seen 0s ago · live                          ▬▬▬
 *
 * Status is two facts, never one: the lifecycle column when it forbids
 * running (installing, install failed, transferring, suspended), else the
 * daemon's power state as last recorded with the reading's age and author
 * beneath it. Players is everyone on the server: those the game proxies
 * count behind the join address and those who joined at its address and
 * port. Uptime is how long the process has been up, only while it is.
 * A server on a node that is down shows the node's pill where the power
 * state would be, with since when under it, and no uptime: nobody knows what
 * the server is doing (`lib/staff-node-outage.js` has the words).
 * Each usage cell is what is in use against the limit over a thin meter,
 * amber from 80% of the limit and red from 95%; before a reading the limit
 * stands alone, faint, over an empty meter. The arithmetic and the words are
 * `lib/staff-fleet-live.js`; this module only draws them.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { Meter, RowSub, StatusPill, cx, num, when } from './staff-ui.js';
import {
  deriveServerState, fmtCpuPair, fmtPair, lifecycleBlocking, pillStatus, playersValue, readingLine, readingSentence,
  share, uptimeSeconds, uptimeSince, usageLimits, usageProvenance, usageTone,
} from '../lib/staff-fleet-live.js';
import { outageActive, outageRow } from '../lib/staff-node-outage.js';

const html = htm.bind(h);

const DASH = '\u2014';

/**
 * The lifecycle pill when it forbids running, else the recorded power state
 * with the reading's age under it. `beside` sits in the pill's row (the
 * Locked pill); `note` = `{ text, title, late }` is one more line, the fact
 * the platform's row does not carry (a deletion date).
 *
 * A node that is down says nothing about its servers, so its pill ("Node
 * down") stands where the power state would and "for 14m" where the
 * reading's age would. The lifecycle is the database's word and stays, with
 * "Node down" as the line under it. While the platform is still checking the
 * node, the power state stays and "Node unreachable" takes the reading's
 * line, which would only say the reading is getting old; the tooltip keeps
 * the reading's age. Every one of these is a line or a pill of the cell's
 * usual width: the widest sets the column's.
 */
export function PowerCell({ server, beside, note }) {
  const derived = deriveServerState({ server });
  const lifecycle = derived.kind === 'lifecycle' || lifecycleBlocking(server?.status);
  const outage = outageRow(server);
  const down = Boolean(outage?.active);
  const status = lifecycle ? server.status : pillStatus(derived);
  const title = lifecycle
    ? (server.status === 'install_failed' && server.last_error ? server.last_error : undefined)
    : readingSentence(derived);
  const pill = down && !lifecycle
    ? html`<${StatusPill} status=${outage.pill.status} label=${outage.pill.label} title=${outage.title} />`
    : html`<${StatusPill} status=${status} title=${title} />`;
  return html`
    <span class="mcsh-staff-cell" data-power-kind=${derived.kind} data-node-outage=${outage ? (down ? 'active' : 'checking') : undefined}>
      ${beside ? html`<span class="mcsh-staff-inline">${pill}${beside}</span>` : pill}
      ${!lifecycle && !outage && html`<${RowSub} title=${readingSentence(derived)}><span class=${cx(derived.stale && 'mcsh-warn-text')}>${readingLine(derived)}</span><//>`}
      ${outage && html`<${RowSub} title=${down || lifecycle ? outage.title : `${outage.title} ${readingSentence(derived)}`}>${down && lifecycle ? outage.pill.label : outage.note}<//>`}
      ${note && note.text && html`<${RowSub} title=${note.title || note.text}><span class=${cx(note.late && 'mcsh-staff-late')}>${note.text}</span><//>`}
    </span>
  `;
}

const PLAYERS_TITLE = 'Players on the server right now, through the join address or at its address and port.';

/**
 * How many are on: a number when the fleet knows, a faint zero when it knows
 * nobody is, a dash when it cannot say, and nothing to ask for a server whose
 * lifecycle forbids running.
 */
export function PlayersCell({ server }) {
  if (lifecycleBlocking(server?.status)) return html`<span class="mcsh-quiet" aria-label="Not running">${DASH}</span>`;
  const n = playersValue(server);
  if (n == null) return html`<span class="mcsh-quiet" title="No count: no join address or no proxy reporting, and nobody connected at its address and port.">${DASH}</span>`;
  const title = `${num(n)} ${n === 1 ? 'player' : 'players'} · ${PLAYERS_TITLE}`;
  if (n === 0) return html`<span class="mcsh-quiet" title=${title}>0</span>`;
  return html`<strong class="mcsh-staff-players" title=${title}>${num(n)}</strong>`;
}

/**
 * Seconds → "3d 4h", "12h 5m", "45m", "<1m": the two largest units that are
 * not zero, so a column of them stays a few characters wide. The kit's
 * `duration` rounds to one unit, which is right for a queue and too coarse
 * for an uptime; the platform's list spells these the same way.
 */
export function uptimeText(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return DASH;
  const s = Math.floor(n);
  if (s < 60) return '<1m';
  const d = Math.floor(s / 86400);
  const hrs = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return hrs ? `${d}d ${hrs}h` : `${d}d`;
  if (hrs > 0) return m ? `${hrs}h ${m}m` : `${hrs}h`;
  return `${m}m`;
}

/** How long the process has been up, or a dash when it is not running or nothing has read it. */
export function UptimeCell({ server }) {
  const up = uptimeSeconds(server);
  if (up == null) {
    const why = outageActive(server) ? 'Not known while the node is down'
      : lifecycleBlocking(server?.status) || deriveServerState({ server }).state !== 'running' ? 'Not running'
        : 'No uptime reading yet';
    return html`<span class="mcsh-quiet" title=${why}>${DASH}</span>`;
  }
  const since = uptimeSince(server);
  const title = `Up ${uptimeText(up)}${since ? ` · since ${when(since)}` : ''}, by the node\u2019s clock at its last reading`;
  return html`<span class="mcsh-staff-uptime" title=${title}>${uptimeText(up)}</span>`;
}

const METRICS = {
  cpu: { label: 'CPU', used: (u) => u?.cpu_percent, limit: (l) => l.cpu, fmt: fmtCpuPair, unit: ' of one core' },
  memory: { label: 'RAM', used: (u) => u?.memory_bytes, limit: (l) => l.memory, fmt: fmtPair, unit: '' },
  disk: { label: 'Disk', used: (u) => u?.disk_bytes, limit: (l) => l.disk, fmt: fmtPair, unit: '' },
};

/**
 * One usage figure (`metric` cpu · memory · disk) as "used / limit" over a
 * meter. `server.usage` is the API's block (`cpu_percent` against
 * `cpu_limit_percent`, `memory_bytes` / `memory_limit_bytes`, `disk_bytes` /
 * `disk_limit_bytes`, `source`, `age_seconds`); the limit falls back to the
 * row's own `cpu_percent`, `memory_mb`, `disk_mb`. `note` is one more clause
 * for the tooltip (the sweep's hourly CPU average).
 */
export function UsageCell({ server, metric = 'cpu', note = '' }) {
  const spec = METRICS[metric] || METRICS.cpu;
  const usage = server?.usage && typeof server.usage === 'object' ? server.usage : null;
  const limit = spec.limit(usageLimits(server));
  const used = spec.used(usage);
  const text = spec.fmt(used, limit);
  const pct = usage ? share(used, limit) : null;
  const title = [`${spec.label}: ${text}${spec.unit}`, usageProvenance(usage), note].filter(Boolean).join(' · ');
  // The figure is small type, as on the platform's row: three of these sit
  // side by side, and the meter under each has a floor of its own.
  return html`
    <span class=${cx('mcsh-staff-cell', 'mcsh-staff-cell--right', 'mcsh-staff-usage', !usage && 'is-unread')} data-usage-source=${usage?.source || 'none'} title=${title}>
      <span class=${cx('mcsh-xs', 'mcsh-staff-usage__value', !usage && 'mcsh-quiet')}>${text}</span>
      <${Meter} value=${pct == null ? 0 : pct} warn=${80} danger=${95} tone=${usageTone(pct)} label=${`${spec.label} in use`} />
    </span>
  `;
}
