/**
 * `/servers`: the customer's servers, and the things done to them.
 *
 * Four views behind one segmented switch: the Minecraft list, external
 * servers, the account's snapshots and its floating IPs. The page is laid
 * out in the panel's own grammar so that leaving a server's dashboard for the
 * list is not a change of product: the switch stands where the panel's
 * sidebar navigation stands, each view opens with the panel's tab head (a
 * tinted mark, a title, one line under it, actions on the right), and the
 * rows, pills, empty states and dialogs are the panel's.
 *
 * The list itself keeps what the original's "Your Servers" got right: a
 * single column of rows with a status rail, live CPU / memory / disk on
 * large screens (Wings socket, ~1s, same as the original's
 * subscribeToStats), and per-row power controls.
 *
 * The External tab lists servers the customer hosts elsewhere and proxies
 * through a join address here. They have no power buttons and no Wings
 * stats; the rail and pill read the last status ping of the backend.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useT } from '../lib/i18n.js';
import { OUTAGE_STATE, deriveServerState } from '../lib/server-state.js';
import { isMachineAwayError, outageActive } from '../lib/server-outage.js';
import { bytes, hostPort } from '../lib/format.js';
import { getQuery, navigate } from '../router.js';
import { EmptyCard, ErrorState } from '../components/ui.js';
import { PageSkeleton } from '../components/skeleton.js';
import { showToast } from '../components/toast.js';
import { serverUuidOf } from '../lib/server-ref.js';
import {
  addressLine, isExternalServer, serviceHref, serviceName, serviceState, toneClass,
} from '../lib/service-state.js';
import { isFreeServer, isWakeChallengeError, sendServerPower } from '../lib/server-power.js';
import { powerUiPhase } from '../components/sleep-panel.js';
import { useServerListLive } from '../lib/server-list-live.js';
import { useMyServers } from '../lib/use-services.js';
import { refreshServices, watchServices } from '../lib/services-store.js';
import { useSnapshotAllowance } from '../lib/use-snapshot-allowance.js';
import { refreshSnapshotAllowance, snapshotAllowanceStore } from '../lib/snapshot-allowance.js';
import { AccountSnapshots, warmAccountSnapshots } from './snapshots.js';
import { RetentionNotice } from './server-snapshots.js';
import { NetworkingTab, ORDER_HREF, warmIps } from './ips.js';
import { HeardAboutAfterFreeOrder } from '../components/heard-about.js';
import { NewAccountNotice } from '../components/new-account-notice.js';

const html = htm.bind(h);

const PAGE_SIZE = 10;
const RUNNING = ['running', 'online'];


function serviceAddress(service) {
  return (
    service?.join_address
    || service?.resource?.detail?.join_address
    || service?.resource?.address
    || service?.config?.gameproxy_fqdn
    || ''
  );
}

/**
 * Wings / live state, not the billing row (`active` is not "running").
 *
 * Without a live reading the row falls back to the recorded power block on
 * the resource (the daemon's state as the panel last observed it, with an
 * age), and to "checking" when that is stale or unknown. Never to
 * `resource.status`, the lifecycle column, and never to "offline" on no
 * evidence: a row that said Offline for a server people were playing on was
 * this fallback.
 *
 * A row whose machine is confirmed away (`outage.active`, on the row or on the
 * live read) reads "Not responding" whatever the last frame said: nobody knows
 * what that server is doing.
 */
export function powerStatus(service, live) {
  if (service?.status === 'suspended' || live?.state === 'suspended') return 'suspended';
  if (['pending', 'provisioning', 'installing', 'installed', 'install_failed', 'busy'].includes(service?.status)) {
    return service.status;
  }
  if (outageActive(service) || outageActive(live)) return OUTAGE_STATE;
  if (live?.state) return live.state;
  const derived = deriveServerState({ server: service?.resource || {} });
  return derived.checking || (derived.kind === 'recorded' && derived.stale) ? 'checking' : derived.state;
}

function statusRail(status) {
  const key = String(status || '').toLowerCase();
  if (RUNNING.includes(key)) return 'is-running';
  if (['starting', 'installing', 'installed', 'provisioning', 'checking'].includes(key)) return 'is-busy';
  if (key === 'suspended') return 'is-suspended';
  if (key === OUTAGE_STATE) return 'is-away';
  return 'is-stopped';
}

