/**
 * The review prompt: once, from the server dashboard, to a customer whose
 * account is old enough to have an opinion.
 *
 * Rules come from the brand (`branding.trustpilot`): switched on with a review
 * link, a minimum account age (a day by default) and how long a dismissal is
 * honoured (thirty days). The dismissal lives in localStorage under the same
 * key the live site used, so a customer who already said "later" there is not
 * asked again here. Shown a few seconds after the dashboard settles rather
 * than on top of it loading.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { ME } from '../lib/account-data.js';
import { fetchInto, peek } from '../lib/panel-resource.js';
import { Icon } from '../lib/icons.js';
import { useBranding } from '../lib/branding.js';
import { useT } from '../lib/i18n.js';
import { isLoggedIn, isImpersonated } from '../auth.js';
import { brandName } from '../lib/community-api.js';
import { useScrollLock } from './scroll-lock.js';

const html = htm.bind(h);

export const STORAGE_KEY = 'trustpilot_review_dismissed';
const DAY_MS = 24 * 60 * 60 * 1000;
const SHOW_AFTER_MS = 3000;

function readDismissedAt() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const at = Number(raw);
    return raw && Number.isFinite(at) ? at : 0;
  } catch {
    return 0;
  }
}

function remember() {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(Date.now()));
  } catch {
    /* private mode: the prompt simply shows again next time */
  }
}

/** Pure so it can be tested: should this customer be asked right now? */
export function shouldAsk({ config, createdAt, dismissedAt, now = Date.now() }) {
  if (!config?.enabled || !config?.review_url) return false;
  if (!createdAt) return false;
  // `auth/me` serialises a naive UTC timestamp without an offset; read as
  // local time it would be off by the visitor's zone against a one-day bar.
  const iso = String(createdAt);
  const created = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`).getTime();
  if (!Number.isFinite(created)) return false;
  const minAge = Number(config.min_account_age_days ?? 1) * DAY_MS;
  if (now - created < minAge) return false;
  const quiet = Number(config.dismiss_days ?? 30) * DAY_MS;
  if (dismissedAt && now - dismissedAt < quiet) return false;
  return true;
}

export function TrustpilotPrompt() {
  const branding = useBranding();
  const t = useT('server');
  const config = branding?.trustpilot;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!config?.enabled || !isLoggedIn() || isImpersonated()) return undefined;
    // Cheapest check first: a recent dismissal needs no request at all.
    if (!shouldAsk({ config, createdAt: '1970-01-01T00:00:00Z', dismissedAt: readDismissedAt() })) return undefined;
    let alive = true;
    let timer = null;
    // The customer the header already read, not a second request for the same answer.
    const known = peek(ME.key);
    (known ? Promise.resolve(known.data) : fetchInto(ME.key, ME.load))
      .then((me) => {
        if (!alive) return;
        if (!shouldAsk({ config, createdAt: me?.created_at, dismissedAt: readDismissedAt() })) return;
        timer = setTimeout(() => alive && setOpen(true), SHOW_AFTER_MS);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [config?.enabled, config?.review_url]);

  useScrollLock(open);

  if (!open) return null;

  const dismiss = () => {
    remember();
    setOpen(false);
  };
  const review = () => {
    remember();
    window.open(config.review_url, '_blank', 'noopener,noreferrer');
    setOpen(false);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') dismiss();
  };

  // The live site's card, piece for piece: the Trustpilot mark, five green
  // stars, the question, the pitch, one green button and a quiet "later".
  // It does not use the generic modal, which carried a header the card never
  // had and a footer that put the two actions side by side. One box differs
  // from the live one: the live card promised every reviewer a giveaway
  // entry, which Trustpilot's guidelines for businesses forbid outright
  // ("prize draw entries" are named as an incentive). So the box now sets
  // expectations instead: how long it takes, and that a bad review counts as
  // much as a good one. The same guidelines ask for neutral wording.
  return html`
    <div class="mcsh-tp-overlay" onClick=${dismiss} onKeyDown=${onKey} tabIndex="-1">
      <div
        class="mcsh-tp-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mcsh-tp-title"
        onClick=${(e) => e.stopPropagation()}
      >
        <div class="mcsh-tp-card__accent" aria-hidden="true"></div>
        <button type="button" class="mcsh-tp-card__close" aria-label=${t('review.close')} onClick=${dismiss}>
          <${Icon} name="x" size=${20} />
        </button>
        <div class="mcsh-tp-card__body">
          <div class="mcsh-tp-card__logo">
            <img src="/assets/images/trustpilot-white.png" alt=${t('review.logoAlt')} width="140" height="34" />
          </div>
          <div class="mcsh-tp-card__stars" aria-hidden="true">
            ${[0, 1, 2, 3, 4].map((i) => html`<${Icon} key=${i} name="star" size=${28} />`)}
          </div>
          <h2 id="mcsh-tp-title" class="mcsh-tp-card__title">${t('review.title', { brand: brandName(branding) })}</h2>
          <p class="mcsh-tp-card__text">${t('review.body')}</p>
          <div class="mcsh-tp-note">
            <div class="mcsh-tp-note__head">
              <${Icon} name="clock" size=${16} />
              <span>${t('review.noteTitle')}</span>
            </div>
            <p>${t('review.noteBody')}</p>
          </div>
          <button type="button" class="mcsh-tp-card__cta" onClick=${review}>${t('review.leaveReview')}</button>
          <button type="button" class="mcsh-tp-card__later" onClick=${dismiss}>${t('review.later')}</button>
        </div>
      </div>
    </div>
  `;
}
