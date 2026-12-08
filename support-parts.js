/**
 * Presentational pieces shared by the support hub, inbox, composer and thread.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { navigate, prefetchRoute } from '../router.js';
import { go } from '../lib/nav.js';
import { Icon } from '../lib/icons.js';
import { DISCORD_URL } from './layout.js';
import { useBranding, brandName } from '../lib/branding.js';
import { useT } from '../lib/i18n.js';
import { communityInviteUrl } from '../lib/community-api.js';
import { guidesBase, guidesEnabled } from '../lib/community-guides-api.js';
import {
  channelLabel,
  isEmailChannel,
  isManagedTicket,
  isPriorityTicket,
  priorityLabel,
  priorityTone,
  relativeTime,
  statusLabel,
  statusTone,
  ticketNumber,
  ticketTitle,
  unreadCount,
} from '../lib/support-data.js';

const html = htm.bind(h);
const t = useT('support');

const TABS = [
  { id: 'overview', labelKey: 'parts.overview', path: '/support' },
  { id: 'tickets', labelKey: 'parts.tickets', path: '/support/tickets' },
];

function visibleTabs({ canOpen, hasTickets }) {
  if (canOpen !== false || hasTickets) return TABS;
  return TABS.filter((tab) => tab.id !== 'tickets');
}

export function SupportShell({ children, className = '' }) {
  const extra = className ? ` ${className}` : '';
  return html`<div class=${`mcsh-page-dark mcsh-sup${extra}`}>${children}</div>`;
}

/**
 * `back` is `{ href, label }`, and every support page except the signed-out
 * hub takes one.
 *
 * They had no persistent way out at all: the only back links in the area were
 * on error and empty states, so a signed-in customer who reached support from
 * their account had the browser button and nothing else. The chain now runs
 * account → support → tickets → a ticket, each step reversible.
 */
export function SupportHero({
  title,
  highlight,
  lede,
  actions,
  back,
  compact = false,
}) {
  return html`
    <section class=${`mcsh-products__hero mcsh-sup-hero${compact ? ' mcsh-sup-hero--compact' : ''}`}>
      <div class="mcsh-wrap mcsh-wrap--xl">
        ${back
          && html`
              <a class="mcsh-acct-back mcsh-sup-back" href=${back.href} onClick=${go(back.href)}>
                <${Icon} name="chevron-left" size=${16} />${back.label}
              </a>
            `}
        <div class=${`mcsh-section__head mcsh-sup-head${compact ? ' mcsh-sup-head--compact' : ''}`}>
          <div>
            <h1 class="mcsh-h2 mcsh-sup-title">
              ${title}${highlight ? html` <span class="mcsh-accent">${highlight}</span>` : null}
            </h1>
            ${lede && html`<p class="mcsh-sup-lede">${lede}</p>`}
          </div>
          ${actions && compact && html`<div class="mcsh-sup-head-actions">${actions}</div>`}
          ${actions && !compact && html`<div class="mcsh-hero__actions mcsh-sup-hero-actions">${actions}</div>`}
        </div>
      </div>
    </section>
  `;
}

export function SupportBody({ children }) {
  return html`
    <section class="mcsh-section mcsh-section--tight mcsh-sup-main">
      <div class="mcsh-wrap mcsh-wrap--xl">${children}</div>
    </section>
  `;
}

export function SectionTitle({ children, actions }) {
  return html`
    <div class="mcsh-sup-section-head">
      <h2 class="mcsh-sup-section-title">${children}</h2>
      ${actions}
    </div>
  `;
}

/**
 * Four ways in. Tickets need an account; Discord, guides and status do not.
 * The logged-out hub used to be a login wall, which hid the paths that
 * answer most questions.
 */
/**
 * `showTickets` is off where the page already carries a ticket action of its
 * own. The signed-in hub puts one in the header and another beside the list,
 * and a third card saying the same thing is not a fourth way in.
 */
