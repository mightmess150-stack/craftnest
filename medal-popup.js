/**
 * The Medal offer: a popup that tells a signed-in customer what the brand's
 * Medal quest can do for them, at most once a week.
 *
 * `GET portal/partners/medal/offer` decides whether there is anything to say
 * (no server yet, a free server with no boost, or a paid server that may take
 * one) and which server to point at. This module decides when to ask and how to
 * say it: the page has to be idle first, the customer must not be on a sign-in,
 * checkout or boost page, and a customer who saw or closed the popup in the last
 * seven days is not asked at all. The browser remembers per customer, so two
 * people on one browser each get their own week.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { isImpersonated, isLoggedIn } from '../auth.js';
import { Icon } from '../lib/icons.js';
import { formatNumber, memory, pageLocale } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { ME } from '../lib/account-data.js';
import { fetchInto, peek } from '../lib/panel-resource.js';
import { OverlayClose, leavingClass, useOverlay } from './presence.js';
import { Portal } from './portal.js';
import { MedalMark } from './server-boosts.js';
import { Alert } from './ui.js';

const html = htm.bind(h);
const t = useT('common');

/** How long a customer who has seen the popup is left alone. */
export const REPEAT_MS = 7 * 24 * 60 * 60 * 1000;

/** The longest the page waits to go quiet before the offer is asked for. */
export const IDLE_TIMEOUT_MS = 2000;

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Pages where the popup would be in the way of what the customer came to do. */
const SKIPPED_PATHS = [
  /^\/login(\/|$)/,
  /^\/signup(\/|$)/,
  /^\/register(\/|$)/,
  /^\/forgot-password(\/|$)/,
  /^\/reset-password(\/|$)/,
  /^\/auth(\/|$)/,
  /^\/checkout(\/|$)/,
  /^\/migrate(\/|$)/,
];

const SERVER_PAGE = /^\/servers\/[^/]+\/?$/;

/** The states the popup has copy for. Every other answer is "say nothing". */
const STATES = ['no_server', 'free_claimable', 'paid_claimable'];

/** Where this browser last showed the offer to this customer. */
export function seenKey(customerId) {
  return `_mcsh_medal_pop:${customerId}`;
}

/** Whether the popup stays away from this page. `path` has no language prefix. */
export function isSkippedPage(path, search = '') {
  const clean = String(path || '/').split('?')[0];
  if (SKIPPED_PATHS.some((pattern) => pattern.test(clean))) return true;
  return SERVER_PAGE.test(clean) && new URLSearchParams(search || '').get('boosts') === '1';
}

/** Whether a week has gone by since `stamp` (a number of milliseconds, or nothing stored). */
export function dueAgain(stamp, now = Date.now()) {
  const last = Number(stamp);
  return !Number.isFinite(last) || last <= 0 || now - last >= REPEAT_MS;
}

function readSeen(customerId) {
  try {
    return localStorage.getItem(seenKey(customerId));
  } catch {
    return null;
  }
}

function writeSeen(customerId) {
  try {
    localStorage.setItem(seenKey(customerId), String(Date.now()));
  } catch {
    /* private mode: the popup may come back on the next page, which is acceptable */
  }
}

function whenIdle(fn) {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(fn, { timeout: IDLE_TIMEOUT_MS });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(fn, IDLE_TIMEOUT_MS);
  return () => clearTimeout(id);
}

/** An https address, or an empty string: a link from the API is never trusted blindly. */
function httpsUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

const PERKS = ['ad_free', 'queue_priority', 'schedules', 'snapshot_download', 'keep_world', 'auto_backups', 'badge'];

/** The most things the popup lists for the next boost. */
const GAIN_LIMIT = 3;

/**
 * What the server's next boost gives, as `{ key, vars }` pairs under
 * `boostUnlock.gain`, in the order a customer cares about them.
 *
 * A level of the ladder carries totals, so memory, CPU, disk and ports are
 * worked out against the level the server holds now, read from the offer's
 * ladder for its plan. A brand with no ladder sends the one boost's memory as
 * the change itself.
 */
