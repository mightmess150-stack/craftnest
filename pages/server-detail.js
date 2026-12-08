/**
 * The server control panel.
 *
 * Sidebar matches the live control panel: identity, How to Join, power
 * controls, Navigation, a Minecraft software accordion, Back to Servers, and
 * under them a free-tier shutdown timer when the server will sleep.
 * The tab rides in the query string. The Dashboard tab loads with this
 * module; every other tab is a module of its own (`lazyTab`), fetched when its
 * link is pointed at or the tab is first shown, and switching back to a tab
 * that has loaded is a re-render, not a fetch.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { memory, percent } from '../lib/format.js';
import { openConsole, MAX_LINES } from '../lib/console-socket.js';
import { BlockSkeleton } from '../components/skeleton.js';
import { JobProgress } from '../components/job-progress.js';
import { ServerMissing } from '../components/server-missing.js';
import { ServiceStateCard } from '../components/service-state-card.js';
import { OutageNotice } from '../components/outage-notice.js';
import { SleepTimer, WakeQueueHint, powerUiPhase } from '../components/sleep-panel.js';
import {
  EmptyState,
  ErrorState,
  Spinner,
  StatusDot,
  StatusPill,
  UsageBar,
} from '../components/ui.js';
import { showToast } from '../components/toast.js';
import { TrustpilotPrompt } from '../components/trustpilot-prompt.js';
import { navigate, useLocationHref } from '../router.js';
import { useT } from '../lib/i18n.js';
import { isMissingServerError, isServerDeletingError } from '../lib/server-ref.js';
import { DELETING_STATUS, isBeingDeleted, serviceForServer, serviceName } from '../lib/service-state.js';
import { useServices } from '../lib/use-services.js';
import { usePanelUuid } from '../lib/use-panel-uuid.js';
import { isFreeServer, sendServerPower } from '../lib/server-power.js';
import { clearKeepQuery, isKeepReturn, keepServer } from '../lib/keep-server.js';
import { DAEMON_PREFIX } from '../lib/console-ansi.js';
import { applyStats, limitsFromServer, resourceState, sampleFromResources, serverDisplayName } from '../lib/server-stats.js';
import { OUTAGE_STATE, deriveServerState, lifecycleBlocking, stateForPowerUi } from '../lib/server-state.js';
import { isMachineAwayError, outageOf, outageStage } from '../lib/server-outage.js';
import { joinEditions } from '../lib/software.js';
import { serverConfirmName } from '../lib/software.js';
import { DashboardTab, warmDashboard } from './server-dashboard.js';
import { HowToJoin } from './server-join.js';
import { allows } from '../lib/subusers.js';
import { legacyBackupsTabVisible } from '../lib/backups.js';
import { editorTargetFromSearch } from '../lib/file-manager.js';
import { POWER_LINES, advancedTabVisible, lazyTab, warmTabsWhenIdle } from '../lib/panel-tabs.js';
import { warm } from '../lib/panel-resource.js';
import { pollWhileVisible } from '../lib/visible-poll.js';
import { addonsKey, addonsPath } from '../lib/server-addons.js';
import { warmSoftwareContext } from '../lib/software-context.js';

const html = htm.bind(h);

const ConsoleTab = lazyTab(() => import('./server-console.js').then((m) => m.ConsoleTab));
const FilesTab = lazyTab(() => import('./server-files.js').then((m) => m.FilesTab));
const SubusersTab = lazyTab(() => import('./server-subusers.js').then((m) => m.SubusersTab));
const DatabasesTab = lazyTab(() => import('./server-databases.js').then((m) => m.DatabasesTab));
const SchedulesTab = lazyTab(() => import('./server-schedules.js').then((m) => m.SchedulesTab));
const AdvancedTab = lazyTab(() => import('./server-advanced.js').then((m) => m.AdvancedTab));
const PluginsTab = lazyTab(() => import('./server-plugins.js').then((m) => m.PluginsTab));
const SoftwareTab = lazyTab(() => import('./server-software.js').then((m) => m.SoftwareTab));
const ModsTab = lazyTab(() => import('./server-mods.js').then((m) => m.ModsTab));
const ModpacksTab = lazyTab(() => import('./server-modpacks.js').then((m) => m.ModpacksTab));
const DatapacksTab = lazyTab(() => import('./server-datapacks.js').then((m) => m.DatapacksTab));
const ResourcePackTab = lazyTab(() => import('./server-resource-pack.js').then((m) => m.ResourcePackTab));
const AddonsTab = lazyTab(() => import('./server-addons.js').then((m) => m.AddonsTab));
const ImporterTab = lazyTab(() => import('./server-importer.js').then((m) => m.ImporterTab));
const CommunityTab = lazyTab(() => import('./server-tabs/community.js').then((m) => m.CommunityTab));
const BackupsTab = lazyTab(() => import('./server-backups.js').then((m) => m.BackupsTab));
const SnapshotsTab = lazyTab(() => import('./server-snapshots.js').then((m) => m.SnapshotsTab));

/** Each sidebar key's module, for warming it before the tab is shown. */
const TAB_MODULES = {
  console: ConsoleTab,
  files: FilesTab,
  subusers: SubusersTab,
  databases: DatabasesTab,
  schedules: SchedulesTab,
  advanced: AdvancedTab,
  plugins: PluginsTab,
  'server-software': SoftwareTab,
  mods: ModsTab,
  modpacks: ModpacksTab,
  datapacks: DatapacksTab,
  'resource-pack': ResourcePackTab,
  'add-ons': AddonsTab,
  importer: ImporterTab,
  community: CommunityTab,
  backups: BackupsTab,
  snapshots: SnapshotsTab,
};

/** The tabs that start from what the server's software says: each reads it before it draws. */
const READS_SOFTWARE_CONTEXT = new Set([
  'plugins', 'mods', 'modpacks', 'datapacks', 'resource-pack', 'add-ons', 'server-software', 'advanced',
]);

/**
 * Fetch a tab's module, and then the reads the tab says it will make. The
 * software context is asked for beside the module, since the tab needs both
 * and the second read waits on nothing.
 */
function warmTab(key, props = {}) {
  const tab = TAB_MODULES[key];
  if (!tab) return;
  if (props.uuid && READS_SOFTWARE_CONTEXT.has(key)) warmSoftwareContext(props.uuid);
  tab.prefetch().then(() => tab.warmData(props), () => {});
}

/** The recorded power block as a status seed, or '' when it is stale/unknown. */
function seedPowerState(server) {
  return stateForPowerUi(deriveServerState({ server }));
}

/**
 * Sidebar tabs, in the live order. Software ids are pulled out of Navigation
 * and rendered under the Minecraft accordion; the one `settings` entry is
 * rendered last, under a rule, at the foot of the nav. Labels resolve from
 * `server.serverDetail`.
 */
