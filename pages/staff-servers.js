/**
 * Servers: every container behind one of the brand's orders, as one list.
 *
 * Until now a server was reachable only through its order. This is the
 * fleet view: status tiles with failing installs first, a search over name,
 * uuid, hostname, customer and IP, and beside it a status pick and a node
 * pick, as on the platform's Container Apps list, so "what is stopped on
 * fra-01" is two clicks. Like that list it opens on the running servers.
 * Rows open the staff server page. Every filter rides in the address bar
 * (`useUrlFilters`), so a view can be sent to a colleague and Back finds it.
 *
 * The row is the platform admin console's Container Apps row, with uptime
 * added. It is the one table in the console that mirrors the platform's, so
 * a server reads the same on both consoles:
 *
 *   Server · Status · Players · Uptime · Address · Owner · CPU · RAM · Disk
 *
 * Every header sorts the whole fleet through the API (`sort`, `dir`), a Sort
 * menu in the toolbar reaches the facts on a second line (node, IP, port,
 * runtime, created, the limits), and the list lands sorted by players online,
 * most first. While the page is open the rows on screen ask their nodes what
 * they are doing right now (`staff/servers/live`, every `LIVE_POLL_MS`) and
 * fold the answer into the row; the sweep's last reading shows until then.
 *
 * A row on a node that is down says so in its Status cell, and a callout
 * above the table counts the rows it holds. The live poll leaves those rows
 * out, and the list is read again once a minute while one is down, because
 * that read (the database's) is what says the node is back.
 *
 * The list works like the Customers list. A row opens a quick view of the
 * server (its title and Open go to the page), `j` and `k` move through the
 * rows, `Enter` peeks, `o` opens the page and `x` ticks a row; the Views menu
 * keeps a status, node and order under a name; the header says when the last
 * reading arrived; and a tile with nothing behind it is quiet.
 *
 * Rows can be selected: a bar above the table suspends, unsuspends,
 * terminates, or pauses or bans the owners of the selection in one go, with
 * a reason and a ticket per customer (`staff-fleet-bulk.js`). With the page
 * ticked, the bar offers every server the filter matches, counted by the
 * bulk-run preview, and the action then starts a bulk run. The Watch bucket is
 * where a miner hunt starts: free servers holding an extra port or running
 * a week without a stop.
 *
 * Behind ⋯ in the header sits the one fleet-wide action the API offers:
 * heal every broken install on the brand (`staff/servers/heal-installs`),
 * confirmed with the count from the stat strip and summed up in the toast.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { Select } from '../components/select.js';
import { can, needsRole, useAudience, useMe, withAudience } from '../lib/staff-view.js';
import { LIVE_POLL_MS, applyLive, liveKey, liveOutageNews, mergeLive } from '../lib/staff-fleet-live.js';
import { OUTAGE_RECHECK_MS, fleetOutage, outageActive } from '../lib/staff-node-outage.js';
import { peek, publish } from '../lib/panel-resource.js';
import { PlayersCell, PowerCell, UptimeCell, UsageCell } from '../components/staff-fleet-cells.js';
import { BulkRunStartModal, FleetBulkBar, FleetBulkModal, Tick } from '../components/staff-fleet-bulk.js';
import { EMPTY_FILTERS, FleetFilters, activeFilterCount, applyFilters, filterChips, writeFilters } from '../components/staff-fleet-filters.js';
import {
  BulkRunModal,
  Button,
  Callout,
  CopyText,
  CustomerLink,
  DataTable,
  IdChip,
  LoadError,
  Menu,
  Panel,
  RowSub,
  RowTitle,
  SearchField,
  SelectAllMatching,
  Stat,
  StatStrip,
  StaffGate,
  StaffPage,
  StaffWait,
  StatusPill,
  Toolbar,
  ViewsMenu,
  cx,
  describe,
  toDate,
  useFirstPageOnAudience,
  useLoad,
  useQuickView,
  useSavedViews,
  useStaffConfirm,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const PAGE = 50;
/** The last live reading the page kept, so a list seen before draws its power, players and usage in the first frame. */
const LIVE_KEY = 'staff:servers:live';
/** The most broken installs one `heal-installs` call takes; the API caps it there. */
const HEAL_BATCH = 25;

/** The toast after `heal-installs`, from its `{ healed, reinstalled, failed }` outcome. */
export function healSummary(out) {
  const healed = Number(out?.healed) || 0;
  const reinstalled = Number(out?.reinstalled) || 0;
  const failed = Number(out?.failed) || 0;
  if (!healed && !reinstalled && !failed) return { text: 'No broken install to heal on the brand', tone: 'ok' };
  const text = [
    healed && `${healed} marked running, files were in place`,
    reinstalled && `${reinstalled} reinstalling`,
    failed && `${failed} could not be healed`,
  ].filter(Boolean).join(' · ');
  return { text, tone: !healed && !reinstalled ? 'error' : 'ok' };
}

/** "Every status" in the address, which has to spell it out: a bare `/staff/servers` is the default. */
export const ALL_STATUSES = 'all';
/** What the list opens on: the servers whose node says they are up, as the platform's Container Apps list does. */
export const DEFAULT_STATUS = 'running';

/**
 * The status pick, grouped as the platform's is: what the daemon was last
 * seen doing, the lifecycle that stops a server running, then the console's
 * own two lists. Each value is a `status` word the API answers; `empty` says
 * what an empty bucket means, and `good` marks the ones where that is good news.
 */
