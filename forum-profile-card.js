/**
 * The body of the dashboard's forum profile card: who the member is in the
 * forum, their community numbers and a button to their public page.
 *
 * It lives apart from `pages/account.js` because it draws with the forum's own
 * avatar and role badge (`components/forum-ui.js`, which brings the composer
 * and the image picker with it). The dashboard loads this module after its
 * first paint and starts the profile read itself, so the two arrive together
 * and the dashboard does not carry the forum's code for its first paint.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useT } from '../lib/i18n.js';
import { formatNumber } from '../lib/format.js';
import { sizedLinkedFace } from '../lib/media.js';
import { useBranding } from '../lib/branding.js';
import { profileHref } from '../lib/community-forum-api.js';
import { Avatar, RoleBadge } from './forum-ui.js';

const html = htm.bind(h);

/** The avatar's width in pixels, and the size asked of Discord for it: twice the width, for a dense screen. */
const FACE_PX = 56;
const FACE_SIZE = 128;

/** The four numbers on the card, in the order they read: the key under `communityStats` and the field of `profile.stats`. */
export const PROFILE_STATS = [
  ['threads', 'threads'],
  ['posts', 'posts'],
  ['likes', 'reactions_received'],
  ['solutions', 'solutions'],
];

/** `profile` is the `profile` of `GET portal/community/profile`. */
export function ForumProfileCard({ profile }) {
  const t = useT('account');
  const branding = useBranding();
  const handle = String(profile.handle || '');
  const name = String(profile.display_name || handle);
  const href = profileHref(branding, handle);
  const stats = profile.stats || {};

  return html`
    <div class="mcsh-ca-profile__who">
      <${Avatar} author=${{ ...profile, avatar: sizedLinkedFace(profile.avatar, FACE_SIZE) }} size=${FACE_PX} />
      <div class="mcsh-ca-profile__id">
        <strong class="mcsh-ca-profile__name">${name}</strong>
        ${name !== handle && html`<span class="mcsh-ca-profile__handle">@${handle}</span>`}
        <${RoleBadge} role=${profile.is_suspended ? 'suspended' : profile.role} />
      </div>
    </div>
    <dl class="mcsh-ca-profile__stats" aria-label=${t('communityStats.title')}>
      ${PROFILE_STATS.map(([key, field]) => html`
        <div key=${key}>
          <dt title=${t(`communityStats.${key}`)}>${t(`communityStats.${key}`)}</dt>
          <dd>${formatNumber(Number(stats[field]) || 0)}</dd>
        </div>
      `)}
    </dl>
    <a class="mcsh-ca-card__cta" href=${href} onClick=${go(href)}>
      <${Icon} name="user" size=${16} />
      <span>${t('profile.viewProfile')}</span>
    </a>
  `;
}