const TABS = [
  { key: 'dashboard', icon: 'activity', group: 'navigation', labelKey: 'serverDetail.tabDashboard' },
  { key: 'console', icon: 'terminal', group: 'navigation', labelKey: 'serverDetail.tabConsole' },
  { key: 'files', icon: 'folder', group: 'navigation', labelKey: 'serverDetail.tabFiles' },
  // Named for what they hold, not for one provider: each tab fans out over
  // every configured source (Modrinth, CurseForge, Spiget) with a provider
  // filter, so a "Spigot Plugins" tab that also lists Modrinth would mislead.
  //
  // Each marketplace tab names the kind it installs; the tab is shown only
  // when the server's software loads that kind (`supported_kinds` on the
  // software context): plugins on Paper, mods on Fabric, both on Mohist,
  // datapacks everywhere a world is, packs on Bedrock. `edition` is the
  // fallback for when the context cannot be read.
  { key: 'plugins', icon: 'package', group: 'software', labelKey: 'serverDetail.tabPluginsMarket', kind: 'plugin', edition: 'java' },
  { key: 'mods', icon: 'package', group: 'software', labelKey: 'serverDetail.tabModsMarket', kind: 'mod', edition: 'java' },
  { key: 'modpacks', icon: 'package', group: 'software', labelKey: 'serverDetail.tabModpacks', kind: 'modpack', edition: 'java' },
  { key: 'datapacks', icon: 'layers', group: 'software', labelKey: 'serverDetail.tabDatapacks', kind: 'datapack', edition: 'java' },
  { key: 'resource-pack', icon: 'image', group: 'software', labelKey: 'serverDetail.tabResourcePack', kind: 'resourcepack', edition: 'java' },
  // Bedrock's content model is packs, not jars: one tab for behavior and
  // resource packs.
  { key: 'add-ons', icon: 'layers', group: 'software', labelKey: 'serverDetail.tabBedrockAddons', kind: 'bedrock_addon', edition: 'bedrock' },
  { key: 'subusers', icon: 'users', group: 'navigation', labelKey: 'serverDetail.tabSubusers' },
  { key: 'databases', icon: 'database', group: 'navigation', labelKey: 'serverDetail.tabDatabases' },
  { key: 'snapshots', icon: 'hard-drive', group: 'navigation', labelKey: 'tabs.snapshots' },
  // Shown only while there is something in it. Creation is closed once
  // snapshots are on, so on a server with no legacy backups the tab was a
  // permanent reminder of a feature it never used; on a server that has
  // some, hiding it would read as us deleting them. So those keep it, and
  // listing, restoring and deleting still work. `legacyBackupsTabVisible`
  // decides, from the server payload's `legacy_backup_count`.
  { key: 'backups', icon: 'archive', group: 'navigation', labelKey: 'tabs.backups', legacy: true },
  { key: 'schedules', icon: 'clock', group: 'navigation', labelKey: 'serverDetail.tabSchedules' },
  { key: 'server-software', icon: 'pickaxe', group: 'software', labelKey: 'serverDetail.tabServerSoftware' },
  { key: 'importer', icon: 'download', group: 'navigation', labelKey: 'serverDetail.tabImporter' },
  { key: 'community', icon: 'users', group: 'navigation', labelKey: 'navbar.community', ns: 'navigation', ownerOnly: true },
  // Name, address, floating IP and ports on one page, which the Network
  // Settings and Server Settings tabs used to split between them. Who sees it
  // is `advancedTabVisible`: the owner always, a subuser with `allocation.read`
  // or `settings.rename`.
  { key: 'advanced', icon: 'settings', group: 'settings', labelKey: 'serverDetail.tabAdvanced' },
];

const SOFTWARE_KEYS = ['server-software', 'plugins', 'mods', 'modpacks', 'datapacks', 'resource-pack', 'add-ons'];

// Old provider-named keys keep working: bookmarks, guides and the harness
// still say `?tab=spigot-plugins`. The two settings tabs that merged into
// Advanced Settings keep answering too, `?tab=config` included.
const TAB_ALIASES = {
  'spigot-plugins': 'plugins',
  'modrinth-mods': 'mods',
  'modrinth-modpacks': 'modpacks',
  version: 'server-software',
  network: 'advanced',
  listing: 'advanced',
  config: 'advanced',
};

const EXTRA_TABS = ['resources'];

const DEFAULT_TAB = 'dashboard';

/**
 * What the panel knows about the server's software: the edition, and the
 * marketplace kinds it loads. `kinds` is `null` until the context has been
 * read (no marketplace tab is shown yet, rather than the wrong set for a
 * moment), `false` when it could not be read (the edition decides), or the
 * list the API gave. `join` is which edition cards How to Join shows; absent
 * until the context has been read, and the dialog shows both meanwhile.
 */
const UNKNOWN_SOFTWARE = { edition: 'java', kinds: null };

export function softwareFromContext(ctx) {
  const raw = String(ctx?.edition || '').toLowerCase();
  return {
    edition: raw === 'bedrock' || raw === 'java' ? raw : 'java',
    kinds: Array.isArray(ctx?.supported_kinds) ? ctx.supported_kinds : false,
    join: joinEditions(ctx),
  };
}

export function marketplaceTabVisible(tab, software) {
  if (!tab.kind) return true;
  const kinds = software?.kinds;
  if (Array.isArray(kinds)) return kinds.includes(tab.kind);
  if (kinds === null) return false;
  return tab.edition === (software?.edition || 'java');
}

function visibleTabs(software, isOwner, server) {
  return TABS.filter((tab) => {
    if (!marketplaceTabVisible(tab, software)) return false;
    if (tab.ownerOnly && isOwner === false) return false;
    if (tab.legacy && !legacyBackupsTabVisible(server)) return false;
    if (tab.key === 'advanced' && !advancedTabVisible(server)) return false;
    if (isOwner === false) {
      if (tab.key === 'console' && !allows(server, 'control.console') && !allows(server, 'websocket.connect')) return false;
      if (tab.key === 'files' && !allows(server, 'file.read')) return false;
      if (tab.key === 'importer' && !allows(server, 'file.create')) return false;
      if (tab.key === 'databases' && !allows(server, 'database.read')) return false;
      // Listing is `snapshot.read` (or `backup.read`) on the API, so without
      // it the tab could only open onto an error.
      if (tab.key === 'snapshots' && !allows(server, 'snapshot.read')) return false;
      if (tab.key === 'backups' && !allows(server, 'backup.read')) return false;
      if (tab.key === 'schedules' && !allows(server, 'schedule.read')) return false;
    }
    return true;
  });
}

function resolveTab(raw, server = null) {
  const key = TAB_ALIASES[raw] || raw;
  // A bookmark or an old email pointing at Backups on a server whose tab is
  // hidden lands on Snapshots, which is where what it was looking for now is.
  if (key === 'backups' && server && !legacyBackupsTabVisible(server)) return 'snapshots';
  if (TABS.some((tab) => tab.key === key) || EXTRA_TABS.includes(key)) return key;
  return DEFAULT_TAB;
}

function tabOf(key) {
  return TABS.find((tab) => tab.key === key) || TABS[0];
}

function TabLabel({ tab }) {
  const tt = useT(tab.ns || 'server');
  return tt(tab.labelKey);
}

/** The panel is one route; the tab rides in the query, as upstream. */
function tabHref(uuid, key) {
  return key === DEFAULT_TAB ? `/servers/${uuid}` : `/servers/${uuid}?tab=${key}`;
}

const RUNNING = ['running', 'online'];

/** REST snapshot while the Wings socket is down. Live frames replace this. */
const RESOURCES_FALLBACK_MS = 5000;

/**
 * One Wings socket for the whole panel.
 *
 * Minehost does this with a refcounted acquire: stats frames arrive about
 * once a second, and `/resources` is only a fallback. Opening the socket
 * from the console tab alone left every other tab on a five-second poll,
 * and tearing it down on tab switch dropped the numbers again.
 *
 * What the server's `outage` block says about the machine it lives on is laid
 * over this by `useOutageHold`, which keeps `stageRef` and `newsRef` and
 * calls `machine.hold()` and `machine.resume()`. While the stage is `active`
 * nothing here asks the machine: the resources poll does not go out, and the
 * socket is on its once-a-minute retry.
 */