function statusPill(status) {
  const key = String(status || '').toLowerCase();
  if (RUNNING.includes(key)) return 'is-running';
  if (['starting', 'installing', 'installed', 'provisioning', 'checking'].includes(key)) return 'is-busy';
  if (key === 'suspended') return 'is-suspended';
  if (key === OUTAGE_STATE) return 'is-away';
  return 'is-stopped';
}

/**
 * The daemon's lowercase state as the panel's pill writes it: "Running". The
 * word is `server:status.<state>` when the language has one, and the state
 * itself, capitalised, when it has none.
 */
function statusWord(ts, status) {
  const key = String(status || 'checking');
  const spoken = key.replace(/_/g, ' ');
  return ts(`status.${key}`, { defaultValue: spoken.charAt(0).toUpperCase() + spoken.slice(1) });
}

/**
 * A row's body: the way into the server, or, while it is being deleted, the
 * same body with nowhere to go. The API refuses a server being deleted, so a
 * link would only open onto that refusal.
 */
function RowBody({ href, inert, children }) {
  if (inert) return html`<div class="mcsh-slist-row__main">${children}</div>`;
  return html`<a class="mcsh-slist-row__main" href=${href} onClick=${go(href)}>${children}</a>`;
}

function ServerRow({ t, service, live, pendingKey, onPower }) {
  const ts = useT('server');
  const uuid = serverUuidOf(service);
  const href = serviceHref(service);
  const status = powerStatus(service, live);
  const running = RUNNING.includes(status);
  const [stopPressed, setStopPressed] = useState(false);
  const ui = powerUiPhase({
    wingsState: status,
    waking: pendingKey === `${uuid}-start` || pendingKey === `${uuid}-restart`,
    startQueuePending: pendingKey === `${uuid}-start` || pendingKey === `${uuid}-restart`,
    stopPressed,
  });
  const installing = ['installing', 'installed', 'busy', 'provisioning'].includes(status);
  const suspended = status === 'suspended';
  // The machine the server lives on is away: nothing can be started or
  // stopped, and each button says why in place of its own name. Kill, which
  // stands in for a Stop pressed earlier, is not offered at all.
  const away = status === OUTAGE_STATE;
  const awayWhy = away ? ts('outage.actionsOff') : '';
  // Any action on this row, not only Kill's own: Kill takes Stop's place the
  // moment Stop is pressed, and a second tap on a Stop that seemed to do
  // nothing would otherwise end the process without saving.
  const rowPending = typeof pendingKey === 'string' && pendingKey.startsWith(`${uuid}-`);
  const showStats = running && live && (live.cpu_percent != null || live.memory_bytes != null);

  useEffect(() => {
    if (['offline', 'stopped'].includes(String(status || '').toLowerCase())) {
      setStopPressed(false);
    }
  }, [status]);
  const name = serviceName(service) || t('servers.title');
  const address = serviceAddress(service);
  // The billing row's reading of this service. Where it has something to say
  // the row says that; a running server has nothing to say and shows its
  // live power state as before.
  const billing = serviceState(service, t);
  const line = addressLine(service, address, t);
  // Still listed until the terminate job has removed it, so nobody thinks it
  // vanished, but not a way in: no link, no stats, no power.
  const deleting = billing.key === 'deleting';
  // "Not responding" stands where the power state would: in the pill, and on
  // a phone, which draws no pill, on the row's second line.
  const awayShown = away && billing.key === 'active';

  return html`
    <article class=${`mcsh-slist-row${deleting ? ' is-deleting' : ''}${awayShown ? ' is-away' : ''}`}>
      <div class=${`mcsh-slist-row__rail ${deleting ? 'is-gone' : statusRail(status)}`}></div>
      <${RowBody} href=${href} inert=${deleting}>
        <span class="mcsh-slist-row__mark">
          <${Icon} name=${deleting ? 'trash' : 'server'} size=${18} />
        </span>
        <span class="mcsh-slist-row__id">
          <span class="mcsh-slist-row__name-row">
            <h2 class="mcsh-slist-row__name">${name}</h2>
            ${isFreeServer(service)
              && html`<span class="mcsh-slist-badge mcsh-slist-badge--free">${t('servers.freeServer')}</span>`}
            ${service.is_owner === false
              && html`<span class="mcsh-slist-badge mcsh-slist-badge--sub">${t('servers.subuser')}</span>`}
          </span>
          ${/* An address, or why there isn't one. "Address not set" was true
               and useless: it is not set because the invoice is unpaid, or
               because the server is still being built, and either of those is
               what somebody standing here needs to read. */ ''}
          <span class=${`mcsh-slist-row__addr${line.note ? ' is-note' : ''}`}>
            ${line.text}
          </span>
          ${awayShown && html`<span class="mcsh-slist-row__away">${statusWord(ts, status)}</span>`}
        </span>
        ${showStats && !deleting
          && html`
            <span class="mcsh-slist-row__stats">
              <span class="mcsh-slist-stat is-cpu">
                <${Icon} name="cpu" size=${14} />
                <span>${Math.round(live.cpu_percent ?? 0)}%</span>
              </span>
              <span class="mcsh-slist-stat is-mem">
                <${Icon} name="memory" size=${14} />
                <span>${bytes(live.memory_bytes ?? 0)}</span>
              </span>
              <span class="mcsh-slist-stat is-disk">
                <${Icon} name="hard-drive" size=${14} />
                <span>${bytes(live.disk_bytes ?? 0)}</span>
              </span>
            </span>
          `}
        ${billing.key === 'active'
          ? html`<span class=${`mcsh-slist-pill ${statusPill(status)}`}>${statusWord(ts, status)}</span>`
          : html`<span class=${`mcsh-slist-pill ${toneClass(billing.tone)}`}>${billing.label}</span>`}
      <//>
      ${!deleting && html`
      <div class="mcsh-slist-row__power">
        <button
          type="button"
          class="is-start"
          title=${awayWhy || t('servers.start')}
          disabled=${!ui.showStart || installing || suspended || away || !uuid || pendingKey === `${uuid}-start`}
          onClick=${(e) => {
            e.preventDefault();
            e.stopPropagation();
            onPower(service, 'start');
          }}
        >
          <${Icon} name="play" size=${16} />
        </button>
        <button
          type="button"
          class="is-restart"
          title=${awayWhy || t('servers.restart')}
          disabled=${!ui.showRestart || installing || suspended || away || !uuid || pendingKey === `${uuid}-restart`}
          onClick=${(e) => {
            e.preventDefault();
            e.stopPropagation();
            onPower(service, 'restart');
          }}
        >
          <${Icon} name="rotate-cw" size=${16} />
        </button>
        ${ui.showStop && html`
        <button
          type="button"
          class="is-stop"
          title=${awayWhy || t('servers.stop')}
          disabled=${suspended || away || !uuid || pendingKey === `${uuid}-stop`}
          onClick=${(e) => {
            e.preventDefault();
            e.stopPropagation();
            setStopPressed(true);
            // A refused Stop gives Stop back; left set, the row would sit on
            // Kill for a server the daemon still calls running.
            Promise.resolve(onPower(service, 'stop')).then((ok) => {
              if (ok === false) setStopPressed(false);
            });
          }}
        >
          <${Icon} name="square" size=${16} />
        </button>
        `}
        ${ui.showKill && !away && html`
        <button
          type="button"
          class="is-kill"
          title=${t('servers.kill')}
          disabled=${suspended || !uuid || rowPending}
          onClick=${(e) => {
            e.preventDefault();
            e.stopPropagation();
            onPower(service, 'kill');
          }}
        >
          <${Icon} name="x" size=${16} />
        </button>
        `}
      </div>
      `}
    </article>
  `;
}

