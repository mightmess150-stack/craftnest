/**
 * Sleep state for a free server: the countdown, the queue, and the way back up.
 *
 * A sleeping server is not a broken one, and saying so plainly is the whole
 * point: the wait should read as how the free plan works rather than as an
 * outage. So the panel answers three questions without being asked: what state
 * the server is in, when it will fall asleep, and, when capacity is tight, how
 * long the wait is likely to be and what removes it.
 *
 * The countdown ticks locally from the absolute `sleeps_at` the API returns.
 * Polling for a number the browser can work out itself would be a request per
 * second for the life of the page.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { refreshSleep, subscribeSleep } from '../lib/sleep-store.js';
import { subscribeWake } from '../lib/wake-bus.js';
import { parseDate } from '../lib/format.js';
import { Icon } from '../lib/icons.js';
import { isFreeServer } from '../lib/server-power.js';
import { countdownVerdict } from '../lib/server-state.js';
import { Turnstile } from './turnstile.js';
import { Spinner } from './ui.js';
import { boostsHref, goLater } from '../lib/boosts-link.js';

const html = htm.bind(h);
const t = useT('server');
const tc = useT('common');

/** How often the block refreshes while a start is pending, and while idle. */
export const PENDING_POLL_MS = 2000;
export const IDLE_POLL_MS = 30000;
/**
 * While the block reads "checking who's on", the answer is one witness away:
 * the node sweep reports within a minute of a boot. A customer watching the
 * panel should see the countdown appear when that happens, not thirty seconds
 * later. A hidden tab does not ask at all, so the shared poll
 * (`lib/sleep-store.js`) asks again the moment the tab is looked at.
 */
export const CHECKING_POLL_MS = 5000;

/**
 * People waiting in front of this server. 0 means first in line, which is
 * still a real queue reading. Only `null` means there is no data.
 */
export function queueAhead(queue) {
  if (!queue) return null;
  if (queue.ahead != null && queue.ahead !== '') {
    const n = Number(queue.ahead);
    return Number.isFinite(n) ? Math.max(0, n) : null;
  }
  if (queue.position != null && queue.position !== '') {
    const n = Number(queue.position);
    return Number.isFinite(n) ? Math.max(0, n - 1) : null;
  }
  return null;
}

/** A live wake-queue row, including first-in-line (ahead 0). */
export function queueIsActive(queue) {
  const status = String(queue?.status || '').toLowerCase();
  return status === 'waiting' || status === 'starting';
}

/** Whether the start-queue UI should be up. Stop/kill must never qualify. */
export function startQueuePending(sleep, {
  waking = false,
  liveRunning = false,
  stopping = false,
} = {}) {
  if (liveRunning || stopping) return false;
  const phase = String(sleep?.phase || '').toLowerCase();
  return Boolean(
    waking
    || phase === 'queued'
    || phase === 'starting'
    || queueIsActive(sleep?.queue),
  );
}

/** After the server is actually up, a leftover queue row is spent. */
export function forgetStartQueue(sleep) {
  if (!sleep || typeof sleep !== 'object') return sleep;
  const phase = String(sleep.phase || '').toLowerCase();
  if (!sleep.queue && phase !== 'queued' && phase !== 'starting') return sleep;
  return {
    ...sleep,
    queue: null,
    phase: phase === 'queued' || phase === 'starting' ? 'awake' : sleep.phase,
  };
}

/**
 * Which power buttons belong on this runtime state.
 *
 * `starting` is not "up": Stop cancels the boot, Restart is withheld, and
 * Kill appears only after Stop is pressed (or Wings is already stopping).
 *
 * Kill stands in for Stop from the press itself, not from the daemon's
 * `stopping`. Between the two the daemon still says `running`, and a row that
 * showed nothing there left the whole power surface on a phone blank: for a
 * moment on a normal stop, and for good when the stop was refused or the
 * server ignored it. The caller resets `stopPressed` when a stop is refused;
 * while it is set, Kill is the only honest button.
 */
