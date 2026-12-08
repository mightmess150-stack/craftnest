/**
 * Staff console shell, in the server dashboard's shape.
 *
 * A slim bar on top (brand, "Staff" chip, the search that opens the palette,
 * the storefront link, the alerts bell, the account) with a thin bar over it
 * while a page's module loads, then the dashboard's sidebar + main
 * split: the audience switch, six groups of navigation with live counts from
 * the ops summary, and a footer with the signed-in member. The sidebar folds
 * to an icon rail on request (remembered per browser) and on its own between
 * 1024 and 1279px, and under 1024px moves into a drawer behind the bar's menu
 * button. The palette (Ctrl/⌘ K),
 * the keyboard shortcuts (`g` + letter, `?`) and the step-up dialog mount
 * here once for every page.
 *
 * `NAV` is the one list of destinations: the sidebar, the palette's pages,
 * the `g` sequences and the console guide all read it, so a page added here
 * is findable everywhere at once.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { navigate, getCurrentPath, prefetchRoute, useLocationHref, useRoutePending } from '../router.js';
import { clearStaffTokens, isStaffLoggedIn, onStaffAuthStorageChange, rememberStaffPage } from '../staff-auth.js';
import { clearTokens as clearCustomerTokens, isImpersonated, isLoggedIn as isCustomerLoggedIn, setTokens as setCustomerTokens } from '../auth.js';
import { staffApi } from '../staff-api.js';
import { forgetAll } from '../lib/panel-resource.js';
import { Icon } from '../lib/icons.js';
import { AUDIENCES, can, clearMe, roleLabel, useAudience, useMe } from '../lib/staff-view.js';
import { ALERTS_CHANGED } from '../lib/staff-alerts.js';
import { readSummary, summaryKey } from '../lib/staff-summary.js';
import { AudienceSwitch, Avatar, Button, Drawer, HelpTip, IconButton, Kbd, Menu, NotificationBell, PendingBar, countText, cx, go, useDensity, usePoll } from './staff-ui.js';
import { useOverlayClose } from './presence.js';
import { StaffReauthDialog } from './staff-reauth-dialog.js';
import { AssistantLauncher } from './assistant-launcher.js';
import { useLazy, warmWhenIdle } from '../lib/staff-lazy.js';
import { modKey, registerPaletteOpener, rememberVisit, usePaletteHotkey } from './staff-palette.js';
import { useShortcutsHelp, useStaffShortcuts } from './staff-shortcuts.js';

const html = htm.bind(h);

//: Kept flat so tests can pin one entry per page; the groups below arrange it.
//: `key` is the letter after `g`; `keywords` are the words people type into the
//: palette for the page ("tickets" finds Inbox, "money" finds Payments). A
//: phrase is hyphenated ("money-back") so the palette matches it whole and a
//: bare word from it ("money") still lands on the page that owns the word.
const NAV = [
  { href: '/staff', label: 'Home', icon: 'home', group: 'operations', key: 'h', keywords: 'desk dashboard start queues today overview shift' },
  { href: '/staff/inbox', label: 'Inbox', icon: 'inbox', group: 'operations', count: 'open_tickets', key: 'i', keywords: 'tickets support conversations queue replies canned responses chat help-desk' },
  { href: '/staff/servers', label: 'Servers', icon: 'server', group: 'operations', count: 'servers_attention', min: 'tier2', key: 's', keywords: 'fleet nodes containers install console files power minecraft hostname restart reinstall' },
  { href: '/staff/refunds', label: 'Refunds', icon: 'coins', group: 'operations', count: 'pending_refunds', min: 'support', key: 'r', keywords: 'refund requests money-back approve decline' },
  { href: '/staff/activity', label: 'Activity', icon: 'history', group: 'operations', min: 'tier1', key: 'a', keywords: 'audit log history actions who-did-what trail changes' },
  { href: '/staff/assistant', label: 'Assistant', icon: 'message-circle', group: 'operations', min: 'owner', key: 'q', keywords: 'ai chatbot bot assistant-chats storefront-chat conversations gaps complaints rated-down thumbs team-notes train purge' },
  { href: '/staff/live', label: 'Live', icon: 'activity', group: 'operations', min: 'tier1', key: 'w', keywords: 'visitors now traffic map online players sessions today realtime real-time who-is-here' },
  { href: '/staff/alerts', label: 'Alerts', icon: 'bell', group: 'operations', count: 'unread_alerts', key: 'x', keywords: 'bell notifications rules fired thresholds warnings watch notify' },
  { href: '/staff/orders', label: 'Orders', icon: 'package', group: 'billing', count: 'pending_services', key: 'o', keywords: 'services subscriptions plans stuck provisioning purchases' },
  { href: '/staff/invoices', label: 'Invoices', icon: 'receipt', group: 'billing', count: 'unpaid_invoices', min: 'support', key: 'v', keywords: 'billing due overdue unpaid bills mark paid receipts' },
  { href: '/staff/payments', label: 'Payments', icon: 'credit-card', group: 'billing', min: 'billing', key: 'p', keywords: 'money charges transactions disputes chargebacks dunning failing cards card gateway' },
  { href: '/staff/coupons', label: 'Coupons', icon: 'percent', group: 'billing', min: 'billing', key: 'u', keywords: 'codes discounts promo vouchers promo-code discount-code sale' },
  { href: '/staff/customers', label: 'Customers', icon: 'users', group: 'people', key: 'c', keywords: 'directory people accounts users clients buyers who-bought' },
  { href: '/staff/abuse', label: 'Abuse', icon: 'shield-alert', group: 'people', min: 'support', key: 'b', keywords: 'patterns bots bot-accounts sign-up-waves spam rules blocks blocked-domains bulk-runs mass-ban wave' },
  { href: '/staff/mail', label: 'Email', icon: 'mail', group: 'people', key: 'l', keywords: 'mail messages campaigns sent outbox newsletter mailbox' },
  { href: '/staff/team', label: 'Team', icon: 'shield', group: 'people', key: 't', keywords: 'staff members roles invite colleagues admins permissions access owner' },
  { href: '/staff/community', label: 'Moderation', icon: 'flag', group: 'community', count: 'community_open', key: 'd', keywords: 'forum guides reports flags members listings moderators community ban suspend threads posts' },
  { href: '/staff/chat', label: 'Chat', icon: 'message-circle', group: 'community', count: 'chat_reports_open', min: 'tier1', key: 'k', keywords: 'community-chat discord messages chat-reports mute ban block spam raid slow-mode pause web-chat filter blocked-words' },
  { href: '/staff/notices', label: 'Notices', icon: 'megaphone', group: 'community', key: 'n', keywords: 'incidents maintenance announcements announcement status banner outage downtime' },
  { href: '/staff/insights', label: 'Analytics', icon: 'bar-chart', group: 'insight', min: 'billing', key: 'y', keywords: 'insights revenue charts signups growth numbers stats visitors churn mrr traffic conversions' },
  { href: '/staff/marketing', label: 'Marketing', icon: 'trending-up', group: 'insight', min: 'billing', key: 'f', keywords: 'campaigns utm links referrals affiliates partners newsletter subscribers leads unsubscribe email-flows reminders win-back onboarding reviews trustpilot discord announcements growth promotion' },
  { href: '/staff/settings', label: 'Settings', icon: 'settings', group: 'brand', min: 'admin', key: 'e', keywords: 'brand invoicing api keys features error page domain configuration logo colors colour theme company legal maintenance-mode tax' },
];

const GROUPS = [
  { key: 'operations', label: 'Operations' },
  { key: 'billing', label: 'Billing' },
  { key: 'people', label: 'People' },
  { key: 'community', label: 'Community' },
  { key: 'insight', label: 'Insight' },
  { key: 'brand', label: 'Brand' },
];

/** The member's own page: not in a group, but a page the palette, `g m` and the footer all reach. */
const ACCOUNT = { href: '/staff/me', label: 'My account', icon: 'user', key: 'm', keywords: 'me account profile password two-factor 2fa mfa authenticator sessions sign out recovery codes' };