export const STATUS_GROUPS = [
  {
    label: 'Power',
    options: [
      { value: 'running', label: 'Running', empty: 'No server on the brand is running right now.' },
      { value: 'offline', label: 'Stopped', empty: 'No server on the brand is stopped right now.' },
      { value: 'starting', label: 'Starting', empty: 'No server is starting right now.' },
      { value: 'stopping', label: 'Stopping', empty: 'No server is stopping right now.' },
      { value: 'unknown', label: 'No reading yet', empty: 'Every server has been read by its node.', good: true },
    ],
  },
  {
    label: 'Lifecycle',
    options: [
      { value: 'installing', label: 'Installing', empty: 'No install is running right now.' },
      { value: 'install_failed', label: 'Install failed', empty: 'No install has failed.', good: true },
      { value: 'suspended', label: 'Suspended', empty: 'No server is suspended.' },
      { value: 'transferring', label: 'Transferring', empty: 'No server is moving between nodes.' },
    ],
  },
  {
    label: 'To check',
    options: [
      { value: 'attention', label: 'Needs attention', empty: 'Nothing needs attention: no install has failed, stalled or is moving between nodes.', good: true },
      { value: 'watch', label: 'Watch', empty: 'Nothing to watch: no free server holds an extra port or has run a week without a stop.', good: true },
    ],
  },
];

/**
 * Every status word the list answers. Free tier is the audience switch's
 * now, so the pick leaves it out, but a link that carries it still works.
 */
export const BUCKETS = [
  { value: ALL_STATUSES, label: 'Every status' },
  ...STATUS_GROUPS.flatMap((g) => g.options),
  { value: 'free', label: 'Free tier', empty: 'No server is on the free tier.' },
];
const BUCKET_BY_VALUE = new Map(BUCKETS.map((b) => [b.value, b]));
const PICKED = new Set([ALL_STATUSES, ...STATUS_GROUPS.flatMap((g) => g.options.map((o) => o.value))]);

/** The status the list shows for the address's word: one it does not know (a mistyped link) is the default. */
export function listStatus(word) {
  return BUCKET_BY_VALUE.has(word) ? word : DEFAULT_STATUS;
}

/** The pick's options for `status`: every status, the groups, and a word the pick leaves out while it is on, so the pick never reads wrong over the list. */
export function statusOptions(status) {
  return [
    { value: ALL_STATUSES, label: 'Every status' },
    ...STATUS_GROUPS,
    ...(PICKED.has(status) ? [] : [BUCKET_BY_VALUE.get(listStatus(status))]),
  ];
}

const TILES = [
  { value: 'attention', icon: 'alert-triangle', tone: 'warn', sub: 'Failed, slow or moving' },
  { value: 'install_failed', icon: 'x-circle', tone: 'danger', sub: 'The install did not finish' },
  { value: 'installing', icon: 'loader', tone: 'info', sub: 'Being set up on a node' },
  { value: 'running', icon: 'server', tone: 'accent', sub: 'Up, as their node says' },
  { value: 'suspended', icon: 'ban', tone: 'muted', sub: 'Owners cannot start them' },
  { value: 'watch', icon: 'eye', tone: 'time', sub: 'Free, in real use' },
];

/**
 * What the fleet can be ordered by: the API's `sort` keys, each with the
 * word the Sort menu shows, the direction a first click takes (names read A
 * to Z, figures biggest first, dates newest first) and the words for either
 * direction. The platform's Container Apps list carries the same keys in
 * the same order.
 */
export const SORT_OPTIONS = Object.freeze([
  { value: 'players', label: 'Players online', dir: 'desc', icon: 'users', kind: 'figure' },
  { value: 'uptime', label: 'Uptime', dir: 'desc', icon: 'timer', kind: 'figure' },
  { value: 'created', label: 'Created', dir: 'desc', icon: 'calendar', kind: 'date' },
  { value: 'updated', label: 'Updated', dir: 'desc', icon: 'clock', kind: 'date' },
  { value: 'name', label: 'Name', dir: 'asc', icon: 'tag', kind: 'text' },
  { value: 'status', label: 'Status', dir: 'asc', icon: 'activity', kind: 'status' },
  { value: 'join_address', label: 'Join address', dir: 'asc', icon: 'link', kind: 'text' },
  { value: 'ip', label: 'IP address', dir: 'asc', icon: 'globe', kind: 'text' },
  { value: 'port', label: 'Port', dir: 'asc', icon: 'hash', kind: 'figure' },
  { value: 'node', label: 'Node', dir: 'asc', icon: 'server', kind: 'text' },
  { value: 'owner', label: 'Owner', dir: 'asc', icon: 'user', kind: 'text' },
  { value: 'template', label: 'Runtime', dir: 'asc', icon: 'box', kind: 'text' },
  { value: 'cpu', label: 'CPU in use', dir: 'desc', icon: 'cpu', kind: 'figure' },
  { value: 'memory', label: 'RAM in use', dir: 'desc', icon: 'memory', kind: 'figure' },
  { value: 'disk', label: 'Disk in use', dir: 'desc', icon: 'hard-drive', kind: 'figure' },
  { value: 'cpu_limit', label: 'CPU limit', dir: 'desc', icon: 'gauge', kind: 'figure' },
  { value: 'memory_limit', label: 'RAM limit', dir: 'desc', icon: 'gauge', kind: 'figure' },
  { value: 'disk_limit', label: 'Disk limit', dir: 'desc', icon: 'gauge', kind: 'figure' },
  { value: 'id', label: 'Server ID', dir: 'desc', icon: 'hash', kind: 'figure' },
]);
/** The list lands sorted by players online, most first: the busiest servers are the ones staff are asked about. */
export const DEFAULT_SORT = 'players';
const SORT_BY_KEY = new Map(SORT_OPTIONS.map((o) => [o.value, o]));