export function powerUiPhase({
  wingsState,
  waking = false,
  startQueuePending = false,
  stopPressed = false,
} = {}) {
  const state = String(wingsState || '').toLowerCase();
  const running = state === 'running' || state === 'online';
  // `restarting` is the page's own word for a restart sent in place, until
  // the daemon's stopping/starting/running takes over. It is a boot.
  const wingsStarting = state === 'starting' || state === 'restarting';
  const wingsStopping = state === 'stopping';
  const localStarting = Boolean(waking || startQueuePending)
    && !running
    && !wingsStopping
    && !stopPressed;
  const starting = (wingsStarting || localStarting) && !stopPressed;
  const stopping = wingsStopping || Boolean(stopPressed);
  const offline = !running && !starting && !stopping;
  return {
    running,
    starting,
    stopping,
    offline,
    showStart: offline,
    showStop: (running || starting) && !stopPressed,
    showRestart: running && !stopPressed,
    showKill: stopping,
    skipStopConfirm: starting && !running,
    forgetQueue: running,
  };
}

/** Local view after Stop: Asleep, not "Starting your server". */
export function sleepAfterStop(sleep) {
  const base = sleep && sleep.policy === 'free' ? sleep : { policy: 'free' };
  return {
    ...base,
    phase: 'asleep',
    queue: null,
    sleeps_at: null,
    seconds_until_sleep: null,
  };
}

/** A start the daemon has not confirmed for this long stops promising half a minute. */
export const STARTING_LONG_SECONDS = 60;