/** The probe's verdict on an external backend, as the row's rail and pill. */
export function externalState(service) {
  const billing = String(service?.status || '').toLowerCase();
  if (billing === 'suspended') return 'suspended';
  if (['pending', 'provisioning', 'failed'].includes(billing)) return 'pending';
  const state = String(service?.resource?.status || '').toLowerCase();
  if (state === 'online') return 'online';
  if (state === 'offline') return 'offline';
  if (state === 'suspended') return 'suspended';
  return 'unknown';
}

const EXTERNAL_RAIL = {
  online: 'is-running', offline: 'is-stopped', suspended: 'is-suspended', pending: 'is-busy', unknown: 'is-busy',
};

function ExternalRow({ t, ts, service }) {
  const href = `/external-servers/${service.id}`;
  const state = externalState(service);
  const detail = service?.resource?.detail || {};
  const probe = detail.probe || {};
  const name = serviceName(service) || t('servers.title');
  const address = detail.join_address || service?.resource?.address || '';
  const billing = serviceState(service, t);
  const line = addressLine(service, address, t);
  const upstream = detail.upstream_host
    ? (detail.upstream_port != null ? hostPort(detail.upstream_host, detail.upstream_port) : detail.upstream_host)
    : '';
  const players = probe.ok && probe.players_online != null
    ? `${probe.players_online}${probe.players_max != null ? ` / ${probe.players_max}` : ''}`
    : null;
  const pillClass = EXTERNAL_RAIL[state] || 'is-busy';
  const pillLabel = billing.key === 'active' || billing.key === 'ending'
    ? ts(`externalServer.state.${state}`)
    : billing.label;
  const deleting = billing.key === 'deleting';

  return html`
    <article class=${`mcsh-slist-row mcsh-slist-row--external${deleting ? ' is-deleting' : ''}`}>
      <div class=${`mcsh-slist-row__rail ${deleting ? 'is-gone' : EXTERNAL_RAIL[state] || 'is-busy'}`}></div>
      <${RowBody} href=${href} inert=${deleting}>
        <span class="mcsh-slist-row__mark">
          <${Icon} name=${deleting ? 'trash' : 'globe'} size=${18} />
        </span>
        <span class="mcsh-slist-row__id">
          <span class="mcsh-slist-row__name-row">
            <h2 class="mcsh-slist-row__name">${name}</h2>
          </span>
          <span class=${`mcsh-slist-row__addr${line.note ? ' is-note' : ''}`}>
            ${line.text}
            ${!line.note && upstream && html`<span class="mcsh-slist-row__via"> → ${upstream}</span>`}
          </span>
        </span>
        ${players != null && !deleting && html`
          <span class="mcsh-slist-row__stats">
            <span class="mcsh-slist-stat">
              <${Icon} name="users" size=${14} />
              <span>${players}</span>
            </span>
            ${probe.version_name && html`
              <span class="mcsh-slist-stat">
                <${Icon} name="tag" size=${14} />
                <span>${probe.version_name}</span>
              </span>
            `}
          </span>
        `}
        <span class=${`mcsh-slist-pill ${billing.key === 'active' || billing.key === 'ending' ? pillClass : toneClass(billing.tone)}`}>${pillLabel}</span>
      <//>
    </article>
  `;
}