function navActive(href, path) {
  if (href === '/staff') return path === '/staff';
  return path === href || path.startsWith(`${href}/`);
}

/** Section a deep page belongs to, for the sidebar and the drawer. */
export function sectionFor(path) {
  if (path.startsWith('/staff/servers/')) return '/staff/servers';
  if (path === '/staff/me') return ACCOUNT.href;
  return NAV.find((item) => navActive(item.href, path))?.href || '/staff';
}

/** The entries this member may open. Nothing until the member is known, so nothing flashes in and out. */
export function visibleNav(me) {
  // Entries a role would get a 403 on are not shown to it.
  const visible = NAV.filter((entry) => !entry.min || (me && can(me, entry.min)));
  return visible;
}

/** The groups that have at least one entry for this member. */
export function visibleGroups(me) {
  const entries = visibleNav(me);
  return GROUPS.filter((group) => entries.some((entry) => entry.group === group.key));
}

/** A role as the word staff use for it: Owner, Admin, Billing, Tier 2 support, Read-only. */
export function roleWord(role) {
  return role ? roleLabel(role) : 'Staff';
}

//: The sidebar's shape is remembered per browser as an explicit choice ('1'
//: rail, '0' open) or no choice at all. With no choice, the shape follows the
//: window. Between 1024 and 1279px (a tablet on its side, a half-screen
//: window) the sidebar folds to the rail on its own, since open it would
//: leave a 1024px window 694px of content and squeeze every list. From
//: 1280px it is open. A choice made with Collapse / Expand wins everywhere.
const RAIL_KEY = '_mcsh_staff_rail';
const RAIL_AUTO = '(min-width: 1024px) and (max-width: 1279px)';
function readRail() {
  try {
    const v = localStorage.getItem(RAIL_KEY);
    return v === '1' ? true : v === '0' ? false : null;
  } catch { return null; }
}
function writeRail(on) {
  try { localStorage.setItem(RAIL_KEY, on ? '1' : '0'); } catch { /* private mode */ }
}
function autoRail() {
  return typeof matchMedia === 'function' && matchMedia(RAIL_AUTO).matches;
}