function useWingsStream(uuid) {
  // `''`, `'checking'` or `'active'` (`lib/server-outage.js`), and what to
  // call when the machine says something the page has not heard.
  const stageRef = useRef('');
  const newsRef = useRef(null);
  const pullNowRef = useRef(null);
  const [resources, setResources] = useState(null);
  const [status, setStatus] = useState('');
  // Only ever written from the daemon: a resources read, a socket status, or a
  // stats frame. `status` is also seeded from `container_servers.status`, which
  // is a webhook mirror that keeps saying "running" when an offline callback was
  // missed, so anything that must not lie about a live server reads this.
  const [liveStatus, setLiveStatus] = useState('');
  const [phase, setPhase] = useState('idle');
  // Whether the relay currently has the daemon. A connected socket over a
  // daemon that is being reconnected (a server restart, a node blip) is not
  // a live console, and the tab says so instead of showing a green dot over
  // dead air. `null` until the relay has said either way.
  const [upstream, setUpstream] = useState(null);
  // Why the session ended, when it has: 'signed-out', 'denied', 'fatal', or
  // 'outage' for a ticket the server's machine could not answer.
  const [phaseReason, setPhaseReason] = useState(null);
  const [lines, setLines] = useState([]);
  const [gen, setGen] = useState(0);
  const socketRef = useRef(null);
  const liveRef = useRef(false);
  const skipStackRef = useRef(false);

  const append = useCallback((incoming) => {
    if (!incoming?.length) return;
    const kept = [];
    for (const line of incoming) {
      const plain = String(line).replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trim();
      if (plain.length < 8) continue;
      if (/Failed to get hostname/.test(plain)) {
        skipStackRef.current = true;
        continue;
      }
      if (skipStackRef.current) {
        if (/^\t?at\s/.test(plain) || /^\.\.\.\s\d+\smore/.test(plain)) continue;
        skipStackRef.current = false;
      }
      if (plain.includes('Name or service not known')) continue;
      kept.push(line);
    }
    if (!kept.length) return;
    setLines((prev) => {
      const next = prev.concat(kept);
      return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
    });
  }, []);

  useEffect(() => {
    if (!uuid) return undefined;
    let cancelled = false;
    liveRef.current = false;
    setPhase('connecting');

    // The last power state the daemon reported this session. A reconnect
    // replays the current state; that is not a transition and gets no note.
    let lastDaemonState = '';
    const observe = (next) => {
      setStatus(next);
      setLiveStatus(String(next));
    };

    const pullResources = () => {
      // Asked of the machine, so never while it is known to be away.
      if (stageRef.current === 'active') return;
      api
        .get(`portal/servers/${uuid}/resources`)
        .then((data) => {
          if (cancelled || liveRef.current) return;
          // An answer the machine did not give. Its `state` says "offline"
          // only so an older client keeps working: it is no reading, and it
          // is never shown as one.
          if (data?.node_unreachable || outageOf(data)) {
            if (outageStage(data) !== stageRef.current) newsRef.current?.();
            return;
          }
          if (stageRef.current === 'active') return;
          setResources(data);
          const next = resourceState(data);
          if (next) observe(next);
        })
        .catch(() => {});
    };
    pullNowRef.current = pullResources;

    pullResources();

    const socket = openConsole({
      getTicket: () => api.get(`portal/servers/${uuid}/websocket`),
      autoReconnect: true,
      // A page that already knows the machine is away opens on the quiet retry.
      held: stageRef.current === 'active',
      onLines: append,
      onStatus: (next) => {
        if (cancelled || !next) return;
        observe(next);
        const key = String(next).toLowerCase();
        if (key === lastDaemonState) return;
        lastDaemonState = key;
        const note = POWER_LINES[key];
        if (note) append([`${DAEMON_PREFIX}${note}\x1b[0m`]);
      },
      onStats: (raw) => {
        if (cancelled || raw == null) return;
        setResources((prev) => applyStats(prev, raw));
        const next = raw.state || raw.current_state;
        if (next) observe(String(next));
      },
      onPhase: (next, detail) => {
        if (cancelled) return;
        liveRef.current = next === 'connected';
        setPhase(next);
        setPhaseReason(detail?.reason || null);
        // The machine could not answer the ticket, and the page has not heard.
        if (detail?.reason === 'outage' && stageRef.current !== 'active') newsRef.current?.();
      },
      onUpstream: (up) => {
        if (!cancelled) setUpstream(up);
      },
      onOpen: () => {
        liveRef.current = true;
        if (cancelled) return;
        setPhase('connected');
        // The quiet retry got through, so the machine is back before the
        // page's own read has said so.
        if (stageRef.current === 'active') newsRef.current?.();
      },
      onClose: () => {
        // The resources poll takes over while the socket is down and the tab
        // is on screen: dropped, or waiting to retry. A socket paused for a
        // hidden tab starts no poll (see the timer below).
        liveRef.current = false;
      },
    });
    socketRef.current = socket;

    // A hidden tab asks for nothing, and its socket is paused on purpose. The
    // tab coming back reads once if the socket is not up again yet.
    const stopFallback = pollWhileVisible(() => {
      if (!liveRef.current) pullResources();
    }, RESOURCES_FALLBACK_MS);

    return () => {
      cancelled = true;
      liveRef.current = false;
      socket?.close();
      socketRef.current = null;
      pullNowRef.current = null;
      stopFallback();
    };
  }, [uuid, append, gen]);

  // For `useOutageHold`. Into a confirmed outage: stop asking, and forget
  // what the daemon last said, which is not what the server is doing when its
  // machine comes back. Out of one: open the socket and read, now.
  const machine = {
    stageRef,
    newsRef,
    hold: () => {
      socketRef.current?.hold();
      setResources(null);
      setStatus('');
      setLiveStatus('');
    },
    resume: ({ always = false } = {}) => {
      if (!always && liveRef.current) return;
      socketRef.current?.reconnect();
      pullNowRef.current?.();
    },
  };

  const sendCommand = useCallback((line) => socketRef.current?.command(line) ?? false, []);

  // The Reconnect button: a new socket on the same session, now. The backlog
  // it brings is deduplicated against what is already on screen, so the
  // lines stay rather than flashing empty; a full remount is not needed.
  const reconnect = useCallback(() => {
    setPhase('connecting');
    if (socketRef.current) {
      socketRef.current.reconnect();
      return;
    }
    setGen((n) => n + 1);
  }, []);

  return { resources, status, setStatus, liveStatus, phase, phaseReason, upstream, lines, sendCommand, reconnect, machine };
}

/**
 * The stream, as the page may show it while the server's machine is in an
 * outage (`lib/server-outage.js`, DESIGN.md "Notices over the server's tabs").
 *
 * `stage` is `''`, `'checking'` or `'active'`. Checking changes nothing. While
 * the stage is `active` the stream is held: it asks the machine nothing, and
 * the page is handed the outage word and no usage, because nobody knows what
 * the server is doing. It is never handed the daemon's last "offline". The
 * moment the stage is anything else the socket opens and the poll reads, with
 * no timer between.
 *
 * `onNews` is called when the machine says something the page does not know
 * yet (a poll that reports another stage, a ticket it could not answer, a
 * socket that came back), so the page reads the server again at once.
 */
function useOutageHold(stream, stage, onNews) {
  const { machine } = stream;
  machine.stageRef.current = stage;
  machine.newsRef.current = onNews;
  const lastStage = useRef(stage);
  useEffect(() => {
    const before = lastStage.current;
    if (before === stage) return;
    lastStage.current = stage;
    if (stage === 'active') machine.hold();
    // Out of the outage always. Out of the checking only when the socket is
    // not up: a ticket the machine could not answer left it on the quiet retry.
    else if (before === 'active') machine.resume({ always: true });
    else if (stage === '') machine.resume();
  }, [stage]);
  const held = stage === 'active';
  return {
    ...stream,
    resources: held ? null : stream.resources,
    status: held ? OUTAGE_STATE : stream.status,
    liveStatus: held ? '' : stream.liveStatus,
  };
}

// ── files ───────────────────────────────────────────────────────────────────

function folderFromDir(dir) {
  if (!dir) return '/';
  const trimmed = String(dir).replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed ? `/${trimmed}` : '/';
}

// ── resources, plugins, modpacks, subusers ──────────────────────────────────

/** The usage strip on its own tab: what the container is actually using. */
function ResourcesTab({ resources, server }) {
  const tt = useT('server');
  const sample = sampleFromResources(resources);
  const limits = limitsFromServer(server);
  const memoryMb = (sample?.memoryBytes ?? 0) / 1048576;
  const diskMb = (sample?.diskBytes ?? 0) / 1048576;
  const memoryCap = limits.memoryMb || (sample?.memoryLimitBytes ?? 0) / 1048576;

  if (!resources) {
    return html`
      <${EmptyState} icon="bar-chart" title=${tt('resources.noResourcesTitle')}>
        ${tt('resources.noResourcesDesc')}
      <//>
    `;
  }

  return html`
    <div class="mcsh-stat-strip">
      <${UsageBar}
        kind="cpu"
        label="CPU"
        value=${`${Math.round(sample?.cpuAbsolute ?? 0)}%`}
        pct=${percent(sample?.cpuAbsolute ?? 0, limits.cpuPercent || 100)}
        sub=${`of ${limits.cpuPercent || 100}%`}
      />
      <${UsageBar}
        kind="mem"
        label=${tt('usage.memory')}
        value=${memory(memoryMb)}
        pct=${percent(memoryMb, memoryCap)}
        sub=${`of ${memory(memoryCap)}`}
      />
      <${UsageBar}
        kind="disk"
        label=${tt('usage.disk')}
        value=${memory(diskMb)}
        pct=${percent(diskMb, limits.diskMb)}
        sub=${`of ${memory(limits.diskMb)}`}
      />
    </div>
  `;
}

/**
 * Unused marketplace chrome kept for any tab that still has no catalogue.
 * Plugins, mods and modpacks live in their own page modules.
 */
function MarketplaceTab({ ns, titleKey, descKey, searchKey, emptyKey, emptyDescKey, icon }) {
  const tt = useT('server');
  const [query, setQuery] = useState('');
  return html`
    <div class="mcsh-stack">
      <div>
        <h2 class="mcsh-h4">${tt(titleKey)}</h2>
        <p class="mcsh-muted mcsh-sm mcsh-mt-sm">${tt(descKey)}</p>
      </div>
      <label class="mcsh-search">
        <${Icon} name="search" size=${16} />
        <input
          type="search"
          maxlength="200"
          placeholder=${tt(searchKey)}
          value=${query}
          onInput=${(e) => setQuery(e.target.value)}
        />
      </label>
      <${EmptyState} icon=${icon} title=${tt(emptyKey)} body=${tt(emptyDescKey)} />
    </div>
  `;
}

