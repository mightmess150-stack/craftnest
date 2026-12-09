/**
 * Boosts: the levels a brand's partner (the Medal quest) lends a server.
 *
 * `server.boosts` is the offer and what the server holds. It is `null` on a
 * brand without the quest, and on a paid server unless the brand lets paid
 * servers claim. A server holds up to `max_level` boosts at once and each one
 * lifts it a level; `levels` is the brand's ladder (a row per level, with the
 * totals at that level on top of the plan and `new`, what the level adds).
 * A brand with no ladder keeps the one-size RAM boost, and this module draws
 * a ladder from its numbers so the dialog reads the same.
 *
 * This file holds what the Boosts panel (`boosts-panel.js`) and the "See all
 * levels" dialog share: Medal's mark, the model read from the server
 * (`readBoosts`), the words for a level's figures and perks, the one button
 * that opens the brand's referral link (`ReferralCta`, always with the
 * sign-up rule beside it) and the copy buttons. Every boost button opens
 * `boosts.referral_url`; the partner's name is `boosts.partner_name`.
 *
 * The dialog is a ladder, the active boosts with their end dates, and the
 * referral button. It keeps the panel dialogs' scrim, focus trap, Escape and
 * focus return.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { Icon } from '../lib/icons.js';
import { memory, pageLocale, shortDate } from '../lib/format.js';
import { allows } from '../lib/subusers.js';
import { navigate } from '../router.js';
import { Alert } from './ui.js';
import { OverlayClose, leavingClass, useOverlay } from './presence.js';
import { Portal } from './portal.js';
import { showToast } from './toast.js';

const html = htm.bind(h);
const t = useT('server');
const tc = useT('common');

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The figures a ladder row carries, in the order they are read. */
const KEYS = ['memory_mb', 'cpu_percent', 'disk_mb', 'idle_minutes', 'ports', 'databases'];

const FIGURE_ICONS = {
  memory_mb: 'memory',
  cpu_percent: 'cpu',
  disk_mb: 'hard-drive',
  idle_minutes: 'clock',
  ports: 'network',
  databases: 'database',
};

const PERK_ICONS = {
  ad_free: 'megaphone',
  queue_priority: 'zap',
  schedules: 'calendar',
  snapshot_download: 'download',
  keep_world: 'shield-check',
  badge: 'star',
  auto_backups: 'archive',
};

/**
 * Medal's mark, the "M" of its logo and app icon (medal.tv), in white: two
 * towers joined by a V, with a triangle pointing in from each.
 */
