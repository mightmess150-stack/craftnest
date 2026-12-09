/**
 * Small parts of the shell: the bell with the unread count, the thin bar that
 * slides along the top while a route loads, and the dot that says a page is
 * following the platform.
 *
 * Pages and the shell import from `components/staff-ui.js`, which re-exports
 * this module.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { ago, toDate } from '../lib/staff-format.js';
import { Link, countText, cx } from './staff-controls.js';
import { useNow } from './staff-ui.js';

const html = htm.bind(h);

/** How long a page waits for its socket before the indicator says it is lost. */
const OPENING_MS = 2500;

/** The count past which the bell stops counting. */
const BELL_CAP = 9;

/**
 * A link to the alerts page with the member's unread count on it: "9+" past
 * nine, nothing at 0, and an `aria-label` that says the whole number ("Alerts,
 * 3 unread"). `count` comes from `staff/ops-summary` (`unread_alerts`); a
 * count that is not a number reads as 0. The bell holds fired alerts only.
 */
export function NotificationBell({ count = 0, href = '/staff/alerts', class: cls = '' }) {
  const parsed = Number(count);
  const unread = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  const name = unread > 0 ? `Alerts, ${countText(unread)} unread` : 'Alerts, none unread';
  return html`
    <${Link} href=${href} class=${cx('mcsh-btn', 'mcsh-btn-quiet', 'mcsh-staff-btn', 'is-icon', 'mcsh-staff-bell', unread > 0 && 'has-unread', cls)} aria-label=${name} title=${name}>
      <${Icon} name="bell" size=${16} />
      ${unread > 0 && html`<span class="mcsh-staff-bell__n" aria-hidden="true">${unread > BELL_CAP ? `${BELL_CAP}+` : unread}</span>`}
    <//>
  `;
}

/**
 * Whether a bar for `pending` should be on screen: true only once the route
 * has been loading for `delay` ms (120 unless told), so an answer that comes
 * quickly never flashes it.
 */
export function usePendingBar(pending, delay = 120) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!pending) { setShown(false); return undefined; }
    const timer = setTimeout(() => setShown(true), delay);
    return () => clearTimeout(timer);
  }, [pending, delay]);
  return shown;
}

/** The 2px accent bar sliding along the top of the page while `pending` has lasted past the delay. It is decoration: the page's own skeleton is what a screen reader meets. */
export function PendingBar({ pending, delay = 120 }) {
  const shown = usePendingBar(pending, delay);
  if (!shown) return null;
  return html`<div class="mcsh-staff-pending" aria-hidden="true"><span></span></div>`;
}

/**
 * "Live" or "Reconnecting" with a dot, and when the page last heard (`at`, a
 * Date or a time the formatters read). Takes what `useInboxStream` answers:
 * `<${LiveIndicator} live=${live} at=${lastEventAt} />`.
 */
export function LiveIndicator({ live = false, at, class: cls = '' }) {
  const now = useNow(15000);
  const date = toDate(at);
  // A socket that is still opening is not a lost one: the indicator holds its place, unseen, for the first
  // moments of a visit, so "Reconnecting" does not flash before "Live".
  const [opening, setOpening] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setOpening(false), OPENING_MS);
    return () => clearTimeout(timer);
  }, []);
  return html`
    <span class=${cx('mcsh-staff-live', live ? 'is-live' : 'is-lost', !live && opening && 'is-opening', cls)} role="status">
      <span class="mcsh-staff-live__dot" aria-hidden="true"></span>
      <span class="mcsh-staff-live__word">${live ? 'Live' : 'Reconnecting'}</span>
      ${date && html`<span class="mcsh-staff-live__heard">Heard ${ago(date.getTime() > now ? new Date(now) : date, now)}</span>`}
    </span>
  `;
}

export { html };