// ── the panel itself ────────────────────────────────────────────────────────

function SidebarLink({ uuid, server, tab, current, onPick }) {
  const tt = useT(tab.ns || 'server');
  const href = tabHref(uuid, tab.key);
  const warm = () => warmTab(tab.key, { uuid, server });
  return html`
    <a
      href=${href}
      class=${current === tab.key ? 'is-active' : ''}
      onPointerEnter=${warm}
      onFocus=${warm}
      onClick=${(e) => {
        onPick?.();
        go(href)(e);
      }}
    >
      <${Icon} name=${tab.icon} size=${15} />${tt(tab.labelKey)}
    </a>
  `;
}

function SoftwareAccordion({ uuid, server, tabs, current, onPick }) {
  const tt = useT('server');
  const software = SOFTWARE_KEYS.map((key) => tabs.find((tab) => tab.key === key)).filter(Boolean);
  const active = software.some((tab) => tab.key === current);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);

  if (!software.length) return null;

  return html`
    <div class="mcsh-side-soft">
      <p class="mcsh-side-label">${tt('sidebar.software')}</p>
      <button
        type="button"
        class=${`mcsh-side-soft__btn${active ? ' is-on' : ''}`}
        onClick=${() => setOpen((v) => !v)}
      >
        <${Icon} name="box" size=${16} />
        <span>Minecraft</span>
        <${Icon} name="chevron-down" size=${14} class=${`mcsh-side-soft__chev${open ? ' is-open' : ''}`} />
      </button>
      <div class=${`mcsh-side-nav mcsh-side-soft__list${open ? '' : ' is-closed'}`} inert=${open ? undefined : true}>
        ${software.map(
          (tab) => html`<${SidebarLink} key=${tab.key} uuid=${uuid} server=${server} tab=${tab} current=${current} onPick=${onPick} />`,
        )}
      </div>
    </div>
  `;
}

/**
 * Navigation, then the Software accordion, then Advanced Settings under a rule
 * at the foot. Settings sit last in every panel a player has used, and
 * a rule rather than another group label keeps one link from wearing a
 * heading of its own.
 */
function PanelNav({ uuid, server, tabs, current, onPick, extraClass = '' }) {
  const tt = useT('server');
  const navigation = tabs.filter((t) => t.group === 'navigation');
  const settings = tabs.filter((t) => t.group === 'settings');
  return html`
    <nav class=${`mcsh-side-nav ${extraClass}`.trim()}>
      <p class="mcsh-side-label">${tt('sidebar.navigation')}</p>
      ${navigation.map(
        (t) => html`<${SidebarLink} key=${t.key} uuid=${uuid} server=${server} tab=${t} current=${current} onPick=${onPick} />`,
      )}
      <${SoftwareAccordion} uuid=${uuid} server=${server} tabs=${tabs} current=${current} onPick=${onPick} />
      ${settings.length > 0 && html`
        <div class="mcsh-side-foot">
          ${settings.map(
            (t) => html`<${SidebarLink} key=${t.key} uuid=${uuid} server=${server} tab=${t} current=${current} onPick=${onPick} />`,
          )}
        </div>
      `}
    </nav>
  `;
}

/**
 * Start / Restart / Stop / Kill, as `powerUiPhase` decides. The sidebar draws
 * it with labels; under 1024px the sidebar is gone, so the sticky panel bar
 * draws the same buttons `compact` (icon only, with the label as the button's
 * accessible name). A phone is exactly where someone opens the panel to
 * restart a server, and until this existed there was no way to.
 *
 * `stopPressed` lives on the page rather than here so the two renderings
 * agree on it when a viewport crosses the breakpoint mid-stop.
 *
 * Kill takes Stop's place the moment Stop is pressed, so it is held while any
 * power request is pending: a second tap on a Stop that seemed to do nothing
 * would otherwise land on Kill, at the same spot, and end the process
 * without saving.
 *
 * While the machine the server lives on is away (`status` is the outage word)
 * nobody knows what the server is doing, so the row offers no Stop, Restart or
 * Kill, whatever was pressed before. It shows Start, disabled, with the reason
 * as its `title`. The sidebar writes the same sentence under the row. The
 * compact row has no room for it, and the notice over the tabs says it there.
 */
function PowerControls({ server, status, onPower, pending, startPending = false, lastPower = '', stopPressed = false, onStopPressed, compact = false }) {
  const tt = useT('server');
  const phase = String(status).toLowerCase();
  // The row's lifecycle, not the daemon's power word: a server whose install
  // has not finished (or failed) has nothing to start, and the API refuses
  // it. The install card above the controls says what is happening instead.
  const installing = ['installing', 'restarting'].includes(phase) || lifecycleBlocking(server?.status);
  // An abuse-locked server refuses Start and Restart (423), so neither is
  // offered; Stop and Kill stay, since taking it further down is always allowed.
  const locked = Boolean(server?.lock?.locked);
  // Nothing can be started or stopped on a machine that is not answering.
  const away = phase === OUTAGE_STATE;
  const awayWhy = away ? tt('outage.actionsOff') : '';
  const ui = powerUiPhase({
    wingsState: phase,
    waking: startPending && !away,
    startQueuePending: startPending && !away,
    stopPressed: stopPressed && !away,
  });
  const label = (text) => (compact ? null : text);
  const name = (text) => (compact ? text : undefined);

  return html`
    <div class=${`mcsh-power${compact ? ' mcsh-power--compact' : ''}`}>
      ${ui.showStart
        && !locked
        && allows(server, 'control.start')
        && html`
          <button
            type="button"
            class="is-start"
            disabled=${away || installing || (pending && lastPower === 'start')}
            onClick=${() => onPower('start')}
            aria-label=${name(startPending ? tt('power.starting') : tt('power.start'))}
            title=${awayWhy || name(startPending ? tt('power.starting') : tt('power.start'))}
          >
            <${Icon} name="play" size=${14} />${label(startPending ? tt('power.starting') : tt('power.start'))}
          </button>
        `}
      ${ui.showRestart && !locked && allows(server, 'control.restart') && html`
      <button
        type="button"
        class="is-restart"
        disabled=${installing || pending}
        onClick=${() => onPower('restart')}
        aria-label=${name(tt('power.restart'))}
        title=${name(tt('power.restart'))}
      >
        <${Icon} name="rotate-cw" size=${14} />${label(tt('power.restart'))}
      </button>
      `}
      ${ui.showStop
        && allows(server, 'control.stop')
        && html`
          <button
            type="button"
            class="is-stop"
            disabled=${pending && lastPower === 'stop'}
            onClick=${() => {
              onStopPressed?.();
              onPower('stop');
            }}
            aria-label=${name(tt('power.stop'))}
            title=${name(tt('power.stop'))}
          >
            <${Icon} name="square" size=${14} />${label(tt('power.stop'))}
          </button>
        `}
      ${ui.showKill
        && allows(server, 'control.stop')
        && html`
          <button
            type="button"
            class="is-kill"
            disabled=${pending}
            onClick=${() => onPower('kill')}
            aria-label=${name(tt('power.kill'))}
            title=${name(tt('power.kill'))}
          >
            <${Icon} name="x" size=${14} />${label(tt('power.kill'))}
          </button>
        `}
      ${away && !compact && html`<p class="mcsh-power__why" role="note">${awayWhy}</p>`}
    </div>
  `;
}

/** The server's mark, name and the How to Join button, with the dialog it opens. */
function PanelIdentity({ uuid, server, status, software, onServerSaved }) {
  const tt = useT('server');
  const [joinOpen, setJoinOpen] = useState(false);
  return html`
    <div class="mcsh-panel-side__id">
      <span class="mcsh-panel-side__mark">
        <${Icon} name="activity" size=${16} />
        <${StatusDot} status=${status} />
      </span>
      <div style="min-width:0">
        <div class="mcsh-panel-side__name">${serverDisplayName(server)}</div>
        <button type="button" class="mcsh-panel-side__join" onClick=${() => setJoinOpen(true)}>
          <${Icon} name="info" size=${12} />
          ${tt('howToJoin.button')}
        </button>
      </div>
    </div>
    ${joinOpen
      && html`
        <${HowToJoin}
          uuid=${uuid}
          server=${server}
          software=${software}
          onClose=${() => setJoinOpen(false)}
          onSaved=${onServerSaved}
        />
      `}
  `;
}