/** How often the nav's counts and the bell are read while the tab is visible. */
const SUMMARY_POLL_MS = 60000;

/**
 * The shell's own reads (the nav's counts, the storefront session) wait for
 * the page: they start this long after the page's module has loaded, so the
 * page's lists are asked for first and the heavy summary does not queue
 * in front of them.
 */
const SHELL_READS_AFTER_MS = 700;
/** The palette and the shortcuts sheet are fetched this long after the shell's own reads start, when the browser is idle. */
const WARM_AFTER_MS = 1000;
const loadPalette = () => import('./staff-palette-panel.js');
const loadSheet = () => import('./staff-shortcuts-sheet.js');

/** A navigation inside this age of the last summary does not read it again. */
const SUMMARY_REUSE_MS = 30000;

const AUDIENCE_LABEL = { paid: 'Paying', all: 'Everyone', free: 'Free' };
const AUDIENCE_HINT = { paid: 'Customers with a paid service', all: 'Every customer', free: 'Free-tier customers only' };
const AUDIENCE_HELP = 'Every list, count and search in the console is scoped to this: Paying is customers with a paid service, Free the free tier only, Everyone both. The choice is remembered on this browser.';

/**
 * `data-fade="down"` (or "up", "both") on a column that scrolls, while more
 * of it sits past that edge; the stylesheet draws a fade over the last rows
 * from it, so the group cut off at the fold reads as "more below" rather than
 * as the end of the list. The kit's `useScrollFade` does the same sideways.
 */
