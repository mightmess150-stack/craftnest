/**
 * The Boosts panel on the Dashboard, beside Server Plan.
 *
 * A server holds up to `max_level` boosts at once and each one lifts it a
 * level (`server.boosts`, read by `readBoosts` in `server-boosts.js`). The
 * panel is the one way in: the level and what it gives now, what the next
 * boost adds, and the three steps to get one (sign up for the partner with the
 * brand's link, clip Minecraft, enter the server address in the quest). Its
 * parts, top to bottom:
 *
 * - head: the partner's mark, "Server Boosts", "with Medal", "Level 3 of 10"
 *   (its tooltip says when the level drops) and "See all levels" under it;
 * - the lead line: the top of the ladder for a server never boosted, the next
 *   unlock for a boosted one, "10 of 10" at the top, a notice when the brand
 *   has paused the partner, and a segmented bar of `max_level` steps;
 * - chips for what the boosts give now (on top of the plan);
 * - the steps, the sign-up rule, the referral button and the two copy buttons,
 *   while a boost can be claimed.
 *
 * The panel is drawn at its final size from the first frame (`loading` draws
 * the never-boosted layout in placeholders). Copy and share confirm in place.
 * Every boost button opens `boosts.referral_url`, and every place that shows
 * it shows the sign-up rule beside it.
 *
 * `/servers/<uuid>?boosts=1` scrolls the panel into view, highlights it for a
 * moment, moves focus to its heading and takes the flag off the address
 * (`useBoostsFlag`). The usage cards' "boosted" figures use `revealBoosts` too.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { Icon } from '../lib/icons.js';
import { shortDate } from '../lib/format.js';
import { go } from '../lib/nav.js';
import { useLocationHref } from '../router.js';
import { Alert } from './ui.js';
import {
  AddressCopy,
  BoostsDialog,
  CopyButton,
  MedalMark,
  ReferralCta,
  SignupRule,
  heldItems,
  listWords,
  nextItems,
  readBoosts,
  topWords,
} from './server-boosts.js';

const html = htm.bind(h);
const t = useT('server');

export const PANEL_ID = 'mcsh-boosts';
const FLAG = 'boosts';
const FLASH_MS = 1800;

/** Whether the address asks for the panel: `?boosts=1`, and no other value. */
export function askedForBoosts(search) {
  return new URLSearchParams(search || '').get(FLAG) === '1';
}