function Sidebar({ uuid, server, status, liveStatus = '', tab, onPower, pending, startPending = false, lastPower = '', stopPressed = false, onStopPressed, software, onServerSaved }) {
  const tt = useT('server');
  const isOwner = server?.is_owner !== false;
  const tabs = visibleTabs(software, isOwner, server);

  return html`
    <aside class="mcsh-panel-side">
      <${PanelIdentity} uuid=${uuid} server=${server} status=${status} software=${software} onServerSaved=${onServerSaved} />

      <${PowerControls}
        server=${server}
        status=${status}
        onPower=${onPower}
        pending=${pending}
        startPending=${startPending}
        lastPower=${lastPower}
        stopPressed=${stopPressed}
        onStopPressed=${onStopPressed}
      />

      <${PanelNav} uuid=${uuid} server=${server} tabs=${tabs} current=${tab} extraClass="mcsh-side-nav--main" />

      ${/* A free server's shutdown timer and its place in the wake queue come and go as the server does. They sit under the links, above Back to servers, in room kept for them, so nothing above or below them moves. */ ''}
      <div class=${`mcsh-panel-side__notes${isFreeServer(server) ? ' is-kept' : ''}`}>
        <${SleepTimer} uuid=${uuid} server=${server} status=${liveStatus} />
        <${WakeQueueHint} uuid=${uuid} server=${server} status=${status} pending=${startPending} />
      </div>

      <a class="mcsh-panel-side__back" href="/servers" onClick=${go('/servers')}>
        <${Icon} name="arrow-left" size=${14} />
        ${tt('serverDetail.backToServers')}
      </a>
    </aside>
  `;
}

/**
 * What the panel bar's menu button opens under 1024px: everything the
 * sidebar holds apart from the power row, which the bar itself carries. The
 * sleep timer and the wake-queue hint come first for the same reason they
 * top the sidebar: on a free server they are what matters most.
 */
function MobilePanelSheet({ uuid, server, status, liveStatus = '', tab, startPending = false, software, onServerSaved, onPick, barRef }) {
  const tt = useT('server');
  const isOwner = server?.is_owner !== false;
  const tabs = visibleTabs(software, isOwner, server);
  const sheetRef = useRef(null);
  // The sheet is fixed under the bar. Where the bar is depends on what the
  // shell draws above the header (a status notice, a promotion) and on how
  // far the page is scrolled until the bar sticks, so the sheet starts where
  // the bar ends and follows it.
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    const bar = barRef?.current;
    if (!sheet || !bar) return undefined;
    const place = () => { sheet.style.top = `${Math.round(bar.getBoundingClientRect().bottom)}px`; };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, { passive: true });
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place);
    };
  }, []);
  return html`
    <div class="mcsh-panel-sheet" ref=${sheetRef}>
      <${SleepTimer} uuid=${uuid} server=${server} status=${liveStatus} />
      <${WakeQueueHint} uuid=${uuid} server=${server} status=${status} pending=${startPending} />
      <${PanelIdentity} uuid=${uuid} server=${server} status=${status} software=${software} onServerSaved=${onServerSaved} />
      <${PanelNav} uuid=${uuid} server=${server} tabs=${tabs} current=${tab} extraClass="mcsh-side-nav--mobile" onPick=${onPick} />
      <a class="mcsh-panel-side__back" href="/servers" onClick=${go('/servers')}>
        <${Icon} name="arrow-left" size=${14} />
        ${tt('serverDetail.backToServers')}
      </a>
    </div>
  `;
}

function UnsupportedTab({ uuid, tab }) {
  const tt = useT('server');
  return html`
    <div class="mcsh-pl">
      <${EmptyState}
        icon="package"
        title=${tt('serverDetail.tabUnavailableTitle', { tab: tt(tab.labelKey) })}
        action=${html`
          <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${tabHref(uuid, 'server-software')} onClick=${go(tabHref(uuid, 'server-software'))}>
            ${tt('serverDetail.tabServerSoftware')}
          </a>
        `}
      >
        ${tt('serverDetail.tabUnavailableBody')}
      <//>
    </div>
  `;
}

function ResolveError({ message }) {
  const tt = useT('server');
  return html`
    <div class="mcsh-wrap" style="padding-top:3rem">
      <${ErrorState} message=${message} />
      <p class="mcsh-center mcsh-mt">
        <a class="mcsh-link" href="/servers" onClick=${go('/servers')}>${tt('serverDetail.backToServers')}</a>
      </p>
    </div>
  `;
}

/**
 * What the panel's address shows once the server is being deleted: its state,
 * not its panel, which the API no longer serves.
 *
 * The shared list keeps polling while the deletion runs, so the card turns to
 * "terminated" when the job is done. By then the row may have lost the server
 * uuid it was found by, so it is followed by its billing id from there.
 */
function ServerBeingDeleted({ uuid }) {
  const { items } = useServices();
  const seen = useRef(null);
  const listed = serviceForServer(items, uuid);
  if (listed) seen.current = listed.id;
  const row = listed
    || (seen.current != null && (items || []).find((item) => String(item?.id) === String(seen.current)))
    || { status: DELETING_STATUS };
  return html`<${ServiceStateCard} service=${row} name=${serviceName(row) || undefined} />`;
}

