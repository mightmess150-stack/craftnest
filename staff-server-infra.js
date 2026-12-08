/**
 * Infrastructure tab on the staff server page: where the server runs, what
 * it may use (and how much of that is in use, when the node answers) and,
 * for a server that will not install, what the install script said and a
 * button to run it again.
 *
 * The customer presentation hides a free server's endpoint behind the hosted
 * address; the `infrastructure` block the staff route adds is the real one.
 *
 * The limits panel meters live use from `GET …/resources` (the Wings reading,
 * relayed) and asks again every ten seconds while the tab is open and the
 * window is in front, so a memory figure is never minutes old. While the node
 * is down (`outage.active`) the tab asks it nothing, on opening or on the
 * timer, and the Node fact says where the node stands.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { SkeletonRows } from './skeleton.js';
import {
  Button, Callout, CopyText, Facts, IconButton, Inline, Link, LoadError, Meter, Panel, StatusPill, ago, bytes, describe, duration, useLoad, useStaffConfirm, when,
} from './staff-ui.js';
import { isNodeUnreachable, outageActive, outageOf, outagePill, outageSentence } from '../lib/staff-node-outage.js';
import { mib } from '../lib/staff-columns.js';

const html = htm.bind(h);

/** How often the tab asks the node for live use. */
const RESOURCES_POLL_MS = 10_000;

/** Wings' reading as the API relays it (`utilization`) or as the customer panel's fixtures shape it (`resources`), flattened. */
export function liveUse(data) {
  if (!data || typeof data !== 'object') return {};
  const use = data.utilization || data.resources || (('memory_bytes' in data) ? data : null) || {};
  return { ...use, state: data.state || data.current_state || use.state || '' };
}

function LogBlock({ title, lines, empty, outcome }) {
  return html`
    <div class="mcsh-staff-log">
      <div class="mcsh-staff-log__head">
        <strong>${title}</strong>
        ${outcome && html`<${StatusPill} status=${outcome === 'success' ? 'completed' : outcome} size="sm" />`}
        <span class="mcsh-quiet mcsh-xs">${lines?.length ? `${lines.length} line${lines.length === 1 ? '' : 's'}` : ''}</span>
      </div>
      ${lines?.length
        ? html`<pre class="mcsh-staff-log__body">${lines.join('\n')}</pre>`
        : html`<p class="mcsh-quiet mcsh-sm">${empty}</p>`}
    </div>
  `;
}

/** A limit with how much of it is in use: "5.2 GB of 8 GB" over a meter, or the bare limit before the node has answered. */
function usage(used, limitMb, unit = 'bytes') {
  const limit = Number(limitMb);
  // A percent limit standing alone is a percent, never a size.
  const shownLimit = unit === 'bytes' ? mib(limitMb) : `${limitMb}%`;
  if (used == null || !Number.isFinite(limit) || limit <= 0) return shownLimit;
  const limitBytes = unit === 'bytes' ? limit * 1024 * 1024 : limit;
  const text = unit === 'bytes' ? `${bytes(used)} of ${shownLimit}` : `${Math.round(used)}% of ${limit}%`;
  return html`
    <span class="mcsh-staff-fact__value">${text}</span>
    <${Meter} value=${used} max=${limitBytes} label=${text} />
  `;
}

/** What a perk key means to staff; an unknown key shows as it is. */
const BOOST_PERK_WORDS = {
  ad_free: 'no "Hosted by" chat message',
  queue_priority: 'first in the start queue',
  schedules: 'schedules',
  snapshot_download: 'snapshot download',
  keep_world: 'kept through inactivity',
  auto_backups: 'daily automatic backups',
  badge: 'Boosted badge',
};

const plural = (n, word) => `${n} ${word}${Number(n) === 1 ? '' : 's'}`;