function useColumnFade(ref, deps = []) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const more = el.scrollHeight - el.clientHeight;
      const up = more > 1 && el.scrollTop > 1;
      const down = more > 1 && el.scrollTop < more - 1;
      const want = up && down ? 'both' : up ? 'up' : down ? 'down' : null;
      if (want) {
        if (el.getAttribute('data-fade') !== want) el.setAttribute('data-fade', want);
      } else if (el.hasAttribute('data-fade')) el.removeAttribute('data-fade');
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, deps);
}

/**
 * The sidebar's content, in three shapes: `side` (the desk), `rail` (icons
 * only, a tooltip on each) and `drawer` (the phone). `onNavigate(href)` is
 * how a link routes, so the drawer can close on its way out.
 */
function SideNav({ me, summary, active, mode, onNavigate, onLogout, onFold }) {
  const rail = mode === 'rail';
  const [audience, setAudience] = useAudience();
  const visible = visibleNav(me);
  const groups = useRef(null);
  useColumnFade(groups, [visible.length, mode]);
  const open = (href) => (e) => {
    if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1)) return;
    e?.preventDefault();
    onNavigate(href);
  };

  const item = (entry) => {
    const count = entry.count && summary ? Number(summary[entry.count] || 0) : 0;
    const shown = countText(count);
    return html`
      <a
        key=${entry.href}
        href=${entry.href}
        class=${active === entry.href ? 'is-active' : ''}
        title=${rail ? (count > 0 ? `${entry.label} · ${shown}` : entry.label) : undefined}
        aria-label=${rail ? `${entry.label}${count > 0 ? `, ${shown} waiting` : ''}` : undefined}
        aria-keyshortcuts=${`g ${entry.key}`}
        onMouseEnter=${() => prefetchRoute(entry.href)}
        onClick=${open(entry.href)}
      >
        <${Icon} name=${entry.icon} size=${16} />
        <span class="mcsh-staff-nav__label">${entry.label}</span>
        ${count > 0 && html`<span class="mcsh-staff-nav__n" aria-hidden=${rail ? 'true' : undefined}>${rail ? '' : shown}</span>`}
      </a>
    `;
  };

  const audienceMenu = html`
    <${Menu}
      icon="sliders"
      variant="quiet"
      size="sm"
      ariaLabel=${`Audience · ${AUDIENCE_LABEL[audience] || 'Everyone'}`}
      align="left"
      items=${[
        { heading: 'Audience' },
        ...AUDIENCES.map((a) => ({ label: AUDIENCE_LABEL[a] || a, hint: AUDIENCE_HINT[a], icon: a === audience ? 'check' : 'circle', onClick: () => setAudience(a) })),
      ]}
    />
  `;

  return html`
    <div class="mcsh-staff-side__audience">
      ${rail
        ? audienceMenu
        : html`
          <span class="mcsh-side-label mcsh-staff-side__audience-label">Audience <${HelpTip} text=${AUDIENCE_HELP} label="What the audience switch scopes" side="right" /></span>
          <${AudienceSwitch} />
        `}
    </div>
    <div ref=${groups} class="mcsh-staff-side__groups">
      ${GROUPS.map((group) => {
        const entries = visible.filter((entry) => entry.group === group.key);
        if (!entries.length) return null;
        return html`
          <nav key=${group.key} class="mcsh-side-nav mcsh-staff-nav" aria-label=${group.label}>
            <span class="mcsh-side-label">${group.label}</span>
            ${entries.map(item)}
          </nav>
        `;
      })}
    </div>
    <div class="mcsh-staff-side__foot">
      <a
        class=${cx('mcsh-staff-side__person', active === ACCOUNT.href && 'is-active')}
        href=${ACCOUNT.href}
        title=${rail ? `${me?.name || me?.email || 'My account'} · ${roleWord(me?.role)}` : 'My account'}
        aria-keyshortcuts="g m"
        onMouseEnter=${() => prefetchRoute(ACCOUNT.href)}
        onClick=${open(ACCOUNT.href)}
      >
        <${Avatar} text=${me?.name || me?.email || 'S'} size=${28} />
        <span class="mcsh-staff-side__person-text">
          <span class="mcsh-staff-side__name">${me?.name || me?.email || 'Staff'}</span>
          <span class="mcsh-staff-side__role">${me ? roleWord(me.role) : ''}</span>
        </span>
      </a>
      <div class="mcsh-staff-side__tools">
        <${IconButton} icon="log-out" label="Sign out" variant="quiet" size="sm" onClick=${onLogout} />
        ${onFold && html`
          <${IconButton}
            class="mcsh-staff-side__fold"
            icon=${rail ? 'chevrons-right' : 'chevrons-left'}
            label=${rail ? 'Expand sidebar' : 'Collapse sidebar'}
            variant="quiet"
            size="sm"
            aria-pressed=${rail ? 'true' : 'false'}
            onClick=${onFold}
          />
        `}
      </div>
    </div>
  `;
}

