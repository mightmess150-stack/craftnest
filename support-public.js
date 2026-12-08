/**
 * Support for accounts that cannot open a ticket, and the public help paths
 * the hub shows to everyone.
 *
 * Discord and the on-site community chat are the route, not a consolation.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useResource } from '../lib/panel-resource.js';
import htm from '../vendor/htm.mjs';
import { navigate } from '../router.js';
import { go } from '../lib/nav.js';
import { DISCORD_URL } from './layout.js';
import { useBranding } from '../lib/branding.js';
import { communityChatEnabled, communityInviteUrl, communityPathPrefix } from '../lib/community-api.js';
import { difficultyLabel, guidesApi, guidesBase, guidesEnabled } from '../lib/community-guides-api.js';
import { departmentDescription, departmentName, formatMinutes } from '../lib/support-data.js';
import { isPriorityTier, tierTargets } from '../lib/priority-support.js';
import { SectionTitle } from './support-parts.js';
import { useT } from '../lib/i18n.js';

const html = htm.bind(h);
const t = useT('support');

const GUIDE_PREVIEW_COUNT = 6;

export function SupportAccessNotice({ message, compact = false }) {
  if (!message) return null;
  return html`
    <section class=${`mcsh-sup-notice${compact ? ' mcsh-sup-notice--compact' : ''}`}>
      <p>${message}</p>
    </section>
  `;
}

export function CommunityChannels({ branding, heading }) {
  const invite = communityInviteUrl(branding) || DISCORD_URL;
  const chatOn = communityChatEnabled(branding);
  const communityPath = `${communityPathPrefix(branding)}#chat`;

  return html`
    <section class="mcsh-sup-block">
      <${SectionTitle}>${heading ?? t('public.askTheCommunity')}<//>
      <div class="mcsh-sup-channels">
        ${invite && html`
          <a class="mcsh-sup-channel mcsh-sup-channel--discord" href=${invite} target="_blank" rel="noopener noreferrer">
            <span class="mcsh-sup-channel-icon" aria-hidden="true">
              <img src="/assets/images/discord-80.webp" alt="" width="26" height="26" class="mcsh-invert" />
            </span>
            <span class="mcsh-sup-channel-body">
              <span class="mcsh-sup-channel-title">${t('public.joinTheDiscord')}</span>
              <span class="mcsh-muted">${t('public.discordBody')}</span>
            </span>
            <span class="mcsh-btn mcsh-btn-accent mcsh-btn--sm mcsh-sup-channel-cta">${t('public.joinAndAsk')}</span>
          </a>
        `}
        ${chatOn && html`
          <a
            class="mcsh-sup-channel"
            href=${communityPath}
            onClick=${(e) => { e.preventDefault(); navigate(communityPath); }}
          >
            <span class="mcsh-sup-channel-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" focusable="false">
                <path
                  d="M4 5.5h16v10H8.5L4 19V5.5z"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linejoin="round"
                />
              </svg>
            </span>
            <span class="mcsh-sup-channel-body">
              <span class="mcsh-sup-channel-title">${t('public.communityChatHere')}</span>
              <span class="mcsh-muted">${t('public.chatBody')}</span>
            </span>
            <span class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sup-channel-cta">${t('public.openChat')}</span>
          </a>
        `}
      </div>
    </section>
  `;
}

export function GuidesPreview({ branding, count = GUIDE_PREVIEW_COUNT }) {
  const enabled = guidesEnabled(branding);
  const base = guidesBase(branding);
  // The featured guides are read through the cache: a page opened again draws
  // them at once and reads them again behind the page.
  const read = useResource(
    enabled ? `guides:featured:${count}` : 'guides:featured:off',
    () => (enabled ? guidesApi.list({ sort: 'featured', page_size: count }) : Promise.resolve(null)),
    { words: () => 'failed' },
  );
  const guides = read.data?.items || [];
  const loading = enabled && read.data === null && !read.error;

  if (!enabled) return null;

  return html`
    <section class="mcsh-sup-block">
      <${SectionTitle}
        actions=${html`
          <a class="mcsh-link" href=${base} onClick=${go(base)}>${t('public.allGuides')}</a>
        `}
      >${t('public.guidesThatAnswer')}<//>
      ${loading && html`
        <div class="mcsh-sup-guides-skeleton" aria-hidden="true">
          ${[0, 1, 2].map((i) => html`<div key=${i} class="mcsh-sup-skel"></div>`)}
        </div>
      `}
      ${!loading && !guides.length && html`
        <p class="mcsh-muted" style="margin:0">${t('public.noGuidesPublishedYet')}</p>
      `}
      ${!loading && guides.length > 0 && html`
        <div class="mcsh-guides-grid mcsh-sup-guides">
          ${guides.map((guide) => {
            const href = guide.public_path || `${base}/${guide.slug}`;
            return html`
              <a
                key=${guide.slug}
                class="mcsh-guide-card"
                href=${href}
                onClick=${go(href)}
              >
                ${guide.cover && html`
                  <img
                    class="mcsh-guide-card-cover"
                    src=${guide.cover}
                    alt=${t('public.guideCover', { title: guide.title })}
                    loading="lazy"
                    decoding="async"
                  />
                `}
                <div class="mcsh-guide-card-body">
                  <strong>${guide.title}</strong>
                  ${guide.summary && html`<p>${guide.summary}</p>`}
                  <div class="mcsh-guide-card-meta">
                    ${guide.category && html`<span>${guide.category}</span>`}
                    ${guide.difficulty && html`<span>${difficultyLabel(guide.difficulty)}</span>`}
                  </div>
                </div>
              </a>
            `;
          })}
        </div>
      `}
    </section>
  `;
}

/**
 * `tier` is the signed-in customer's support tier. Once it carries a first
 * reply target, that target is the promise and the per-desk figures are left
 * out. A visitor who is not signed in has no tier, and sees the desks as the
 * API lists them.
 */