/** `+1.5 GB RAM, +100% CPU (1 vCPU), 20 min idle wait, …`: what a boost level adds on top of the plan. */
function boostAdds(perks, free) {
  if (!perks) return '';
  const parts = [];
  if (Number(perks.memory_mb) > 0) parts.push(`+${mib(perks.memory_mb)} RAM`);
  if (Number(perks.cpu_percent) > 0) parts.push(`+${perks.cpu_percent}% CPU (${+(perks.cpu_percent / 100).toFixed(2)} vCPU)`);
  if (Number(perks.disk_mb) > 0) parts.push(`+${mib(perks.disk_mb)} disk`);
  if (free && Number(perks.idle_minutes) > 0) parts.push(`${perks.idle_minutes} min idle wait`);
  if (!free && Number(perks.ports) > 0) parts.push(`+${plural(perks.ports, 'port')}`);
  if (Number(perks.databases) > 0) parts.push(`+${plural(perks.databases, 'database')}`);
  for (const key of perks.perks || []) parts.push(BOOST_PERK_WORDS[key] || key);
  return parts.join(', ');
}

/** The sentence a limit's help gains when part of it comes from a boost; '' when none does. */
function boostIncluded(extra, base, show) {
  if (!(Number(extra) > 0)) return '';
  return `Includes +${show(extra)} from the boost${Number(base) > 0 ? `; the plan's own figure is ${show(base)}` : ''}. `;
}

/** The boost rows of the Limits panel: the level and what it adds, or for a brand with no ladder the one partner RAM boost. */
function boostFacts(server, boost) {
  const boosts = server?.boosts || null;
  const ladder = boosts && (Array.isArray(boosts.levels) || Number(boosts.max_level) > 1);
  if (ladder) {
    const level = Number(boosts.level) || 0;
    if (level <= 0) return [];
    const free = boosts.ladder !== 'paid';
    const partner = boosts.partner_name || 'the partner';
    const count = boosts.active_boosts?.length ?? boosts.active;
    const adds = boostAdds(boosts.perks, free);
    return [
      {
        label: 'Boost level',
        value: `Level ${level} of ${boosts.max_level}, ${free ? 'free' : 'paid'} ladder`,
        help: `${count != null ? `${plural(count, 'active boost')} from ${partner}` : `Boosts from ${partner}`}. Each boost lifts the server one level.`,
      },
      adds && { label: 'Boost adds', value: adds, help: 'On top of the plan. 100% CPU is one vCPU.' },
      boosts.expires_at && { label: 'Level drops', value: when(boosts.expires_at), help: 'When the earliest active boost ends, the level falls by one unless a new boost comes in.' },
    ];
  }
  if (!boost) return [];
  return [{
    label: 'Partner boost',
    value: `+${mib(boost.memory_mb)} from ${boost.source_name || 'a partner'}${boost.expires_at ? ` until ${when(boost.expires_at)}` : ''}`,
    help: `Included in Memory. The plan's own figure is ${mib(boost.base_memory_mb)}; the customer raises the Java memory slider to use the rest, and it applies on the next restart.`,
  }];
}