/**
 * A server's row before there is one: the real row's boxes with nothing in
 * them (so a phone's stacked card and a desktop's single line each hold their
 * own height), under one grey fill.
 */
function GhostRow() {
  return html`
    <article class="mcsh-slist-row mcsh-slist-row--ghost mcsh-skel" aria-hidden="true">
      <div class="mcsh-slist-row__rail"></div>
      <div class="mcsh-slist-row__main">
        <span class="mcsh-slist-row__mark"></span>
        <span class="mcsh-slist-row__id">
          <span class="mcsh-slist-row__name-row"><span class="mcsh-slist-row__name">Server</span></span>
          <span class="mcsh-slist-row__addr">server.example.com</span>
        </span>
        <span class="mcsh-slist-pill">Running</span>
      </div>
      <div class="mcsh-slist-row__power">
        <button type="button" tabindex="-1" disabled></button>
        <button type="button" tabindex="-1" disabled></button>
        <button type="button" tabindex="-1" disabled></button>
      </div>
    </article>
  `;
}

function ListSkeleton({ t }) {
  return html`
    <div class="mcsh-slist">
      <div class="mcsh-slist-skel mcsh-slist-skel--switch"></div>
      <div class="mcsh-slist-view">
        ${/* The real head, unseen: its height is what the page's own head will take at this width. */ ''}
        <div class="mcsh-slist-ghost" aria-hidden="true">
          <${TabHead}
            icon="server"
            title=${t('servers.titleAlt')}
            lede=${t('servers.subtitle')}
            actions=${html`<span class="mcsh-btn mcsh-btn-accent mcsh-btn--sm">${t('servers.createServer')}</span>`}
          />
        </div>
        <div class="mcsh-slist-stack">
          ${[0, 1, 2].map((i) => html`<${GhostRow} key=${i} />`)}
        </div>
      </div>
    </div>
  `;
}