export function DepartmentCards({ departments, tier = null, signedIn = false }) {
  const open = (departments || []).filter((d) => d.available !== false);
  const closed = (departments || []).filter((d) => d.available === false);
  const target = tierTargets(tier).current;
  const showOption = signedIn ? Boolean(tier?.offer) : true;
  return html`
    <section class="mcsh-sup-block">
      <${SectionTitle}>${t('public.whatToExpect')}<//>
      ${open.length > 0 ? html`
        <ul class="mcsh-sup-dept-list">
          ${open.map((d) => html`
            <li key=${d.slug} class="mcsh-sup-dept">
              <span class="mcsh-sup-dept-name">${departmentName(d)}</span>
              ${d.sla_first_response_minutes && !target && html`
                <span class="mcsh-sup-dept-sla">${t('public.firstReplyIn', { time: formatMinutes(d.sla_first_response_minutes) })}</span>
              `}
              ${departmentDescription(d) && html`<p class="mcsh-muted">${departmentDescription(d)}</p>`}
            </li>
          `)}
        </ul>
      ` : html`
        <p class="mcsh-muted mcsh-sup-expect">${t('public.expectDefault')}</p>
      `}
      ${target && html`
        <p class="mcsh-muted mcsh-sup-note">
          ${t(isPriorityTier(tier) ? 'priority.tierReplyPriority' : 'priority.tierReply', { time: formatMinutes(target) })}
        </p>
      `}
      ${showOption && html`
        <p class="mcsh-muted mcsh-sup-note">
          ${t('priority.option')}
          ${' '}
          <a class="mcsh-link" href="/support/priority" onClick=${go('/support/priority')}>${t('priority.howItWorks')}</a>
        </p>
      `}
      ${closed.length > 0 && html`
        <p class="mcsh-muted mcsh-sup-note">
          ${closed.length === 1
            ? t('public.opensOnAPaidPlanOne', { names: departmentName(closed[0]) })
            : t('public.opensOnAPaidPlan', { names: closed.map(departmentName).join(', ') })}
        </p>
      `}
      ${open.length > 0 && html`
        <p class="mcsh-muted mcsh-sup-note">${t('public.repliesAlsoArriveByEmail')}</p>
      `}
    </section>
  `;
}

export function PublicSupportPanel({
  message,
  heading,
  upgradeHref = '/products',
}) {
  const branding = useBranding();
  return html`
    <${Fragment}>
      <section class="mcsh-sup-public">
        <div class="mcsh-sup-public-copy">
          ${heading !== null && html`<h2 class="mcsh-sup-public-title">${heading ?? t('public.supportWithoutATicket')}</h2>`}
          <p>${message}</p>
        </div>
        <a class="mcsh-btn mcsh-btn-ghost" href=${upgradeHref} onClick=${go(upgradeHref)}>${t('public.seePlans')}</a>
      </section>
      <${CommunityChannels} branding=${branding} />
      <${GuidesPreview} branding=${branding} />
    <//>
  `;
}