export function MedalMark({ size = 20 }) {
  return html`
    <svg
      class="mcsh-medal-mark"
      width=${size}
      height=${Math.round((size * 32) / 54)}
      viewBox="0 0 54 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="#FFFFFF"
        d="M0 5.2L7.9 0H9.8L26.1 9.8H27.9L44.2 0H46.1L54 5.2V26.8L45.8 31.9L45 31.4V11.1L27.9 20.2H26.1L9 11.1V31.4L8.2 31.9L0 26.8ZM12.6 17.8L23.3 23.55L12.6 29.3ZM41.4 17.8L30.7 23.55L41.4 29.3Z"
      />
    </svg>
  `;
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const count = (value) => Math.max(0, Number(value) || 0);

/**
 * What a panel needs from `server.boosts`, or null when the server has no
 * offer. `base` is the plan's own figures, so a total can be written as the
 * plan plus the level; a server that sends no base figure has its boost taken
 * off the limit it reports.
 */
export function readBoosts(server) {
  const offer = server?.boosts;
  if (!offer || typeof offer !== 'object') return null;
  const held = Array.isArray(offer.active_boosts) ? offer.active_boosts : [];
  const active = count(offer.active) || held.length;
  const max = Math.max(1, count(offer.max_level) || count(offer.limit) || 1);
  const level = clamp(count(offer.level ?? active), 0, max);
  const base = (given, whole, lent) => count(given) || Math.max(0, count(whole) - count(lent));
  const levels = Array.isArray(offer.levels) && offer.levels.length ? offer.levels : null;
  const oneMb = count(offer.memory_mb);
  return {
    partner: offer.partner_name || offer.partner || '',
    paid: Boolean(offer.paid) || offer.ladder === 'paid',
    level,
    max,
    limit: Math.max(count(offer.limit), max),
    levels,
    oneMb,
    perks: offer.perks && typeof offer.perks === 'object' ? offer.perks : {},
    next: offer.next && typeof offer.next === 'object' ? offer.next : null,
    accepting: offer.accepting !== false,
    claimable: Boolean(offer.claimable) && level < max,
    held,
    days: count(offer.duration_days),
    until: held[0]?.expires_at || offer.expires_at || server?.memory_boost?.expires_at || null,
    referral: String(offer.referral_url || ''),
    address: offer.address ? String(offer.address) : '',
    base: {
      memoryMb: base(server?.base_memory_mb, server?.memory_mb, server?.boost_memory_mb),
      cpuPercent: base(server?.base_cpu_percent, server?.cpu_percent, server?.boost_cpu_percent),
      diskMb: base(server?.base_disk_mb, server?.disk_mb, server?.boost_disk_mb),
    },
  };
}

/** The ladder to draw: the brand's, or one built from the one-size RAM boost. */
export function ladderOf(model) {
  if (model.levels) return model.levels;
  return Array.from({ length: model.max }, (_, index) => ({
    level: index + 1,
    memory_mb: model.oneMb * (index + 1),
    perks: [],
    new: { memory_mb: model.oneMb },
  }));
}

/** The top of the ladder: what a server at the highest level has. */
export function topRow(model) {
  const rows = ladderOf(model);
  return rows[rows.length - 1] || null;
}

function titleCase(value) {
  return String(value || '').replace(/_/g, ' ').replace(/^\w/, (ch) => ch.toUpperCase());
}

/** `20 min`, `1 hour`: a wait before a free server sleeps. */
export function waitWords(minutes) {
  const value = Math.round(count(minutes));
  if (value >= 60 && value % 60 === 0) return t('boosts.time.hours', { count: value / 60 });
  return t('boosts.time.minutes', { count: value });
}

export function perkWords(key) {
  return t(`boosts.perk.${key}`, { defaultValue: titleCase(key) });
}

/**
 * The words for one figure of a row. A `total` reads as the plan plus the
 * level ("5.5 GB RAM") when the plan's figure is known; otherwise, and for
 * what a server holds on top of its plan, it reads as an extra ("+1 GB RAM").
 */
export function figureWords(model, key, value, { total = false } = {}) {
  const n = count(value);
  if (!(n > 0)) return '';
  const { memoryMb, cpuPercent, diskMb } = model.base;
  switch (key) {
    case 'memory_mb':
      return total && memoryMb > 0
        ? t('boosts.fig.ram', { amount: memory(memoryMb + n) })
        : t('boosts.fig.ramPlus', { amount: memory(n) });
    case 'cpu_percent':
      return total && cpuPercent > 0
        ? t('boosts.fig.cpu', { percent: cpuPercent + n })
        : t('boosts.fig.cpuPlus', { percent: n });
    case 'disk_mb':
      return total && diskMb > 0
        ? t('boosts.fig.disk', { amount: memory(diskMb + n) })
        : t('boosts.fig.diskPlus', { amount: memory(n) });
    case 'idle_minutes':
      return t('boosts.fig.sleep', { time: waitWords(n) });
    case 'ports':
      return t(total ? 'boosts.fig.portsExtra' : 'boosts.fig.portsPlus', { count: n });
    case 'databases':
      if (!model.paid) return t('boosts.fig.databases', { count: n });
      return t(total ? 'boosts.fig.databasesExtra' : 'boosts.fig.databasesPlus', { count: n });
    default:
      return '';
  }
}

/** Figures, then perks, as `{ key, icon, words }`, for the keys a row names. */
export function itemsOf(model, row, { total = false, only = null, perks = null } = {}) {
  const out = [];
  for (const key of KEYS) {
    if (only && !only.includes(key)) continue;
    const words = figureWords(model, key, row?.[key], { total });
    if (words) out.push({ key, icon: FIGURE_ICONS[key], words });
  }
  for (const key of perks ?? row?.perks ?? []) {
    out.push({ key, icon: PERK_ICONS[key] || 'sparkles', words: perkWords(key), perk: true });
  }
  return out;
}

/** What one more boost would give, as totals, naming only what grows. */
export function nextItems(model) {
  const row = model.next;
  if (!row) return [];
  const grown = row.new && typeof row.new === 'object' ? row.new : row;
  return itemsOf(model, row, {
    total: true,
    only: KEYS.filter((key) => key in grown),
    perks: Array.isArray(grown.perks) ? grown.perks : [],
  });
}

/** What the server holds now on top of its plan, for the chips. */
export function heldItems(model) {
  return itemsOf(model, model.perks, { total: false });
}

/** The top of the ladder as a few headline parts: RAM, CPU, then the wait before sleep (free) or the disk (paid). */
export function topWords(model) {
  const top = topRow(model);
  if (!top) return [];
  const keys = model.paid ? ['memory_mb', 'cpu_percent', 'disk_mb'] : ['memory_mb', 'cpu_percent', 'idle_minutes'];
  return keys.map((key) => figureWords(model, key, top[key], { total: true })).filter(Boolean);
}

/** `a, b and c` in the page's language. */
export function listWords(parts) {
  try {
    return new Intl.ListFormat(pageLocale(), { style: 'long', type: 'conjunction' }).format(parts);
  } catch {
    return parts.join(', ');
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    showToast(tc('labels.clipboardBlocked'), 'error');
    return false;
  }
}

/** `[done, copy]`: `done` is true for a moment after a copy that worked. */
export function useCopied(text) {
  const [done, setDone] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    if (!(await copyText(text))) return;
    setDone(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDone(false), 1600);
  }
  return [done, copy];
}