/**
 * The head every view opens with: the panel's tab head instead of a page title.
 *
 * Same shape as `SnapshotsHead` in server-snapshots.js (which the Snapshots
 * view renders itself, because its head carries the allowance meter), and
 * the stylesheet groups the two under one rule so they cannot drift.
 */
export function TabHead({ icon, title, lede, actions, children }) {
  return html`
    <div class="mcsh-tabhead">
      <div class="mcsh-tabhead__copy">
        <span class="mcsh-tabhead__mark"><${Icon} name=${icon} size=${20} /></span>
        <div class="mcsh-tabhead__text">
          <h1 class="mcsh-h4">${title}</h1>
          ${lede && html`<p class="mcsh-muted mcsh-sm">${lede}</p>`}
          ${children}
        </div>
      </div>
      ${actions && html`<div class="mcsh-tabhead__actions">${actions}</div>`}
    </div>
  `;
}

const TABS = ['minecraft', 'external', 'snapshots', 'networking'];

/** A view's reads, started when its switch is pointed at, so pressing it finds them in hand. */
function warmView(key) {
  if (key === 'snapshots') warmAccountSnapshots();
  else if (key === 'networking') warmIps();
}
const SNAPSHOTS_HREF = '/servers?tab=snapshots';

/** Which of the four views the query asks for; anything else is the list. */
export function serversTabOf(query) {
  const raw = String(query?.tab || '').toLowerCase();
  return TABS.includes(raw) ? raw : 'minecraft';
}

/**
 * A list read a page at a time keeps the height of the tallest page it has
 * drawn, so the pager under it stays where the pointer pressed it. The last
 * page has fewer rows, and without this its Next and Previous buttons would
 * jump up the page. Returns the callback ref to put on the list.
 */
