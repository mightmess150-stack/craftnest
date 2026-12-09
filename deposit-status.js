/**
 * When we last looked at the chain, and a button to look again.
 *
 * That is the whole job. This started as three lines: a headline, a relative
 * time, and a sentence explaining that the page refreshes itself. That was
 * three ways of saying one thing. The timestamp already carries all of it: if it
 * says a few seconds ago then we are watching and there is nothing to do, and if
 * it stops advancing then something is wrong. Explaining the mechanism to the
 * customer was noise.
 *
 * It doubles as the failure signal for the same reason. A check that fails does
 * not reset the clock, so the note ages, and an ageing note is a more honest
 * report than a banner claiming to still be trying.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';

import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';

const html = htm.bind(h);

/** "just now" / "12s ago" / "3m ago", re-rendered as it ages. */
function useAgo(timestamp) {
  const t = useT('payment');
  const [, tick] = useState(0);
  useEffect(() => {
    if (!timestamp) return undefined;
    // Five seconds, so the note does not sit visibly stale between polls.
    const timer = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(timer);
  }, [timestamp]);

  if (!timestamp) return null;
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 5) return t('wallet.syncedJustNow') || 'just now';
  if (seconds < 60) {
    return (t('wallet.syncedSecondsAgo') || '{{n}}s ago').replace('{{n}}', String(seconds));
  }
  const minutes = Math.round(seconds / 60);
  return (t('wallet.syncedMinutesAgo') || '{{n}}m ago').replace('{{n}}', String(minutes));
}

export function DepositStatus({ watch, compact = false }) {
  const t = useT('payment');
  const { checking, lastCheckedAt, refresh } = watch;
  const ago = useAgo(lastCheckedAt);

  const note = ago
    ? t('wallet.lastSynced', { ago })
    : t('wallet.notSyncedYet');

  return html`
    <div class=${`mcsh-depwatch${compact ? ' mcsh-depwatch--compact' : ''}`}
         role="status" aria-live="polite">
      <span class="mcsh-depwatch__note">${note}</span>
      <button type="button" class="mcsh-depwatch__btn"
              onClick=${refresh} disabled=${checking}>
        <${Icon} name="refresh-cw" size=${13} />
        <span>${checking
          ? t('wallet.checking')
          : t('wallet.checkNow')}</span>
      </button>
    </div>
  `;
}

export default DepositStatus;