export function nextGain(server, offer) {
  const added = server?.next?.new;
  if (!added || typeof added !== 'object') return [];
  const ladder = server.plan === 'paid' ? offer?.paid_levels : offer?.levels;
  const level = Number(server.level) || 0;
  const held = Array.isArray(ladder) ? ladder.find((row) => Number(row?.level) === level) || {} : null;
  const more = (key) => {
    const total = Number(added[key]) || 0;
    return held ? total - (Number(held[key]) || 0) : total;
  };
  const out = [];
  if (more('memory_mb') > 0) out.push({ key: 'memory', vars: { amount: memory(more('memory_mb')) } });
  if (more('cpu_percent') > 0) {
    out.push({ key: 'cpu', vars: { percent: formatNumber(more('cpu_percent')) } });
  }
  if (more('disk_mb') > 0) out.push({ key: 'disk', vars: { amount: memory(more('disk_mb')) } });
  if (Number(added.idle_minutes) > 0) out.push({ key: 'idle', vars: { minutes: Number(added.idle_minutes) } });
  if (Number(added.databases) > 0) out.push({ key: 'databases', vars: { count: Number(added.databases) } });
  if (more('ports') > 0) out.push({ key: 'ports', vars: { count: more('ports') } });
  for (const perk of PERKS) {
    if (Array.isArray(added.perks) && added.perks.includes(perk)) out.push({ key: `perk.${perk}`, vars: {} });
  }
  return out.slice(0, GAIN_LIMIT);
}

/** What the popup needs from an answer, or `null` when the answer says to stay quiet. */
export function readOffer(answer) {
  if (!answer || answer.show !== true || !STATES.includes(answer.state)) return null;
  const offer = answer.offer;
  const mb = Number(offer?.memory_mb);
  if (!offer || !(mb > 0)) return null;
  const referral = httpsUrl(offer.referral_url)
    || httpsUrl(offer.signup_url)
    || httpsUrl(offer.quest_url)
    || httpsUrl(offer.partner_url);
  if (!referral) return null;
  const server = answer.server && answer.server.uuid ? answer.server : null;
  if (answer.state !== 'no_server' && !server) return null;
  return {
    state: answer.state,
    partner: String(offer.partner_name || 'Medal'),
    amount: memory(mb),
    days: Math.max(1, Number(offer.duration_days) || 7),
    referralUrl: referral,
    serverName: server ? String(server.name || server.address || '') : '',
    serverUuid: server ? String(server.uuid) : '',
    address: server && server.address ? String(server.address) : '',
    gain: server ? nextGain(server, offer) : [],
  };
}

