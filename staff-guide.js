/**
 * The console's map, for the first day and for the `?` sheet.
 *
 * `KeyboardHints` is the desk's card of keys: search, `g` and a letter, the
 * keys in a list and the `?` sheet. It is dismissible, and once hidden it
 * stays hidden on this browser (localStorage `_mcsh_staff_welcome`, the key the
 * welcome card used); `resetWelcome` brings it back, which My account offers.
 * `ConsoleGuide` is the map itself: every group with one line and the pages
 * this member may open, as links. It is shown inside the `?` sheet so it can
 * always be found again. The six lines live once, in `GROUP_LINES`, and both
 * read the sidebar's nav, so they never go stale when a page moves.
 *
 *   import { KeyboardHints } from '../components/staff-guide.js';
 *   html`<${KeyboardHints} />`
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { prefetchRoute } from '../router.js';
import { Button, IconButton, Kbd, Panel, cx, go } from './staff-ui.js';
import { STAFF_GROUPS, visibleNav } from './staff-layout.js';
import { modKey } from './staff-palette.js';
import { openShortcutsHelp } from './staff-shortcuts.js';

const html = htm.bind(h);

const DISMISS_KEY = '_mcsh_staff_welcome';

/** One line on the job each group serves, in the words of the person doing it; the pages follow as links. */
export const GROUP_LINES = {
  operations: 'The shift: tickets to answer, refund requests to decide, servers that need a hand, who is on the site and the alerts that fired.',
  billing: 'Money: orders and what they cost, invoices to mark paid, payments and failed cards, coupon codes.',
  people: 'Customers and their accounts, with a password reset on the customer\u2019s page; the email they are sent; and the team: who works here, invites and roles.',
  community: 'Moderation of the forum, the guides queue and server listings, and the notices customers read about incidents and maintenance.',
  insight: 'How the brand is doing: revenue, orders, signups and support times by day, set against an earlier period, and the reports you build.',
  brand: 'The storefront itself: name, logo and colors, invoicing details, the error page, feature switches and API keys.',
};

export function welcomeDismissed() {
  try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
}

export function dismissWelcome() {
  try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* private mode */ }
}

/** For a test or a "show the card again" control. */
export function resetWelcome() {
  try { localStorage.removeItem(DISMISS_KEY); } catch { /* ignore */ }
}

/**
 * The groups this member can open: the label, its one line, and its pages as
 * links. `onNavigate` runs before a link routes, so a sheet holding the guide
 * can close. Nothing is truncated; a map with a page cut off has a hole in it.
 */
export function ConsoleGuide({ me, compact = false, onNavigate, class: cls = '' }) {
  const entries = visibleNav(me);
  const groups = STAFF_GROUPS.filter((group) => entries.some((entry) => entry.group === group.key));
  if (!groups.length) return null;
  return html`
    <div class=${cx('mcsh-staff-guide', compact && 'is-compact', cls)}>
      ${groups.map((group) => html`
        <section key=${group.key} class="mcsh-staff-guide__group">
          <h4 class="mcsh-staff-guide__title">${group.label}</h4>
          <p class="mcsh-staff-guide__line">${GROUP_LINES[group.key] || ''}</p>
          <p class="mcsh-staff-guide__links">
            ${entries.filter((entry) => entry.group === group.key).map((entry, i) => html`
              ${i > 0 && html`<span class="mcsh-staff-guide__dot" aria-hidden="true"> · </span>`}
              <a key=${entry.href} href=${entry.href} onMouseEnter=${() => prefetchRoute(entry.href)}
                onClick=${(e) => { const route = go(entry.href); onNavigate?.(); route(e); }}>${entry.label}</a>
            `)}
          </p>
        </section>
      `)}
    </div>
  `;
}

/** One thing to do and its keys, in the card's list. */
function Hint({ keys, children }) {
  return html`
    <div class="mcsh-staff-shortcuts__row">
      <dt>${children}</dt>
      <dd>${keys.map((k, i) => html`<${Kbd} key=${i}>${k}<//>`)}</dd>
    </div>
  `;
}

/**
 * The desk's card of keys, for a member's first days. Once hidden it stays
 * hidden on this browser; `onDismiss` is for a parent that wants to know.
 */
export function KeyboardHints({ onDismiss, class: cls = '' }) {
  const [hidden, setHidden] = useState(welcomeDismissed);
  if (hidden) return null;
  const hide = () => {
    dismissWelcome();
    setHidden(true);
    onDismiss?.();
  };
  return html`
    <${Panel}
      icon="keyboard"
      title="Keyboard"
      subtitle="Most of the console works from the keys"
      class=${cx('mcsh-staff-hints', cls)}
      action=${html`<${IconButton} icon="x" label="Hide the keyboard card" variant="quiet" size="sm" onClick=${hide} />`}
      footer=${html`<${Button} size="sm" variant="ghost" icon="keyboard" onClick=${() => openShortcutsHelp()}>All shortcuts and the map<//>`}
    >
      <dl class="mcsh-staff-shortcuts__list">
        <${Hint} keys=${[modKey(), 'K']}>Search pages, records and commands<//>
        <${Hint} keys=${['g', 'i']}>Go to a page: press g, then its letter<//>
        <${Hint} keys=${['j', 'k', '↵']}>Move through a list and open a row<//>
        <${Hint} keys=${['ticket:', 'email:']}>Narrow the search to one kind<//>
        <${Hint} keys=${['?']}>Every shortcut, and the map of the console<//>
      </dl>
    <//>
  `;
}