/** The direction a key is first read in, or '' for a key the list cannot sort by. */
export function defaultSortDir(key) {
  return SORT_BY_KEY.get(key)?.dir || '';
}

/** "A to Z", "biggest first", "newest first", "running first": what `dir` means for `key`. */
export function sortDirWord(key, dir) {
  const kind = SORT_BY_KEY.get(key)?.kind || 'text';
  const desc = dir === 'desc';
  if (kind === 'date') return desc ? 'newest first' : 'oldest first';
  if (kind === 'figure') return desc ? 'biggest first' : 'smallest first';
  if (kind === 'status') return desc ? 'running last' : 'running first';
  return desc ? 'Z to A' : 'A to Z';
}

/**
 * Every filter with its empty value: what the address carries. `dir` is
 * empty when it is the key's own direction, so `?sort=name` reads A to Z and
 * a bare `/staff/servers` is the running servers, most players first.
 */
export const DEFAULTS = Object.freeze({ status: DEFAULT_STATUS, q: '', node: '', sort: DEFAULT_SORT, dir: '', offset: 0, pattern_id: '', ...EMPTY_FILTERS });

/**
 * The Views menu's built-in views, in the status words of the pick. Running
 * is the list's own default, so its query is empty; Idle is the running
 * servers with the fewest players first.
 */
export const PRESETS = Object.freeze([
  { key: 'running', label: 'Running', icon: 'server', query: {} },
  { key: 'attention', label: 'Needs attention', icon: 'alert-triangle', query: { status: 'attention' } },
  { key: 'install_failed', label: 'Install failed', icon: 'x-circle', query: { status: 'install_failed' } },
  { key: 'idle', label: 'Idle', icon: 'bed', query: { status: 'running', sort: 'players', dir: 'asc' } },
  { key: 'suspended', label: 'Suspended', icon: 'ban', query: { status: 'suspended' } },
  { key: 'watch', label: 'Watch', icon: 'eye', query: { status: 'watch' } },
  { key: 'all', label: 'Every server', icon: 'layers', query: { status: ALL_STATUSES } },
]);

/** The drawer's filters a bulk run cannot take: they read live figures, so the selection would move under the run. */
const RUN_UNSUPPORTED = ['min_extra_ports', 'up_days_min', 'cpu_min', 'cpu_of_limit_min'];

/**
 * The list's filter as a bulk run's `filter`: the keys the fleet request
 * sends that a run takes. `audience` is the switch's, as `withAudience`
 * sends it.
 */
export function fleetRunFilter(filters, { status, audience } = {}) {
  const out = {};
  if (status && status !== ALL_STATUSES) out.status = status;
  if (filters.q) out.q = filters.q;
  if (filters.node) out.node_id = String(filters.node);
  if (audience && audience !== 'all') out.audience = audience;
  for (const key of ['name', 'owner', 'software', 'created_after', 'created_before', 'pattern_id']) {
    if (filters[key]) out[key] = String(filters[key]);
  }
  return out;
}

/** What the audience switch scopes the fleet to, as the page's one-line subtitle. */
const SCOPE = {
  paid: 'Servers of paying customers',
  free: 'Servers on the free tier',
  all: 'Every server behind one of the brand\'s orders',
};

export function bucketLabel(value) {
  return (BUCKETS.find((b) => b.value === value) || {}).label || String(value || '').replace(/_/g, ' ');
}

/** "deletes in 6 days" / "deletes tomorrow" / "deletes today" for a deletion date; '' when there is none. */
export function deletesIn(value) {
  if (!value) return '';
  const at = toDate(value);
  if (!at) return '';
  const days = Math.ceil((at.getTime() - Date.now()) / 86400000);
  if (days <= 0) return 'deletes today';
  if (days === 1) return 'deletes tomorrow';
  return `deletes in ${days} days`;
}

/** "CPU 240% · 80% of limit" from the sweep's hourly average; '' before it has one. */
export function cpuLine(cpu) {
  if (!cpu || cpu.avg_1h == null) return '';
  const pct = cpu.avg_1h_of_limit != null ? ` · ${cpu.avg_1h_of_limit}% of limit` : '';
  return `CPU ${Math.round(cpu.avg_1h)}%${pct}`;
}

/** The hourly average as one clause of the CPU cell's tooltip: "hourly average 240% · 80% of limit". */
export function hourlyNote(r) {
  const line = cpuLine(r.cpu);
  return line ? `hourly average ${line.replace(/^CPU /, '')}` : '';
}

/** What the tiles count, for the page's help: the two buckets whose names do not explain themselves. */
const BUCKETS_HELP = 'The list opens on the servers their node says are running; the Status pick shows the rest, or every status at once. Needs attention is every server whose install failed or stalled, or that is moving between nodes. Watch is the free tier in real use: a free server holding an extra port or running a week without a stop. That is where a miner hunt starts. CPU, RAM and disk show what each server uses against its limit, live from the node while this page is open; 100% of CPU is one core.';

/**
 * The list's address for `current` with `patch` applied: a tile's link,
 * always on the first page and in the order the list is in. The drawer's
 * keys are written by its own `writeFilters`, so a tile and the drawer spell
 * the address the same way. The default status is left out and every other
 * one written, `status=all` included.
 */
