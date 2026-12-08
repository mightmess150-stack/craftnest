/**
 * One server, as staff see it. It has the customer's dashboard tabs
 * (console, files, network, databases, snapshots, schedules, software,
 * startup, users, settings) on the staff shell, through the staff routes,
 * with every change audited. It adds what the customer never sees: where it
 * runs and the staff activity on it.
 *
 * The header carries the power buttons and, behind ⋯, the rarer things:
 * reinstall, suspend, heal a broken install, kill, open the customer's own
 * panel (read-only for support; an admin can open it able to change servers
 * too). A state that needs a person now (a failed install, a suspension, a
 * free server asleep) is one callout with the one action that answers it.
 *
 * A free server's sleep is read from the record's `sleep` view and, while a
 * start is queued or under way, from `GET …/sleep` every few seconds, so the
 * callout says where the server stands in the wake queue. An admin can kick a
 * start that is not moving (`wake-queue/kick`), which admits it past the
 * free-tier gate; the confirm says so.
 *
 * A node that is not answering leads the page (`lib/staff-node-outage.js`):
 * a callout names the node, since when, whether the platform team has been
 * alerted and the sentence the customer is shown. Once the outage is
 * confirmed, what needs the node (power, reinstall, heal, the wake queue) is
 * off with the reason, and the record is read again once a minute, from the
 * database, so the notice leaves when the node is back.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { SkeletonRows } from '../components/skeleton.js';
import { rememberRecord } from '../components/staff-palette.js';
import { can, needsRole, useMe } from '../lib/staff-view.js';
import {
  Button,
  Callout,
  CopyText,
  CustomerLink,
  LoadError,
  Menu,
  Panel,
  StaffPage,
  StatusPill,
  Tabs,
  ago,
  describe,
  duration,
  useLoad,
  usePoll,
  useStaffConfirm,
  useTab,
  when,
} from '../components/staff-ui.js';
import { StaffConsole, useStaffConsole } from '../components/staff-server-console.js';
import { StaffFiles } from '../components/staff-server-files.js';
import { StaffNetwork } from '../components/staff-server-network.js';
import { StaffDatabases } from '../components/staff-server-databases.js';
import { StaffSnapshots } from '../components/staff-server-snapshots.js';
import { StaffSchedules } from '../components/staff-server-schedules.js';
import { StaffSoftware } from '../components/staff-server-software.js';
import { StaffStartup } from '../components/staff-server-startup.js';
import { StaffUsers } from '../components/staff-server-users.js';
import { StaffSettings, reinstallQuestion } from '../components/staff-server-settings.js';
import { StaffInfrastructure } from '../components/staff-server-infra.js';
import { ActivityTable } from '../components/staff-activity-table.js';
import { changeSuspension } from '../components/staff-service-actions.js';
import { ImpersonateChooser } from '../components/staff-impersonate.js';
import { lifecycleBlocking } from '../lib/staff-fleet-live.js';
import { OUTAGE_RECHECK_MS, isNodeUnreachable, outageActive, outageNotice, outageOf, outagePill, outageReason } from '../lib/staff-node-outage.js';
import { grantMeta, mib } from '../lib/staff-columns.js';

const html = htm.bind(h);

// Twelve tabs: labels only, so the strip fits a 1440 screen without scrolling.
// The console's record order: the overview, the server's parts, then Settings
// (where the danger zone lives) and the activity table last.
const TABS = [
  { key: 'console', label: 'Console' },
  { key: 'files', label: 'Files' },
  { key: 'network', label: 'Network' },
  { key: 'databases', label: 'Databases' },
  { key: 'snapshots', label: 'Snapshots' },
  { key: 'schedules', label: 'Schedules' },
  { key: 'software', label: 'Software' },
  { key: 'startup', label: 'Startup' },
  { key: 'users', label: 'Users' },
  { key: 'infrastructure', label: 'Infrastructure' },
  { key: 'settings', label: 'Settings' },
  { key: 'activity', label: 'Activity' },
];

/** What Tier 2 sees of a server: the console to watch, and its logs. */
const WATCH_TABS = [
  { key: 'console', label: 'Console' },
  { key: 'files', label: 'Logs' },
];
/** The folders Tier 2 may read without being given access. */
const WATCH_ROOTS = ['/logs', '/crash-reports'];