export function SupportPathCards({ loggedIn, canOpen = true, showTickets = true }) {
  const branding = useBranding();
  const invite = communityInviteUrl(branding) || DISCORD_URL;
  const guidesOn = guidesEnabled(branding);
  const gBase = guidesBase(branding);

  const ticketHref = !loggedIn
    ? '/login?next=/support/new'
    : canOpen
      ? '/support/new'
      : '/support';
  const ticketCta = canOpen ? t('parts.openATicket') : t('parts.seeOptions');

  const cards = [
    showTickets && {
      key: 'tickets',
      icon: 'life-buoy',
      title: t('parts.tickets'),
      body: t('parts.ticketsBody'),
      href: ticketHref,
      cta: ticketCta,
    },
    invite && {
      key: 'discord',
      discord: true,
      title: t('parts.discord'),
      body: t('parts.discordBody'),
      href: invite,
      cta: t('parts.joinAndAsk'),
      external: true,
    },
    guidesOn && {
      key: 'guides',
      icon: 'book-open',
      title: t('parts.guides'),
      body: t('parts.guidesBody'),
      href: gBase,
      cta: t('parts.browseGuides'),
    },
    {
      key: 'status',
      icon: 'activity',
      title: t('parts.status'),
      body: t('parts.statusBody'),
      href: '/status',
      cta: t('parts.checkStatus'),
    },
  ].filter(Boolean);

  return html`
    <div class="mcsh-sup-paths" aria-label=${t('parts.waysToGetHelp')}>
      ${cards.map((card) => html`
        <${PathCard}
          key=${card.key}
          icon=${card.icon}
          discord=${card.discord}
          title=${card.title}
          body=${card.body}
          href=${card.href}
          cta=${card.cta}
          external=${Boolean(card.external)}
        />
      `)}
    </div>
  `;
}

function PathCard({ icon, discord, title, body, href, cta, external = false }) {
  const mark = discord
    ? html`<img src="/assets/images/discord-80.webp" alt="" width="20" height="20" class="mcsh-invert" />`
    : html`<${Icon} name=${icon} size=${20} />`;
  const onClick = external ? undefined : go(href);
  return html`
    <a
      class=${`mcsh-sup-path${discord ? ' mcsh-sup-path--discord' : ''}`}
      href=${href}
      target=${external ? '_blank' : undefined}
      rel=${external ? 'noopener noreferrer' : undefined}
      onClick=${onClick}
      onPointerEnter=${external ? undefined : () => prefetchRoute(href)}
      onPointerDown=${external ? undefined : () => prefetchRoute(href)}
    >
      <span class="mcsh-sup-path-icon" aria-hidden="true">${mark}</span>
      <strong class="mcsh-sup-path-title">${title}</strong>
      <p>${body}</p>
      <span class="mcsh-sup-path-cta">${cta}<${Icon} name="arrow-right" size=${14} /></span>
    </a>
  `;
}

export function SupportLoginWall() {
  const branding = useBranding();
  return html`
    <${SupportShell}>
      <${SupportHero}
        title=${t('parts.logInToReach')}
        highlight=${t('parts.brandSupport', { brand: brandName(branding) })}
        lede=${t('parts.loginWallLede')}
        actions=${html`
          <${Fragment}>
            <a class="mcsh-cta-primary" href="/login?next=/support" onClick=${go('/login?next=/support')}>
              ${t('parts.logIn')}
              <${Icon} name="arrow-right" size=${18} />
            </a>
            <a class="mcsh-cta-glass" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
              <img src="/assets/images/discord-80.webp" alt="" width="20" height="20" class="mcsh-invert" />
              ${t('parts.joinDiscord')}
            </a>
          <//>
        `}
      />
      <${SupportBody}>
        <${SupportPathCards} loggedIn=${false} />
      <//>
    <//>
  `;
}

export function SupportTabs({ active, canOpen = true, hasTickets = true }) {
  const tabs = visibleTabs({ canOpen, hasTickets });
  if (tabs.length < 2) return null;
  return html`
    <nav class="mcsh-tabs mcsh-sup-tabs" aria-label=${t('parts.supportSections')}>
      ${tabs.map((tab) => html`
        <a
          key=${tab.id}
          href=${tab.path}
          class=${active === tab.id ? 'is-active' : ''}
          aria-current=${active === tab.id ? 'page' : undefined}
          onClick=${go(tab.path)}
        >${t(tab.labelKey)}</a>
      `)}
    </nav>
  `;
}

/** Compact in-page title used under a hero, or on older call sites. */
export function SupportHeader({ title, lede, actions }) {
  return html`
    <div class="mcsh-sup-head mcsh-sup-head--inline">
      <div>
        <h1 class="mcsh-sup-title">${title}</h1>
        ${lede && html`<p class="mcsh-muted mcsh-sup-lede">${lede}</p>`}
      </div>
      ${actions && html`<div class="mcsh-sup-head-actions">${actions}</div>`}
    </div>
  `;
}