/** Both labels sit in one cell, so "Copied" takes the room "Copy" held and nothing around it moves. */
function Swap({ done, idle, ok }) {
  return html`
    <span class="mcsh-boost-swap">
      <span class=${done ? 'is-off' : ''}>${idle}</span>
      <span class=${done ? '' : 'is-off'} aria-hidden=${done ? undefined : 'true'}>${ok}</span>
    </span>
  `;
}

/** A button that copies `text` and says "Copied" where its label was. */
export function CopyButton({ text, label, icon = 'copy', class: extra = '' }) {
  const [done, copy] = useCopied(text);
  return html`
    <button type="button" class=${`mcsh-boost__btn ${extra}`.trim()} onClick=${copy}>
      <${Icon} name=${done ? 'check' : icon} size=${15} />
      <${Swap} done=${done} idle=${label} ok=${t('boosts.copied')} />
      <span class="mcsh-sr-only" role="status">${done ? t('boosts.copied') : ''}</span>
    </button>
  `;
}

/** The server address in the quest's step, one press to copy. */
export function AddressCopy({ address }) {
  const [done, copy] = useCopied(address);
  return html`
    <button type="button" class=${`mcsh-boost-addr${done ? ' is-done' : ''}`} onClick=${copy}>
      <span class="mcsh-boost-addr__value">${address}</span>
      <span class="mcsh-boost-addr__act">
        <${Icon} name=${done ? 'check' : 'copy'} size=${13} />
        <${Swap} done=${done} idle=${t('boosts.copy')} ok=${t('boosts.copied')} />
      </span>
      <span class="mcsh-sr-only" role="status">${done ? t('boosts.copied') : ''}</span>
    </button>
  `;
}

/**
 * The sign-up rule, in the warning style. A boost only counts when the
 * customer signed up through the brand's link, so every place that sends them
 * to it says so beside the link.
 */