export function fleetHref(current, patch = {}) {
  const filters = { ...current, ...patch };
  const url = new URL('/staff/servers', window.location.origin);
  if (filters.status && filters.status !== DEFAULT_STATUS) url.searchParams.set('status', filters.status);
  if (filters.q) url.searchParams.set('q', filters.q);
  if (filters.node) url.searchParams.set('node', String(filters.node));
  if (filters.pattern_id) url.searchParams.set('pattern_id', String(filters.pattern_id));
  if (filters.sort && filters.sort !== DEFAULT_SORT) url.searchParams.set('sort', filters.sort);
  if (filters.dir && filters.dir !== defaultSortDir(filters.sort || DEFAULT_SORT)) url.searchParams.set('dir', filters.dir);
  writeFilters(url, filters);
  return url.pathname + url.search;
}

function shortUuid(u) {
  return u ? String(u).slice(0, 8) : '';
}

/** The one line under the Status pill the platform's row does not carry: a suspension's deletion date. */
function deletionNote(r) {
  const text = deletesIn(r.termination_date);
  return text ? { text, title: `Deleted ${when(r.termination_date)}`, late: true } : null;
}

/**
 * The columns, keyed by the API's sort keys so a click on a header orders the
 * whole fleet by that column. First the record, then its state, then the
 * figures, then where it answers and who owns it, then what it uses:
 *
 *   Server | Status | Players | Uptime | Address | Owner | CPU | RAM | Disk
 *
 * Nine columns: the platform's row plus Uptime. Every figure column is a
 * `shrink` cell and only the name takes what is left (`fill`), yet on the
 * 1440 laptop the console is checked on the row is still some 130px wider
 * than its box: the kit pads every cell a rem a side, and ten cells of that
 * plus the 10rem floor of the fill column outrun the 1108px the page has
 * with the sidebar open. The wrap scrolls with the first column held still
 * until the kit offers a tight cell (the platform's `.is-tight`). Uptime and
 * Disk leave first as the column narrows, then Owner and RAM (`hideBelow`),
 * and on a phone the row stacks.
 */