/** The sidebar inside the phone drawer: a link closes the drawer on its way out, leave animation and all. */
function DrawerNav({ onLeave, ...props }) {
  const close = useOverlayClose();
  return html`
    <${SideNav}
      ...${props}
      mode="drawer"
      onNavigate=${(href) => { onLeave(); close(); navigate(href); }}
    />
  `;
}

export function StaffLayout({ children }) {
  // One cached `me` for the whole console (lib/staff-view.js), not a second
  // fetch of our own: the pages gate their buttons on the same object.
  const me = useMe();
  const [audience] = useAudience();
  const href = useLocationHref();
  const path = getCurrentPath();
  useDensity();
  const routePending = useRoutePending();

  // The storefront's "back to the staff console" returns here; the palette's
  // "Recent" is the same trail, page by page.
  useEffect(() => {
    try { rememberStaffPage(window.location.pathname + (window.location.search || '')); } catch { /* ignore */ }
    rememberVisit(path);
  }, [href]);
  const [q, setQ] = useState('');
  // The desk search is a palette: Ctrl/⌘+K anywhere, or the bar itself.
  const [paletteOpen, setPaletteOpen] = useState(false);
  usePaletteHotkey(setPaletteOpen);
  useEffect(() => registerPaletteOpener((value) => { setQ(String(value || '')); setPaletteOpen(true); }), []);
  // `?` opens the shortcuts sheet; `g` + letter routes. Both ignore a field being typed in.
  const [helpOpen, setHelpOpen] = useShortcutsHelp();
  useStaffShortcuts(me);
  // The palette and the sheet are fetched when the browser is idle after the
  // page has settled (below), or when they first open if that comes sooner;
  // the keys that open them stay here.
  const palette = useLazy('staff-palette', loadPalette);
  const sheet = useLazy('staff-shortcuts-sheet', loadSheet);
  useEffect(() => {
    if (paletteOpen && !palette.mod) palette.ready().then((mod) => { if (!mod) setPaletteOpen(false); });
  }, [paletteOpen]);
  useEffect(() => {
    if (helpOpen && !sheet.mod) sheet.ready().then((mod) => { if (!mod) setHelpOpen(false); });
  }, [helpOpen]);

  // The sidebar as an icon rail: the member's choice when they have made
  // one, else the window's (the rail between 1024 and 1279px); never on a
  // phone, where the sidebar is the drawer instead.
  const [choice, setChoice] = useState(readRail);
  const [narrow, setNarrow] = useState(autoRail);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return undefined;
    const mq = matchMedia(RAIL_AUTO);
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const rail = choice ?? narrow;
  const fold = () => { writeRail(!rail); setChoice(!rail); };
  const [drawerOpen, setDrawerOpen] = useState(false);
  const leavingDrawer = useRef(false);
  // A navigation the drawer did not start (Back, a toast's link) closes it
  // at once; one of its own links is already closing it with its animation.
  useEffect(() => {
    if (leavingDrawer.current) { leavingDrawer.current = false; return; }
    if (drawerOpen) setDrawerOpen(false);
  }, [href]);

  // Signing out in another tab signs this one out too; a sign-in elsewhere
  // (possibly as somebody else) drops the cached member so it is re-read.
  useEffect(() => onStaffAuthStorageChange({
    onLogout: () => { clearMe(); forgetAll(); navigate('/staff/login'); },
    onLogin: () => { clearMe(); forgetAll(); },
  }), []);

  // The shell asks for its own data once the page has had its turn.
  const [shellReady, setShellReady] = useState(false);
  useEffect(() => {
    if (routePending) return undefined;
    const timer = setTimeout(() => setShellReady(true), SHELL_READS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [routePending]);

  // Warmed one at a time, so the first Ctrl+K opens as fast as the second.
  useEffect(() => {
    if (!shellReady) return undefined;
    let stop = () => {};
    const timer = setTimeout(() => {
      stop = warmWhenIdle([['staff-palette', loadPalette], ['staff-shortcuts-sheet', loadSheet]]);
    }, WARM_AFTER_MS);
    return () => { clearTimeout(timer); stop(); };
  }, [shellReady]);

  // Staff are customers too. A console session without a storefront session
  // is given one, so the storefront link opens the site as them. That happens
  // when the member signed in before the two were linked, or signed out of
  // the site alone. A support session in progress is left alone: it is
  // somebody else's account on purpose. One attempt per tab, so a refused
  // account is not retried on every navigation. `quiet` keeps the sign-in
  // from emptying the answers the page has already read.
  useEffect(() => {
    if (!shellReady || !isStaffLoggedIn() || isCustomerLoggedIn() || isImpersonated()) return;
    try {
      if (sessionStorage.getItem('_mcsh_own_minted')) return;
      sessionStorage.setItem('_mcsh_own_minted', '1');
    } catch { /* private mode: try once anyway */ }
    staffApi.post('staff/auth/customer-session').then((session) => {
      if (session?.access_token) setCustomerTokens(session.access_token, session.refresh_token || null, { newSession: true, quiet: true });
    }).catch(() => {});
  }, [shellReady]);

  // The nav's counts and the bell's number come from one read of the ops
  // summary. It follows the audience, runs again on a navigation when the
  // last answer is older than SUMMARY_REUSE_MS (a decided refund or a closed
  // ticket still leaves its badge soon), and every minute while the tab is
  // visible. The Desk polls the same key, so the two share one request.
  const signedIn = isStaffLoggedIn();
  const { data: polled, reload: reloadSummary, updatedAt: summaryAt } = usePoll(
    () => readSummary(audience),
    { interval: SUMMARY_POLL_MS, enabled: signedIn && shellReady, key: summaryKey(audience) },
  );
  // The Alerts page raises the unread count the moment it changes it, so the
  // bell and the nav follow before the next read; a read that lands after
  // carries the server's own number and takes over.
  const [unread, setUnread] = useState(null);
  useEffect(() => {
    const onChange = (e) => {
      const n = Number(e?.detail?.unread);
      if (Number.isFinite(n)) setUnread(Math.max(0, Math.floor(n)));
    };
    window.addEventListener(ALERTS_CHANGED, onChange);
    return () => window.removeEventListener(ALERTS_CHANGED, onChange);
  }, []);
  useEffect(() => { setUnread(null); }, [polled]);
  const summary = polled && unread != null ? { ...polled, unread_alerts: unread } : polled;
  const lastSummaryScope = useRef({ audience, href });
  useEffect(() => {
    const before = lastSummaryScope.current;
    lastSummaryScope.current = { audience, href };
    if (!signedIn || !shellReady) return;
    if (before.audience !== audience) { reloadSummary(); return; }
    const age = summaryAt ? Date.now() - summaryAt.getTime() : Infinity;
    if (before.href !== href && age > SUMMARY_REUSE_MS) reloadSummary();
  }, [audience, href]);

  const logout = async () => {
    // The server ends the storefront sessions the console minted along with
    // this one; the browser forgets both so no half of the sign-in lingers.
    try { await staffApi.post('staff/auth/logout'); } catch { /* ignore */ }
    clearStaffTokens();
    clearCustomerTokens();
    clearMe();
    forgetAll();
    navigate('/staff/login');
  };

  const search = (value) => {
    // The bar's search opens the palette with what was typed; the palette
    // itself falls back to the customer directory on Enter with no match.
    setQ(String(value || ''));
    setPaletteOpen(true);
  };

  const active = sectionFor(path);
  const mod = modKey();
  const nav = { me, summary, active, onLogout: logout };

  return html`
    <div class="mcsh-staff">
      <${PendingBar} pending=${routePending} />
      <header class="mcsh-staff-bar">
        <${IconButton}
          class="mcsh-staff-bar__menu"
          icon="menu"
          label="Open menu"
          variant="quiet"
          size="md"
          aria-expanded=${drawerOpen ? 'true' : 'false'}
          onClick=${() => setDrawerOpen(true)}
        />
        <a class="mcsh-staff-brand" href="/staff" onMouseEnter=${() => prefetchRoute('/staff')} onClick=${go('/staff')}>
          <img src="/assets/images/logo-128.webp" alt="" width="28" height="28" />
          <span class="mcsh-staff-mark">Staff</span>
          <span class="mcsh-staff-brand__name">MCServerHost</span>
        </a>
        <div class="mcsh-staff-bar__search">
          <${Button}
            class="mcsh-staff-bar__find"
            variant="ghost"
            icon="search"
            title="Search the console"
            aria-keyshortcuts="Control+K Meta+K"
            onClick=${() => search('')}
          >
            <span class="mcsh-staff-bar__find-text">Search customers, orders, servers, invoices, tickets…</span>
            <span class="mcsh-staff-bar__find-kbd" aria-hidden="true"><${Kbd}>${mod}<//><${Kbd}>K<//></span>
          <//>
        </div>
        <div class="mcsh-staff-bar__who">
          <${IconButton} class="mcsh-staff-bar__find-icon" icon="search" label="Search" variant="quiet" size="md" onClick=${() => search('')} />
          <a class="mcsh-staff-bar__site" href="/" target="_blank" rel="noopener" title="Open the storefront in a new tab">
            <${Icon} name="external-link" size=${14} />
            <span>Storefront</span>
          </a>
          <${NotificationBell} count=${summary?.unread_alerts} />
          <a class="mcsh-staff-me" href="/staff/me" title=${me ? `${me.name || me.email} · ${roleWord(me.role)}` : 'My account'} aria-label="My account" onMouseEnter=${() => prefetchRoute('/staff/me')} onClick=${go('/staff/me')}>
            <${Avatar} text=${me?.name || me?.email || 'S'} size=${28} />
          </a>
        </div>
      </header>

      <div class="mcsh-panel-layout mcsh-staff-layout">
        <aside class=${cx('mcsh-panel-side', 'mcsh-staff-side', rail && 'is-rail')} aria-label="Staff">
          <${SideNav} ...${nav} mode=${rail ? 'rail' : 'side'} onNavigate=${navigate} onFold=${fold} />
        </aside>

        <main class="mcsh-panel-main mcsh-staff-main">${children}</main>
      </div>

      ${drawerOpen && html`
        <${Drawer} title="MCServerHost" subtitle="Staff console" size="sm" side="left" class="mcsh-staff-drawer--nav" closeLabel="Close menu" onClose=${() => setDrawerOpen(false)}>
          <${DrawerNav} ...${nav} onLeave=${() => { leavingDrawer.current = true; }} />
        <//>
      `}
      <${StaffReauthDialog} />
      ${palette.mod && html`<${palette.mod.StaffPalette} open=${paletteOpen} initial=${q} me=${me} onClose=${() => { setPaletteOpen(false); setQ(''); }} />`}
      ${helpOpen && sheet.mod && html`<${sheet.mod.ShortcutsHelp} me=${me} onClose=${() => setHelpOpen(false)} />`}
      ${!isImpersonated() && html`<${AssistantLauncher} />`}
    </div>
  `;
}

export { NAV as STAFF_NAV, GROUPS as STAFF_GROUPS, ACCOUNT as STAFF_ACCOUNT };