function queueSeconds(queue, key) {
  const n = Number(queue?.[key]);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * What to say about a live queue row, from the row's own status.
 *
 * The old copy keyed on `ahead` alone: any first-in-line row said the server
 * was starting and would take about half a minute, whether the start had been
 * sent to the daemon (`starting`) or the node had refused to admit it
 * (`waiting`, first in line, `blocked`). A customer could watch that sentence
 * while nothing was starting. Each state now has its own words, and the ones
 * that are waits say what for.
 *
 * `blocked` is read before the count. A node starts several servers at once,
 * and `ahead` counts the ones already booting, so the head of the waiting
 * line usually has somebody "ahead". The refusal written to that row is the
 * real reason it is waiting. "3 waiting ahead of you", for three servers that
 * are already starting, is not.
 *
 * Returns `{ kind, title, body, note }`; `body` may be an htm node.
 */
export function queueNarration(queue, { waking = false } = {}) {
  const ahead = queueAhead(queue);
  const status = String(queue?.status || '').toLowerCase();
  if (ahead == null || !status) {
    return {
      kind: 'checking',
      title: waking ? t('sleep.checkingQueue') : t('sleep.startingYourServer'),
      body: t('sleep.findingYourPlace'),
      note: '',
    };
  }
  if (status === 'starting') {
    const seconds = queueSeconds(queue, 'starting_seconds');
    if (seconds != null && seconds >= STARTING_LONG_SECONDS) {
      return {
        kind: 'starting-long',
        title: t('sleep.takingLonger'),
        body: t('sleep.takingLongerBody'),
        note: t('sleep.startingFor', { seconds }),
      };
    }
    return {
      kind: 'starting',
      title: t('sleep.startingYourServer'),
      body: t('sleep.firstInLine'),
      note: seconds != null && seconds >= 5
        ? t('sleep.startingFor', { seconds })
        : t('sleep.usuallyHalfAMinute'),
    };
  }
  const waited = queueSeconds(queue, 'waiting_seconds');
  const waitedNote = waited != null && waited >= 5 ? ` ${t('sleep.waitingFor', { seconds: waited })}` : '';
  if (queue.blocked) {
    return {
      kind: 'waiting-room',
      title: t('sleep.waitingForRoom'),
      body: queue.reason || t('sleep.machineBusyNow'),
      note: `${t('sleep.weCheckEvery')}${waitedNote}`,
    };
  }
  if (ahead > 0) {
    return {
      kind: 'waiting-behind',
      title: t('sleep.waitingForCapacity'),
      body: html`${t('sleep.youAre')} <strong>${t('sleep.numberN', { n: queue.position })}</strong>${queue.total
        ? ` ${t('sleep.ofTotal', { total: queue.total })}`
        : ''} ${t('sleep.waitingAhead', { ahead })}`,
      note: t('sleep.freeServersStart'),
    };
  }
  if (queue.reason) {
    // Sent back to the line by a boot that died: say so, and that we retry.
    return {
      kind: 'boot-failed',
      title: t('sleep.bootFailedTitle'),
      body: t('sleep.bootFailedBody'),
      note: t('sleep.lastAttempt', { reason: queue.reason }),
    };
  }
  return {
    kind: 'first-checking',
    title: t('sleep.startingYourServer'),
    body: t('sleep.firstInLineChecking'),
    note: waitedNote.trim(),
  };
}

/** Compact line for the sidebar: always names the queue, even at 0. */
export function queueHintText(queue, { waking = false } = {}) {
  const ahead = queueAhead(queue);
  const position = queue?.position != null ? Number(queue.position) : null;
  const total = queue?.total != null ? Number(queue.total) : null;
  if (ahead == null) {
    return waking ? t('sleep.checkingStartQueue') : null;
  }
  if (ahead === 0) {
    const status = String(queue?.status || '').toLowerCase();
    if (status === 'starting') return t('sleep.startQueueStartingNow');
    if (queue?.blocked) return t('sleep.startQueueWaitingRoom');
    return t('sleep.startQueueFirstInLine');
  }
  // The ones ahead may all be starting already; a refused row is the head of
  // the waiting line, whatever the count says.
  if (queue?.blocked) return t('sleep.startQueueWaitingRoom');
  if (position && total) {
    return t('sleep.startQueueAheadOf', { ahead, position, total });
  }
  return t('sleep.startQueueAhead', { ahead });
}

const RUNNING = ['running', 'online'];

/**
 * What a boost would do for a free server's sleep panel, or `null` when the
 * panel should offer no boost: `queue` when the next level puts the server
 * first in the start queue, `longer` when some higher level lengthens the wait
 * before it sleeps. Needs the server's `boosts` block with the quest taking
 * boosts (`accepting`), so a brand without Medal or a paused quest offers none.
 */
export function boostPath(boosts, { queued = false } = {}) {
  if (!boosts || boosts.accepting !== true) return null;
  const level = Number(boosts.level) || 0;
  if (level >= (Number(boosts.max_level) || 0)) return null;
  if (queued && (boosts.next?.new?.perks || []).includes('queue_priority')) return 'queue';
  const wait = Number(boosts.perks?.idle_minutes) || 0;
  const rows = Array.isArray(boosts.levels) ? boosts.levels : boosts.next ? [boosts.next] : [];
  const longer = rows.some((row) => Number(row?.level) > level && Number(row?.idle_minutes) > wait);
  return longer ? 'longer' : null;
}

/** Minutes a boosted free server waits after the last player leaves, or 0 when its boosts do not lengthen it. */
export function boostedWaitMinutes(sleep, boosts) {
  const boosted = Number(boosts?.perks?.idle_minutes) || 0;
  if (boosted <= 0) return 0;
  const seconds = Number(sleep?.idle_timeout_seconds);
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds / 60) : boosted;
}

function BoostLink({ path, uuid }) {
  const href = boostsHref(uuid);
  if (!path || !href) return null;
  return html`
    <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${href} onClick=${goLater(href)} data-boost=${path}>
      ${tc(path === 'queue' ? 'boostUnlock.boostForQueue' : 'boostUnlock.boostForLonger')}
    </a>
  `;
}