function listed(items) {
  try {
    return new Intl.ListFormat(pageLocale(), { style: 'long', type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

/** Who is signed in, from the answer the navbar already asked for. */
async function customerId() {
  const known = peek(ME.key)?.data;
  const me = known && known.id ? known : await fetchInto(ME.key, ME.load);
  return me && me.id ? String(me.id) : null;
}

/** Customers already asked during this page load, so a route change does not ask again. */
const asked = new Set();

function trapTab(event, card) {
  const items = [...card.querySelectorAll(FOCUSABLE)];
  if (!items.length) return;
  const head = items[0];
  const tail = items[items.length - 1];
  if (event.shiftKey && document.activeElement === head) {
    event.preventDefault();
    tail.focus();
  } else if (!event.shiftKey && document.activeElement === tail) {
    event.preventDefault();
    head.focus();
  }
}

function PopupDialog({ offer, onClose }) {
  const { leaving, close } = useOverlay(onClose);
  const card = useRef(null);
  const state = offer.state;
  const vars = { partner: offer.partner, amount: offer.amount, duration: t('medalPopup.days', { count: offer.days }) };
  const gain = listed(offer.gain.map((item) => t(`boostUnlock.gain.${item.key}`, item.vars)));

  useEffect(() => {
    const opener = document.activeElement;
    card.current?.querySelector('.mcsh-medal-pop__cta')?.focus({ preventScroll: true });
    const onKey = (event) => {
      if (event.key === 'Escape') {
        close();
      } else if (event.key === 'Tab' && card.current) {
        trapTab(event, card.current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [close]);

  const createPath = '/create-free-server';
  const claimPath = `/servers/${offer.serverUuid}?boosts=1`;

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
      <div
        class=${leavingClass('mcsh-medal-pop', leaving)}
        onClick=${(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div
          ref=${card}
          class="mcsh-medal-pop__card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mcsh-medal-pop-title"
          aria-describedby="mcsh-medal-pop-lede"
        >
          <div class="mcsh-medal-pop__hero">
            <span class="mcsh-medal-pop__art"><${MedalMark} size=${200} /></span>
            <button type="button" class="mcsh-medal-pop__x" aria-label=${t('actions.close')} onClick=${close}>
              <${Icon} name="x" size=${18} />
            </button>
            <div class="mcsh-medal-pop__brand">
              <span class="mcsh-medal-pop__tile"><${MedalMark} size=${26} /></span>
              <span class="mcsh-medal-pop__eyebrow">
                ${t('medalPopup.eyebrow')}
                <span class="mcsh-medal-pop__with">${t('medalPopup.with', { partner: offer.partner })}</span>
              </span>
            </div>
            <h2 id="mcsh-medal-pop-title" class="mcsh-medal-pop__title">${t(`medalPopup.${state}.title`, vars)}</h2>
            <p id="mcsh-medal-pop-lede" class="mcsh-medal-pop__lede">${t(`medalPopup.${state}.lede`, vars)}</p>
            ${offer.gain.length > 0
              && html`<p class="mcsh-medal-pop__lede" data-next-boost>${t('medalPopup.nextBoost', { gain })}</p>`}
            <div class="mcsh-medal-pop__chips">
              <span class="mcsh-medal-pop__chip mcsh-medal-pop__chip--gain">${t('medalPopup.gain', vars)}</span>
              ${offer.serverName
                && html`
                  <span class="mcsh-medal-pop__chip">
                    <${Icon} name="server" size=${13} />
                    <span class="mcsh-medal-pop__chip-name">${offer.serverName}</span>
                  </span>
                `}
              ${offer.address
                && html`
                  <span class="mcsh-medal-pop__chip" data-quest-address>
                    <${Icon} name="link" size=${13} />
                    <span class="mcsh-medal-pop__chip-name">${t('medalPopup.address', { address: offer.address })}</span>
                  </span>
                `}
            </div>
          </div>

          <div class="mcsh-medal-pop__foot">
            <div class="mcsh-medal-pop__actions">
              <a
                class="mcsh-medal-pop__btn mcsh-medal-pop__btn--medal mcsh-medal-pop__cta"
                href=${offer.referralUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick=${close}
              >
                <span class="mcsh-medal-pop__mark"><${MedalMark} size=${14} /></span>
                ${t('medalPopup.getMedal', { partner: offer.partner })}
                <${Icon} name="arrow-up-right" size=${15} />
              </a>
              ${state === 'no_server'
                ? html`
                    <a
                      class="mcsh-medal-pop__btn"
                      href=${createPath}
                      onClick=${(event) => {
                        go(createPath)(event);
                        close();
                      }}
                    >
                      <${Icon} name="server" size=${15} />
                      ${t('medalPopup.createServer')}
                    </a>
                  `
                : html`
                    <a
                      class="mcsh-medal-pop__btn"
                      href=${claimPath}
                      onClick=${(event) => {
                        go(claimPath)(event);
                        close();
                      }}
                    >
                      <${Icon} name="book-open" size=${15} />
                      ${t('medalPopup.howToClaim')}
                    </a>
                  `}
            </div>
            <div class="mcsh-medal-pop__rule" data-signup-rule>
              <${Alert} tone="warn">
                <p class="mcsh-boost-rule">${t('medalPopup.signupRule', { partner: offer.partner })}</p>
              <//>
            </div>
            <button type="button" class="mcsh-medal-pop__later" onClick=${close}>${t('medalPopup.notNow')}</button>
            <p class="mcsh-medal-pop__fine">${t(`medalPopup.${state}.fine`, vars)}</p>
          </div>
        </div>
      </div>
    <//>
    <//>
  `;
}

/**
 * Mounted once by the layout for a signed-in customer. It draws nothing until
 * the page is idle, the offer says to show, and a week has passed.
 */
export function MedalPopup({ path, search }) {
  const [shown, setShown] = useState(null);
  const skipped = isSkippedPage(path, search);

  useEffect(() => {
    if (skipped || !isLoggedIn() || isImpersonated()) return undefined;
    let alive = true;
    let id = null;
    const stopIdle = whenIdle(async () => {
      try {
        id = await customerId();
        if (!alive || !id || asked.has(id) || !dueAgain(readSeen(id))) return;
        asked.add(id);
        const answer = await api.get('portal/partners/medal/offer');
        const offer = readOffer(answer);
        if (alive && offer) {
          writeSeen(id);
          setShown({ id, offer });
        } else if (!alive) {
          asked.delete(id);
        }
      } catch {
        if (id && !alive) asked.delete(id);
      }
    });
    return () => {
      alive = false;
      stopIdle();
    };
  }, [skipped]);

  if (!shown || skipped) return null;
  const done = () => {
    writeSeen(shown.id);
    setShown(null);
  };
  return html`<${PopupDialog} offer=${shown.offer} onClose=${done} />`;
}