export function NewTicketButton({ label, ghost = false, from, meta = null }) {
  if (meta && meta.access?.can_open_tickets === false) {
    return html`
      <a class="mcsh-btn mcsh-btn-accent" href="/support" onClick=${go('/support')}>${t('parts.communitySupport')}</a>
    `;
  }
  const href = from ? `/support/new?from=${encodeURIComponent(from)}` : '/support/new';
  return html`
    <a
      class=${`mcsh-btn ${ghost ? 'mcsh-btn-ghost' : 'mcsh-btn-accent'}`}
      href=${href}
      onClick=${go(href)}
    >${label ?? t('parts.newTicket')}</a>
  `;
}

export function TicketStatusBadge({ status }) {
  return html`
    <span class=${`mcsh-tstatus mcsh-tstatus--${statusTone(status)}`}>${statusLabel(status)}</span>
  `;
}

export function TicketPriorityBadge({ priority, always = false }) {
  const p = String(priority || '').toLowerCase();
  if (!p || (!always && (p === 'medium' || p === 'low'))) return null;
  return html`
    <span class=${`mcsh-tprio mcsh-tprio--${priorityTone(p)}`}>${priorityLabel(p)}</span>
  `;
}

/** Marks a ticket opened under Priority Support. */
export function SupportTierBadge({ conv }) {
  if (!isPriorityTicket(conv)) return null;
  return html`<span class="mcsh-tprio mcsh-tprio--tier">${t('priority.badge')}</span>`;
}

/** Marks a ticket about a server that has Server Management. */
export function ManagedBadge({ conv }) {
  if (!isManagedTicket(conv)) return null;
  return html`<span class="mcsh-tprio mcsh-tprio--managed">${t('managed.badge')}</span>`;
}

export function ChannelChip({ channel }) {
  if (!isEmailChannel(channel)) return null;
  return html`<span class="mcsh-tchannel">${channelLabel(channel)}</span>`;
}

export function UnreadPill({ count }) {
  const n = Number(count) || 0;
  if (n < 1) return null;
  return html`
    <span class="mcsh-sup-unread" aria-label=${n === 1 ? t('parts.unreadRepliesOne') : t('parts.unreadReplies', { count: n })}>${n}</span>
  `;
}

export function TicketRow({ conv, active = false, showPreview = true }) {
  const href = `/support/${conv.id}`;
  const unread = unreadCount(conv);
  const classes = [
    'mcsh-trow',
    active ? 'is-active' : '',
    unread ? 'has-unread' : '',
  ].filter(Boolean).join(' ');
  return html`
    <a
      class=${classes}
      href=${href}
      aria-current=${active ? 'page' : undefined}
      onClick=${(e) => { e.preventDefault(); navigate(href); }}
      onPointerEnter=${() => prefetchRoute(href)}
      onPointerDown=${() => prefetchRoute(href)}
    >
      <div class="mcsh-trow-top">
        <span class="mcsh-trow-subject mcsh-truncate" title=${ticketTitle(conv)}>${ticketTitle(conv)}</span>
        <${UnreadPill} count=${unread} />
      </div>
      <div class="mcsh-trow-meta">
        <span class="mcsh-trow-num">${ticketNumber(conv)}</span>
        <${TicketStatusBadge} status=${conv.status} />
        <${SupportTierBadge} conv=${conv} />
        <${ManagedBadge} conv=${conv} />
        <${TicketPriorityBadge} priority=${conv.priority} />
        <${ChannelChip} channel=${conv.channel} />
        <span class="mcsh-trow-time">${relativeTime(conv.last_message_at || conv.created_at)}</span>
      </div>
      ${showPreview && conv.last_message_preview && html`
        <div class="mcsh-trow-preview mcsh-truncate">${conv.last_message_preview}</div>
      `}
    </a>
  `;
}

export function TicketRowsSkeleton({ rows = 4 }) {
  return html`
    <div class="mcsh-trow-skeleton" aria-hidden="true">
      ${Array.from({ length: rows }, (_, i) => html`
        <div key=${i} class="mcsh-sup-skel"></div>
      `)}
    </div>
  `;
}