export function SignupRule({ partner }) {
  return html`
    <${Alert} tone="warn">
      <p class="mcsh-boost-rule">${t('boosts.signupRule', { partner })}</p>
    <//>
  `;
}

/**
 * The one button that opens the brand's referral link, with the sign-up rule
 * under it. `rule={false}` leaves the rule to a place beside it that already
 * says it (the Boosts panel's first step).
 */
export function ReferralCta({ model, rule = true }) {
  if (!model.referral) return null;
  return html`
    <div class="mcsh-boost-cta">
      <a
        class="mcsh-boost__btn mcsh-boost__btn--medal mcsh-boost__cta"
        href=${model.referral}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span class="mcsh-boost__btn-mark"><${MedalMark} size=${14} /></span>
        ${t('boosts.signup', { partner: model.partner })}
        <${Icon} name="arrow-up-right" size=${15} />
      </a>
      ${rule && html`<${SignupRule} partner=${model.partner} />`}
    </div>
  `;
}

function Item({ item, fresh = false }) {
  return html`
    <li class=${`mcsh-boost-item${item.perk ? ' is-perk' : ''}${fresh ? ' is-new' : ''}`}>
      <${Icon} name=${item.icon} size=${13} />
      ${item.words}
    </li>
  `;
}

function LadderRow({ model, row }) {
  const grown = row.new && typeof row.new === 'object' ? row.new : {};
  const figures = itemsOf(model, row, {
    total: true,
    only: KEYS.filter((key) => key in grown),
    perks: [],
  });
  const perks = itemsOf(model, {}, { perks: Array.isArray(grown.perks) ? grown.perks : [] });
  const now = row.level === model.level;
  const state = now ? ' is-now' : row.level < model.level ? ' is-held' : ' is-above';
  return html`
    <li class=${`mcsh-boost-level${state}`} aria-current=${now ? 'true' : undefined} data-level=${row.level}>
      <span class="mcsh-boost-level__num">
        <span class="mcsh-sr-only">${t('boosts.levels.level', { level: row.level })}</span>
        <span aria-hidden="true">${row.level}</span>
      </span>
      <div class="mcsh-boost-level__body">
        <ul class="mcsh-boost-items">
          ${figures.map((item) => html`<${Item} key=${item.key} item=${item} />`)}
          ${perks.map((item) => html`<${Item} key=${item.key} item=${item} fresh=${true} />`)}
        </ul>
        ${now && html`<span class="mcsh-boost-level__here">${t('boosts.levels.here')}</span>`}
      </div>
    </li>
  `;
}