/** The header shows the two a server in its state can take (Start when down; Restart and Stop when up); `kill` lives in the menu. */
const POWER = [
  { signal: 'start', label: 'Start', icon: 'play' },
  { signal: 'restart', label: 'Restart', icon: 'rotate-cw' },
  { signal: 'stop', label: 'Stop', icon: 'square' },
];

const RUNNING = ['running', 'online', 'starting'];
/** What the console reports when the process is down; only its live word disables a power button. */
const STOPPED = ['offline', 'stopped', 'exited'];
/** How often the page asks `…/sleep` while a free server's start is queued or under way. */
const SLEEP_POLL_MS = 5000;
/** The sleep view's phases that mean the server is down, and the status word each puts on the header pill. */
const DOZING = { asleep: 'sleeping', queued: 'queued', starting: 'starting' };

/** 1 → "1st", 2 → "2nd", 3 → "3rd", 11 → "11th"; anything else is "". */
export function ordinal(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1) return '';
  const tail = v % 100;
  const suffix = tail >= 11 && tail <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][v % 10] || 'th';
  return `${v}${suffix}`;
}

/**
 * The sleeping callout's title and sentence from the sleep view (`GET …/sleep`
 * or the record's `sleep`): why the server is down and where its start stands.
 */
export function sleepCopy(view, now = Date.now()) {
  const q = view?.queue || null;
  const phase = view?.phase;
  if (phase === 'queued' || phase === 'starting') {
    const place = q?.position != null ? `${ordinal(q.position)} in the wake queue${q.total ? ` of ${q.total}` : ''}` : 'in the wake queue';
    const body = [
      phase === 'starting'
        ? `The node is starting it${q?.starting_seconds != null ? `, ${duration(q.starting_seconds) || 'under a minute'} so far` : ''}`
        : `${Number(q?.ahead) > 0 ? `${q.ahead} ahead of it` : 'Next to start'}${q?.requested_at ? `, asked ${ago(q.requested_at, now)}` : q?.waiting_seconds != null ? `, waiting ${duration(q.waiting_seconds) || 'under a minute'}` : ''}${q?.source ? ` by ${String(q.source).replace(/_/g, ' ')}` : ''}`,
      q?.blocked && q.reason,
      Number(q?.attempts) > 1 && `${q.attempts} attempts`,
    ].filter(Boolean).join(' · ');
    return { title: phase === 'starting' ? 'Starting' : `Waking · ${place}`, body: `${body}.` };
  }
  if (q?.status === 'failed') {
    return {
      title: 'Stopped retrying',
      body: `Stopped retrying after ${q.failed_boots ?? 3} failed boots with the same error: ${q.reason || 'no reason recorded'}. The owner's Start, or a kick, tries again.`,
    };
  }
  const since = view?.last_player_at || view?.zero_player_since;
  const body = [
    since ? `Nobody has been on since ${ago(since, now)}` : 'A free server sleeps when nobody has joined for a while',
    view?.idle_timeout_seconds && `it sleeps after ${duration(view.idle_timeout_seconds)} idle`,
    view?.power?.observed_at && !view.power.stale && `seen off ${ago(view.power.observed_at, now)}`,
    view?.capacity_available === false && view.capacity_reason,
  ].filter(Boolean).join(' · ');
  return { title: 'Sleeping', body: `${body}. The next player, or Wake server, starts it.` };
}

/** What a kick did, from its `steps` and `started`, as the toast's sentence. */
export function kickSummary(out, name) {
  const steps = Array.isArray(out?.steps) ? out.steps : [];
  if (out?.started) return { text: `${name} sent to start ahead of the wake queue` };
  if (steps.includes('settled:running')) return { text: `${name} was already running; its queue row is settled` };
  if (steps.includes('daemon_still_starting')) return { text: `The node is already starting ${name}; nothing more was sent` };
  if (steps.includes('claim_lost')) return { text: `Another start claimed ${name} first; left to it` };
  if (steps.includes('start_refused')) return { text: `The node refused to start ${name}${out?.queue?.reason ? `: ${out.queue.reason}` : ''}`, tone: 'error' };
  return { text: `Wake queue kicked for ${name}${steps.length ? ` · ${steps.join(', ').replace(/_/g, ' ')}` : ''}` };
}