export function fleetColumns({ selected = null, onToggle = null, onTogglePage = null, pageSelected = false, someSelected = false } = {}) {
  const pick = selected && onToggle ? [{
    key: 'pick',
    pick: true,
    label: onTogglePage ? html`<${Tick} checked=${pageSelected} indeterminate=${someSelected} onChange=${onTogglePage} label="Select every server on this page" />` : '',
    shrink: true,
    interactive: true,
    render: (r) => html`<${Tick} checked=${selected.has(r.uuid)} onChange=${() => onToggle(r.uuid)} label=${`Select ${r.name || r.uuid_short || r.uuid}`} />`,
  }] : [];
  return [
    ...pick,
    {
      // The name is the row's real link, the one a keyboard reaches and a
      // screen reader announces; the rest of the row is covered by DataTable.
      // Tags ride beside the name and drop under it when the column is
      // squeezed, so a tagged row bends before the table scrolls sideways.
      key: 'name',
      label: 'Server',
      fill: true,
      sortable: true,
      render: (r) => {
        const name = r.name || r.hostname || r.uuid_short || r.uuid;
        const tags = Array.isArray(r.tags) ? r.tags.filter((t) => t != null && t !== '').map(String) : [];
        const sub = [r.uuid_short || shortUuid(r.uuid), r.template_name].filter(Boolean).join(' · ');
        return html`
          <span class="mcsh-staff-inline">
            <${RowTitle} href=${r.uuid ? `/staff/servers/${r.uuid}` : undefined} title=${r.hostname && r.hostname !== r.name ? `${name} · ${r.hostname}` : undefined}>${name}<//>
            ${tags.length > 0 && html`
              <span class="mcsh-staff-inline" title=${`Tags: ${tags.join(', ')}`}>
                ${tags.slice(0, 2).map((t) => html`<${IdChip} key=${t} value=${t} prefix="" />`)}
                ${tags.length > 2 && html`<${IdChip} value=${`+${tags.length - 2}`} prefix="" title=${tags.slice(2).join(', ')} />`}
              </span>
            `}
          </span>
          ${sub && html`<${RowSub} mono>${sub}<//>`}
        `;
      },
    },
    {
      // Two facts: the lifecycle column, and the daemon's power state as last
      // recorded, with its age. The column alone read as power for years and
      // was wrong whenever nothing had looked at the daemon.
      key: 'status',
      label: 'Status',
      shrink: true,
      sortable: true,
      title: 'Sorted running first, then starting, stopping, stopped, no reading, and the states that forbid running',
      render: (r) => html`
        <${PowerCell}
          server=${r}
          beside=${r.locked && html`<${StatusPill} status="locked" size="sm" title="Locked by an abuse review" />`}
          note=${deletionNote(r)}
        />
      `,
    },
    {
      // No header hint: the mark would widen a narrow column; the cell's tooltip says where the figure comes from.
      key: 'players',
      tight: true,
      label: 'Players',
      shrink: true,
      align: 'num',
      sortable: true,
      render: (r) => html`<${PlayersCell} server=${r} />`,
    },
    {
      key: 'uptime',
      tight: true,
      label: 'Uptime',
      shrink: true,
      align: 'num',
      sortable: true,
      hideBelow: 'lg',
      title: 'How long the process has been up, from the node\u2019s last reading; nothing while it is not running',
      render: (r) => html`<${UptimeCell} server=${r} />`,
    },
    {
      // Where it answers, and under that where it runs: the hostname players
      // join by leads and a click copies it; the IP and port it resolves to
      // sit under it beside the node. A server without a join address shows
      // the IP where the hostname would be. The node alone says where: its
      // name starts with the location code (fra-01). IP and node sort from
      // the Sort menu.
      key: 'join_address',
      label: 'Address',
      shrink: true,
      sortable: true,
      render: (r) => {
        const join = typeof r.join_address === 'string' ? r.join_address.trim() : '';
        const ip = r.address || '';
        const where = r.node_name || (r.node_id ? `node ${r.node_id}` : '');
        const lead = join || ip;
        const sub = [join ? ip : '', where].filter(Boolean).join(' · ');
        const ports = r.extra_ports > 0 ? `+${r.extra_ports} port${r.extra_ports === 1 ? '' : 's'}` : '';
        if (!lead && !sub && !ports) return html`<span class="mcsh-quiet">—</span>`;
        return html`
          <span class="mcsh-staff-cell">
            ${lead ? html`<${CopyText} value=${lead} label=${join ? 'Copy join address' : 'Copy address'} />` : html`<span class="mcsh-quiet">—</span>`}
            ${(sub || ports) && html`
              <${RowSub} title=${[sub, ports && `${r.extra_ports} port${r.extra_ports === 1 ? '' : 's'} beyond the primary`].filter(Boolean).join(' · ')}>
                ${sub}${ports && html`${sub && ' · '}<span class=${cx(r.is_free && 'mcsh-staff-late')}>${ports}</span>`}
              <//>
            `}
          </span>
        `;
      },
    },
    {
      key: 'owner',
      label: 'Owner',
      shrink: true,
      sortable: true,
      hideBelow: 'md',
      render: (r) => html`<${CustomerLink} customer=${r.customer} id=${r.customer_id} email=${r.customer_email} compact=${true} />`,
    },
    // What the server uses against what it may, one figure to a column with
    // a thin meter under it. The limits alone were the old Resources column;
    // a limit says nothing about whether the server is anywhere near it.
    {
      key: 'cpu',
      tight: true,
      label: 'CPU',
      shrink: true,
      align: 'num',
      sortable: true,
      title: 'In use against the limit, as percent of one core: 400% is four cores. Live from the node while this page is open; between polls, the sweep\u2019s last reading',
      render: (r) => html`<${UsageCell} server=${r} metric="cpu" note=${hourlyNote(r)} />`,
    },
    {
      key: 'memory',
      tight: true,
      label: 'RAM',
      shrink: true,
      align: 'num',
      sortable: true,
      hideBelow: 'md',
      title: 'In use against the limit. Live from the node while this page is open; between polls, the sweep\u2019s last reading',
      render: (r) => html`<${UsageCell} server=${r} metric="memory" />`,
    },
    {
      key: 'disk',
      tight: true,
      label: 'Disk',
      shrink: true,
      align: 'num',
      sortable: true,
      hideBelow: 'lg',
      title: 'In use against the limit. The node measures disk every few minutes, so this moves more slowly than CPU and RAM',
      render: (r) => html`<${UsageCell} server=${r} metric="disk" />`,
    },
    // No Updated column: the status cell already says when the server was
    // last seen. Created and Updated are in the Sort menu.
  ];
}

const NO_ROWS = Object.freeze([]);

export function StaffServersPage() {
  const { filters, update } = useUrlFilters(DEFAULTS);
  const { q, node, offset } = filters;
  const status = listStatus(filters.status);
  // One fact behind the column headers and the Sort menu. An unknown key in
  // the address is the default order; an absent direction is the key's own.
  const sortKey = SORT_BY_KEY.has(filters.sort) ? filters.sort : DEFAULT_SORT;
  const dir = filters.dir === 'asc' || filters.dir === 'desc' ? filters.dir : defaultSortDir(sortKey);
  const [drawer, setDrawer] = useState(false);
  const [selected, setSelected] = useState(() => new Map());
  const [acting, setActing] = useState('');
  // Every server the filter matches, counted by the bulk-run preview: `{ total }`.
  const [allMatching, setAllMatching] = useState(null);
  const [counting, setCounting] = useState(false);
  const [starting, setStarting] = useState('');
  const [openRun, setOpenRun] = useState(null);
  // When the page last heard about its rows: the list's own load, then each live reading.
  const [readAt, setReadAt] = useState(null);
  const [audience] = useAudience();
  const me = useMe();
  useFirstPageOnAudience(audience, offset, update);
  const queryKey = JSON.stringify({ ...filters, offset: 0 });
  const activeFilters = activeFilterCount(filters);
  const patternId = filters.pattern_id;

  useEffect(() => { setSelected(new Map()); setAllMatching(null); }, [queryKey, audience]);

  const stats = useLoad(() => staffApi.get(withAudience('staff/servers/stats', audience)), [audience]);
  const list = useLoad(() => {
    const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset), sort: sortKey, dir });
    if (status !== ALL_STATUSES) params.set('status', status);
    if (q) params.set('q', q);
    if (node) params.set('node_id', node);
    if (patternId) params.set('pattern_id', patternId);
    applyFilters(params, filters);
    return staffApi.get(withAudience(`staff/servers?${params}`, audience));
  }, [queryKey, offset, audience]);
  // A suspension or a deletion from a row's drawer changes the list and the figures above it.
  const { node: quickNode } = useQuickView({ onChanged: () => { list.reload(); stats.reload(); } });
  // A pattern chip reads the pattern's value rather than its number.
  const patterns = useLoad(
    () => (patternId && can(me, 'support') ? staffApi.get('staff/abuse/patterns?status=all&limit=200').catch(() => null) : Promise.resolve(null)),
    [patternId, me?.role],
  );
  const pattern = patternId ? (patterns.data?.patterns || []).find((p) => String(p.id) === String(patternId)) : null;

  // Every few seconds while the tab is in view, the rows on screen ask their
  // nodes for their power state, players, CPU, RAM and disk.
  // One request for the page, answered from a short cache on the API, so two
  // people watching the same list cost the nodes one probe. The list itself
  // renders the sweep's last reading first, so nothing waits on this; a tab
  // in the background asks nothing until it is looked at again. The same
  // rows in another order are the same question, so a re-sort does not ask
  // again; a server the daemons skip keeps its last answer (`mergeLive`).
  // A row whose node is down is not asked about (`liveKey` leaves it out).
  const listed = Array.isArray(list.data) ? list.data : NO_ROWS;
  const reloadList = useRef(list.reload);
  reloadList.current = list.reload;
  const [live, setLive] = useState(() => peek(LIVE_KEY)?.data ?? null);
  const liveNow = useRef(live);
  const rows = useMemo(() => applyLive(listed, live), [listed, live]);
  const uuidsOnScreen = liveKey(listed);
  useEffect(() => { if (list.data) setReadAt(new Date()); }, [list.data]);
  useEffect(() => {
    if (!uuidsOnScreen) return undefined;
    let stopped = false;
    let inFlight = false;
    const tick = async () => {
      if (stopped || inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const out = await staffApi.get(`staff/servers/live?uuids=${uuidsOnScreen}`);
        if (!stopped && out && typeof out === 'object') {
          const merged = mergeLive(liveNow.current, out, uuidsOnScreen);
          liveNow.current = merged;
          publish(LIVE_KEY, merged);
          setLive(merged);
          setReadAt(new Date());
          // A node that went down since the list was read: the list's own read says so, and its rows stop being asked about.
          if (liveOutageNews(out)) reloadList.current();
        }
      } catch {
        // The page keeps the sweep's reading.
      } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(tick, LIVE_POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
    tick();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [uuidsOnScreen]);

  // Nothing asks a node that is down, so only the list's own read, which comes from the database, can say the
  // node is back: it is read again once a minute while a row on screen is on one, and not while the tab is hidden.
  const nodeDown = listed.some(outageActive);
  useEffect(() => {
    if (!nodeDown) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') reloadList.current();
    }, OUTAGE_RECHECK_MS);
    return () => clearInterval(timer);
  }, [nodeDown]);
  const down = fleetOutage(rows);

  // The Views menu reads the same cache entry. A pinned view chip that lands after the rows would wrap the toolbar and push the list down, so the page waits for the views too (the gate's cap bounds it).
  const savedViews = useSavedViews('servers');
  // The rows and the views are what the page waits for; the tiles, the node pick and the pattern name fill in.
  const settled = !list.loading && savedViews.loaded;

  const counts = stats.data || {};
  const nodes = counts.nodes || [];
  const nodeName = (id) => (nodes.find((n) => String(n.id) === String(id)) || {}).name || `node ${id}`;
  // A node from the address shows in the pick before the counts have named it.
  const nodeOptions = [
    { value: '', label: 'Every node' },
    ...nodes.map((n) => ({ value: String(n.id), label: n.name, hint: `${n.total} server${n.total === 1 ? '' : 's'}${n.install_failed ? ` · ${n.install_failed} failing` : ''}` })),
    ...(node && !nodes.some((n) => String(n.id) === String(node)) ? [{ value: String(node), label: nodeName(node) }] : []),
  ];
  const canSelect = can(me, 'support');
  const filtered = status !== ALL_STATUSES || Boolean(q) || Boolean(node) || Boolean(patternId) || activeFilters > 0;
  // Clearing goes to every status, as on the platform's list, and leaves the
  // order alone: how the list is sorted is not a filter.
  const clearFilters = () => update({ ...DEFAULTS, status: ALL_STATUSES, sort: filters.sort, dir: filters.dir });

  // A new key starts in its own direction; the same key turns round. The
  // direction leaves the address when it is the key's own.
  const setSort = (key, nextDir) => {
    const want = nextDir === 'asc' || nextDir === 'desc' ? nextDir : defaultSortDir(key) || 'asc';
    update({ sort: key, dir: want === defaultSortDir(key) ? '' : want });
  };
  // Reverse order leads: it is the one item wanted whatever the key, and a
  // menu of nineteen keys scrolls inside itself on a short screen, so the
  // tail (the limits, the id) is the part that may take a scroll to reach.
  const current = SORT_BY_KEY.get(sortKey);
  const sortItems = [
    {
      label: 'Reverse order',
      icon: dir === 'desc' ? 'arrow-up' : 'arrow-down',
      hint: `${current.label} · ${sortDirWord(sortKey, dir === 'desc' ? 'asc' : 'desc')}`,
      onClick: () => setSort(sortKey, dir === 'desc' ? 'asc' : 'desc'),
    },
    { separator: true },
    { heading: 'Sort by' },
    ...SORT_OPTIONS.map((o) => ({
      label: o.label,
      icon: o.icon,
      hint: o.value === sortKey ? `Sorted this way · ${sortDirWord(o.value, dir)}` : undefined,
      onClick: () => setSort(o.value, o.value === sortKey ? dir : o.dir),
    })),
  ];
  const sortMenu = html`<${Menu} label=${`Sort: ${current.label}`} icon="arrow-up-down" size="sm" variant="ghost" ariaLabel="Sort" items=${sortItems} />`;

  // Fleet-wide heal: the API takes the oldest broken installs (failed, or
  // installing with nothing driving them) up to its cap, reads each disk
  // before deciding, and answers with counts; the confirm quotes the strip.
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const [healing, setHealing] = useState(false);
  const brokenCount = (Number(counts.install_failed) || 0);
  const healAll = async () => {
    const stalled = Number(counts.installing) || 0;
    const ok = await confirm({
      title: brokenCount ? `Heal ${brokenCount === 1 ? 'the failed install' : `${brokenCount} failed installs`} on the brand?` : 'Heal every broken install on the brand?',
      body: html`<p>${brokenCount ? `${brokenCount} install${brokenCount === 1 ? ' has' : 's have'} failed` : 'No install shows as failed'}${stalled ? `, and ${stalled} ${stalled === 1 ? 'is' : 'are'} installing; a stalled one is healed too` : ''}. Each is taken in turn, oldest first: the disk is read, and a server whose files are in place is marked running with nothing reinstalled; otherwise its install runs again.${brokenCount + stalled > HEAL_BATCH ? ` Only the oldest ${HEAL_BATCH} are taken this time; run it again for the rest.` : ''}</p>`,
      confirmLabel: 'Heal installs',
      icon: 'wrench',
    });
    if (!ok) return;
    setHealing(true);
    try {
      const out = await staffApi.post(`staff/servers/heal-installs?limit=${HEAL_BATCH}`);
      const said = healSummary(out);
      showToast(said.text, said.tone);
      list.reload();
      stats.reload();
    } catch (err) {
      showToast(`Could not heal the failed installs · ${describe(err)}`, 'error');
    } finally {
      setHealing(false);
    }
  };
  // The one fleet-wide action is a header button, not a menu of one. Below
  // Tier 3 it stays, dimmed, with the role it needs.
  const healButton = me && html`
    <${Button} size="sm" variant="ghost" icon="wrench" loading=${healing} onClick=${healAll}
      disabledReason=${canSelect ? undefined : needsRole('support')}
      title=${brokenCount ? `${brokenCount} failed on the brand` : 'Reads each disk before reinstalling'}>Heal every failed install…<//>
  `;

  // Selection is keyed by uuid and keeps the row, so the bar and the modal
  // can name owners after the page has moved on.
  const toggle = (uuid) => setSelected((prev) => {
    const next = new Map(prev);
    if (next.has(uuid)) next.delete(uuid);
    else {
      const row = rows.find((r) => r.uuid === uuid);
      if (row) next.set(uuid, row);
    }
    return next;
  });
  const pageSelected = rows.length > 0 && rows.every((r) => selected.has(r.uuid));
  const selectPage = () => setSelected((prev) => {
    const next = new Map(prev);
    if (pageSelected) rows.forEach((r) => next.delete(r.uuid));
    else rows.forEach((r) => next.set(r.uuid, r));
    return next;
  });
  const selectedRows = Array.from(selected.values());

  const chips = [
    patternId && { key: 'pattern', label: pattern?.value ? `Pattern: ${pattern.value}` : `Pattern #${patternId}`, onRemove: () => update({ pattern_id: '' }) },
    status !== ALL_STATUSES && { key: 'status', label: `Status: ${bucketLabel(status)}`, onRemove: () => update({ status: ALL_STATUSES }) },
    node && { key: 'node', label: `Node: ${nodeName(node)}`, onRemove: () => update({ node: '' }) },
    q && { key: 'q', label: `“${q}”`, onRemove: () => update({ q: '' }) },
    ...filterChips(filters, update),
  ];
  const paged = offset > 0 || rows.length >= PAGE;

  // Select every match: the fleet pages without a total, so the preview counts it.
  const runFilter = fleetRunFilter(filters, { status, audience });
  const unsupported = RUN_UNSUPPORTED.some((k) => filters[k]);
  const countMatches = async () => {
    setCounting(true);
    try {
      const out = await staffApi.post('staff/abuse/bulk-runs/preview', { target: 'servers', filter: runFilter });
      setAllMatching({ total: Number(out?.total) || 0, max: out?.max });
    } catch (err) {
      showToast(`Could not count the matching servers · ${describe(err)}`, 'error');
    } finally {
      setCounting(false);
    }
  };
  const selectAll = canSelect && pageSelected && paged ? html`
    <${SelectAllMatching} pageCount=${rows.length} total=${allMatching?.total} all=${Boolean(allMatching)} noun="server" loading=${counting}
      reason=${unsupported ? 'Clear the ports, uptime and CPU filters to act on every match' : Object.keys(runFilter).length ? undefined : 'Filter the list to act on every match'}
      onSelectAll=${countMatches} onSelectPage=${() => setAllMatching(null)} />
  ` : null;
  const tooMany = allMatching && allMatching.max != null && allMatching.total > Number(allMatching.max);
  const pickAction = (key) => {
    if (!allMatching) { setActing(key); return; }
    if (tooMany) { showToast(`${allMatching.total} servers match and a bulk run takes at most ${allMatching.max} · narrow the filter`, 'error'); return; }
    setStarting(key);
  };

  // Filtered: the console's "No X match these filters", with the sentence that says
  // whether the bucket being empty is good news; none at all: how a server arrives.
  // Under a status, the way out keeps the search and widens the status, since a
  // server somebody is looking for is as likely stopped as running.
  const clear = html`<${Button} size="sm" variant="outline" onClick=${clearFilters}>Clear filters<//>`;
  const everyStatus = html`<${Button} size="sm" variant="outline" onClick=${() => update({ status: ALL_STATUSES })}>Show every status<//>`;
  const bucket = BUCKET_BY_VALUE.get(status);
  const emptyState = q || activeFilters || node
    ? status === ALL_STATUSES
      ? { title: 'No servers match these filters', body: 'Widen the search or clear a filter.', icon: 'search', action: clear }
      : { title: 'No servers match these filters', body: `Status is set to ${bucket.label}; a server in another state may match.`, icon: 'search', action: everyStatus }
    : status !== ALL_STATUSES ? { title: 'No servers match these filters', body: bucket.empty, icon: bucket.good ? 'check-circle' : 'server', action: everyStatus }
      : audience !== 'all' ? { title: 'No servers in this audience', body: 'Switch the audience above the navigation to see every server.', icon: 'server' }
        : { title: 'No servers yet', body: 'A server appears here once one of the brand\'s orders provisions it.', icon: 'server' };

  return html`
    <${StaffPage}
      icon="server"
      title="Servers"
      subtitle=${SCOPE[audience] || SCOPE.all}
      help=${BUCKETS_HELP}
      onRefresh=${() => Promise.all([list.reload(), stats.reload()])}
      refreshing=${list.loading && Boolean(list.data)}
      updatedAt=${readAt}
      actions=${healButton}
    >
      ${(list.error || stats.error) && html`<${LoadError} message=${list.error || stats.error} onRetry=${() => { list.reload(); stats.reload(); }} />`}

      <${StaffGate} ready=${settled} wait=${html`<${StaffWait} tiles=${6} rows=${8} height="2.5rem" />`}>
      <${StatStrip} cols=${6}>
        ${TILES.map((t) => html`
          <${Stat}
            key=${t.value}
            icon=${t.icon}
            tone=${t.tone}
            quiet=${stats.data != null && !Number(counts[t.value])}
            label=${bucketLabel(t.value)}
            value=${counts[t.value]}
            sub=${t.sub}
            loading=${stats.loading && !stats.data}
            href=${fleetHref(filters, { status: status === t.value ? ALL_STATUSES : t.value })}
            active=${status === t.value}
          />
        `)}
      <//>

      ${down && html`<${Callout} tone=${down.tone} title=${down.title}>${down.body}<//>`}

      <${Panel} flush=${true}>
        <${Toolbar}
          active=${chips}
          onReset=${filtered ? clearFilters : undefined}
          count=${list.data ? rows.length : undefined}
          countLabel=${paged ? 'on this page' : rows.length === 1 ? 'server' : 'servers'}
          right=${sortMenu}
        >
          <${SearchField} value=${q} onChange=${(text) => update({ q: text })} debounce=${300} shortcut size="sm" placeholder="Name, hostname, customer or IP" ariaLabel="Search servers" />
          <div class="mcsh-staff-toolbar__picks">
            <${Select} value=${status} options=${statusOptions(status)} onChange=${(v) => update({ status: v })} aria-label="Status" class="mcsh-staff-pick" />
            <${Select} value=${node} options=${nodeOptions} onChange=${(v) => update({ node: v })} aria-label="Node" class="mcsh-staff-pick" disabled=${nodeOptions.length === 1} />
            <${ViewsMenu} entity="servers" filters=${filters} defaults=${DEFAULTS} presets=${PRESETS} onApply=${(patch) => update(patch)} />
            <${Button}
              size="sm"
              variant=${activeFilters ? 'accent' : 'ghost'}
              icon="filter"
              aria-expanded=${drawer ? 'true' : 'false'}
              title="Narrow by name, owner, software, creation date, ports, uptime or CPU"
              onClick=${() => setDrawer(true)}
            >Filters…${activeFilters ? ` · ${activeFilters}` : ''}<//>
          </div>
        <//>
        ${selected.size > 0 && html`<${FleetBulkBar} rows=${selectedRows} me=${me} busy=${Boolean(acting || starting)} onPick=${pickAction}
          onClear=${() => { setSelected(new Map()); setAllMatching(null); }} selectAll=${selectAll} allCount=${allMatching ? allMatching.total : null} />`}
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          rowKey=${(r) => r.uuid}
          rowClass=${(r) => (selected.has(r.uuid) ? 'is-selected' : '')}
          stack
          compact
          sort=${{ key: sortKey, dir, onChange: (key, next) => setSort(key, key === sortKey ? next : defaultSortDir(key)) }}
          emptyTitle=${emptyState.title}
          emptyBody=${emptyState.body}
          emptyIcon=${emptyState.icon}
          emptyAction=${emptyState.action}
          rowHref=${(row) => `/staff/servers/${row.uuid}`}
          quickView=${{ kind: 'server', idKey: 'uuid' }}
          columns=${fleetColumns(canSelect ? { selected, onToggle: toggle, onTogglePage: selectPage, pageSelected, someSelected: rows.some((r) => selected.has(r.uuid)) } : {})}
          pagination=${{ offset, limit: PAGE, count: rows.length, onPageChange: (next) => update({ offset: next }) }}
        />
      <//>
      <//>
      ${drawer && html`
        <${FleetFilters}
          value=${filters}
          onChange=${(next) => update(next)}
          onClear=${() => update({ ...EMPTY_FILTERS })}
          onClose=${() => setDrawer(false)}
        />
      `}
      ${acting && html`<${FleetBulkModal} action=${acting} rows=${selectedRows} onClose=${() => setActing('')} onDone=${() => { setActing(''); setSelected(new Map()); list.reload(); stats.reload(); }} />`}
      ${starting && allMatching && html`<${BulkRunStartModal} target="servers" filter=${runFilter} total=${allMatching.total} me=${me} action=${starting} pattern=${pattern}
        onClose=${() => setStarting('')}
        onStarted=${(started) => { setStarting(''); setSelected(new Map()); setAllMatching(null); setOpenRun(started); }} />`}
      ${openRun && html`<${BulkRunModal} uuid=${openRun.uuid} run=${openRun} canCancel=${canSelect}
        onClose=${() => { setOpenRun(null); list.reload(); stats.reload(); }} />`}
      ${confirmModal}
      ${quickNode}
    <//>
  `;
}