/** The "See all levels" dialog. */
export function BoostsDialog({ model, uuid, server, bedrock = false, onClose }) {
  const { leaving, close } = useOverlay(onClose);
  const card = useRef(null);
  const body = useRef(null);
  const duration = t('boosts.days', { count: model.days });
  const rows = ladderOf(model);
  const held = Number(model.perks.memory_mb) > 0;
  const canSeeJava = !bedrock && held && Boolean(uuid) && (server?.is_owner !== false || allows(server, 'startup.read'));

  useEffect(() => {
    const opener = document.activeElement;
    const first = card.current?.querySelector('.mcsh-boost__cta') || card.current?.querySelector(FOCUSABLE);
    first?.focus({ preventScroll: true });
    const onKey = (event) => {
      if (event.key === 'Escape') {
        close();
        return;
      }
      if (event.key !== 'Tab' || !card.current) return;
      const items = [...card.current.querySelectorAll(FOCUSABLE)];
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
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [close]);

  useEffect(() => {
    const scroller = body.current;
    const current = scroller?.querySelector('.mcsh-boost-level.is-now');
    if (!scroller || !current) return;
    scroller.scrollTop = Math.max(0, current.offsetTop - scroller.offsetTop - 12);
  }, []);

  function openJava() {
    close();
    navigate(`/servers/${uuid}?tab=advanced`);
  }

  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
      <div
        class=${leavingClass('mcsh-pd-scrim mcsh-boost-scrim', leaving)}
        onClick=${(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div
          ref=${card}
          class=${`mcsh-pd mcsh-boost${model.level > 0 ? ' is-on' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="mcsh-boost-title"
          aria-describedby="mcsh-boost-lede"
        >
          <div class="mcsh-boost__hero">
            <span class="mcsh-boost__art"><${MedalMark} size=${240} /></span>
            <button type="button" class="mcsh-boost__close" aria-label=${tc('actions.close')} onClick=${close}>
              <${Icon} name="x" size=${18} />
            </button>
            <div class="mcsh-boost__brand">
              <span class="mcsh-boost__tile"><${MedalMark} size=${26} /></span>
              <span class="mcsh-boost__eyebrow">
                ${t('boosts.title')}
                <span class="mcsh-boost__with">${t('boosts.with', { partner: model.partner })}</span>
              </span>
            </div>
            <h2 id="mcsh-boost-title" class="mcsh-boost__title">${t('boosts.levels.title')}</h2>
            <p id="mcsh-boost-lede" class="mcsh-boost__lede">
              ${t('boosts.levels.lede', { limit: model.limit, duration })}
            </p>
            <div class="mcsh-boost__slots">
              <span class="mcsh-boost__pips" aria-hidden="true">
                ${Array.from({ length: model.max }, (_, index) => html`
                  <span key=${index} class=${index < model.level ? 'is-on' : ''}></span>
                `)}
              </span>
              ${t('boosts.levelBadge', { level: model.level, max: model.max })}
            </div>
          </div>

          <div class="mcsh-boost__body" ref=${body}>
            <section class="mcsh-boost__section">
              <h3 class="mcsh-boost__heading">${t('boosts.levels.heading')}</h3>
              <ol class="mcsh-boost-ladder">
                ${rows.map((row) => html`<${LadderRow} key=${row.level} model=${model} row=${row} />`)}
              </ol>
            </section>

            <section class="mcsh-boost__section">
              <h3 class="mcsh-boost__heading">${t('boosts.levels.activeHeading')}</h3>
              ${model.held.length
                ? html`
                  <ul class="mcsh-boost-held">
                    ${model.held.map((boost, index) => html`
                      <li key=${index}>
                        <span>${t('boosts.levels.boostN', { number: index + 1 })}</span>
                        <span class="mcsh-boost-held__end">${t('boosts.levels.ends', { date: shortDate(boost.expires_at) })}</span>
                      </li>
                    `)}
                  </ul>
                `
                : html`<p class="mcsh-boost__note">${t('boosts.levels.activeNone')}</p>`}
              ${canSeeJava
                && html`
                  <p class="mcsh-boost__note mcsh-boost__note--quiet">
                    <${Icon} name="info" size=${13} />
                    ${t('boosts.javaNote')}
                  </p>
                `}
            </section>
          </div>

          <div class="mcsh-boost__foot">
            ${!model.accepting
              && html`
                <p class="mcsh-boost__note mcsh-boost__note--quiet mcsh-boost__paused">
                  <${Icon} name="clock" size=${13} />
                  ${t('boosts.paused', { partner: model.partner })}
                </p>
              `}
            <div class="mcsh-boost__actions">
              ${model.claimable && html`<${ReferralCta} model=${model} />`}
              ${canSeeJava
                && html`
                  <button type="button" class="mcsh-boost__btn" onClick=${openJava}>
                    <${Icon} name="sliders" size=${15} />
                    ${t('boosts.openJava')}
                  </button>
                `}
              ${!(model.claimable && model.referral)
                && html`
                  <button type="button" class="mcsh-boost__btn mcsh-boost__cta" onClick=${close}>
                    ${tc('actions.close')}
                  </button>
                `}
            </div>
            <p class="mcsh-boost__fine">${t(model.paid ? 'boosts.finePaid' : 'boosts.fine', { duration, limit: model.limit })}</p>
          </div>
        </div>
      </div>
    <//>
    <//>
  `;
}