export function StaffServerPage({ uuid }) {
  const { data: server, error, loading, reload } = useLoad(() => staffApi.get(`staff/servers/${uuid}`), [uuid]);
  const me = useMe();
  const [tab, setTab] = useTab(TABS, 'console');
  const [busy, setBusy] = useState('');
  const [liveStatus, setLiveStatus] = useState('');
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const con = useStaffConsole(uuid, { onStatus: setLiveStatus });
  // Which kind of support session to open in the customer's panel, landing
  // on this server; the chooser posts staff/customers/${id}/impersonate itself.
  const [choosing, setChoosing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  useEffect(() => { if (server) setUpdatedAt(new Date()); }, [server]);
  // While the node is not answering, the record is read again once a minute. That read comes from the database
  // and never reaches the node, and it is what takes the notice away when the node is back.
  const nodeSilent = Boolean(outageOf(server));
  const reloadRecord = useRef(reload);
  reloadRecord.current = reload;
  useEffect(() => {
    if (!nodeSilent) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') reloadRecord.current();
    }, OUTAGE_RECHECK_MS);
    return () => clearInterval(timer);
  }, [uuid, nodeSilent]);

  const canWrite = can(me, 'support');
  const canDestroy = can(me, 'admin');
  // Tier 2 watches: the console without typing, and the logs. Everything
  // else on a customer's server is Tier 3's, or theirs to share in a ticket.
  const watchOnly = Boolean(me) && !canWrite;
  const tabs = watchOnly ? WATCH_TABS : TABS;
  const shownTab = tabs.some((t) => t.key === tab) ? tab : 'console';
  const name = server?.name || server?.hostname || uuid;

  // The free tier's sleep and wake-queue view. The record carries one; a
  // fresher answer from `…/sleep` (the poll below, or a wake's response)
  // stands in front of it until the record is reloaded.
  const [sleepFresh, setSleepFresh] = useState(null);
  useEffect(() => { setSleepFresh(null); }, [server]);
  const sleepView = sleepFresh || server?.sleep || null;
  const sleepPhase = sleepView?.policy === 'free' ? String(sleepView.phase || '') : '';
  const waking = sleepPhase === 'queued' || sleepPhase === 'starting';
  const parked = sleepView?.queue?.status === 'failed';
  // While a start is queued or under way the page follows it. The poll stops while the tab is hidden and asks
  // again when it is back; a failed ask leaves the last answer standing until the next one.
  const sleepPoll = usePoll(() => staffApi.get(`staff/servers/${uuid}/sleep`), { interval: SLEEP_POLL_MS, enabled: waking, key: `server:sleep:${uuid}` });
  // An answer kept from an earlier start says nothing about this one: only what is read from here on counts.
  const wakingSince = useRef(0);
  useEffect(() => { wakingSince.current = waking ? Date.now() : 0; }, [uuid, waking]);
  useEffect(() => {
    const out = sleepPoll.data;
    if (waking && out?.sleep && sleepPoll.updatedAt && sleepPoll.updatedAt.getTime() >= wakingSince.current) setSleepFresh(out.sleep);
  }, [sleepPoll.updatedAt]);

  // The palette's "Recent": once the server has a name, not on every reload.
  useEffect(() => {
    if (server) rememberRecord({ path: `/staff/servers/${uuid}`, label: name, kind: 'server', hint: [server.hostname !== name && server.hostname, server.customer_email].filter(Boolean).join(' · ') });
  }, [uuid, server?.name, server?.hostname, server?.customer_email]);

  /** `failed` is the "Could not …" the error toast opens with; the API's reason follows it. */
  async function act(kind, fn, done, failed) {
    setBusy(kind);
    try {
      const out = await fn();
      if (done) showToast(done);
      reload();
      return out;
    } catch (err) {
      showToast(failed ? `${failed} · ${describe(err)}` : describe(err), 'error');
      // The node did not answer: the API's 503 `node_unreachable`, or a bare 503 from an API that sends no code.
      // Nothing is sent again. The record, read from the database, says whether its node is down.
      if (isNodeUnreachable(err) || err?.status === 503) reload();
      return undefined;
    } finally {
      setBusy('');
    }
  }

  const power = async (signal) => {
    const verb = signal === 'kill' ? 'Kill' : signal === 'stop' ? 'Stop' : signal === 'restart' ? 'Restart' : 'Start';
    if (signal !== 'start') {
      const ok = await confirm({
        title: `${verb} ${name}?`,
        body: html`<p>${signal === 'kill'
          ? `Players on ${name} are disconnected and nothing is saved. Only for a server that will not stop.`
          : `Players on ${name} are disconnected. The customer sees the change in their panel at once.`}</p>`,
        confirmLabel: `${verb} server`,
        danger: signal !== 'restart',
        icon: signal === 'kill' ? 'power-off' : signal === 'stop' ? 'square' : 'rotate-cw',
      });
      if (!ok) return;
    }
    const past = { start: 'started', stop: 'stopped', restart: 'restarted', kill: 'killed' }[signal];
    act(signal, () => staffApi.post(`staff/servers/${uuid}/power`, { signal }), `${name} ${past}`, `Could not ${verb.toLowerCase()} ${name}`);
  };

  const reinstall = async () => {
    if (!(await confirm(reinstallQuestion(server)))) return;
    act('reinstall', () => staffApi.post(`staff/servers/${uuid}/reinstall`), `${name} is reinstalling`, `Could not reinstall ${name}`);
  };

  const heal = async () => {
    const ok = await confirm({
      title: `Heal the install of ${name}?`,
      body: html`<p>The disk is read first: files in place means the server is marked running with nothing reinstalled; otherwise the install runs again. Nothing the customer uploaded is removed.</p>`,
      confirmLabel: 'Heal install',
      icon: 'wrench',
    });
    if (!ok) return;
    const out = await act('heal', () => staffApi.post(`staff/servers/${uuid}/heal-install`, { start_after: false }), undefined, `Could not heal the install of ${name}`);
    if (out) showToast(out.action ? `${name}: ${String(out.action).replace(/_/g, ' ')}` : `Heal run on ${name}`);
  };

  const suspension = async () => {
    const suspended = server.org_service_status === 'suspended';
    const changed = await changeSuspension({ confirm, id: server.org_service_id, name, suspended, setBusy: (on) => setBusy(on ? 'suspend' : '') });
    if (changed) reload();
  };

  const wake = async () => {
    const out = await act('wake', () => staffApi.post(`staff/servers/${uuid}/wake`), `${name} is waking up`, `Could not wake ${name}`);
    if (out?.sleep) setSleepFresh(out.sleep);
  };

  // An operator's override for a start that is not moving: the API settles the
  // queue row against the node and, if the server is still down, admits it
  // past the free-tier admission gate and starts it.
  const kick = async () => {
    const q = sleepView?.queue || {};
    const ok = await confirm({
      title: `Kick the wake queue for ${name}?`,
      body: html`<p>The start is checked against the node first. If ${name} is still not up, it is admitted past the free-tier gate${Number(q.ahead) > 0 ? `, ahead of the ${q.ahead} waiting,` : ''} and started now. The gate protects paid capacity on the node, so kicking means deciding the node can take it.</p>`,
      confirmLabel: 'Kick the queue',
      icon: 'zap',
    });
    if (!ok) return;
    const out = await act('kick', () => staffApi.post(`staff/servers/${uuid}/wake-queue/kick`), undefined, `Could not kick the wake queue for ${name}`);
    if (out) {
      const said = kickSummary(out, name);
      showToast(said.text, said.tone);
    }
  };

  // Back goes to the list like every other record page; the order is one
  // click away in the menu ("Open order") and under Infrastructure.
  const back = { href: '/staff/servers', label: 'Servers' };

  if (error) {
    return html`<${StaffPage} icon="server" title="Server" back=${back}><${LoadError} message=${error} onRetry=${reload} /><//>`;
  }
  if (!server) {
    return html`<${StaffPage} icon="server" title="Server" back=${back}><${SkeletonRows} rows=${4} height="3.25rem" panel=${false} /><//>`;
  }

  // The record's `status` is the lifecycle word (running, install_failed…); a
  // free server that has gone to sleep still says "running" there, so the
  // sleep view's word stands in for it until the console says otherwise.
  const status = (liveStatus || DOZING[sleepPhase] || String(server.status || server.state || '')).toLowerCase();
  const running = RUNNING.includes(status);
  // Only the console's live word can say a power button is moot.
  const live = String(liveStatus || '').toLowerCase();
  const liveUp = RUNNING.includes(live);
  const liveDown = STOPPED.includes(live);
  const failed = status === 'install_failed';
  const suspended = status === 'suspended' || server.org_service_status === 'suspended';
  const sleeping = status === 'sleeping' || Boolean(DOZING[sleepPhase]);
  const asleep = sleepCopy(sleepView, Date.now());
  const infra = server.infrastructure || {};
  const plan = [infra.template_name, mib(server.memory_mb) !== '—' && mib(server.memory_mb)].filter(Boolean).join(' · ');
  const address = server.join_address || server.hostname;
  // Up by the console's live word, else by the record: Restart and Stop; down: Start, as the primary.
  const up = liveUp || (!liveDown && running);
  const powerButtons = POWER.filter((p) => (up ? p.signal !== 'start' : p.signal === 'start'));
  // The customer as the record names them: the name off their account when it has one, else the email.
  const owner = server.customer_id || server.customer_email
    ? { id: server.customer_id, name: server.customer_name || '', email: server.customer_email }
    : null;

  // Why a control is off for this member, or nothing when it is on.
  const reasonFor = (level) => (can(me, level) ? undefined : needsRole(level));
  // A menu item the role cannot use stays in the menu, dimmed, with the role it needs.
  const gate = (level, spec) => (can(me, level) ? spec : { ...spec, disabled: true, hint: needsRole(level), onClick: undefined });

  // A node that is not answering. Once the outage is confirmed nobody knows what the server is doing, so the
  // node's pill stands in for the status (a lifecycle word, which is the database's, stays) and what needs the
  // node is off, with why. Nothing here can bring a node back, so the page offers no retry.
  const notice = outageNotice(server);
  const nodeOff = outageReason(server);
  const nodePill = outageActive(server) ? outagePill(server) : null;
  const statusPill = html`<${StatusPill} status=${status || 'unknown'} />`;
  const badge = nodePill
    ? html`${lifecycleBlocking(status) && statusPill}<${StatusPill} status=${nodePill.status} label=${nodePill.label} title=${nodeOff} />`
    : statusPill;
  const needsNode = (spec) => (spec && nodeOff && !spec.disabled ? { ...spec, disabled: true, hint: nodeOff, onClick: undefined } : spec);

  // The console's menu order: what can be done to the server, the ways out of
  // here, then what wipes or kills it after a separator.
  const menu = [
    server.org_service_id && suspended && gate('support', { label: 'Unsuspend server…', icon: 'play', onClick: suspension, hint: 'The server comes back' }),
    needsNode((failed || status === 'installing') && gate('support', { label: 'Heal install…', icon: 'wrench', onClick: heal, hint: 'Reads the disk before reinstalling' })),
    needsNode((waking || parked) && gate('admin', { label: 'Kick the wake queue…', icon: 'zap', onClick: kick, hint: 'Admits it past the free-tier gate and starts it', disabled: Boolean(busy) })),
    server.customer_id && gate('support', { label: 'Open as customer…', icon: 'eye', onClick: () => setChoosing(true), hint: 'View as customer in their own panel' }),
    server.customer_id && { label: 'Open customer', icon: 'user', href: `/staff/customers/${server.customer_id}`, hint: server.customer_email || undefined },
    server.org_service_id && { label: 'Open order', icon: 'package', href: `/staff/orders/${server.org_service_id}`, hint: `Order #${server.org_service_id}` },
    { separator: true },
    server.org_service_id && !suspended && gate('support', { label: 'Suspend server…', icon: 'ban', danger: true, onClick: suspension, hint: 'Stops the server; the customer sees why' }),
    needsNode(gate('support', { label: 'Reinstall server…', icon: 'refresh-cw', danger: true, onClick: reinstall, hint: 'Wipes every file' })),
    needsNode(gate('support', { label: 'Kill server…', icon: 'power-off', danger: true, onClick: () => power('kill'), hint: 'For a server that will not stop', disabled: Boolean(busy) })),
  ];

  return html`
    <${StaffPage}
      icon="server"
      title=${name}
      badge=${badge}
      subtitle=${plan || undefined}
      meta=${[
        address && address !== name && html`<${CopyText} value=${address} label="Copy address" />`,
        owner && html`<${CustomerLink} customer=${owner} compact=${true} />`,
        grantMeta(server.grant),
        server.created_at && html`<span title=${when(server.created_at)}>created ${ago(server.created_at)}</span>`,
        server.node_name && `on node ${server.node_name}`,
      ]}
      back=${back}
      onRefresh=${reload}
      refreshing=${loading}
      updatedAt=${updatedAt}
      actions=${html`
        ${me && powerButtons.map((p) => html`
          <${Button}
            key=${p.signal}
            size="sm"
            icon=${p.icon}
            variant=${p.signal === 'start' ? 'accent' : 'ghost'}
            disabled=${Boolean(busy) && busy !== p.signal}
            disabledReason=${reasonFor('support') || nodeOff || undefined}
            loading=${busy === p.signal}
            onClick=${() => power(p.signal)}
          >${p.label}<//>
        `)}
        <${Menu} items=${menu} ariaLabel="More actions" />
      `}
    >
      ${choosing && html`<${ImpersonateChooser} customerId=${server.customer_id} customerEmail=${server.customer_email} me=${me} next=${`/servers/${uuid}`} onClose=${() => setChoosing(false)} />`}

      ${notice && html`
        <${Callout} tone=${notice.tone} title=${notice.title}>
          <p>${notice.body}</p>
          ${notice.quote && html`<p>${notice.quote}</p>`}
        <//>
      `}
      ${failed && tab !== 'infrastructure' && html`
        <${Callout} tone="danger" title="The install failed"
          actions=${html`<${Button} size="sm" variant="ghost" iconRight="chevron-right" onClick=${() => setTab('infrastructure')}>Read the log<//>`}>
          ${infra.last_error || 'The install script did not finish.'}
        <//>
      `}
      ${!failed && suspended && html`
        <${Callout} tone="warn" title="Suspended"
          actions=${me && server.org_service_id && html`<${Button} size="sm" variant="ghost" icon="play" disabled=${Boolean(busy)} disabledReason=${reasonFor('support')} onClick=${suspension}>Unsuspend server…<//>`}>
          The customer cannot start it. Their files stay until the suspension is lifted${server.termination_date ? ' or the deletion date passes' : ''}.
        <//>
      `}
      ${!failed && !suspended && sleeping && html`
        <${Callout} tone=${waking ? 'info' : 'muted'} icon=${waking ? 'zap' : 'bed'} title=${asleep.title}
          actions=${me && (waking
            ? html`<${Button} size="sm" variant="ghost" icon="zap" disabled=${Boolean(busy)} disabledReason=${reasonFor('admin') || nodeOff || undefined} loading=${busy === 'kick'} onClick=${kick}>Kick the wake queue…<//>`
            : html`<${Button} size="sm" variant="ghost" icon="zap" disabled=${Boolean(busy)} disabledReason=${reasonFor('support') || nodeOff || undefined} loading=${busy === 'wake'} onClick=${wake}>Wake server<//>`)}>
          ${asleep.body}
        <//>
      `}

      ${watchOnly && html`
        <${Callout} tone="info" icon="eye" compact>
          Watch-only: the console without typing, and the server's logs and crash reports. To work on it, ask the customer for access from their ticket.
        <//>
      `}
      <${Tabs} tabs=${tabs} value=${shownTab} onChange=${setTab} ariaLabel="Server" />

      ${shownTab === 'console' && html`<${StaffConsole} uuid=${uuid} console=${con} server=${server} canWrite=${canWrite} />`}
      ${shownTab === 'files' && html`<${StaffFiles} uuid=${uuid} server=${server} canWrite=${canWrite} roots=${watchOnly ? WATCH_ROOTS : null} />`}
      ${shownTab === 'network' && html`<${StaffNetwork} uuid=${uuid} server=${server} canWrite=${canWrite} />`}
      ${shownTab === 'databases' && html`<${StaffDatabases} uuid=${uuid} server=${server} canWrite=${canWrite} canDestroy=${canDestroy} />`}
      ${shownTab === 'snapshots' && html`<${StaffSnapshots} uuid=${uuid} server=${server} canWrite=${canWrite} canDestroy=${canDestroy} />`}
      ${shownTab === 'schedules' && html`<${StaffSchedules} uuid=${uuid} server=${server} canWrite=${canWrite} canDestroy=${canDestroy} />`}
      ${shownTab === 'software' && html`<${StaffSoftware} uuid=${uuid} server=${server} canWrite=${canWrite} />`}
      ${shownTab === 'startup' && html`<${StaffStartup} uuid=${uuid} server=${server} canWrite=${canWrite} onChanged=${reload} />`}
      ${shownTab === 'users' && html`<${StaffUsers} uuid=${uuid} server=${server} canWrite=${canWrite} />`}
      ${shownTab === 'settings' && html`<${StaffSettings} uuid=${uuid} server=${server} canWrite=${canWrite} onChanged=${reload} onOpenTab=${setTab} />`}
      ${shownTab === 'infrastructure' && html`<${StaffInfrastructure} uuid=${uuid} server=${server} canWrite=${canWrite} onChanged=${reload} />`}
      ${shownTab === 'activity' && html`<${Panel} flush=${true}><${ActivityTable} params=${{ server_uuid: uuid }} showResource=${false} emptyText="No staff action on this server yet" /><//>`}
      ${confirmModal}
    <//>
  `;
}