export function StaffInfrastructure({ uuid, server, canWrite, onChanged }) {
  const infra = server?.infrastructure || {};
  const failed = String(server?.status || '') === 'install_failed';
  const [showLog, setShowLog] = useState(failed);
  const [busy, setBusy] = useState(false);
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const log = useLoad(() => (showLog ? staffApi.get(`staff/servers/${uuid}/install-log`) : Promise.resolve(null)), [uuid, showLog]);
  // Live use from the node; a server that is off or unreachable answers nothing, and the limits stand alone.
  // While the node is down nothing is asked, on opening or on the timer. A 503 that says the node did not
  // answer (`node_unreachable`) stops the asking too, until the record says the node is back.
  const nodeDown = outageActive(server);
  const nodeSilent = Boolean(outageOf(server));
  const nodePill = outagePill(server);
  const [refused, setRefused] = useState(false);
  useEffect(() => { setRefused(false); }, [uuid, nodeSilent]);
  const resting = nodeDown || refused;
  const live = useLoad(() => staffApi.get(`staff/servers/${uuid}/resources`).catch((err) => {
    if (isNodeUnreachable(err)) setRefused(true);
    return null;
  }), [uuid], { enabled: !resting });
  const [liveAt, setLiveAt] = useState(null);
  useEffect(() => { if (!live.loading) setLiveAt(new Date()); }, [live.loading, live.data]);
  // The poll's answer carries `outage` too. When it says the node went down after the record was read, or the
  // node refused the call, the record is read again (from the database) and the page shows the outage.
  const news = (outageActive(live.data) && !nodeDown) || (refused && !nodeSilent);
  useEffect(() => { if (news) onChanged?.(); }, [news, live.data]);
  // Ask again on a timer while the tab is open; a hidden window waits for its next look.
  const reloadLive = useRef(live.reload);
  reloadLive.current = live.reload;
  useEffect(() => {
    if (resting) return undefined;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') reloadLive.current();
    }, RESOURCES_POLL_MS);
    return () => clearInterval(timer);
  }, [uuid, resting]);
  // A reading from before the outage is not shown as live use.
  const use = nodeDown ? {} : liveUse(live.data);
  const serverName = server?.name || server?.hostname || 'the server';
  const boost = server?.memory_boost && Number(server.memory_boost.memory_mb) > 0 ? server.memory_boost : null;
  const boostMemory = Number(server?.boost_memory_mb ?? boost?.memory_mb) || 0;
  const memoryHelp = boostMemory > 0
    ? `${boostIncluded(boostMemory, server?.base_memory_mb ?? boost?.base_memory_mb, mib)}The customer raises the Java memory slider to use the rest, and it applies on the next restart.`
    : undefined;

  const retry = async () => {
    const ok = await confirm({
      title: 'Run the install again?',
      body: html`<p>The node runs the install script once more on the same disk; nothing the customer uploaded is removed. ${serverName} stays offline until it finishes.</p>`,
      confirmLabel: 'Retry install',
      icon: 'refresh-cw',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await staffApi.post(`staff/servers/${uuid}/retry-install`);
      showToast(`Install of ${serverName} queued again`);
      onChanged?.();
      log.reload();
    } catch (err) {
      showToast(`Could not retry the install of ${serverName} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const logPanel = html`
    <${Panel} icon="terminal" title="Install log" subtitle="What the install script printed, and what the node streamed while it ran"
      action=${showLog
        ? html`<${IconButton} icon="refresh-cw" label="Reload the log" loading=${log.loading} onClick=${log.reload} />`
        : html`<${Button} size="sm" icon="eye" onClick=${() => setShowLog(true)}>Load the log<//>`}
    >
      ${!showLog && html`<p class="mcsh-quiet mcsh-sm">Read from the node when you ask for it. A finished install deletes its script log, so an empty one is the normal case for a running server.</p>`}
      ${log.error && html`<${LoadError} message=${log.error} onRetry=${log.reload} />`}
      ${showLog && log.loading && !log.data && html`<${SkeletonRows} rows=${5} height="1.25rem" panel=${false} />`}
      ${log.data && html`
        <div class="mcsh-stack">
          ${log.data.recorded_verdict && html`<${Callout} tone=${log.data.recorded_outcome === 'failed' ? 'warn' : 'info'} compact=${true} title="The node's verdict">${log.data.recorded_verdict}<//>`}
          <${LogBlock} title="Script log" lines=${log.data.script_log} empty=${log.data.script_log_unavailable ? `Not on the disk (${log.data.script_log_unavailable})` : 'Not on the disk, because a finished install removes it'} />
          <${LogBlock} title="Recorded output" lines=${log.data.recorded_output} outcome=${log.data.recorded_outcome} empty="Nothing was recorded from the node for the last install" />
          ${log.data.recorded_at && html`<span class="mcsh-quiet mcsh-xs">Recorded ${when(log.data.recorded_at)}${log.data.install?.attempts > 1 ? ` · ${log.data.install.attempts} attempts` : ''}</span>`}
        </div>
      `}
    <//>
  `;

  // Worst first: a failed install leads with its log; otherwise the facts do and the log waits at the end.
  return html`
    <div class="mcsh-stack">
      ${failed && html`
        <${Callout} tone="danger" title="The install failed"
          actions=${canWrite && html`<${Button} size="sm" variant="accent" icon="refresh-cw" loading=${busy} onClick=${retry}>Retry install…<//>`}>
          ${infra.last_error || 'The install script did not finish.'}${infra.last_error_at ? html` <span class="mcsh-quiet">(${when(infra.last_error_at)})</span>` : ''}
        <//>
      `}
      ${failed && logPanel}

      <div class="mcsh-staff-grid mcsh-staff-grid--pair">
        <div class="mcsh-stack">
          <${Panel} icon="server" title="Where it runs">
            <${Facts} cols=${1} layout="rows" truncate=${true} items=${[
              {
                label: 'Node',
                value: nodePill
                  ? html`<${Inline}>${infra.node_name || '—'}<${StatusPill} status=${nodePill.status} label=${nodePill.label} size="sm" title=${outageSentence(server)} /><//>`
                  : infra.node_name || '—',
                title: nodePill ? outageSentence(server) : undefined,
                help: 'The machine the server runs on; what the node filter on the Servers list matches.',
              },
              { label: 'Location', value: infra.location ? `${infra.location}${infra.location_country_code ? ` · ${infra.location_country_code}` : ''}` : '—' },
              { label: 'Address', value: infra.address ? html`<${CopyText} value=${infra.address} label="Copy address" />` : '—', help: 'The IP and port the server listens on; a free server\'s players use the join address instead.' },
              server?.join_address ? { label: 'Join address', value: html`<${CopyText} value=${server.join_address} label="Copy join address" />` } : null,
              { label: 'Image', value: infra.docker_image || '—', mono: true, copy: Boolean(infra.docker_image), help: 'The container image the runtime comes from; the Startup tab picks it.' },
              { label: 'Template', value: infra.template_name || '—' },
              { label: 'Sleep policy', value: infra.sleep_policy && infra.sleep_policy !== 'none' ? html`<${StatusPill} status=${infra.sleep_policy === 'free' ? 'sleeping' : infra.sleep_policy} label=${infra.sleep_policy === 'free' ? 'Free plan: sleeps when idle' : undefined} size="sm" />` : 'Never sleeps' },
            ]} />
          <//>
          <${Panel} icon="clock" title="Lifecycle">
            <${Facts} cols=${1} layout="rows" items=${[
              { label: 'Created', value: when(infra.created_at) },
              { label: 'Installed', value: infra.installed_at ? when(infra.installed_at) : html`<span class="mcsh-quiet">Not yet</span>` },
              { label: 'Order', value: server?.org_service_id ? html`<${Link} class="mcsh-link" href=${`/staff/orders/${server.org_service_id}`}>#${server.org_service_id}<//>` : '—' },
            ]} />
          <//>
        </div>

        <${Panel} icon="sliders" title="Limits"
          subtitle=${use.memory_bytes != null
            ? `Allowed and in use · from the node every ${Math.round(RESOURCES_POLL_MS / 1000)} s${liveAt ? `, last ${ago(liveAt)}` : ''}`
            : nodeDown ? 'What the server may use · live use is not read while the node is down'
              : live.loading && !liveAt ? 'What the server may use' : 'What the server may use · the node is not reporting live use'}>
          <${Facts} cols=${2} items=${[
            { label: 'Memory', value: usage(use.memory_bytes, infra.memory_mb), help: memoryHelp },
            ...boostFacts(server, boost),
            { label: 'Disk', value: usage(use.disk_bytes, infra.disk_mb), help: boostIncluded(server?.boost_disk_mb, server?.base_disk_mb, mib).trim() || undefined },
            { label: 'CPU', value: infra.cpu_percent ? usage(use.cpu_absolute, infra.cpu_percent, 'percent') : '—', help: `${boostIncluded(server?.boost_cpu_percent, server?.base_cpu_percent, (v) => `${v}%`)}100% is one core.` },
            { label: 'Swap', value: infra.swap_mb == null ? '—' : infra.swap_mb === 0 ? 'None' : mib(infra.swap_mb) },
            { label: 'Ports', value: infra.allocation_limit ?? '—' },
            { label: 'Databases', value: infra.database_limit ?? '—' },
            { label: 'Backups', value: infra.backup_limit ?? '—' },
            { label: 'Disk priority', value: infra.io_weight ?? '—', help: 'The IO weight against the other servers on the node, 10–1000.' },
            use.uptime != null && { label: 'Process up', value: Number(use.uptime) > 0 ? duration(Number(use.uptime) / 1000) : html`<span class="mcsh-quiet">Not running</span>`, help: 'How long the current process has been up, by the node\'s clock.' },
            (use.network_rx_bytes != null || use.network_tx_bytes != null) && { label: 'Network', value: `${bytes(use.network_rx_bytes)} in · ${bytes(use.network_tx_bytes)} out`, help: 'Since the process started.' },
          ]} />
        <//>
      </div>

      ${!failed && logPanel}
      ${confirmModal}
    </div>
  `;
}