export function ServerDetailPage({ id, dir, scheduleId }) {
  const tt = useT('server');
  const { uuid, error: resolveError } = usePanelUuid(id);
  // A server being deleted is refused by every route behind the panel. The
  // shared list usually knows first (the customer has just come from it); the
  // panel's own read is the backstop for a list that has not caught up.
  const { items: services } = useServices({ poll: false });
  const [refusedUuid, setRefusedUuid] = useState(null);
  const deleting = Boolean(uuid) && (refusedUuid === uuid || isBeingDeleted(serviceForServer(services, uuid)));
  const href = useLocationHref();
  const search = href.split('?')[1] || '';
  const query = new URLSearchParams(search);
  const tabParam = query.get('tab');
  // Advanced Settings' own tab strip rides in `view`; the raw `tab` says
  // which of the two retired tabs an old link meant, so it lands on the
  // right one.
  const viewParam = query.get('view');
  // A path that names a directory or a schedule says which tab it belongs to;
  // neither carries `?tab=`.
  const requested = dir ? 'files' : scheduleId ? 'schedules' : tabParam;
  const [server, setServer] = useState(null);
  const active = resolveTab(requested, server);
  // The file editor is a place inside the Files tab with an address of its
  // own (`?edit=<path>`, `?new=1`), so Back closes it the way Back leaves a
  // directory. Read from the router's location, not the raw one: a Back the
  // leave guard is about to undo must not unmount an editor with unsaved work.
  const editorTarget = active === 'files' ? editorTargetFromSearch(search) : null;
  const [software, setSoftware] = useState(UNKNOWN_SOFTWARE);
  const edition = software.edition;
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(false);
  const [pending, setPending] = useState(false);
  const [lastPower, setLastPower] = useState('');
  const [keepBusy, setKeepBusy] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const barRef = useRef(null);
  // The menu is a sheet laid over the page, fixed under the sticky bar, so
  // opening it moves nothing and it sits under the bar however far the page is
  // scrolled. Escape puts it away.
  useEffect(() => {
    if (!mobileNav) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setMobileNav(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileNav]);
  const [filesKept, setFilesKept] = useState(() => Boolean(dir) || active === 'files');
  // What the platform says about the machine the server lives on. The server's
  // own read says it, and is what takes the notice away again. Until that read
  // has answered, the list this visitor came from already knows.
  const outage = outageOf(server) || (server ? null : outageOf(serviceForServer(services, uuid)));
  const stage = outageStage({ outage });
  const rereadRef = useRef(null);
  const { resources, status, setStatus, liveStatus, phase, phaseReason, upstream, lines, sendCommand, reconnect } = useOutageHold(
    useWingsStream(deleting ? null : uuid),
    stage,
    () => rereadRef.current?.(),
  );
  // Stop was pressed and the daemon has not said "stopped" yet: the power row
  // shows Kill in place of Stop until it does. Held here so the sidebar and
  // the panel bar, which draw the same row at different widths, agree.
  const [stopPressed, setStopPressed] = useState(false);
  const stopped = ['stopped', 'offline'].includes(String(status).toLowerCase());
  useEffect(() => {
    if (stopped) setStopPressed(false);
  }, [stopped]);

  const hadServer = useRef(false);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (active === 'files') setFilesKept(true);
    // Fetched beside the server rather than after it, for a link that opens
    // straight onto a tab. A tab that arrives after the press is drawn by
    // the redraw: until then the one the visitor is leaving stays on screen.
    const tab = TAB_MODULES[active];
    if (!tab || tab.ready()) return undefined;
    let alive = true;
    const arrived = () => {
      if (alive) redraw((n) => n + 1);
    };
    tab.prefetch().then(arrived, arrived);
    return () => {
      alive = false;
    };
  }, [active]);

  // The add-ons are asked for as soon as the panel knows the customer owns the
  // server, so the placements on the tab they open draw with their answer.
  const addonsOwner = server ? server.is_owner !== false : false;
  useEffect(() => {
    if (uuid && addonsOwner) warm(addonsKey(uuid), () => api.get(addonsPath(uuid)));
  }, [uuid, addonsOwner]);

  const pullServer = useCallback(async () => {
    if (!uuid) return;
    try {
      const data = await api.get(`portal/servers/${uuid}`);
      hadServer.current = true;
      setServer(data);
      // Seeded from the recorded power block while the daemon has not spoken
      // yet, and never from `status`, which is the lifecycle column and was
      // how a stopped-looking header greeted a server that was up. A stale
      // reading seeds nothing: "checking" is the honest word until the
      // socket or the resources poll answers.
      setStatus((prev) => prev || seedPowerState(data));
      setError('');
      setMissing(false);
    } catch (err) {
      if (isServerDeletingError(err)) {
        setRefusedUuid(uuid);
        return;
      }
      if (err?.status === 403 && hadServer.current) {
        showToast(tt('subusers.accessLost'), 'error');
        window.location.assign('/servers');
        return;
      }
      if (isMissingServerError(err) || err?.status === 403) {
        setMissing(true);
        setError('');
      } else {
        setError(formatApiError(err));
      }
    }
  }, [uuid, tt]);

  // Called through a ref so the fetch effect below keys on the uuid alone.
  // Depending on the callback made every re-render re-run it, and the Wings
  // socket re-renders this page about once a second.
  const pullRef = useRef(pullServer);
  pullRef.current = pullServer;
  rereadRef.current = pullServer;

  // Advanced Settings' Bedrock row re-reads the software context after a
  // toggle; How to Join lists Bedrock beside Java from that same reading, as
  // it does when the Software tab's card is the one that toggled it.
  const onSoftwareContext = useCallback((ctx) => setSoftware(softwareFromContext(ctx)), []);

  useEffect(() => {
    if (!uuid || deleting) return undefined;
    const pull = () => pullRef.current();
    pull();
    // Every 20 seconds while the tab is on screen, and once when it comes back.
    const stopPolling = pollWhileVisible(pull, 20000);
    api
      .get(`portal/servers/${uuid}/software/context`)
      .then((data) => setSoftware(softwareFromContext(data)))
      .catch(() => setSoftware((prev) => (prev.kinds === null ? { ...prev, kinds: false } : prev)));
    return stopPolling;
  }, [uuid, deleting]);

  // The daemon's last word, readable from inside `onPower` without making the
  // callback change identity on every stats frame.
  const liveStatusRef = useRef(liveStatus);
  liveStatusRef.current = liveStatus;

  const onPower = useCallback(
    async (signal) => {
      const takingDown = signal === 'stop' || signal === 'kill';
      setLastPower(signal);
      setPending(true);
      try {
        const result = await sendServerPower(uuid, signal, { free: isFreeServer(server) });
        // A Stop pressed while this Start's wake was still in flight owns the
        // outcome. Writing "starting" here anyway put that word over the
        // daemon's stopping/offline until its next state change, which never
        // comes on a server that is already down.
        if (result?.cancelled) return true;
        // A Stop that cancels a queued free start lands on a container that
        // never came up. Wings then has no state change to report, so a
        // local "stopping" would wait forever on it; when the daemon already
        // says the server is down, that is the answer.
        const alreadyDown = ['stopped', 'offline'].includes(String(liveStatusRef.current).toLowerCase());
        if (takingDown) {
          setStatus(alreadyDown ? liveStatusRef.current : 'stopping');
        } else if (result?.restarted) {
          // Restarted in place: the daemon is taking the process down and
          // back up itself. Its own state is what the page shows from here;
          // a local "starting" would sit on top of the stop that comes first.
          setStatus('restarting');
        } else {
          setStatus('starting');
        }
        return true;
      } catch (err) {
        // A refused Stop must give Stop back. Left set, `stopPressed` keeps
        // the row on Kill for a server the daemon still calls running.
        if (takingDown) setStopPressed(false);
        showToast(formatApiError(err), 'error');
        // The machine did not answer. The toast is the API's own sentence for
        // that. Nothing sends the action again, and the server is read now,
        // so the notice and the disabled buttons do not wait for the timer.
        if (isMachineAwayError(err)) pullRef.current();
        return false;
      } finally {
        setTimeout(() => setPending(false), 1200);
      }
    },
    [uuid, server],
  );

  // A free world nobody has joined for long enough is suspended and then
  // deleted. The hold is recoverable, so it is said here and not only in the
  // email that got them here.
  const freeHold = isFreeServer(server)
    && String(server?.status || '').toLowerCase() === 'suspended';

  // An abuse review holds the server. The API refuses Start and Restart with
  // a 423 and says so in `lock.message`, which names no process or rule on
  // purpose; the one useful next step is the ticket a person is reading.
  const serverLock = server?.lock?.locked ? server.lock : null;

  const keepThisServer = useCallback(async () => {
    if (!uuid) return;
    setKeepBusy(true);
    try {
      const { reactivated } = await keepServer(uuid);
      showToast(
        reactivated
          ? tt('serverDetail.reactivated')
          : tt('serverDetail.keptServer'),
        'ok',
      );
      await pullServer();
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setKeepBusy(false);
    }
  }, [uuid, pullServer, tt]);

  useEffect(() => {
    if (!uuid || !isKeepReturn()) return;
    clearKeepQuery();
    keepThisServer();
  }, [uuid, keepThisServer]);

  // The tab on screen. A press on a tab whose module has not arrived keeps the
  // tab the visitor is leaving on screen, in the state it was left in, until
  // the module is in hand: a grey box of another shape, and a page that
  // collapses and grows, is what a swap must never draw.
  const shown = useRef({ key: '', body: null });
  const lazyActive = TAB_MODULES[active];
  const waiting = Boolean(
    server && lazyActive && !lazyActive.ready() && !lazyActive.failed()
    && shown.current.key && shown.current.key !== active,
  );
  const shownKey = waiting ? shown.current.key : active;

  // A new tab starts at its top, whatever the one before it was scrolled to:
  // a short tab under a long one would otherwise be drawn at the page's end.
  const lastShown = useRef(shownKey);
  useLayoutEffect(() => {
    if (lastShown.current === shownKey) return;
    lastShown.current = shownKey;
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }, [shownKey]);

  // Every tab the sidebar shows is fetched once the panel has drawn and the
  // visitor has moved (or a few seconds have passed), so a first press finds
  // its module in hand. The dashboard's own reads go last.
  const warmKeys = server
    ? visibleTabs(software, server.is_owner !== false, server).map((tab) => tab.key).filter((key) => TAB_MODULES[key])
    : [];
  const warmList = warmKeys.join(',');
  useEffect(() => {
    if (!uuid || !warmList || deleting) return undefined;
    const loaders = warmList.split(',').map((key) => () => TAB_MODULES[key].prefetch());
    // The software context first: most of the tabs wait on it.
    loaders.unshift(() => warmSoftwareContext(uuid));
    loaders.push(() => warmDashboard(uuid));
    return warmTabsWhenIdle(loaders);
  }, [uuid, warmList, deleting]);

  if (isMissingServerError(resolveError) || missing) return html`<${ServerMissing} />`;
  if (resolveError) return html`<${ResolveError} message=${formatApiError(resolveError)} />`;
  if (!uuid) return html`<div class="mcsh-page"><${BlockSkeleton} height="20rem" /></div>`;
  if (deleting) return html`<${ServerBeingDeleted} uuid=${uuid} />`;

  // Only when there is nothing to show. Swapping a loaded panel for an error
  // page on one failed refresh unmounts every tab, and remounting on the next
  // success re-issues all of their fetches, so a 429 then feeds itself.
  if (error && !server) {
    return html`
      <div class="mcsh-wrap" style="padding-top:3rem">
        <${ErrorState} message=${error} onRetry=${pullServer} />
        <p class="mcsh-center mcsh-mt">
          <a class="mcsh-link" href="/servers" onClick=${go('/servers')}>${tt('serverDetail.backToServers')}</a>
        </p>
      </div>
    `;
  }

  const bodies = {
    console: () => html`
      <${ConsoleTab}
        uuid=${uuid}
        server=${server}
        outage=${outage}
        status=${liveStatus || status}
        live=${liveStatus}
        intent=${status}
        lines=${lines}
        phase=${phase}
        phaseReason=${phaseReason}
        upstream=${upstream}
        onCommand=${sendCommand}
        onReconnect=${reconnect}
      />
    `,
    resources: () => html`<${ResourcesTab} resources=${resources} server=${server} />`,
    schedules: () => html`<${SchedulesTab} uuid=${uuid} server=${server} scheduleId=${scheduleId} />`,
    plugins: () => html`<${PluginsTab} uuid=${uuid} owner=${addonsOwner} />`,
    mods: () => html`<${ModsTab} uuid=${uuid} owner=${addonsOwner} />`,
    modpacks: () => html`<${ModpacksTab} uuid=${uuid} server=${server} />`,
    datapacks: () => html`<${DatapacksTab} uuid=${uuid} status=${liveStatus || status} onPower=${onPower} owner=${addonsOwner} />`,
    'resource-pack': () => html`<${ResourcePackTab} uuid=${uuid} owner=${addonsOwner} />`,
    'add-ons': () => html`<${AddonsTab} uuid=${uuid} owner=${addonsOwner} />`,
    snapshots: () => html`<${SnapshotsTab} uuid=${uuid} server=${server} />`,
    backups: () => html`<${BackupsTab} uuid=${uuid} server=${server} />`,
    databases: () => html`<${DatabasesTab} uuid=${uuid} server=${server} view=${viewParam} dbId=${query.get('db')} table=${query.get('table')} />`,
    subusers: () => html`<${SubusersTab} uuid=${uuid} server=${server} />`,
    'server-software': () => html`
      <${SoftwareTab}
        uuid=${uuid}
        server=${server}
        edition=${edition}
        onSoftware=${setSoftware}
        onNavigateToConsole=${() => navigate(`/servers/${uuid}?tab=console`)}
      />
    `,
    importer: () => html`
      <${ImporterTab}
        uuid=${uuid}
        serverName=${serverConfirmName(server)}
        canDelete=${allows(server, 'file.delete')}
      />
    `,
    community: () => html`
      <${CommunityTab}
        server=${server}
        uuid=${uuid}
        service=${{ id: server?.org_service_id, hostname: server?.name || server?.hostname, name: server?.name }}
        onRefresh=${pullServer}
      />
    `,
    advanced: () => html`<${AdvancedTab} uuid=${uuid} server=${server} onChanged=${pullServer} view=${viewParam} entry=${tabParam} onSoftware=${onSoftwareContext} status=${liveStatus || status} onPower=${onPower} />`,
  };

  // A bookmark from before a software change, or a hand-typed `?tab=`: the
  // tab is not in the sidebar, so say why rather than search for nothing.
  const activeTab = tabOf(active);
  const unsupportedTab = Boolean(activeTab.kind) && Array.isArray(software.kinds) && !software.kinds.includes(activeTab.kind);

  const body = !server
    ? html`<${BlockSkeleton} height="20rem" />`
    : unsupportedTab
      ? html`<${UnsupportedTab} uuid=${uuid} tab=${activeTab} />`
      : (bodies[active] || (() => html`
        <${DashboardTab}
          uuid=${uuid}
          server=${server}
          resources=${resources}
          status=${status}
          onServerSaved=${pullServer}
          onPower=${onPower}
        />
      `))();

  if (!waiting && server) shown.current = { key: active, body: active === 'files' ? null : body };
  const content = waiting ? shown.current.body : body;

  const startPending = pending && (lastPower === 'start' || lastPower === 'restart');
  const onStopPressed = () => setStopPressed(true);

  return html`
    <div class="mcsh-panel-layout">
      <${TrustpilotPrompt} />
      <${Sidebar}
        uuid=${uuid}
        server=${server}
        status=${status}
        liveStatus=${liveStatus}
        tab=${active}
        onPower=${onPower}
        pending=${pending}
        startPending=${startPending}
        lastPower=${lastPower}
        stopPressed=${stopPressed}
        onStopPressed=${onStopPressed}
        software=${software}
        onServerSaved=${pullServer}
      />

      <div style="flex:1;min-width:0">
        <div class="mcsh-panel-bar" ref=${barRef}>
          <button
            type="button"
            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-panel-bar__menu"
            aria-expanded=${mobileNav ? 'true' : 'false'}
            onClick=${() => setMobileNav((v) => !v)}
          >
            <${Icon} name="menu" size=${14} /><span class="mcsh-panel-bar__tab"><${TabLabel} tab=${tabOf(active)} /></span>
          </button>
          <span class="mcsh-panel-bar__status mcsh-xs mcsh-quiet">
            <${StatusDot} status=${status} />
            <${StatusPill} status=${status} />
          </span>
          ${/* The power row's room is held before the server is read, so the status beside it does not slide when the buttons arrive. */ ''}
          ${server ? html`
            <${PowerControls}
              compact
              server=${server}
              status=${status}
              onPower=${onPower}
              pending=${pending}
              startPending=${startPending}
              lastPower=${lastPower}
              stopPressed=${stopPressed}
              onStopPressed=${onStopPressed}
            />
          ` : html`<div class="mcsh-power mcsh-power--compact" aria-hidden="true"></div>`}
        </div>

        ${mobileNav
          && html`
            <${MobilePanelSheet}
              uuid=${uuid}
              server=${server}
              status=${status}
              liveStatus=${liveStatus}
              tab=${active}
              startPending=${startPending}
              software=${software}
              onServerSaved=${pullServer}
              onPick=${() => setMobileNav(false)}
              barRef=${barRef}
            />
          `}

        <div class=${`mcsh-panel-main${waiting ? ' is-waiting' : ''}`} aria-busy=${waiting ? 'true' : undefined}>
          ${/* Over every tab: the machine the server lives on is not answering, or we are checking whether it is. */ ''}
          <${OutageNotice} holder=${{ outage }} />
          ${serverLock && html`
            <div class="mcsh-hold mcsh-hold--locked" role="alert">
              <span class="mcsh-hold__mark"><${Icon} name="lock" size=${16} /></span>
              <div class="mcsh-hold__copy">
                <strong>${tt('serverDetail.lockedTitle')}</strong>
                <span>${serverLock.message || tt('serverDetail.lockedBody')}</span>
              </div>
              <a
                class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                href=${serverLock.conversation_id ? `/support/${serverLock.conversation_id}` : '/support/tickets'}
                onClick=${go(serverLock.conversation_id ? `/support/${serverLock.conversation_id}` : '/support/tickets')}
              >
                ${serverLock.conversation_id
                  ? tt('serverDetail.openReviewTicket')
                  : tt('serverDetail.goToSupport')}
              </a>
            </div>
          `}
          ${freeHold && html`
            <div class="mcsh-hold" role="status">
              <span class="mcsh-hold__mark"><${Icon} name="clock" size=${16} /></span>
              <div class="mcsh-hold__copy">
                <strong>${tt('serverDetail.onHoldTitle')}</strong>
                <span>${tt('serverDetail.onHoldBody')}</span>
              </div>
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                disabled=${keepBusy}
                onClick=${keepThisServer}
              >
                ${keepBusy
                  ? tt('serverDetail.reactivating')
                  : tt('serverDetail.reactivate')}
              </button>
            </div>
          `}
          ${(filesKept || active === 'files') && server && html`
            <div hidden=${shownKey !== 'files'}>
              <${FilesTab}
                uuid=${uuid}
                server=${server}
                outage=${outage}
                initialPath=${folderFromDir(dir)}
                panelActive=${shownKey === 'files'}
                editorTarget=${editorTarget}
              />
            </div>
          `}
          ${shownKey !== 'files' && content}
        </div>
      </div>
    </div>
  `;
}