export function formatCountdown(seconds) {
  if (seconds == null || seconds <= 0) return null;
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return mins <= 0 ? `${secs}s` : `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function useCountdown(sleepsAt) {
  const [remaining, setRemaining] = useState(null);

  useEffect(() => {
    const at = parseDate(sleepsAt);
    if (!at) {
      setRemaining(null);
      return undefined;
    }
    const target = at.getTime();
    const tick = () => setRemaining(Math.max(0, Math.round((target - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [sleepsAt]);

  return remaining;
}

/**
 * Who is on, and how sure we are.
 *
 * The status ping is the ground truth: it asks the game itself, and it is the
 * number shown elsewhere on the page. `playing` is null when nothing has told
 * us either way, which is different from nobody being on. Claiming an empty
 * server next to a player count that says otherwise is worse than saying less.
 */
function occupancy(sleep, ping, verdict = null) {
  // The witnesses first: sockets and tunnels carrying bytes, which is what
  // keeps the server awake. The ping's count is the same figure the Players
  // cell shows, so it is still the number named when it agrees.
  if (verdict?.reason === 'players' || (verdict?.playersActive != null && Number(verdict.playersActive) > 0)) {
    const count = ping?.reachable && ping.players_online != null
      ? Number(ping.players_online)
      : Number(verdict.playersActive || 0) || null;
    return { playing: true, count: count && count > 0 ? count : null };
  }
  if (ping?.reachable && ping.players_online != null) {
    const count = Number(ping.players_online);
    return { playing: count > 0, count };
  }
  if (sleep?.connections != null) {
    return { playing: Number(sleep.connections) > 0, count: null };
  }
  return { playing: null, count: null };
}

function runningBody({ playing, count }, remaining, verdict = null) {
  // No witness has spoken since this boot: the honest sentence is that we
  // are checking, not a countdown carried over from the previous one.
  if (playing !== true && verdict && verdict.reason === 'unconfirmed') {
    return t('sleep.checkingWhoIsOnBody');
  }
  if (playing === true) {
    const who = count == null
      ? t('sleep.someoneIsOn')
      : count === 1 ? t('sleep.onePlayerIsOnline') : t('sleep.playersAreOnline', { count });
    return t('sleep.staysAwake', { who });
  }
  // Past sleeps_at the sweep may still be a tick away, and "0s" reads as broken.
  if (playing === false && remaining === 0) {
    return t('sleep.sleepSoon');
  }
  const countdown = formatCountdown(remaining);
  if (playing === false && countdown) {
    return html`${t('sleep.sleepsInBefore')} <strong>${countdown}</strong>${t('sleep.sleepsInAfter')}`;
  }
  return t('sleep.sleepsAfterLast');
}

/**
 * Compact shutdown countdown for the left panel sidebar.
 *
 * Only a free server that is still up and has a future `sleeps_at` has
 * anything to say here. Paid, asleep, queued, or occupied servers hide it.
 * Its copy comes from the same `sleep.*` locale keys as the dashboard sleep
 * block.
 *
 * `status` must be a state the daemon actually reported. This block used to
 * accept `phase === 'awake'` on its own, and that phase is derived from
 * `container_servers.status`. That column is a webhook mirror, and it keeps
 * reading "running" when an offline callback goes missing. On a stopped server
 * that meant a confident "Shuts down in 8m 22s" next to an Offline badge.
 */
export function SleepTimer({ uuid, server, status }) {
  const [sleep, setSleep] = useState(null);
  const free = isFreeServer(server);
  const liveRunning = RUNNING.includes(String(status || '').toLowerCase());
  // The sleep block's own verdict on whether a countdown may be shown. After
  // a restart the cached payload still carried the previous boot's remaining
  // minutes, and this timer showed them as if they applied to the new one.
  const verdict = countdownVerdict(sleep, { running: liveRunning });
  const remaining = useCountdown(verdict.show ? verdict.sleepsAt : null);

  // Poll fast while the verdict is still "checking": the witness that settles
  // it speaks within a minute, and the swap to the countdown should follow it.
  // The poll itself is the panel's one shared timer (`lib/sleep-store.js`);
  // this block only says how often it wants an answer.
  const checking = liveRunning && verdict.reason === 'unconfirmed';
  useEffect(() => {
    if (!uuid || !free) {
      setSleep(null);
      return undefined;
    }
    return subscribeSleep(uuid, (data) => setSleep(data?.sleep || null), {
      intervalMs: checking ? CHECKING_POLL_MS : IDLE_POLL_MS,
    });
  }, [uuid, free, checking]);

  // The moment the daemon says running the old payload is a previous boot's;
  // ask again rather than count down from it.
  useEffect(() => {
    if (!uuid || !free || !liveRunning) return;
    refreshSleep(uuid);
  }, [uuid, free, liveRunning]);

  if (!sleep || sleep.policy !== 'free') return null;

  const phase = String(sleep.phase || '').toLowerCase();
  // Both have to agree: the daemon says it is up, and the sleep view calls it
  // awake. Either one alone has been wrong on a real server.
  if (!liveRunning || phase !== 'awake') return null;

  if (verdict.reason === 'players') {
    const n = Number(verdict.playersActive || 0);
    return html`
      <div class="mcsh-side-sleep is-awake" role="status" data-kind="players">
        <span class="mcsh-side-sleep__mark"><${Icon} name="users" size=${14} /></span>
        <div class="mcsh-side-sleep__copy">
          <span class="mcsh-side-sleep__label">${n === 1 ? t('sleep.onePlayerIsOnline') : t('sleep.playersAreOnline', { count: n })}</span>
          <strong class="mcsh-side-sleep__time">${t('sleep.staysAwakeShort')}</strong>
        </div>
      </div>
    `;
  }
  if (!verdict.show) {
    // No witness has spoken since this boot: say so, rather than a number
    // from the last one.
    return html`
      <div class="mcsh-side-sleep is-checking" role="status" data-kind="checking">
        <span class="mcsh-side-sleep__mark"><${Icon} name="clock" size=${14} /></span>
        <div class="mcsh-side-sleep__copy">
          <span class="mcsh-side-sleep__label">${t('sleep.autoSleep')}</span>
          <strong class="mcsh-side-sleep__time">${t('sleep.checkingWhoIsOn')}</strong>
        </div>
      </div>
    `;
  }

  // The sweep is a one-minute cron, so a deadline that has just passed is it
  // catching up rather than a bad reading. "in Soon" was not a sentence.
  const time = remaining === 0 ? '<1m' : formatCountdown(remaining);
  if (!time) return null;

  const soon = remaining != null && remaining < 60;
  return html`
    <div class=${`mcsh-side-sleep${soon ? ' is-soon' : ''}`} role="status" data-kind="countdown">
      <span class="mcsh-side-sleep__mark">
        <${Icon} name="clock" size=${14} />
      </span>
      <div class="mcsh-side-sleep__copy">
        <span class="mcsh-side-sleep__label">${t('sleep.shutsDownIn')}</span>
        <strong class="mcsh-side-sleep__time">${time}</strong>
      </div>
    </div>
  `;
}

/**
 * Compact start-queue line for the left sidebar, on every tab.
 *
 * Header/sidebar Start used to leave the dashboard panel on Asleep until the
 * next poll. This reads the same sleep endpoint and the wake bus, so a click
 * on Start always names the queue, even with 0 ahead.
 */
export function WakeQueueHint({ uuid, server, status, pending = false }) {
  const [sleep, setSleep] = useState(null);
  const free = isFreeServer(server);
  const liveRunning = RUNNING.includes(String(status || '').toLowerCase());
  const stopping = ['stopping', 'stopped'].includes(String(status || '').toLowerCase());

  useEffect(() => {
    if (!uuid || !free) {
      setSleep(null);
      return undefined;
    }
    return subscribeWake(uuid, (next) => setSleep(next || null));
  }, [uuid, free]);

  useEffect(() => {
    if (!uuid || !free) {
      setSleep(null);
      return undefined;
    }
    const waiting = startQueuePending(sleep, { waking: pending, liveRunning, stopping });
    return subscribeSleep(uuid, (data) => setSleep(data?.sleep || null), {
      intervalMs: waiting ? PENDING_POLL_MS : IDLE_POLL_MS,
    });
  }, [uuid, free, pending, sleep?.phase]);

  if (!sleep || sleep.policy !== 'free' || liveRunning || stopping) return null;
  const show = startQueuePending(sleep, { waking: pending, liveRunning, stopping });
  if (!show) return null;
  const text = queueHintText(sleep.queue, { waking: pending });
  if (!text) return null;

  return html`
    <div class="mcsh-side-queue" role="status">
      <span class="mcsh-side-queue__label">${text}</span>
    </div>
  `;
}

/**
 * `boosts` is the server's boosts block and `uuid` its identifier: together they
 * add a link to the Boosts panel beside the upgrade button.
 *
 * @param {{sleep: object, ping: object, liveRunning: boolean, stopped: boolean,
 *          waking: boolean, wakeError: string, onWake: (token: string) => void,
 *          onUpgrade: (source: 'queue' | 'stay_online') => void, turnstileSiteKey: string,
 *          boosts: object | null, uuid: string}} props
 */
export function SleepPanel({
  sleep,
  ping,
  liveRunning = false,
  stopped = false,
  waking = false,
  stopping = false,
  wakeError = '',
  onWake,
  onUpgrade,
  turnstileSiteKey = '',
  boosts = null,
  uuid = '',
}) {
  const [token, setToken] = useState('');
  // The countdown only from a payload whose witnesses have spoken since this
  // boot; otherwise the body says we are checking, never a stale number.
  const verdict = countdownVerdict(sleep, { running: Boolean(liveRunning) });
  const remaining = useCountdown(verdict.show ? verdict.sleepsAt : null);

  // Only free servers sleep; a paid one has nothing to say here.
  if (!sleep || sleep.policy !== 'free') return null;

  const phase = String(sleep.phase || '').toLowerCase();
  const queue = sleep.queue;
  const busy = Boolean(waking);
  // After free sleep the status column often stays running, so wake comes
  // back as phase=awake with a starting/waiting row. That row is the process.
  // Stop must not reuse that row, because the customer asked to go down.
  const pending = startQueuePending(sleep, {
    waking: busy,
    liveRunning,
    stopping,
  });
  // Live state beats a lagging sleep view: the phase only flips after the power
  // webhook, so the panel could otherwise show a countdown while the header
  // already says offline.
  const waitMinutes = boostedWaitMinutes(sleep, boosts);
  const stayBoost = boostPath(boosts);
  const liveDown = Boolean(stopped) && !pending;
  const awake = (phase === 'awake' || liveRunning) && !liveDown;

  if (pending) {
    const ahead = queueAhead(queue);
    const story = queueNarration(queue, { waking: busy });
    // A paid plan removes a wait on the machine (behind others, or first in
    // line and refused), but not a start the daemon already has.
    const waiting = story.kind === 'waiting-behind' || story.kind === 'waiting-room';
    const queueBoost = waiting ? boostPath(boosts, { queued: true }) : null;
    return html`
      <section class="mcsh-panel mcsh-sleep mcsh-sleep--pending" role="status" data-kind=${story.kind}>
        <div class="mcsh-panel__body">
          <div class="mcsh-row mcsh-row--wrap" style="align-items:flex-start">
            <${Spinner} size=${20} />
            <div style="flex:1;min-width:12rem">
              <h2 class="mcsh-h3">${story.title}</h2>
              <p class="mcsh-sleep-queue" data-ahead=${ahead == null ? '' : String(ahead)}>
                ${story.body}
              </p>
              ${story.note && html`<p class="mcsh-muted mcsh-sm mcsh-mt-sm">${story.note}</p>`}
            </div>
            ${waiting && (onUpgrade || queueBoost)
              && html`
                <div class="mcsh-row mcsh-row--wrap">
                  <${BoostLink} path=${queueBoost} uuid=${uuid} />
                  ${onUpgrade
                    && html`
                      <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" onClick=${() => onUpgrade('queue')}>
                        ${t('sleep.skipTheQueue')}
                      </button>
                    `}
                </div>
              `}
          </div>
        </div>
      </section>
    `;
  }

  if (awake) {
    return html`
      <section class="mcsh-panel mcsh-sleep mcsh-sleep--awake">
        <div class="mcsh-panel__body">
          <div class="mcsh-row mcsh-row--between mcsh-row--wrap">
            <div>
              <h2 class="mcsh-h3">${t('sleep.running')}</h2>
              <p class="mcsh-muted mcsh-sm mcsh-mt-sm" data-countdown=${verdict.reason}>
                ${runningBody(occupancy(sleep, ping, verdict), remaining, verdict)}
              </p>
              ${waitMinutes > 0
                && html`<p class="mcsh-muted mcsh-sm mcsh-mt-sm" data-boosted-wait=${waitMinutes}>${tc('boostUnlock.boostedWait', { minutes: waitMinutes })}</p>`}
            </div>
            ${(onUpgrade || stayBoost)
              && html`
                <div class="mcsh-row mcsh-row--wrap">
                  <${BoostLink} path=${stayBoost} uuid=${uuid} />
                  ${onUpgrade
                    && html`
                      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => onUpgrade('stay_online')}>
                        ${t('sleep.stayOnline')}
                      </button>
                    `}
                </div>
              `}
          </div>
        </div>
      </section>
    `;
  }

  // Asleep. Starting the server is the only thing the customer came here to do,
  // so the button is the largest thing in the block.
  const challengeNeeded = Boolean(sleep.challenge_required);
  const canWake = !busy && (!challengeNeeded || !turnstileSiteKey || Boolean(token));

  return html`
    <section class="mcsh-panel mcsh-sleep mcsh-sleep--asleep">
      <div class="mcsh-panel__body">
        <div class="mcsh-row mcsh-row--between mcsh-row--wrap" style="align-items:flex-start">
          <div style="flex:1;min-width:16rem">
            <h2 class="mcsh-h3">${t('sleep.asleep')}</h2>
            <p class="mcsh-muted mcsh-sm mcsh-mt-sm">
              ${t('sleep.worldAsYouLeft')}
              ${sleep.capacity_available === false ? ` ${sleep.capacity_reason || t('sleep.machineBusy')}` : ''}
            </p>
            ${waitMinutes > 0
              && html`<p class="mcsh-muted mcsh-sm mcsh-mt-sm" data-boosted-wait=${waitMinutes}>${tc('boostUnlock.boostedWait', { minutes: waitMinutes })}</p>`}
            ${stayBoost && html`<div class="mcsh-mt-sm"><${BoostLink} path=${stayBoost} uuid=${uuid} /></div>`}
            ${wakeError && html`<p class="mcsh-danger mcsh-sm mcsh-mt-sm">${wakeError}</p>`}
            ${queue?.status === 'failed'
              && html`
                <p class="mcsh-danger mcsh-sm mcsh-mt-sm" data-kind="boot-parked">
                  <strong>${t('sleep.bootParkedTitle')}</strong>
                  ${' '}${t('sleep.bootParkedBody', { count: queue.failed_boots ?? 3 })}
                  ${queue.reason ? html` ${t('sleep.lastAttempt', { reason: queue.reason })}` : ''}
                </p>
              `}
            ${challengeNeeded && turnstileSiteKey
              && html`
                <div class="mcsh-mt">
                  <${Turnstile} siteKey=${turnstileSiteKey} onToken=${(t) => setToken(t || '')} />
                </div>
              `}
          </div>
          <button
            type="button"
            class="mcsh-btn mcsh-btn-accent mcsh-btn--lg"
            disabled=${!canWake}
            onClick=${() => onWake?.(token)}
          >
            ${busy ? html`<${Spinner} size=${16} />` : t('sleep.startServer')}
          </button>
        </div>
      </div>
    </section>
  `;
}
