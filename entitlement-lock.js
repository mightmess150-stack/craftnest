/**
 * The panel shown in place of a feature the plan does not include.
 *
 * Rendered entirely from the server's `entitlements`, so this component knows
 * nothing about free tiers or which features they withhold. When a plan changes,
 * the API changes with it and this keeps working. That is why the API carries a
 * reason and an explanation rather than a bare zero.
 *
 * Locked, not hidden: a customer who cannot find a feature assumes it is broken
 * or that we do not offer it. A customer who sees it locked knows what upgrading
 * buys, which is the only reason the free tier converts.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { boostsHref } from '../lib/boosts-link.js';

const html = htm.bind(h);
const tc = useT('common');

/** Find one entitlement by its stable identifier. */
export function findEntitlement(server, feature) {
  const list = Array.isArray(server?.entitlements) ? server.entitlements : [];
  return list.find((e) => e?.feature === feature) || null;
}

/** Whether a feature is available. Unknown features are allowed, not blocked:
 *  a frontend that has not been told otherwise must not hide working features. */
export function isAllowed(server, feature) {
  const ent = findEntitlement(server, feature);
  return ent ? ent.allowed !== false : true;
}

function emphasize(text) {
  const escaped = String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

/**
 * Reasons no upgrade can fix.
 *
 * `plan_limit` and `free_plan` are answered by buying a bigger plan, which is
 * what the button offers. `not_enabled` means the platform has the feature
 * switched off for everyone. Offering an upgrade there sells something we
 * cannot deliver, and the customer finds that out after paying.
 */
const NOT_AN_UPGRADE = new Set(['not_enabled']);

/** Whether offering an upgrade is an honest answer to this lock. */
export function upgradeHelps(entitlement) {
  return !NOT_AN_UPGRADE.has(String(entitlement?.reason || ''));
}

export { boostsHref };

/**
 * What a boost can do about a lock: the number of boosts still missing and where
 * to add them, or `null`.
 *
 * Only a feature the plan withholds qualifies, and only when the entitlement
 * names the ladder level that unlocks it (`boost_unlocks_at`), the server has a
 * boosts block and the partner's quest takes new boosts (`accepting`). A paused
 * quest sells nothing.
 */
export function boostUnlockOffer(server, entitlement) {
  if (!entitlement || entitlement.allowed !== false) return null;
  const level = Number(entitlement.boost_unlocks_at);
  const boosts = server?.boosts;
  if (!(level > 0) || !boosts || boosts.accepting !== true) return null;
  const count = level - (Number(boosts.level) || 0);
  const href = boostsHref(server);
  return count > 0 && href ? { count, href } : null;
}

/** "Unlock with N boosts", beside "Upgrade plan". Draws nothing when no boost can unlock the feature. */
export function UnlockWithBoosts({ server, entitlement, size = 'sm' }) {
  const offer = boostUnlockOffer(server, entitlement);
  if (!offer) return null;
  return html`
    <a
      class=${`mcsh-btn mcsh-btn-ghost${size === 'sm' ? ' mcsh-btn--sm' : ''}`}
      href=${offer.href}
      onClick=${go(offer.href)}
    >
      ${tc('boostUnlock.unlockWith', { count: offer.count })}
    </a>
  `;
}

export function EntitlementLock({ entitlement, onUpgrade, title, server }) {
  if (!entitlement || entitlement.allowed !== false) return null;
  const upgrade = onUpgrade && upgradeHelps(entitlement);
  const boost = boostUnlockOffer(server, entitlement);

  return html`
    <section class="mcsh-locked">
      <div class="mcsh-locked-body">
        <h3 class="mcsh-locked-title">${title || entitlement.summary}</h3>
        ${entitlement.detail
          && html`
            <p
              class="mcsh-locked-detail"
              dangerouslySetInnerHTML=${{ __html: emphasize(entitlement.detail) }}
            />
          `}
      </div>
      ${(upgrade || boost) && html`
        <div class="mcsh-row mcsh-row--wrap">
          ${upgrade && html`
            <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" onClick=${onUpgrade}>
              ${tc('actions.upgradePlan')}
            </button>
          `}
          <${UnlockWithBoosts} server=${server} entitlement=${entitlement} />
        </div>
      `}
    </section>
  `;
}