// ── the three pages that sit beside the panel ───────────────────────────────

/**
 * A full-screen wait while the container is built, then a redirect.
 *
 * Polls rather than holding a socket open: the server does not exist yet, so
 * there is nothing to attach to.
 *
 * Laid out as the same `.mcsh-slist-empty` block Server Not Found uses, since
 * that is how this section presents one message with nothing else on the
 * page. The mark holds the spinner while the wait is on and the outcome's
 * icon afterwards; the failed outcome gets its button where Not Found has
 * Back to Servers.
 */
function WaitingPage({ titleKey, descriptionKey, uuid, doneStatuses, timeoutMs = 300000, trackInstall = false }) {
  const tt = useT('server');
  const [state, setState] = useState('waiting');
  const [jobLabel, setJobLabel] = useState('');
  // The software job being watched, when there is one: it carries a
  // progress and, for a modpack, a file count, so it gets a bar rather than
  // the one-line stage the container install reports.
  const [job, setJob] = useState(null);
  const [install, setInstall] = useState(null);
  // What the row says the install is doing now (`install.last_step`), such as
  // "Downloading Pumpkin nightly (40%)", shown under a software job's bar.
  const [rowStep, setRowStep] = useState('');
  const [failReason, setFailReason] = useState('');

  useEffect(() => {
    let alive = true;
    const started = Date.now();
    let stopPolling = () => {};
    // `timer` is true on a timer's tick (`pollWhileVisible`). Only such a
    // tick may call the wait timed out: the read when the tab comes back says
    // where the install is after a stretch nobody polled.
    const tick = async ({ timer = false } = {}) => {
      if (!alive) return;
      if (timer && Date.now() - started > timeoutMs) {
        setState('failed');
        stopPolling();
        return;
      }
      // The row is the truth about an install, not the container's Docker
      // state, which reads "offline" for the whole of one. The row also says
      // where the install is, which the page shows instead of a fixed promise.
      let rowStatus = '';
      let lastStep = '';
      if (trackInstall) {
        try {
          const row = await api.get(`portal/servers/${uuid}`);
          if (!alive) return;
          rowStatus = String(row?.status || '').toLowerCase();
          setInstall(row?.install || null);
          lastStep = rowStatus === 'installing' ? String(row?.install?.last_step || '') : '';
          setRowStep(lastStep);
          if (rowStatus === 'install_failed') {
            setFailReason(row?.last_error || '');
            setState('failed');
            stopPolling();
            return;
          }
        } catch (err) {
          if (!alive) return;
          if (isMissingServerError(err)) {
            setState('missing');
            stopPolling();
            return;
          }
        }
      }
      try {
        const { listActiveSoftwareJobs, rememberedSoftwareJobId, isJobSuccess, isJobTerminal, jobStageLabel } = await import('../lib/software-jobs.js');
        const jobId = rememberedSoftwareJobId(uuid);
        let jobs = [];
        try {
          jobs = await listActiveSoftwareJobs(uuid);
        } catch {
          jobs = [];
        }
        if (!alive) return;
        // A software change drives its whole install: it is queued before the
        // row turns "installing" and still running after, so its bar stays up
        // for all of it. Without this the page saw the row before the change
        // started, called the server ready and went back to a dashboard that
        // refused Start with no word of the change.
        const watched = jobs.find((row) => row.uuid === jobId)
          || jobs.find((row) => row.kind === 'software_change' || row.kind === 'modpack' || row.mode === 'replace' || row.mode === 'wipe');
        if (watched) {
          setJobLabel(jobStageLabel(watched));
          setJob(watched);
          if (String(watched.status) === 'failed' || String(watched.status) === 'cancelled') {
            setState('failed');
            stopPolling();
            return;
          }
          if (!isJobTerminal(watched)) return;
        } else if (rowStatus === 'installing') {
          // The container's own install, with no software job: its steps have
          // no length to fill a bar with, so the row's step is the line.
          setJob(null);
          if (lastStep) setJobLabel(lastStep);
          return;
        } else if (jobId) {
          try {
            const remembered = await api.get(`portal/servers/${uuid}/software/installs/${encodeURIComponent(jobId)}`);
            if (!alive) return;
            setJobLabel(jobStageLabel(remembered));
            setJob(remembered);
            if (String(remembered?.status) === 'failed' || String(remembered?.status) === 'cancelled') {
              setState('failed');
              stopPolling();
              return;
            }
            if (remembered && !isJobSuccess(remembered) && !isJobTerminal(remembered)) return;
          } catch {
            /* job may have finished and been forgotten */
          }
        }
        if (trackInstall && rowStatus === 'installing') return;
        if (trackInstall && rowStatus) {
          setState('ready');
          stopPolling();
          setTimeout(() => navigate(`/servers/${uuid}`, { replace: true }), 1500);
          return;
        }
        const data = await api.get(`portal/servers/${uuid}/resources`);
        if (!alive) return;
        if (doneStatuses.includes(resourceState(data).toLowerCase())) {
          setState('ready');
          stopPolling();
          setTimeout(() => navigate(`/servers/${uuid}`, { replace: true }), 1500);
        }
      } catch (err) {
        if (!alive) return;
        if (isMissingServerError(err)) {
          setState('missing');
          stopPolling();
        }
        // Still coming up; the timeout above is the backstop.
      }
    };
    // Read once now rather than four seconds from now: the row already knows
    // which attempt and step the install is on when the page opens.
    tick();
    stopPolling = pollWhileVisible(tick, 4000);
    return () => {
      alive = false;
      stopPolling();
    };
  }, [uuid]);

  if (state === 'missing') return html`<${ServerMissing} />`;

  const ready = state === 'ready';
  const failed = state === 'failed';
  const busy = !ready && !failed;
  const elapsed = Number(install?.elapsed_seconds);
  // A software job with a bar is moving, so its length is not a stall.
  const slow = Boolean(install?.slow) || (!job && Number.isFinite(elapsed) && elapsed >= 120);
  const retrying = Number(install?.attempt || 0) > 1 || Boolean(install?.next_retry_at);
  const title = failed
    ? tt('installation.failed')
    : ready ? tt('installation.ready')
      : slow ? tt('installCard.slowTitle')
        : retrying ? tt('installCard.retryingTitle') : tt(titleKey);
  const body = failed
    ? (failReason || tt('installation.failedDescription'))
    : ready ? tt('installation.redirecting')
      : slow ? tt('installCard.slowBody')
        : retrying ? tt('installCard.retryingBody') : tt(descriptionKey);
  const attemptLine = busy && retrying
    ? tt('installCard.attempt', { attempt: install?.attempt, max: install?.max_attempts || 3 })
    : '';

  return html`
    <div class="mcsh-slist">
      <div class="mcsh-slist-empty" aria-live="polite">
        <span class=${`mcsh-slist-empty__mark${failed ? ' is-bad' : ready ? ' is-ok' : ''}`}>
          ${busy
            ? html`<${Spinner} size=${32} />`
            : html`<${Icon} name=${failed ? 'alert-triangle' : 'check'} size=${32} />`}
        </span>
        <h2>${title}</h2>
        <p>${body}</p>
        ${failed && html`
          <a class="mcsh-slist__create" href=${`/servers/${uuid}`} onClick=${go(`/servers/${uuid}`)}>
            ${tt('installation.goToServer')}
          </a>
        `}
        ${busy && job && html`<${JobProgress} job=${job} class="mcsh-slist-empty__progress" />`}
        ${busy && job && rowStep && html`<p class="mcsh-slist-empty__stage">${rowStep}</p>`}
        ${busy && !job && jobLabel && html`<p class="mcsh-slist-empty__stage">${jobLabel}${attemptLine ? ` · ${attemptLine}` : ''}</p>`}
        ${busy && !job && !jobLabel && attemptLine && html`<p class="mcsh-slist-empty__stage">${attemptLine}</p>`}
        ${busy && install?.fallback && html`
          <p class="mcsh-slist-empty__stage">${tt('installCard.fallback', { fallback: install.fallback })}</p>
        `}
        ${busy && html`<p class="mcsh-slist-empty__note">${slow ? '' : tt('installation.doNotClose')}</p>`}
      </div>
    </div>
  `;
}

export function ServerInstallationPage({ id }) {
  const { uuid, error } = usePanelUuid(id);
  if (isMissingServerError(error)) return html`<${ServerMissing} />`;
  if (error) return html`<${ResolveError} message=${formatApiError(error)} />`;
  if (!uuid) return html`<div class="mcsh-page"><${BlockSkeleton} height="16rem" /></div>`;
  return html`
    <${WaitingPage}
      uuid=${uuid}
      titleKey="installation.title"
      descriptionKey="installation.description"
      doneStatuses=${['running', 'online', 'offline', 'stopped']}
      trackInstall
      timeoutMs=${900000}
    />
  `;
}

export function ResumingServerPage({ id }) {
  const { uuid, error } = usePanelUuid(id);
  if (isMissingServerError(error)) return html`<${ServerMissing} />`;
  if (error) return html`<${ResolveError} message=${formatApiError(error)} />`;
  if (!uuid) return html`<div class="mcsh-page"><${BlockSkeleton} height="16rem" /></div>`;
  return html`
    <${WaitingPage}
      uuid=${uuid}
      titleKey="resuming.title"
      descriptionKey="resuming.description"
      doneStatuses=${['running', 'online']}
      timeoutMs=${180000}
    />
  `;
}