/** The address without `boosts`, keeping the rest of its query and its hash. */
export function withoutBoostsFlag(pathname, search, hash = '') {
  const params = new URLSearchParams(search || '');
  params.delete(FLAG);
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ''}${hash}`;
}

/** Scrolls to the panel, highlights it for a moment and moves focus to its heading. False when it is not on the page. */
export function revealBoosts() {
  if (typeof document === 'undefined') return false;
  const panel = document.getElementById(PANEL_ID);
  if (!panel) return false;
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  panel.scrollIntoView({ block: 'start', behavior: still ? 'instant' : 'smooth' });
  panel.classList.remove('is-flash');
  panel.classList.add('is-flash');
  setTimeout(() => panel.classList.remove('is-flash'), FLASH_MS);
  panel.querySelector('.mcsh-boosts__title')?.focus({ preventScroll: true });
  return true;
}

function useBoostsFlag(enabled) {
  const href = useLocationHref();
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || !askedForBoosts(window.location.search)) return;
    try {
      const { pathname, search, hash } = window.location;
      window.history.replaceState(window.history.state, '', withoutBoostsFlag(pathname, search, hash));
    } catch {
      /* a sandboxed frame keeps the flag; the panel is revealed all the same */
    }
    revealBoosts();
  }, [enabled, href]);
}

/** What the panel draws while its numbers are on the way: a never-boosted server, in placeholders. */
const PLACEHOLDER = {
  partner: '',
  paid: false,
  level: 0,
  max: 10,
  limit: 10,
  levels: null,
  oneMb: 0,
  perks: {},
  next: null,
  accepting: true,
  claimable: true,
  held: [],
  days: 0,
  until: null,
  referral: '',
  address: '',
  base: { memoryMb: 0, cpuPercent: 0, diskMb: 0 },
};

function Progress({ model }) {
  return html`
    <div
      class="mcsh-boosts__bar"
      role="progressbar"
      aria-valuemin="0"
      aria-valuenow=${model.level}
      aria-valuemax=${model.max}
      aria-label=${t('boosts.progressLabel', { level: model.level, max: model.max })}
    >
      ${Array.from({ length: model.max }, (_, index) => html`
        <span key=${index} class=${`mcsh-boosts__seg${index < model.level ? ' is-on' : ''}`} style=${`--i:${index}`}></span>
      `)}
    </div>
  `;
}

function Lead({ model, sk }) {
  let words;
  if (!model.accepting) {
    return html`
      <${Alert} tone="info">
        <p>${t('boosts.paused', { partner: model.partner })}</p>
      <//>
    `;
  }
  if (model.level >= model.max) {
    words = model.until
      ? t('boosts.full', { level: model.level, max: model.max, date: shortDate(model.until) })
      : t('boosts.fullNoDate', { level: model.level, max: model.max });
  } else if (model.level === 0) {
    const parts = topWords(model);
    words = parts.length ? t('boosts.hook', { list: listWords(parts) }) : t('boosts.hookNone');
  } else {
    const parts = nextItems(model).map((item) => item.words);
    words = parts.length
      ? t('boosts.next', { list: listWords(parts) })
      : t('boosts.nextNone', { level: model.level + 1 });
  }
  return html`<p class=${sk('mcsh-boosts__lead')}>${words}</p>`;
}

function Held({ model }) {
  const items = heldItems(model);
  if (!items.length) return null;
  return html`
    <div class="mcsh-boosts__block">
      <h3 class="mcsh-boosts__sub">${t('boosts.nowTitle')}</h3>
      <ul class="mcsh-boost-items">
        ${items.map(
          (item) => html`
            <li key=${item.key} class=${`mcsh-boost-item${item.perk ? ' is-perk' : ''}`}>
              <${Icon} name=${item.icon} size=${13} />
              ${item.words}
            </li>
          `,
        )}
      </ul>
    </div>
  `;
}

function Steps({ model, uuid, sk }) {
  const partner = model.partner;
  const networkHref = `/servers/${uuid}?tab=advanced&view=network`;
  return html`
    <div class="mcsh-boosts__block">
      <h3 class="mcsh-boosts__sub">${t('boosts.how')}</h3>
      <ol class="mcsh-boost-steps">
        <li class="mcsh-boost-step">
          <span class="mcsh-boost-step__num" aria-hidden="true">1</span>
          <div class="mcsh-boost-step__copy">
            <p class=${sk('mcsh-boost-step__title')}>${t('boosts.step1Title', { partner })}</p>
            <p class=${sk('mcsh-boost-step__body')}>${t('boosts.step1Body', { partner })}</p>
            <div class="mcsh-boost-step__extra"><${SignupRule} partner=${partner} /></div>
          </div>
        </li>
        <li class="mcsh-boost-step">
          <span class="mcsh-boost-step__num" aria-hidden="true">2</span>
          <div class="mcsh-boost-step__copy">
            <p class=${sk('mcsh-boost-step__title')}>${t('boosts.step2Title')}</p>
            <p class=${sk('mcsh-boost-step__body')}>${t('boosts.step2Body')}</p>
          </div>
        </li>
        <li class="mcsh-boost-step">
          <span class="mcsh-boost-step__num" aria-hidden="true">3</span>
          <div class="mcsh-boost-step__copy">
            <p class=${sk('mcsh-boost-step__title')}>${t('boosts.step3Title')}</p>
            <p class=${sk('mcsh-boost-step__body')}>
              ${model.address ? t('boosts.step3Body', { partner }) : t('boosts.step3NoAddress')}
            </p>
            ${model.address
              ? html`<${AddressCopy} address=${model.address} />`
              : html`
                <a class="mcsh-boosts__netlink" href=${networkHref} onClick=${go(networkHref)}>
                  ${t('boosts.step3NetworkLink')}
                  <${Icon} name="arrow-right" size=${14} />
                </a>
              `}
          </div>
        </li>
      </ol>
    </div>
  `;
}

function Actions({ model }) {
  if (!model.referral) return null;
  return html`
    <div class="mcsh-boosts__actions">
      <${ReferralCta} model=${model} rule=${false} />
      <${CopyButton} text=${model.referral} label=${t('boosts.copyReferral', { partner: model.partner })} />
    </div>
  `;
}

/** When the level drops, for the badge's tooltip: the dialog lists every boost's end date. */
function dropsLine(model) {
  if (!(model.level > 0 && model.level < model.max && model.until)) return undefined;
  return t(model.claimable ? 'boosts.dropsAt' : 'boosts.dropsAtHeld', {
    level: model.level,
    date: shortDate(model.until),
  });
}

export function BoostsPanel({ server, uuid, bedrock = false, loading = false }) {
  const real = readBoosts(server);
  const [open, setOpen] = useState(false);
  useBoostsFlag(Boolean(real) && !loading);
  if (!real && !loading) return null;
  const model = loading || !real ? PLACEHOLDER : real;
  const sk = (base) => (loading ? `${base} mcsh-skel` : base);

  return html`
    <section
      id=${PANEL_ID}
      class=${`mcsh-panel mcsh-boosts${loading ? ' is-loading' : ''}`}
      aria-labelledby="mcsh-boosts-title"
      aria-busy=${loading ? 'true' : undefined}
      inert=${loading ? true : undefined}
    >
      <div class="mcsh-panel__head">
        <div class="mcsh-boosts__id">
          <span class="mcsh-boosts__tile"><${MedalMark} size=${26} /></span>
          <div>
            <h2 id="mcsh-boosts-title" class=${sk('mcsh-panel__title mcsh-boosts__title')} tabindex="-1">${t('boosts.title')}</h2>
            <p class="mcsh-quiet mcsh-xs mcsh-boosts__with">${t('boosts.with', { partner: model.partner })}</p>
          </div>
        </div>
        <div class="mcsh-boosts__side">
          <span class=${sk('mcsh-boosts__level')} title=${dropsLine(model)}>${t('boosts.levelBadge', { level: model.level, max: model.max })}</span>
          <button type="button" class="mcsh-boosts__more" aria-haspopup="dialog" onClick=${() => setOpen(true)}>
            ${t('boosts.seeLevels')}
            <${Icon} name="chevron-right" size=${14} />
          </button>
        </div>
      </div>
      <div class="mcsh-panel__body mcsh-boosts__body">
        <${Lead} model=${model} sk=${sk} />
        <${Progress} model=${model} />
        ${!loading && html`<${Held} model=${model} />`}
        ${model.claimable && html`<${Steps} model=${model} uuid=${uuid} sk=${sk} />`}
        ${model.claimable && html`<${Actions} model=${model} />`}
      </div>
      ${open
        && !loading
        && html`<${BoostsDialog} model=${real} uuid=${uuid} server=${server} bedrock=${bedrock} onClose=${() => setOpen(false)} />`}
    </section>
  `;
}