function useHeldPageHeight(active, watch) {
  const [list, setList] = useState(null);
  const tallest = useRef(0);
  useLayoutEffect(() => {
    if (!list) return undefined;
    if (!active) {
      list.style.minHeight = '';
      tallest.current = 0;
      return undefined;
    }
    const measure = () => {
      const rows = list.children;
      if (!rows.length) return;
      const first = rows[0];
      const last = rows[rows.length - 1];
      const natural = last.offsetTop + last.offsetHeight - first.offsetTop;
      if (natural > tallest.current) tallest.current = natural;
      list.style.minHeight = `${tallest.current}px`;
    };
    measure();
    // A new width wraps the rows differently: start again from what is drawn.
    const onResize = () => {
      tallest.current = 0;
      list.style.minHeight = '';
      measure();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [list, active, watch]);
  return setList;
}

export function ServersPage() {
  const t = useT('account');
  const ts = useT('server');
  const query = getQuery();
  const tab = serversTabOf(query);
  const [pendingKey, setPendingKey] = useState(null);
  const [page, setPage] = useState(1);
  // The shared store polls, refreshes when the tab comes back, and hears what
  // a cancel answered the moment it answers. Only what is actually over is
  // filtered out: a server being deleted stays, reading so, until the
  // terminate job has removed it.
  const { servers: allServers, error, ready } = useMyServers();
  // One store, two tabs: a server the customer hosts elsewhere is listed with
  // its join address and probe verdict rather than a power state it does not
  // have. Decided by what the row says it is, not by a missing RAM figure: a
  // hosted server with thin metadata must keep its power buttons.
  const servers = useMemo(() => allServers.filter((s) => !isExternalServer(s)), [allServers]);
  const externals = useMemo(() => allServers.filter((s) => isExternalServer(s)), [allServers]);
  // The snapshot meter, read here rather than inside the Snapshots tab: when
  // the account is over, a clock is running on the customer's data, and the
  // warning that says so has to be seen by somebody who came to start a
  // server, not only by somebody who happened to open that tab.
  const allowance = useSnapshotAllowance();
  // The warning sits between the switch and the view on every tab, so the page
  // waits for the meter (answered or failed) before it draws: a notice that
  // arrived afterwards would push the view down.
  const [meterAsked, setMeterAsked] = useState(() => snapshotAllowanceStore.loadedAt() > 0);
  useEffect(() => {
    if (meterAsked) return undefined;
    let alive = true;
    refreshSnapshotAllowance().catch(() => null).finally(() => { if (alive) setMeterAsked(true); });
    return () => { alive = false; };
  }, []);

  const total = ready ? servers.length : 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageItems = useMemo(() => {
    if (!ready) return [];
    const start = (page - 1) * PAGE_SIZE;
    return servers.slice(start, start + PAGE_SIZE);
  }, [servers, ready, page]);

  useEffect(() => {
    if (page > pages) setPage(pages);
  }, [page, pages]);

  const { liveOf, setSocketStatus, daemonStateOf } = useServerListLive(pageItems);
  const stackRef = useHeldPageHeight(pages > 1 && tab === 'minecraft', pageItems);

  function setTab(next) {
    navigate(next === 'minecraft' ? '/servers' : `/servers?tab=${next}`);
    setPage(1);
  }

  /** Resolves true when the action was accepted; the row reads it, so never rejects. */
  async function onPower(service, signal) {
    const uuid = serverUuidOf(service);
    if (!uuid) return false;
    if (['suspended', OUTAGE_STATE].includes(powerStatus(service, liveOf(service)))) return false;
    setPendingKey(`${uuid}-${signal}`);
    try {
      const result = await sendServerPower(uuid, signal, { free: isFreeServer(service) });
      // Superseded by a later press on the same server; that press owns the row.
      if (result?.cancelled) return true;
      if (signal === 'stop' || signal === 'kill') {
        // Stopping a queued free start lands on a container that never came
        // up. The daemon then has no change to report, so a local "stopping"
        // would wait on one forever; when its own word is already down,
        // that word stands.
        const daemon = daemonStateOf(service);
        if (!['offline', 'stopped'].includes(daemon)) setSocketStatus(uuid, 'stopping');
        else setSocketStatus(uuid, daemon);
      } else {
        setSocketStatus(uuid, 'starting');
      }
      // Waking a free server can move the billing row as well as the
      // container, so hold the fast cadence until it has settled.
      watchServices();
      return true;
    } catch (err) {
      showToast(formatApiError(err) || t('servers.failedPowerAction'), 'error');
      // The machine did not answer: the toast is the API's sentence for that,
      // nothing sends the action again, and the list is read now so the row
      // says so without waiting for its timer.
      if (isMachineAwayError(err)) refreshServices();
      if (isWakeChallengeError(err)) navigate(`/servers/${uuid}`);
      return false;
    } finally {
      setTimeout(() => setPendingKey(null), 1200);
    }
  }

  if (!(ready && meterAsked) && !error) return html`<${ListSkeleton} t=${t} />`;

  const createServer = html`
    <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href="/products" onClick=${go('/products')}>
      <${Icon} name="plus" size=${16} />${t('servers.createServer')}
    </a>
  `;
  const connectServer = html`
    <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href="/products/external-server/purchase" onClick=${go('/products/external-server/purchase')}>
      <${Icon} name="plus" size=${16} />${ts('externalServer.connectServer')}
    </a>
  `;
  const orderIp = html`
    <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${ORDER_HREF} onClick=${go(ORDER_HREF)}>
      <${Icon} name="plus" size=${16} />${t('ips.order')}
    </a>
  `;
  // The order and address views carry their own way back and their own
  // action, so the head offers "Get an IP" only where a list is under it.
  const networkingHub = tab === 'networking' && !query.ip && query.view !== 'order';

  const loadFailed = !ready && error
    ? html`<${ErrorState} message=${formatApiError(error)} onRetry=${() => refreshServices()} />`
    : null;

  const minecraftBody = loadFailed || (total === 0
    ? html`
        <${NewAccountNotice} />
        <${EmptyCard}
          icon="server"
          title=${t('servers.noServersYet')}
          body=${t('servers.noServersDescAlt')}
          action=${createServer}
        />
      `
    : html`
        <${Fragment}>
          <div class="mcsh-slist-stack" ref=${stackRef}>
            ${pageItems.map(
              (service) => html`
                <${ServerRow}
                  key=${service.id}
                  t=${t}
                  service=${service}
                  live=${liveOf(service)}
                  pendingKey=${pendingKey}
                  onPower=${onPower}
                />
              `,
            )}
          </div>
          ${pages > 1
            && html`
              <div class="mcsh-slist-pager">
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                  disabled=${page <= 1}
                  onClick=${() => setPage((n) => Math.max(1, n - 1))}
                >
                  <${Icon} name="chevron-left" size=${16} />${t('servers.previous')}
                </button>
                <span>${t('servers.pageOf', { current: page, total: pages })}</span>
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                  disabled=${page >= pages}
                  onClick=${() => setPage((n) => n + 1)}
                >
                  ${t('servers.next')}<${Icon} name="chevron-right" size=${16} />
                </button>
              </div>
            `}
        <//>
      `);

  const externalBody = loadFailed || (externals.length === 0
    ? html`
        <${EmptyCard}
          icon="globe"
          title=${ts('serverList.noExternalServers')}
          body=${ts('serverList.noExternalServersBody')}
          action=${connectServer}
        />
      `
    : html`
        <div class="mcsh-slist-stack">
          ${externals.map(
            (service) => html`<${ExternalRow} key=${service.id} t=${t} ts=${ts} service=${service} />`,
          )}
        </div>
      `);

  const switchTabs = [
    { key: 'minecraft', icon: 'server', label: 'Minecraft', count: total },
    { key: 'external', icon: 'globe', label: ts('serverList.external'), count: externals.length },
    // The account's snapshots, grouped by the server they came from,
    // including servers that no longer exist. That is what makes this a view
    // of the server list rather than a page of its own.
    { key: 'snapshots', icon: 'hard-drive', label: ts('snapshots.title'), count: 0 },
    // Floating IPs and subnets: addresses are something you do to a server,
    // so they live here and not under Account.
    { key: 'networking', icon: 'network', label: t('servers.networking'), count: 0 },
  ];

  return html`
    <div class="mcsh-slist">
      <nav class="mcsh-slist-switch" role="tablist" aria-label=${t('servers.title')}>
        ${switchTabs.map((item) => html`
          <button
            key=${item.key}
            type="button"
            role="tab"
            aria-selected=${tab === item.key ? 'true' : 'false'}
            class=${tab === item.key ? 'is-active' : ''}
            onPointerEnter=${() => warmView(item.key)}
            onFocus=${() => warmView(item.key)}
            onClick=${() => setTab(item.key)}
          >
            <${Icon} name=${item.icon} size=${16} />
            <span>${item.label}</span>
            ${item.count > 0 && html`<span class="mcsh-slist-switch__count">${item.count}</span>`}
          </button>
        `)}
      </nav>

      ${/* Between the switch and the view, so it is on every tab. That is
           where the panel puts its hold notice, above the tab body. The
           remedy (delete a snapshot or add storage) lives on the Snapshots
           tab, so every other tab offers the way there; that tab has the
           offer and the delete buttons directly underneath and needs no link
           to itself. */ ''}
      <${RetentionNotice}
        tt=${ts}
        allowance=${allowance}
        class="mcsh-slist-notice"
        action=${tab !== 'snapshots' && html`
          <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${SNAPSHOTS_HREF} onClick=${go(SNAPSHOTS_HREF)}>
            ${ts('snapshots.reviewSnapshots')}
            <${Icon} name="arrow-right" size=${14} />
          </a>
        `}
      />

      ${tab === 'minecraft' && html`<${HeardAboutAfterFreeOrder} />`}

      <section class="mcsh-slist-view" role="tabpanel">
        ${tab === 'networking'
          ? html`
              <${TabHead}
                key="networking"
                icon="network"
                title=${t('ips.title')}
                lede=${t('ips.subtitle')}
                actions=${networkingHub ? orderIp : null}
              />
              <${NetworkingTab} view=${query.view} ip=${query.ip} />
            `
          : tab === 'snapshots'
          ? html`<${AccountSnapshots} />`
          : tab === 'external'
          ? html`
              <${TabHead}
                key="external"
                icon="globe"
                title=${ts('serverList.externalTitle')}
                lede=${ts('serverList.noExternalServersBody')}
                actions=${connectServer}
              />
              ${externalBody}
            `
          : html`
              <${TabHead}
                key="minecraft"
                icon="server"
                title=${t('servers.titleAlt')}
                lede=${t('servers.subtitle')}
                actions=${createServer}
              />
              ${minecraftBody}
            `}
      </section>
    </div>
  `;
}

/** `/external-servers` is the same list, on its second tab. */
export function ExternalServersRedirect() {
  useEffect(() => {
    navigate('/servers?tab=external', { replace: true });
  }, []);
  return html`<div class="mcsh-page"><${PageSkeleton} shape="list" /></div>`;
}
