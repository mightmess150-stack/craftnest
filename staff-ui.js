/**
 * Building blocks for the staff console, in the server dashboard's language.
 *
 * Every page is a `StaffPage` (mark, title, subtitle, actions) made of
 * `Panel`s and `Stat`s; lists are `DataTable`s whose rows open a detail page;
 * filters are `Segmented` chips with counts plus a `SearchField`; every
 * status is a `StatusPill` with one tone table, so "suspended" is the same
 * colour on a customer, an order and an invoice.
 *
 * This is the one module a page imports from. Behind it the kit is split
 * into `lib/staff-format.js` (formatters), `components/staff-controls.js`
 * (buttons, text boxes, switches, small parts), `components/staff-menu.js`
 * (`Menu`, `HelpTip`), `components/staff-dialog.js` (`StaffModal`, `Drawer`,
 * `useStaffConfirm`, the dialog stack) and `useUrlFilters` in
 * `lib/staff-view.js`, and everything is re-exported here. The contract is
 * `mcserverhost_frontend/STAFF_DESIGN.md`.
 *
 * Staff-only, English by decision (see tests/test_mcserverhost_i18n_sync.py).
 */
import { Fragment, cloneElement, h, toChildArray } from '../vendor/preact.mjs';
import { useEffect, useId, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { navigate, prefetchRoute } from '../router.js';
import { staffApi } from '../staff-api.js';
import { isStaffLoggedIn } from '../staff-auth.js';
import { Select } from './select.js';
import { SkeletonRows } from './skeleton.js';
import { AUDIENCES, getAudience, useAudience } from '../lib/staff-view.js';
import { fetchInto, lastError, markStale, peek, subscribe, version, warm } from '../lib/panel-resource.js';
import { readIsFresh } from '../lib/staff-writes.js';
import { ago, compact, customerName, humanize, initials, num as numText, toDate, when as whenOf } from '../lib/staff-format.js';
import { currentQuickOpener } from '../lib/staff-quick.js';
import {
  Button as BaseButton, CopyButton, Kbd, Link, Meter, TextArea, countText, cx, go, iconNode, onTablistKeyDown, revealInStrip, tablistIndex, useScrollFade,
} from './staff-controls.js';
import { HelpTip, Menu } from './staff-menu.js';
import { StaffModal, dialogCount, useStaffConfirm } from './staff-dialog.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

// --- the rest of the kit, from one place -------------------------------------------

export {
  money, when, dateOnly, ago, duration, num, compact, bytes, humanize, inSentence, initials, customerName, toDate, EMPTY,
} from '../lib/staff-format.js';
export {
  cx, iconNode, countText, go, Link, Kbd, CopyButton, CopyText, IdChip, Meter, Thumb,
  TextInput, TextArea, Checkbox, Toggle, useScrollFade, revealInStrip, onTablistKeyDown, tablistIndex,
} from './staff-controls.js';
export { placePopover, popSize, Menu, HelpTip } from './staff-menu.js';
export { useDialogFocus, dialogCount, StaffModal, Drawer, useStaffConfirm } from './staff-dialog.js';
export { useUrlFilters, readUrlFilters, writeUrlFilters } from '../lib/staff-view.js';
export { canAtLeast, roleNeeded, needsRole } from '../lib/staff-view.js';

// The workspace additions: each lives in its own module and is imported from here like the rest.
export {
  PERIOD_PRESETS, COMPARE_MODES, resolvePeriod, periodQuery, periodDefaults, rememberPeriod, readRememberedPeriod, rangeText,
} from '../lib/staff-period.js';
export { PeriodPicker } from './staff-period-picker.js';
export { QuickCard, QuickView, useQuickView } from './staff-quick-view.js';
export { QUICK_KINDS, canQuickView, registerQuickAdapter } from '../lib/staff-quick.js';
export { ViewsMenu, useSavedViews } from './staff-views.js';
export { BarList, Donut, Heatmap, TrendChart } from './staff-charts.js';
export { NotificationBell, PendingBar, usePendingBar, LiveIndicator } from './staff-bell.js';
export { usePoll, useInboxStream } from '../lib/staff-live.js';
export { DENSITIES, getDensity, setDensity, useDensity } from '../lib/staff-prefs.js';

// --- buttons that say why they are off ------------------------------------------------

/**
 * The kit's button (`components/staff-controls.js`) and one prop more.
 * `disabledReason` turns it off and says why: the control stays in the page,
 * dimmed, and a `HelpTip` beside it holds the sentence ("Needs billing or
 * higher"). A keyboard reaches both: the dimmed control sits in a wrapper
 * that takes focus and is described by the reason, and the tip is its own Tab
 * stop. A page uses it for an action on a page the role can open; a page the
 * role cannot open is left out altogether. Without a reason it is the plain
 * button.
 */
export function Button({ disabledReason, ...props }) {
  const id = `staff-reason-${useId()}`;
  if (!disabledReason) return html`<${BaseButton} ...${props} />`;
  const name = typeof props.children === 'string' ? props.children : (props.label || 'This action');
  return html`
    <span class=${cx('mcsh-staff-reason', props.block && 'mcsh-staff-reason--block')}>
      <span class="mcsh-staff-reason__control" tabindex="0" aria-describedby=${id}>
        <${BaseButton} ...${props} disabled tabindex="-1" />
      </span>
      <span id=${id} class="mcsh-sr-only">${disabledReason}</span>
      <${HelpTip} text=${disabledReason} label=${`Why ${name} is off`} side="right" />
    </span>
  `;
}

/** A button that is only an icon; `label` is its name. Takes `disabledReason` as `Button` does. */
export function IconButton({ icon, label, variant = 'quiet', size = 'sm', ...props }) {
  return html`<${Button} ...${props} icon=${icon} iconOnly label=${label} variant=${variant} size=${size} />`;
}

// --- time that moves -------------------------------------------------------------------

/** The current time as a number, refreshed every `interval` ms, for a label that must stay true ("3m ago"). */
export function useNow(interval = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return now;
}

/**
 * "Updated 3m ago", re-read every 30s, with the exact time as its tooltip.
 * Before the first read (`at` is empty) it is an empty slot of the same width,
 * so the buttons beside it do not move when the time arrives.
 */
export function Freshness({ at, class: cls = '' }) {
  const now = useNow(30000);
  const date = toDate(at);
  if (!date) return html`<span class=${cx('mcsh-staff-fresh', 'is-slot', cls)} aria-hidden="true"></span>`;
  const shown = date.getTime() > now ? new Date(now) : date;
  return html`<span class=${cx('mcsh-staff-fresh', cls)} title=${whenOf(date)}>Updated ${ago(shown, now)}</span>`;
}

// --- tones ------------------------------------------------------------------

const TONES = {
  // lifecycle
  active: 'accent', running: 'accent', online: 'accent', paid: 'accent', approved: 'accent', completed: 'accent',
  resolved: 'accent', closed: 'muted', provisioned: 'accent', unclaimed: 'muted',
  pending: 'warn', provisioning: 'info', installing: 'info', starting: 'info', unpaid: 'warn', open: 'warn',
  overdue: 'danger', awaiting_agent: 'warn', awaiting_customer: 'info', in_progress: 'info', on_hold: 'muted',
  suspended: 'danger', failed: 'danger', rejected: 'danger', banned: 'danger', terminated: 'danger', cancelled: 'muted',
  canceled: 'muted', withdrawn: 'muted', refunded: 'info', stopped: 'muted', offline: 'muted', withdrawn_by_customer: 'muted',
  // priorities
  low: 'muted', medium: 'info', normal: 'info', high: 'warn', critical: 'danger',
  // money and plan changes
  payment: 'accent', refund: 'info', chargeback: 'danger', credit_add: 'accent', credit_deduct: 'warn', upgrade: 'accent', downgrade: 'info', lateral: 'muted',
  won: 'accent', lost: 'danger', needs_response: 'warn', under_review: 'info', warning_closed: 'muted', charge_refunded: 'info',
  changes_requested: 'warn',
  paused: 'muted', queued: 'info',
  verified: 'accent', unverified: 'warn', muted: 'warn', unmuted: 'muted', login: 'accent', oauth: 'info', 'support session': 'warn',
  team: 'accent', private: 'muted',
  // staff roles
  owner: 'accent', admin: 'accent', billing: 'info', support: 'muted', readonly: 'muted',
  support_tier3: 'muted', support_tier2: 'muted', support_tier1: 'muted',
  // requests in a ticket
  declined: 'muted', revoked: 'muted',
  // community
  public: 'accent', unpublished: 'muted', 'hidden by staff': 'danger', dismissed: 'muted', actioned: 'accent',
  quarantined: 'warn', removed: 'danger', restored: 'accent', held: 'warn', 'held for review': 'warn',
  supervisor: 'info', architect: 'info', administrator: 'accent', premium: 'info', supreme: 'info', ultimate: 'info', member: 'muted',
  // notices and coupons
  info: 'info', maintenance: 'warn', incident: 'danger', live: 'accent', showing: 'accent', draft: 'muted', expired: 'muted',
  // the fleet
  install_failed: 'danger', transferring: 'info', sleeping: 'muted', full: 'danger', servers: 'warn', read_only: 'muted',
  locked: 'danger',
  // abuse patterns, rules, bulk runs and Discord links
  blocked: 'danger', block: 'danger', allow: 'accent', nonresidential: 'warn', done: 'accent',
  linked: 'accent', moved: 'warn', unlinked: 'muted', refused: 'danger',
  // marketing: conversion deliveries and ad accounts
  sent: 'accent', skipped: 'muted', connected: 'accent', failing: 'danger', reauth: 'warn',
  qualified: 'info', credited: 'accent', void: 'muted', archived: 'muted',
  not_connected: 'muted', not_configured: 'muted',
};

export function toneOf(status) {
  return TONES[String(status || '').toLowerCase()] || 'muted';
}

/** The raw status with its underscores as spaces; `StatusPill` shows `humanize(status)` instead. */
export function label(status) {
  return String(status || '—').replace(/_/g, ' ');
}

/**
 * One status, one colour, one spelling: `install_failed` is "Install failed"
 * in the danger tone wherever it appears, with a dot in the same tone. `label`
 * overrides the text (the tone still comes from `status`); `size="sm"` for a
 * pill inside a dense cell; long labels truncate and carry the full text as
 * `title`.
 */
export function StatusPill({ status, prefix = '', label: text, size, dot = true, title, class: cls = '' }) {
  if (!status && !text) return null;
  const tone = toneOf(status);
  const shown = text ?? (humanize(status) || label(status));
  const full = typeof shown === 'string' ? `${prefix}${shown}` : undefined;
  return html`
    <span class=${cx('mcsh-pill', tone !== 'muted' && `mcsh-pill--${tone}`, 'mcsh-staff-pill', size === 'sm' && 'mcsh-staff-pill--sm', dot && 'has-dot', cls)} title=${title ?? full}>
      ${dot && html`<span class="mcsh-staff-pill__dot" aria-hidden="true"></span>`}
      <span class="mcsh-staff-pill__text">${prefix}${shown}</span>
    </span>
  `;
}

export function Avatar({ text, size = 36, tone = 'accent', class: cls = '' }) {
  return html`
    <span class=${cx('mcsh-staff-avatar', `mcsh-staff-avatar--${tone}`, cls)} style=${`--staff-avatar:${Number(size) || 36}px`} aria-hidden="true">
      ${initials(text)}
    </span>
  `;
}

// --- navigation ---------------------------------------------------------------

export function customerHref(idOrRow) {
  const id = typeof idOrRow === 'object' && idOrRow ? idOrRow.id ?? idOrRow.customer_id : idOrRow;
  return `/staff/customers/${id}`;
}

/**
 * A customer as a link with avatar, name and email: the console's one way to
 * point at a person. With an email but no id (a guest checkout, a record
 * whose customer is gone) it is the same block without the link, not a link
 * to `/staff/customers/undefined`.
 */
export function CustomerLink({ customer, id, email, compact = false }) {
  const cid = customer?.id ?? id;
  if ((cid == null || cid === '') && !email) return html`<span class="mcsh-muted">—</span>`;
  const name = customer ? customerName(customer) : email || `#${cid}`;
  const mail = customer?.email || email || '';
  const tip = mail && mail !== name ? `${name} · ${mail}` : name;
  const body = html`
    <${Avatar} text=${mail || name} size=${compact ? 24 : 30} />
    <span class="mcsh-staff-who__text">
      <span class="mcsh-staff-who__name">${name}</span>
      ${!compact && mail && mail !== name && html`<span class="mcsh-staff-who__mail">${mail}</span>`}
    </span>
  `;
  const who = cx('mcsh-staff-who', compact && 'mcsh-staff-who--compact');
  if (cid == null || cid === '') return html`<span class=${cx(who, 'mcsh-staff-who--static')} title=${tip}>${body}</span>`;
  return html`<${Link} href=${customerHref(cid)} class=${who} title=${tip}>${body}<//>`;
}

// --- page scaffolding ------------------------------------------------------------

/**
 * The top of every page. `title` is the only required prop.
 *
 *   back        { label, href }   "← Back to X" above the title
 *   badge       node              a StatusPill beside the title
 *   subtitle    string            one short line under the title
 *   meta        [string | node]   small facts under it, joined by ·
 *   help        string            a HelpTip beside the title for the
 *                                 paragraph that used to sit in the page
 *   actions     node              buttons on the right; on a phone more than
 *                                 two do not fit, so a page puts the rest in
 *                                 a `Menu` (the header does not collapse them)
 *   onRefresh   fn                a refresh icon button; `refreshing` spins it,
 *                                 and so does a promise the handler returns
 *   updatedAt   Date | string     "Updated 3m ago" beside the refresh button
 *                                 (needs `onRefresh`), re-read every 30s; `null`
 *                                 (not read yet) holds its place
 */
export function StaffPage({ icon = 'activity', title, subtitle, actions, back, badge, meta, help, onRefresh, refreshing = false, updatedAt, children, class: cls = '' }) {
  const facts = Array.isArray(meta) ? meta.filter((m) => m != null && m !== false && m !== '') : [];
  const [pending, setPending] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const refresh = onRefresh && ((e) => {
    const out = onRefresh(e);
    if (out && typeof out.then === 'function') {
      setPending(true);
      out.finally(() => { if (alive.current) setPending(false); });
    }
    return out;
  });
  return html`
    <div class=${cx('mcsh-dash', 'mcsh-staff-pg', cls)}>
      ${back && html`<${Link} href=${back.href} class="mcsh-panel-side__back mcsh-staff-back"><${Icon} name="arrow-left" size=${14} />${back.label || 'Back'}<//>`}
      <div class="mcsh-dash__head mcsh-staff-head">
        <span class="mcsh-dash__mark"><${Icon} name=${icon} size=${20} /></span>
        <div class="mcsh-staff-head__copy">
          <div class="mcsh-staff-head__title">
            <h1 class="mcsh-h3" title=${typeof title === 'string' ? title : undefined}>${title}</h1>
            ${badge}
            ${help && html`<${HelpTip} text=${help} />`}
          </div>
          ${subtitle && html`<p class="mcsh-muted mcsh-sm">${subtitle}</p>`}
          ${facts.length > 0 && html`
            <div class="mcsh-staff-head__meta">
              ${facts.map((m, i) => html`<span key=${i} class="mcsh-staff-head__fact">${m}</span>`)}
            </div>
          `}
        </div>
        ${(actions || onRefresh) && html`
          <div class="mcsh-staff-head__actions">
            ${actions}
            ${onRefresh && updatedAt != null && html`<${Freshness} at=${updatedAt} />`}
            ${onRefresh && updatedAt === null && html`<${Freshness} at="" />`}
            ${onRefresh && html`<${IconButton} icon="refresh-cw" label="Refresh" variant="ghost" size="sm" onClick=${refresh} loading=${refreshing || pending} />`}
          </div>
        `}
      </div>
      ${children}
    </div>
  `;
}

/**
 * Any surface. `flush` drops the body padding for a table; `tone` paints the
 * border (`danger`, `warn`, `accent`); `action` sits in the head on the
 * right; `footer` is a row under the body; `help` is a HelpTip by the title.
 */
export function Panel({ icon, title, subtitle, action, tone = '', help, footer, children, flush = false, id, class: cls = '' }) {
  return html`
    <section id=${id} class=${cx('mcsh-panel', tone && `mcsh-panel--${tone}`, cls)}>
      ${(title || action) && html`
        <div class="mcsh-panel__head">
          <div class="mcsh-staff-panel__copy">
            <span class="mcsh-panel__title">
              ${iconNode(icon, 16)}
              ${title}
              ${help && html`<${HelpTip} text=${help} />`}
            </span>
            ${subtitle && html`<p class="mcsh-quiet mcsh-xs mcsh-mt-sm">${subtitle}</p>`}
          </div>
          ${action && html`<div class="mcsh-staff-panel-action">${action}</div>`}
        </div>
      `}
      <div class=${flush ? 'mcsh-panel__body mcsh-panel__body--flush' : 'mcsh-panel__body mcsh-stack'}>${children}</div>
      ${footer && html`<div class="mcsh-staff-panel__foot">${footer}</div>`}
    </section>
  `;
}

/**
 * A heading between panels on a long page. Named `StaffSection` so it does
 * not collide with `components/ui.js`'s `SectionHead` (the storefront's
 * eyebrow + title + lede).
 */
export function StaffSection({ icon, title, description, actions, children, class: cls = '' }) {
  return html`
    <div class=${cx('mcsh-staff-section', cls)}>
      <div class="mcsh-staff-section__copy">
        <h2 class="mcsh-staff-section__title">${iconNode(icon, 16)}${title}</h2>
        ${description && html`<p class="mcsh-quiet mcsh-sm">${description}</p>`}
      </div>
      ${(actions || children) && html`<div class="mcsh-staff-section__actions">${actions || children}</div>`}
    </div>
  `;
}

/** A figure as a number, or null for anything that is not one (null, an empty string, NaN, Infinity, a flag). */
function figure(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** The share a change is, as the chip writes it: "12%", "3.4%", "1.2K%". */
function percentText(pct) {
  const abs = Math.abs(pct);
  if (abs >= 1000) return `${compact(abs)}%`;
  if (abs >= 10) return `${Math.round(abs)}%`;
  return `${abs.toFixed(1).replace(/\.0$/, '')}%`;
}

/**
 * The comparison of one figure with another, for the chip on a `Stat`:
 * `{ kind, text, tone, sentence }`.
 *
 *   kind      up · down · flat · new (the previous figure was 0) · none
 *   text      "12%", "new" or "—"
 *   tone      good · bad · flat · none. A rise is good unless `invert` says a
 *             rise is the bad one (refunds, failed orders, waiting time)
 *   sentence  what a screen reader hears: "Up 12% from 1,200"
 *
 * A figure that is missing or not a number on either side is `none`.
 */
export function deltaOf({ current, previous, invert = false } = {}) {
  const a = figure(current);
  const b = figure(previous);
  if (a == null || b == null) return { kind: 'none', text: '—', tone: 'none', sentence: 'No comparison available' };
  if (b === 0) {
    if (a === 0) return { kind: 'flat', text: '0%', tone: 'flat', sentence: 'No change from 0' };
    const good = (a > 0) !== Boolean(invert);
    return { kind: 'new', text: 'new', tone: good ? 'good' : 'bad', sentence: 'New, the previous figure was 0' };
  }
  const pct = ((a - b) / Math.abs(b)) * 100;
  if (Math.abs(pct) < 0.05) return { kind: 'flat', text: '0%', tone: 'flat', sentence: `No change from ${numText(b)}` };
  const up = pct > 0;
  const good = up !== Boolean(invert);
  const text = percentText(pct);
  return { kind: up ? 'up' : 'down', text, tone: good ? 'good' : 'bad', sentence: `${up ? 'Up' : 'Down'} ${text} from ${numText(b)}` };
}

/** The chip `Stat delta` draws: an arrow and a percent in the tone, with the sentence for a screen reader and as the tooltip. */
function Delta({ current, previous, invert }) {
  const d = deltaOf({ current, previous, invert });
  const icon = d.kind === 'up' ? 'arrow-up' : d.kind === 'down' ? 'arrow-down' : d.kind === 'new' ? 'sparkles' : d.kind === 'flat' ? 'minus' : null;
  return html`
    <span class=${cx('mcsh-staff-delta', `is-${d.tone}`)} title=${d.sentence}>
      ${icon && html`<${Icon} name=${icon} size=${11} />`}
      <span aria-hidden="true">${d.text}</span>
      <span class="mcsh-sr-only">${d.sentence}</span>
    </span>
  `;
}

/** The dashboard's chip kinds a `Stat` may still name; anything else is a value tone. */
const CHIP_KINDS = new Set(['cpu', 'mem', 'disk', 'time', 'players', 'net']);
const VALUE_TONES = new Set(['danger', 'warn', 'accent', 'muted', 'info']);
const CHIP_FOR_TONE = { danger: 'danger', warn: 'warn', accent: 'mem', muted: 'muted', info: 'cpu' };

/**
 * One figure. `tone` colours the value (`danger` when a non-zero is a
 * problem, `warn`, `accent`, `muted`, `info`); the dashboard's chip kinds
 * (`cpu`, `mem`, `disk`, …) still colour only the icon. A long value steps
 * the font down rather than wrapping; `sub` is one line with the full text as
 * its tooltip; `href` makes the tile a filter and `active` marks the one in
 * force; `loading` shows the shape of the figure.
 *
 * `delta` = { current, previous, invert } adds a chip against the comparison
 * (`deltaOf` is the arithmetic); `spark` is numbers drawn as a `Sparkline`
 * under the figure; `quiet` is a tile at rest, dashed and muted with no tone,
 * for a count of 0 so that only the tiles that need a person are loud.
 */
export function Stat({ icon = 'activity', label: text, value, sub, tone = 'mem', href, active = false, loading = false, compact = false, delta, spark, quiet = false, class: cls = '' }) {
  const valueTone = !quiet && VALUE_TONES.has(tone) ? tone : null;
  const chip = quiet ? 'muted' : CHIP_KINDS.has(tone) ? tone : (CHIP_FOR_TONE[tone] || 'mem');
  const shown = value == null || value === '' ? '—' : value;
  const len = typeof shown === 'string' || typeof shown === 'number' ? String(shown).length : 0;
  const [long, longer] = compact ? [17, 22] : [13, 17];
  const body = html`
    <div class="mcsh-stat__head">
      <span class=${cx('mcsh-stat__chip', CHIP_KINDS.has(chip) ? `mcsh-stat__chip--${chip}` : `mcsh-staff-stat__chip--${chip}`)}>${iconNode(icon, 13)}</span>
      <span class="mcsh-staff-stat__label" title=${typeof text === 'string' && text.length > 18 ? text : undefined}>${text}</span>
    </div>
    ${loading
      ? html`<div class="mcsh-skel mcsh-staff-stat__skel" aria-hidden="true"></div>`
      : delta
        ? html`
          <div class="mcsh-staff-stat__figure">
            <div class=${cx('mcsh-stat__value', 'mcsh-staff-stat__value', valueTone && `is-${valueTone}`, len > longer ? 'is-longer' : len > long && 'is-long')} title=${len > long ? String(shown) : undefined}>${shown}</div>
            <${Delta} ...${delta} />
          </div>
        `
        : html`<div class=${cx('mcsh-stat__value', 'mcsh-staff-stat__value', valueTone && `is-${valueTone}`, len > longer ? 'is-longer' : len > long && 'is-long')} title=${len > long ? String(shown) : undefined}>${shown}</div>`}
    ${sub && html`<p class="mcsh-quiet mcsh-xs mcsh-staff-stat__sub" title=${typeof sub === 'string' ? sub : undefined}>${sub}</p>`}
    ${!loading && Array.isArray(spark) && spark.length > 0 && html`<div class="mcsh-staff-stat__spark"><${Sparkline} values=${spark} height=${24} tone=${valueTone === 'warn' ? 'warn' : 'accent'} /></div>`}
  `;
  const classes = cx('mcsh-stat', 'mcsh-staff-stat', compact && 'mcsh-staff-stat--compact', quiet && 'mcsh-staff-stat--quiet', cls);
  if (href) {
    return html`<${Link} href=${href} class=${cx(classes, 'mcsh-staff-stat--link', active && 'is-active')}>${body}<//>`;
  }
  return html`<div class=${classes}>${body}</div>`;
}

/**
 * The tiles in a row: `cols` fixes the count on a desk (without it, as many
 * as fit at 10.5rem each); a phone always shows two a row. `data-cols` holds
 * the `cols` given, or else the number of tiles, for the stylesheet's tablet
 * rules. Those lay six out as three a row, five as three, seven or eight as
 * four, so a narrow column gets even rows rather than five and an orphan.
 */
export function StatStrip({ children, cols, class: cls = '' }) {
  const count = Number(cols) || toChildArray(children).length || undefined;
  return html`<div class=${cx('mcsh-stat-strip', 'mcsh-staff-stats', cls)} data-cols=${count} style=${cols ? `--staff-stat-cols:${cols}` : undefined}>${children}</div>`;
}

/**
 * Filter chips with counts. `options` = [{ value, label, count, icon, disabled }];
 * a count of 0 is shown greyed rather than hidden so the shape of the queue
 * reads. One Tab stop: the arrows move between chips and select as they go.
 * On a phone the row scrolls, with a faded edge on the side that holds more.
 */
export function Segmented({ options, value, onChange, ariaLabel = 'Filter', class: cls = '' }) {
  const ref = useRef(null);
  const list = (options || []).filter(Boolean);
  const shape = list.map((opt) => `${opt.value}:${opt.count ?? ''}`).join('|');
  useScrollFade(ref, [shape, value]);
  const anySelected = list.some((opt) => opt.value === value);
  useEffect(() => {
    revealInStrip(ref.current, ref.current?.querySelector('[role="tab"][aria-selected="true"]'));
  }, [value, shape]);
  return html`
    <div ref=${ref} class=${cx('mcsh-staff-seg', cls)} role="tablist" aria-label=${ariaLabel} onKeyDown=${onTablistKeyDown}>
      ${list.map((opt, i) => {
        const on = value === opt.value;
        return html`
          <button
            type="button"
            key=${opt.value}
            role="tab"
            aria-selected=${on ? 'true' : 'false'}
            tabindex=${tablistIndex(on, i, anySelected)}
            disabled=${opt.disabled}
            title=${opt.title}
            class=${cx('mcsh-staff-seg__btn', on && 'is-on')}
            onClick=${() => onChange(opt.value)}
          >
            ${iconNode(opt.icon, 14)}
            ${opt.label}
            ${opt.count != null && html`<span class=${cx('mcsh-staff-seg__n', Number(opt.count) === 0 && 'is-zero')}>${typeof opt.count === 'number' ? countText(opt.count) : opt.count}</span>`}
          </button>
        `;
      })}
    </div>
  `;
}

/**
 * A row of figures above one chart, each a tab that picks what the chart
 * draws. `items` = [{ key, label, value, delta, help, disabled }]: `value`
 * is written as given (`—` when null or empty) and steps its font down when
 * long, `delta` = { current, previous, invert } adds the counter's change
 * chip, and `help` is one sentence, the tab's tooltip and read after its
 * figure. `value` is the selected key, `onChange(key)` picks another and
 * `controls` is the id of the chart the tabs drive. One Tab stop: the
 * arrows, Home and End move and select as they go. `loading` shows the shape
 * of each figure. One row of equal columns on a desk; in a narrow column
 * five or more go three a row, and on a phone two a row.
 */
export function MetricTabs({ items, value, onChange, ariaLabel = 'Metric', controls, loading = false, class: cls = '' }) {
  const list = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === 'object' && item.key != null);
  const anySelected = list.some((item) => item.key === value);
  return html`
    <div class=${cx('mcsh-staff-mtabs', cls)} role="tablist" aria-label=${ariaLabel} onKeyDown=${onTablistKeyDown} style=${`--staff-mtabs-n:${Math.max(1, list.length)}`}>
      ${list.map((item, i) => {
        const on = item.key === value;
        const shown = item.value == null || item.value === '' ? '—' : item.value;
        const len = typeof shown === 'string' || typeof shown === 'number' ? String(shown).length : 0;
        return html`
          <button
            type="button"
            key=${item.key}
            role="tab"
            aria-selected=${on ? 'true' : 'false'}
            aria-controls=${controls || undefined}
            tabindex=${tablistIndex(on, i, anySelected)}
            disabled=${item.disabled}
            title=${item.help || undefined}
            class=${cx('mcsh-staff-mtabs__tab', on && 'is-on')}
            onClick=${() => onChange?.(item.key)}
          >
            <span class="mcsh-staff-mtabs__label">${item.label}</span>
            ${loading
              ? html`<span class="mcsh-skel mcsh-staff-mtabs__skel" aria-hidden="true"></span>`
              : html`
                <span class="mcsh-staff-mtabs__figure">
                  <span class=${cx('mcsh-staff-mtabs__value', len > 8 && 'is-long')}>${shown}</span>
                  ${item.delta && html`<${Delta} ...${item.delta} />`}
                </span>
              `}
            ${item.help && html`<span class="mcsh-sr-only">${item.help}</span>`}
          </button>
        `;
      })}
    </div>
  `;
}

/** What is being typed into: a `/` there is a character, not the shortcut. */
function typingSomewhere(target) {
  if (!target || !(target instanceof Element)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * The search box. `onChange(text)` on every keystroke, or after `debounce`
 * milliseconds of quiet when set (300 is the usual); `onSubmit(text)` on
 * Enter and on clear; Escape empties it first (a dialog around it waits for
 * the next); `shortcut` binds `/` to focus it unless typing elsewhere;
 * `size="sm"` is the toolbar height.
 */
export function SearchField({ value, onChange, onSubmit, placeholder = 'Search…', autoFocus = false, shortcut = false, debounce = 0, size, ariaLabel, maxlength = 200, class: cls = '' }) {
  const ref = useRef(null);
  const timer = useRef(0);
  const [local, setLocal] = useState(value ?? '');
  useEffect(() => { setLocal(value ?? ''); }, [value]);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!shortcut) return undefined;
    const onKey = (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (typingSomewhere(e.target)) return;
      e.preventDefault();
      ref.current?.focus();
      ref.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcut]);

  const emit = (text) => {
    clearTimeout(timer.current);
    if (debounce > 0) timer.current = setTimeout(() => onChange?.(text), debounce);
    else onChange?.(text);
  };
  const flush = (text) => {
    clearTimeout(timer.current);
    if (text !== value) onChange?.(text);
  };
  const clear = () => {
    setLocal('');
    flush('');
    onSubmit?.('');
    ref.current?.focus();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && local) {
      e.stopPropagation();
      e.preventDefault();
      clear();
    }
  };
  return html`
    <form class=${cx('mcsh-staff-search', size === 'sm' && 'mcsh-staff-search--sm', cls)} role="search"
      onSubmit=${(e) => { e.preventDefault(); flush(local); onSubmit?.(local); }}>
      <${Icon} name="search" size=${size === 'sm' ? 14 : 16} class="mcsh-staff-search__icon" />
      <input
        ref=${ref}
        class=${cx('mcsh-input', 'mcsh-staff-search__input', size === 'sm' && 'mcsh-input--sm')}
        type="search"
        maxlength=${maxlength}
        value=${local}
        placeholder=${placeholder}
        aria-label=${ariaLabel || placeholder}
        autocomplete="off"
        onInput=${(e) => { setLocal(e.target.value); emit(e.target.value); }}
        onKeyDown=${onKeyDown}
      />
      ${local
        ? html`
          <button type="button" class="mcsh-staff-search__clear" aria-label="Clear search" onClick=${clear}>
            <${Icon} name="x" size=${14} />
          </button>
        `
        : shortcut && html`<span class="mcsh-staff-search__kbd" aria-hidden="true"><${Kbd}>/<//></span>`}
    </form>
  `;
}

export function AudienceSwitch() {
  const [audience, setAudience] = useAudience();
  return html`
    <${Segmented}
      ariaLabel="Audience"
      value=${audience}
      onChange=${setAudience}
      options=${AUDIENCES.map((a) => ({ value: a, label: a === 'all' ? 'Everyone' : a === 'paid' ? 'Paying' : 'Free' }))}
    />
  `;
}

/**
 * The row of filters above a list. The children come first, in the order the
 * guide settles (the search field, then the picks). The applied filters
 * follow as chips (`active` = [{ key, label, onRemove }]), with "Clear all"
 * when `onReset` is given, and the count and anything `right` sit at the far
 * end. On a phone the search takes its own row and the rest wraps.
 */
export function Toolbar({ children, active = [], onReset, count, countLabel, right, class: cls = '' }) {
  const applied = (active || []).filter(Boolean);
  const n = countText(count);
  return html`
    <div class=${cx('mcsh-staff-toolbar', cls)}>
      ${children}
      ${applied.length > 0 && html`
        <div class="mcsh-staff-toolbar__chips" aria-label="Applied filters">
          ${applied.map((f, i) => html`
            <span key=${f.key ?? i} class="mcsh-staff-chip">
              <span class="mcsh-staff-chip__text" title=${typeof f.label === 'string' && f.label.length > 24 ? f.label : undefined}>${f.label}</span>
              ${f.onRemove && html`
                <button type="button" class="mcsh-staff-chip__x" aria-label=${`Remove filter ${typeof f.label === 'string' ? f.label : ''}`.trim()} onClick=${f.onRemove}>
                  <${Icon} name="x" size=${10} />
                </button>
              `}
            </span>
          `)}
          ${onReset && html`<${Button} size="sm" variant="quiet" onClick=${onReset}>Clear all<//>`}
        </div>
      `}
      ${(right || n) && html`
        <div class="mcsh-staff-toolbar__right">
          ${n && html`<span class="mcsh-staff-toolbar__count">${n} ${countLabel || (Number(count) === 1 ? 'result' : 'results')}</span>`}
          ${right}
        </div>
      `}
    </div>
  `;
}

// --- data display ---------------------------------------------------------------

const COLS_PREFIX = '_mcsh_staff_cols:';

/** The optional columns a member picked for table `id`, as keys; none when nothing was kept. */
function readColumns(id) {
  if (!id) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(`${COLS_PREFIX}${id}`) || 'null');
    return Array.isArray(raw) ? raw.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** `[picked, toggle(key)]` for a table's optional columns; kept in localStorage when the table has an id. */
function useColumnChoice(id) {
  const [chosen, setChosen] = useState(() => readColumns(id));
  const toggle = (key) => setChosen((prev) => {
    const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
    if (id) {
      try { localStorage.setItem(`${COLS_PREFIX}${id}`, JSON.stringify(next)); } catch { /* private mode */ }
    }
    return next;
  });
  return [chosen, toggle];
}

/** The tables that listen for keys, so only the first one on the page answers. */
const KEY_TABLES = new Set();

/**
 * Whether `me` is the table that answers the keys: the first in the page's
 * order, except that a table the page chose (`keyboard` set, or a
 * `quickView`) outranks one that only listens by default, so a small panel
 * above the main list never takes the keys from it.
 */
function isFirstKeyTable(me) {
  const live = [...KEY_TABLES].filter((t) => t.ref.current?.isConnected);
  const pool = live.some((t) => t.chosen) ? live.filter((t) => t.chosen) : live;
  let first = null;
  for (const t of pool) {
    if (!first || (first.ref.current.compareDocumentPosition(t.ref.current) & Node.DOCUMENT_POSITION_PRECEDING)) first = t;
  }
  return first === me;
}

const TABLE_KEYS = new Set(['j', 'k', 'o', 'x', 'Enter', 'Escape']);

/**
 * One key press for a table. It listens on `document`, so a page that still
 * has its own handler on `window` hears the key afterwards and, if it honors
 * `defaultPrevented`, leaves what the table took to the table.
 */
function handleTableKey(e, me, L, setActive) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !TABLE_KEYS.has(e.key)) return;
  if (typingSomewhere(e.target) || dialogCount() > 0) return;
  if (document.querySelector('[data-staff-popover], .mcsh-pick.is-open')) return;
  if (!isFirstKeyTable(me)) return;
  const { rows, keyOf } = L;
  if (!rows.length) return;
  const at = L.activeKey == null ? -1 : rows.findIndex((r, i) => keyOf(r, i) === L.activeKey);
  const key = e.key;
  if (key === 'Escape') {
    if (at >= 0) setActive(null);
    return;
  }
  if (key === 'j' || key === 'k') {
    e.preventDefault();
    const next = key === 'j' ? Math.min(rows.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1);
    setActive(keyOf(rows[next], next));
    return;
  }
  if (at < 0) return;
  const row = rows[at];
  const href = L.rowHref ? L.rowHref(row) : null;
  if (key === 'x') {
    const tr = me.ref.current?.querySelectorAll('tbody > tr')[at];
    const box = tr?.querySelector('td.is-pick input[type="checkbox"]') || tr?.querySelector('td:first-child input[type="checkbox"]');
    if (box && !box.disabled) {
      e.preventDefault();
      box.click();
    }
    return;
  }
  // A focused link, button or row keeps its own Enter.
  if (key === 'Enter' && e.target !== document.body && e.target.closest?.('a[href], button, summary, tr, [role="button"], [role="menuitem"], [role="tab"]')) return;
  e.preventDefault();
  if (key === 'Enter' && L.quickView && L.peek(row, href)) return;
  if (href) navigate(href);
  else L.onRow?.(row);
}

/** The most columns a table keeps as a table on a phone; wider ones stack. */
const PHONE_SCROLL_COLUMNS = 4;

/** What a cell shows when its column has no `render`: the value, a dash for nothing, Yes/No for a flag. */
function cellText(value) {
  if (value == null || value === '') return html`<span class="mcsh-quiet">—</span>`;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return html`<code class="mcsh-staff-code">${JSON.stringify(value)}</code>`;
  return value;
}

/** A row's name in the first column: a real link when the row has one, truncated at a max width. */
export function RowTitle({ href, children, title, class: cls = '' }) {
  const tip = title ?? (typeof children === 'string' ? children : undefined);
  if (href) return html`<${Link} href=${href} class=${cx('mcsh-staff-row-title', cls)} title=${tip}>${children}<//>`;
  return html`<span class=${cx('mcsh-staff-row-title', cls)} title=${tip}>${children}</span>`;
}

/** The secondary facts under a row's title: id, plan, email. */
export function RowSub({ children, title, mono = false, class: cls = '' }) {
  const tip = title ?? (typeof children === 'string' ? children : undefined);
  return html`<span class=${cx('mcsh-staff-row-sub', mono && 'mcsh-mono', cls)} title=${tip}>${children}</span>`;
}

/**
 * The list's footer: "1–25 of 312" and Previous / Next. Takes `{ offset,
 * limit, total, onPageChange(offset) }`; without a `total` it takes the page's
 * `count` and offers Next while a full page came back (the API answers no
 * total). Renders nothing for one page unless `always`.
 */
export function Pagination({ offset = 0, limit = 25, total, count, onPageChange, onChange, always = false, class: cls = '' }) {
  const go_ = onPageChange || onChange;
  const num = (v, fallback = 0) => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? fallback : n; };
  const per = num(limit, 25) || 25;
  const at = Math.max(0, num(offset));
  const page = Math.floor(at / per) + 1;
  const known = total != null && total !== '';
  const all = known ? num(total) : null;
  const pages = known ? Math.max(1, Math.ceil(all / per)) : null;
  const more = known ? page < pages : num(count) >= per;
  if (!always && at === 0 && !more) return null;
  const rows = known ? all : num(count);
  const from = Math.min(known ? all : at + rows, at + 1);
  const to = known ? Math.min(all, at + per) : at + rows;
  const range = known
    ? (all === 0 ? 'No rows' : `${countText(from)}–${countText(to)} of ${countText(all)}`)
    : (rows > 0 ? `${countText(from)}–${countText(to)}` : `Page ${page}`);
  return html`
    <div class=${cx('mcsh-staff-pagination', cls)}>
      <p class="mcsh-quiet mcsh-xs mcsh-staff-pagination__range">${range}</p>
      <div class="mcsh-staff-pagination__nav">
        <${IconButton} icon="chevron-left" label="Previous page" variant="ghost" disabled=${at === 0} onClick=${() => go_?.(Math.max(0, at - per))} />
        <span class="mcsh-quiet mcsh-xs mcsh-staff-pagination__page">${known ? `${countText(page)} / ${countText(pages)}` : `Page ${countText(page)}`}</span>
        <${IconButton} icon="chevron-right" label="Next page" variant="ghost" disabled=${!more} onClick=${() => go_?.(at + per)} />
      </div>
    </div>
  `;
}

/**
 * The audience switch lives in the shell, not in a list's filters, so a page
 * number kept from the other audience could land past the last row. A list
 * that pages by `offset` calls this to go back to its first page when the
 * audience changes.
 */
export function useFirstPageOnAudience(audience, offset, update) {
  const seen = useRef(audience);
  useEffect(() => {
    if (seen.current === audience) return;
    seen.current = audience;
    if (offset) update({ offset: 0 });
  }, [audience]);
}

/**
 * `columns`: [{ key, label, render(row, index), align, width, hideBelow, hide,
 *              fill, shrink, sortable, sortValue(row), interactive, title, class }]
 *
 * `align: 'num'` is right-aligned tabular numerals; `'right'` / `'center'`
 * as they say. `shrink` hugs the content; `fill` gives one column whatever
 * width the others leave and clips it with an ellipsis, so a long detail never
 * pushes the last column off the edge of the panel. `hideBelow: 'md' | 'lg'`
 * drops a column when the column the table is in is narrow: in the page,
 * `lg` under 1100px of content and `md` under 800px (container queries on
 * the shell's main column, measured inside its padding: a 1440px window with
 * the sidebar open has 1110px); in a dialog or a drawer, whose width is its
 * size, under a 1280px and a 768px viewport. `hide` drops it on a phone.
 *
 * `rowHref(row)` makes a row a real link: an anchor lies over every cell, so
 * middle-click, ctrl-click and the context menu open the row in a new tab,
 * and a plain click routes in-app. A column whose cells hold controls says
 * `interactive: true` and is left uncovered. `onRow(row)` is the click when a
 * row is not a link. Controls inside a cell answer for themselves either way.
 *
 * `sort` = { key, dir, onChange } sorts on the server (the caller reloads);
 * without `onChange`, sortable columns sort the rows on the client. Sortable
 * headers are focusable and take Enter and Space.
 *
 * On a phone a table is one of two things. With more than four columns left
 * once the hidden ones are dropped, each row becomes a stack of labeled facts
 * (`is-stacked`; the stylesheet reads `data-label` off every cell and leads
 * with the row's `RowTitle`; a `pick` first column's page tick, its `label`,
 * moves to a bar above the cards, captioned `pickText` or "Select this
 * page"). With four or fewer it stays a table that scrolls
 * inside its wrap. Its first column is held still (`stickyFirst`), and a
 * headerless `interactive` last column (the row's actions) is held at the
 * right edge. Wider than a phone, a table that has to scroll (in a tablet's
 * column or a half-screen window) holds the same two columns while it does
 * (`data-fade` on the wrap, from `useScrollFade`), and never widens the page.
 *
 * Rows are keyed by position, so a filter or an audience that swaps the whole set
 * changes what each row says and moves none of them; `keyed` keeps a row's
 * element with its `rowKey` for the rare table whose rows hold state of their own.
 * `loading` with no rows yet shows skeleton rows; with rows on screen it dims
 * them while the next set lands. `pagination` takes what `Pagination` takes;
 * `footer` is anything else for the foot. An empty table says `emptyTitle`
 * (or the older `empty`), `emptyBody` and offers `emptyAction`.
 *
 * `keyboard` (on for a table whose rows are links or have a peek; `true` turns
 * it on for one that only has `onRow`, `false` turns it off) lets the first
 * table on a page take `j` and `k` (move the active row, a
 * ring that scrolls into view), Enter (open it: the quick view when the table
 * has one, else the record), `o` (always the record) and `x` (tick it when
 * there is a pick column). Nothing fires while a field has focus, a dialog or
 * a popover is open, or a modifier is held; Escape clears the ring.
 * `quickView` = { kind, idKey = 'id', open } makes a click open the row's
 * peek (`useQuickView`'s `open`, found on its own unless one is given) and
 * keeps `rowHref` for a middle click, a Cmd or Ctrl click and the Open
 * button; a kind the member's role cannot read leaves the row a link.
 * A column with `optional: true` is off until picked in the Columns menu
 * above the table; `columnsId` keeps the pick per table in localStorage.
 */
export function DataTable({
  columns, rows, rowKey = (r) => r?.id, rowHref, onRow, rowClass, loading = false,
  empty, emptyIcon = 'inbox', emptyTitle, emptyBody, emptyAction,
  sort, pagination, footer, compact = false, stickyFirst = true, skeletonRows = 5, stack, rowMenu, menuLabel, keyed = false,
  keyboard, quickView, columnsId, class: cls = '',
}) {
  const items = Array.isArray(rows) ? rows : [];
  const optionalCols = (columns || []).filter((c) => c && c.optional);
  const [chosenCols, toggleCol] = useColumnChoice(columnsId);
  // `rowMenu(row)` returns the items of the trailing, headerless ⋯ column the
  // guide puts last on every list, so pages stop hand-writing that column.
  const cols = (columns || []).filter((c) => c && (!c.optional || chosenCols.includes(c.key))).concat(rowMenu ? [{
    key: '__menu',
    label: '',
    srLabel: 'Actions',
    interactive: true,
    shrink: true,
    render: (row) => {
      const menuItems = (rowMenu(row) || []).filter(Boolean);
      return menuItems.length ? html`<${Menu} ariaLabel=${menuLabel ? menuLabel(row) : 'Actions'} items=${menuItems} />` : '';
    },
  }] : []);

  // `data-fade` on the wrap while there is more table than box: the
  // stylesheet holds the first column (and a headerless actions column)
  // still only then, so a table that fits keeps its plain cells.
  const wrapRef = useRef(null);
  useScrollFade(wrapRef, [items.length, cols.length, loading]);

  const [localSort, setLocalSort] = useState(null);
  const serverSort = Boolean(sort && typeof sort.onChange === 'function');
  const activeSort = serverSort ? sort : (localSort || (sort ? { key: sort.key, dir: sort.dir } : null));
  const anySortable = cols.some((c) => c.sortable);
  const canSort = (col) => Boolean(col.sortable) || (serverSort && !anySortable);

  const sorted = useMemo(() => {
    if (serverSort || !activeSort?.key) return items;
    const col = cols.find((c) => c.key === activeSort.key);
    if (!col) return items;
    const getter = typeof col.sortValue === 'function' ? col.sortValue : (row) => row?.[col.key];
    const dir = activeSort.dir === 'desc' ? -1 : 1;
    return [...items].sort((a, b) => {
      const av = getter(a);
      const bv = getter(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }, [items, activeSort?.key, activeSort?.dir, serverSort]);

  const toggleSort = (col) => {
    if (!canSort(col)) return;
    const next = activeSort?.key === col.key && activeSort?.dir === 'asc' ? 'desc' : 'asc';
    if (serverSort) sort.onChange(col.key, next);
    else setLocalSort({ key: col.key, dir: next });
  };

  // The keys and the peek. The latest rows and hrefs travel in a ref, so one
  // listener serves every render and a table never re-binds on a reload.
  // A table whose rows are records (`rowHref`, or a peek) listens by default; one with only `onRow` says so with `keyboard`.
  const keysOn = keyboard === true || (keyboard !== false && Boolean(rowHref || quickView));
  const [activeKey, setActiveKey] = useState(null);
  const keyOf = (row, i) => rowKey(row, i) ?? i;
  const peek = (row, href) => {
    if (!quickView) return false;
    const openPeek = quickView.open || currentQuickOpener();
    const id = row?.[quickView.idKey || 'id'];
    if (!openPeek || id == null || id === '') return false;
    return openPeek(quickView.kind, id, { href: href || undefined, row }) !== false;
  };
  const live = useRef(null);
  live.current = { rows: sorted, rowHref, onRow, quickView, peek, activeKey, keyOf };
  const self = useRef({ ref: wrapRef, chosen: false });
  self.current.chosen = keyboard === true || (keyboard !== false && Boolean(quickView));
  useEffect(() => {
    if (!keysOn) return undefined;
    const me = self.current;
    KEY_TABLES.add(me);
    const onKey = (e) => handleTableKey(e, me, live.current, setActiveKey);
    document.addEventListener('keydown', onKey);
    return () => {
      KEY_TABLES.delete(me);
      document.removeEventListener('keydown', onKey);
    };
  }, [keysOn]);
  useEffect(() => {
    if (activeKey == null) return;
    const el = wrapRef.current?.querySelector('tbody > tr.is-active');
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [activeKey]);

  const foot = (pagination || footer) && html`
    <div class="mcsh-staff-table-foot">
      <div class="mcsh-staff-table-foot__note">${footer}</div>
      ${pagination && html`<${Pagination} ...${pagination} />`}
    </div>
  `;

  const tools = optionalCols.length > 0 && html`
    <div class="mcsh-staff-table-tools">
      <${Menu} label="Columns" icon="sliders" variant="ghost" ariaLabel="Choose columns" items=${[
        { heading: 'Show columns' },
        ...optionalCols.map((c) => ({
          label: c.labelText || (typeof c.label === 'string' && c.label) || humanize(c.key),
          checked: chosenCols.includes(c.key),
          keepOpen: true,
          onClick: () => toggleCol(c.key),
        })),
      ]} />
    </div>
  `;
  // The Columns row is there whatever the table holds (rows, skeleton or the empty state), so a filter that
  // empties the list moves nothing above it.
  const hosted = (node) => (tools ? html`<div class="mcsh-staff-table-host">${tools}${node}</div>` : node);

  if (loading && !items.length) {
    return hosted(html`
      <div class="mcsh-staff-table-skel" aria-busy="true">
        <${SkeletonRows} rows=${skeletonRows} height=${compact ? '2.25rem' : '2.75rem'} panel=${false} />
      </div>
    `);
  }
  if (!items.length) {
    const state = html`<${EmptyState} icon=${emptyIcon} title=${emptyTitle || empty || 'Nothing here'} body=${emptyBody} action=${emptyAction} />`;
    if (!foot) return hosted(state);
    return hosted(html`<div class=${cx('mcsh-staff-table-wrap', 'is-empty', cls)}>${state}${foot}</div>`);
  }

  const clickable = Boolean(rowHref || onRow || quickView);
  // `stack` decides the phone layout outright, so a role-conditional column
  // cannot flip a table between cards and a scroll box; otherwise the count rules.
  const stacked = typeof stack === 'boolean' ? stack : cols.filter((c) => !c.hide && !c.hideBelow).length > PHONE_SCROLL_COLUMNS;
  const colClass = (c) => cx(
    c.hideBelow && `mcsh-staff-hide-${c.hideBelow}`,
    c.hide && 'is-phone-hidden',
    c.fill && 'mcsh-staff-td--fill',
    c.shrink && 'is-shrink',
    c.align === 'right' && 'is-right',
    c.align === 'center' && 'is-center',
    c.align === 'num' && 'is-num',
    c.interactive && !c.label && 'is-actions',
    c.tight && 'is-tight',
    c.pick && 'is-pick',
    c.class,
  );
  const widthVar = (c) => (c.width ? `--staff-col-w:${typeof c.width === 'number' ? `${c.width}px` : c.width}` : undefined);
  // A stacked phone layout clips the header row, and with it a page tick in
  // the first column's label; the bar shows that tick above the cards, and
  // the stylesheet hides the header's copy while it does.
  const pickHead = stacked && cols[0]?.pick && cols[0].label && typeof cols[0].label !== 'string' ? cols[0] : null;

  const open = (e, row, href) => {
    if (e.defaultPrevented) return;
    if (e.target.closest('a[href], button, input, select, textarea, label, [role="button"], [role="menu"], td.is-interactive')) return;
    if (href) {
      if (e.button != null && e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        window.open(href, '_blank', 'noopener');
        return;
      }
      if (peek(row, href)) return;
      navigate(href);
    } else if (!peek(row, null)) onRow?.(row);
  };
  // The anchor over a covered cell: a plain click peeks (or routes when the
  // role has no peek), a modified click is the browser's own new tab.
  const coverClick = (row, href) => {
    if (!quickView) return go(href);
    return (e) => {
      if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1)) return;
      e.preventDefault();
      if (!peek(row, href)) navigate(href);
    };
  };

  const table = html`
    <div ref=${wrapRef} class=${cx('mcsh-table-wrap', 'mcsh-staff-table-wrap', stacked && 'is-stacked', compact && 'is-compact', stickyFirst && 'is-sticky', loading && 'is-refreshing', cls)} aria-busy=${loading ? 'true' : undefined}>
      ${pickHead && html`
        <div class="mcsh-staff-table-pickbar">
          <span class="mcsh-quiet mcsh-xs" aria-hidden="true" onClick=${(e) => e.currentTarget.parentElement?.querySelector('input[type="checkbox"]')?.click()}>${pickHead.pickText || 'Select this page'}</span>
          ${pickHead.label}
        </div>
      `}
      <table class=${cx('mcsh-table', 'mcsh-staff-table', clickable && 'is-clickable')}>
        <thead>
          <tr>
            ${cols.map((c) => {
              const sortable = canSort(c);
              const isSorted = sortable && activeSort?.key === c.key;
              // A header with no label still names its cells for a screen reader. The name
              // is an attribute: hidden text in the cell is placed against the panel, outside
              // the table's scroll box, and widens the page on a phone.
              const unnamed = c.label ? undefined : c.srLabel || (c.pick ? 'Select' : humanize(c.key));
              return html`
                <th key=${c.key} scope="col"
                  class=${cx(colClass(c), sortable && 'is-sortable', isSorted && 'is-sorted')}
                  style=${widthVar(c)}
                  tabindex=${sortable ? 0 : undefined}
                  aria-sort=${isSorted ? (activeSort.dir === 'desc' ? 'descending' : 'ascending') : undefined}
                  aria-label=${unnamed}
                  title=${c.title || undefined}
                  onClick=${sortable ? () => toggleSort(c) : undefined}
                  onKeyDown=${sortable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSort(c); } } : undefined}
                >
                  ${c.label}
                  ${sortable && html`<span class="mcsh-staff-sort" aria-hidden="true"><${Icon} name=${isSorted ? (activeSort.dir === 'desc' ? 'chevron-down' : 'chevron-up') : 'chevrons-up-down'} size=${12} /></span>`}
                </th>
              `;
            })}
          </tr>
        </thead>
        <tbody>
          ${sorted.map((row, index) => {
            const href = rowHref ? rowHref(row) : null;
            return html`
              <tr
                key=${keyed ? (rowKey(row, index) ?? index) : index}
                class=${cx(href && 'is-link', activeKey != null && keyOf(row, index) === activeKey && 'is-active', rowClass ? rowClass(row, index) : undefined) || undefined}
                tabindex=${clickable ? 0 : undefined}
                onClick=${clickable ? (e) => open(e, row, href) : undefined}
                onKeyDown=${clickable ? (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) open(e, row, href); } : undefined}
                onMouseEnter=${href ? () => prefetchRoute(href) : undefined}
              >
                ${cols.map((c) => {
                  const covered = Boolean(href) && !c.interactive;
                  return html`
                    <td key=${c.key}
                      class=${cx(colClass(c), covered && 'is-covered', c.interactive && 'is-interactive') || undefined}
                      data-label=${c.labelText || (typeof c.label === 'string' && c.label ? c.label : undefined)}
                    >
                      ${covered && html`<a class="mcsh-staff-row-link" href=${href} tabindex="-1" aria-hidden="true" onClick=${coverClick(row, href)}></a>`}
                      ${c.render ? c.render(row, index) : cellText(row?.[c.key])}
                    </td>
                  `;
                })}
              </tr>
            `;
          })}
        </tbody>
      </table>
      ${foot}
    </div>
  `;
  return hosted(table);
}

/** "Is this broken or just empty?" `title` answers; `body` says what to do; `action` does it. */
export function EmptyState({ icon = 'inbox', title, body, action, compact = false, class: cls = '' }) {
  return html`
    <div class=${cx('mcsh-empty', 'mcsh-staff-empty', compact && 'mcsh-staff-empty--compact', cls)}>
      ${iconNode(icon, compact ? 20 : 26)}
      <h3>${title}</h3>
      ${body && html`<p>${body}</p>`}
      ${action && html`<div class="mcsh-staff-empty__action">${action}</div>`}
    </div>
  `;
}

/**
 * Label/value pairs. `items` = [{ label, value, mono, copy, help }]: `mono`
 * sets the value in the monospace face, `copy` adds a copy control (`true`
 * copies the value; a string copies that instead), `help` is a HelpTip on the
 * label. `cols` 1–4 on a desk (three and four fold to one on a phone);
 * `layout="rows"` is one pair a line with the label in its own column;
 * `truncate` keeps every value to one line with the full text as `title`.
 */
export function Facts({ items, cols = 2, layout = 'grid', truncate = false, class: cls = '' }) {
  return html`
    <dl class=${cx('mcsh-staff-facts', layout === 'rows' && 'mcsh-staff-facts--rows', truncate && 'is-truncate', cls)} style=${`--staff-fact-cols:${Number(cols) || 2}`}>
      ${(items || []).filter(Boolean).map((item, i) => {
        const shown = item.value == null || item.value === '' ? html`<span class="mcsh-quiet">—</span>` : item.value;
        const text = typeof item.value === 'string' || typeof item.value === 'number' ? String(item.value) : null;
        const copyValue = item.copy === true ? text : (typeof item.copy === 'string' ? item.copy : null);
        return html`
          <div key=${typeof item.label === 'string' ? item.label : i} class="mcsh-staff-fact">
            <dt>${item.label}${item.help && html`<${HelpTip} text=${item.help} />`}</dt>
            <dd class=${cx(item.mono && 'mcsh-mono', copyValue && 'has-copy')} title=${item.title ?? text ?? undefined}>
              ${copyValue
                ? html`<span class="mcsh-staff-fact__value">${shown}</span><${CopyButton} value=${copyValue} label=${`Copy ${typeof item.label === 'string' ? item.label.toLowerCase() : 'value'}`} />`
                : shown}
            </dd>
          </div>
        `;
      })}
    </dl>
  `;
}

export function Inline({ children, end = false, class: cls = '' }) {
  return html`<div class=${cx('mcsh-staff-inline', end && 'mcsh-staff-inline--end', cls)}>${children}</div>`;
}

// --- forms ---------------------------------------------------------------------------

/**
 * A label, its control and the one line under it. The control gets the
 * label's `id` (given or generated) and `aria-invalid` when `error` is set;
 * `hint` is the sentence a field needs, `help` the paragraph it does not need
 * on screen; `required` marks the label, `optional` says so.
 */
export function Field({ label: text, hint, error, help, required = false, optional = false, children, id, class: cls = '' }) {
  const auto = useId();
  const fieldId = id || auto;
  const noteId = `${fieldId}-note`;
  let wired = false;
  const kids = toChildArray(children).map((child) => {
    if (wired || !child || typeof child !== 'object' || !child.props) return child;
    wired = true;
    const extra = { id: child.props.id ?? fieldId };
    if (error) extra['aria-invalid'] = 'true';
    if (error || hint) extra['aria-describedby'] = child.props['aria-describedby'] ?? noteId;
    return cloneElement(child, extra);
  });
  return html`
    <div class=${cx('mcsh-field', 'mcsh-staff-field', error && 'is-invalid', cls)}>
      ${text && html`
        <label class="mcsh-label mcsh-staff-field__label" for=${fieldId}>
          ${text}
          ${required && html`<span class="mcsh-staff-field__req" aria-hidden="true">*</span>`}
          ${optional && !required && html`<span class="mcsh-staff-field__opt">optional</span>`}
          ${help && html`<${HelpTip} text=${help} />`}
        </label>
      `}
      ${kids}
      ${error
        ? html`<p id=${noteId} class="mcsh-error-text" role="alert">${error}</p>`
        : hint && html`<p id=${noteId} class="mcsh-hint">${hint}</p>`}
    </div>
  `;
}

/** A `Select` bound to a value with the console's short label style. */
export function PickField({ id, label: text, value, options, onChange, hint, error, help, disabled = false, placeholder, size, class: cls = '' }) {
  return html`
    <${Field} id=${id} label=${text} hint=${hint} error=${error} help=${help} class=${cls}>
      <${Select} value=${value} options=${options} onChange=${onChange} disabled=${disabled} placeholder=${placeholder} class=${size === 'sm' ? 'mcsh-staff-pick' : undefined} />
    <//>
  `;
}

/**
 * One option in a radio-style choice: an icon, a title, a line of body copy
 * and a check. The refund decision was the first; every "pick one of these"
 * form in the console uses it.
 */
export function ChoiceCard({ on, disabled, icon, title, body, onPick, tone = '' }) {
  return html`
    <button
      type="button"
      role="radio"
      aria-checked=${on}
      disabled=${disabled}
      class=${cx('mcsh-staff-choice', on && 'is-on', tone && `mcsh-staff-choice--${tone}`)}
      onClick=${onPick}
    >
      <span class="mcsh-staff-choice__mark">${iconNode(icon, 16)}</span>
      <span class="mcsh-staff-choice__copy">
        <strong>${title}</strong>
        ${body && html`<span>${body}</span>`}
      </span>
      <span class="mcsh-staff-choice__check"><${Icon} name="check" size=${14} /></span>
    </button>
  `;
}

const CALLOUTS = {
  info: { cls: 'mcsh-alert--info', icon: 'info' },
  warn: { cls: 'mcsh-alert--warn', icon: 'alert-triangle' },
  danger: { cls: 'mcsh-alert--error', icon: 'alert-triangle' },
  accent: { cls: 'mcsh-alert--ok', icon: 'check-circle' },
  muted: { cls: 'mcsh-staff-callout--muted', icon: 'info' },
};
const CALLOUT_ALIAS = { error: 'danger', warning: 'warn', ok: 'accent', success: 'accent', neutral: 'muted' };

/**
 * A line the page needs a person to read now, such as an unverified email,
 * an unpaid invoice or a ticket waiting, with the one action that answers it.
 * `tone` info · warn · danger · accent · muted; `icon={false}` drops the icon;
 * `compact` for one inside a panel body.
 */
export function Callout({ tone = 'info', icon, title, children, actions, compact = false, class: cls = '' }) {
  const t = CALLOUTS[CALLOUT_ALIAS[tone] || tone] ? (CALLOUT_ALIAS[tone] || tone) : 'info';
  const spec = CALLOUTS[t];
  return html`
    <div class=${cx('mcsh-alert', spec.cls, 'mcsh-staff-callout', `mcsh-staff-callout--${t}`, compact && 'is-compact', cls)} role=${t === 'danger' ? 'alert' : undefined}>
      ${icon !== false && iconNode(icon || spec.icon, 16)}
      <div class="mcsh-staff-callout__copy">
        ${title && html`<strong class="mcsh-staff-callout__title">${title}</strong>`}
        ${children != null && children !== false && html`<div class="mcsh-staff-callout__body">${children}</div>`}
      </div>
      ${actions && html`<div class="mcsh-staff-callout__actions">${actions}</div>`}
    </div>
  `;
}

/** The destructive actions of a record, at the bottom of its Account or Settings tab. */
export function DangerZone({ title = 'Danger zone', description, children, class: cls = '' }) {
  return html`
    <section class=${cx('mcsh-panel', 'mcsh-panel--danger', 'mcsh-staff-dangerzone', cls)}>
      <div class="mcsh-panel__head">
        <div class="mcsh-staff-panel__copy">
          <span class="mcsh-panel__title"><${Icon} name="alert-triangle" size=${16} />${title}</span>
          ${description && html`<p class="mcsh-quiet mcsh-xs mcsh-mt-sm">${description}</p>`}
        </div>
      </div>
      <div class="mcsh-panel__body mcsh-panel__body--flush">${children}</div>
    </section>
  `;
}

/** One destructive action: what it does on the left, the button that does it on the right. */
export function DangerRow({ title, description, action, children }) {
  return html`
    <div class="mcsh-staff-danger-row">
      <div class="mcsh-staff-danger-row__copy">
        <strong>${title}</strong>
        ${description && html`<p class="mcsh-quiet mcsh-sm">${description}</p>`}
      </div>
      <div class="mcsh-staff-danger-row__action">${action || children}</div>
    </div>
  `;
}

/**
 * In-page tab strip, keyed on `?tab=` so a tab survives a reload and can be
 * linked to, as on the server panel. Written with
 * `replaceState`, keeping the router's own history state, so Back does not
 * step through tabs and the router's index survives.
 */
export function useTab(tabs, fallback) {
  const read = () => {
    const raw = new URLSearchParams(window.location.search).get('tab');
    return tabs.some((t) => t.key === raw) ? raw : fallback;
  };
  const [tab, setTabState] = useState(read);
  useEffect(() => {
    const onPop = () => setTabState(read());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const setTab = (next) => {
    const url = new URL(window.location.href);
    if (next === fallback) url.searchParams.delete('tab');
    else url.searchParams.set('tab', next);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    setTabState(next);
  };
  return [tab, setTab];
}

/**
 * The tab strip: [{ key, label, icon, count, title, disabled }]. One Tab
 * stop; the arrows move and select. Scrolls in one row on a phone with a
 * faded edge on the side that holds more. `right` sits at the far end.
 */
export function Tabs({ tabs, value, onChange, right, ariaLabel, class: cls = '' }) {
  const ref = useRef(null);
  const list = (tabs || []).filter(Boolean);
  const shape = list.map((t) => `${t.key}:${t.count ?? ''}`).join('|');
  useScrollFade(ref, [shape, value]);
  const anySelected = list.some((t) => t.key === value);
  useEffect(() => {
    // The selected tab is brought into view when the strip is narrower than its tabs.
    // Tabs and counts that arrive after the first paint (a role's tabs, a summary's
    // counts) widen the strip, so it is revealed again when they change.
    revealInStrip(ref.current, ref.current?.querySelector('[role="tab"][aria-selected="true"]'));
  }, [value, shape]);
  return html`
    <div ref=${ref} class=${cx('mcsh-staff-tabs', cls)} role="tablist" aria-label=${ariaLabel} onKeyDown=${onTablistKeyDown}>
      ${list.map((t, i) => {
        const on = value === t.key;
        return html`
          <button
            type="button"
            key=${t.key}
            role="tab"
            aria-selected=${on ? 'true' : 'false'}
            tabindex=${tablistIndex(on, i, anySelected)}
            disabled=${t.disabled}
            title=${t.title}
            class=${cx('mcsh-staff-tab', on && 'is-on')}
            onClick=${() => onChange(t.key)}
          >
            ${iconNode(t.icon, 14)}
            ${t.label}
            ${t.count != null && html`<span class="mcsh-staff-tab__n">${typeof t.count === 'number' ? countText(t.count) : t.count}</span>`}
          </button>
        `;
      })}
      ${right && html`<div class="mcsh-staff-tabs__right">${right}</div>`}
    </div>
  `;
}

// --- charts ---------------------------------------------------------------------------
//
// Inline SVG, no library: a bar per day and a sparkline. Enough for the
// insight page to show a shape; anything finer belongs in a real tool.

/**
 * `values`: numbers per period; `labels`: one per value (shown on hover).
 * `compare`: the same periods of the range before, drawn as a hairline mark
 * across each bar at the height it would have had, and named in the hover.
 */
export function Bars({ values = [], labels = [], height = 72, tone = 'accent', format = (v) => String(v), compare }) {
  const nums = values.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0));
  const marks = Array.isArray(compare) ? compare.map((v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))) : [];
  const max = Math.max(1, ...nums, ...marks.filter((v) => v != null));
  const n = Math.max(1, nums.length);
  const w = 100 / n;
  const top = height - 4;
  return html`
    <svg class=${`mcsh-staff-bars mcsh-staff-bars--${tone}`} viewBox=${`0 0 100 ${height}`} preserveAspectRatio="none" role="img" aria-label=${`${nums.length} periods, peak ${format(max)}${marks.some((v) => v != null) ? ', with the range before marked' : ''}`}>
      ${nums.map((v, i) => {
        const h = Math.max(v > 0 ? 1.5 : 0, (v / max) * top);
        const before = marks[i];
        return html`<rect key=${i} x=${(i * w + w * 0.15).toFixed(2)} y=${(height - h).toFixed(2)} width=${(w * 0.7).toFixed(2)} height=${h.toFixed(2)} rx="0.6"><title>${labels[i] ? `${labels[i]}: ` : ''}${format(v)}${before != null ? ` (before: ${format(before)})` : ''}</title></rect>`;
      })}
      ${marks.map((v, i) => (v == null || i >= nums.length ? null : html`<rect key=${`m${i}`} class="mcsh-staff-bars__mark" x=${(i * w + w * 0.05).toFixed(2)} y=${(height - 1 - Math.max(0, (v / max) * top)).toFixed(2)} width=${(w * 0.9).toFixed(2)} height="1" />`))}
    </svg>
  `;
}

export function Sparkline({ values = [], height = 40, tone = 'accent' }) {
  const nums = values.map((v) => Number(v) || 0);
  if (nums.length < 2) return html`<svg class="mcsh-staff-spark" viewBox=${`0 0 100 ${height}`}></svg>`;
  const max = Math.max(1, ...nums);
  const step = 100 / (nums.length - 1);
  const points = nums.map((v, i) => `${(i * step).toFixed(2)},${(height - 2 - (v / max) * (height - 4)).toFixed(2)}`).join(' ');
  return html`
    <svg class=${`mcsh-staff-spark mcsh-staff-spark--${tone}`} viewBox=${`0 0 100 ${height}`} preserveAspectRatio="none" role="img" aria-label=${`trend over ${nums.length} periods`}>
      <polyline fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" points=${points} />
    </svg>
  `;
}

// --- bulk runs ------------------------------------------------------------------------
//
// A bulk bar acts on the rows a member ticked, one page at a time. A bulk run
// (`staff/abuse/bulk-runs`) takes the list's filter instead and works through
// every match in the background, so the kit has the two parts every list
// needs for it: the offer to select every match, and the progress of a run.

/**
 * Inside a bulk bar, once every row on the page is ticked: the offer to
 * select every row the list's filter matches. `total` is the list's count
 * (unknown for the fleet until a preview answers, so the label drops the
 * number); nothing shows when the page already holds every match. `all`
 * means the selection is now the filter, not ids: the control says so and
 * offers the way back to the page. `reason` replaces the offer with the
 * sentence that says why the filter cannot drive a run.
 */
export function SelectAllMatching({ pageCount = 0, total, all = false, noun = 'row', nouns, loading = false, reason, onSelectAll, onSelectPage }) {
  const many = nouns || `${noun}s`;
  const known = total != null && total !== '' && Number.isFinite(Number(total));
  if (all) {
    return html`
      <span class="mcsh-staff-inline">
        <strong>${known ? `All ${countText(total)} matching ${Number(total) === 1 ? noun : many} selected` : `Every matching ${noun} selected`}</strong>
        ${onSelectPage && html`<${Button} size="sm" variant="quiet" onClick=${onSelectPage}>Select this page only<//>`}
      </span>
    `;
  }
  if (known && Number(total) <= Number(pageCount)) return null;
  if (reason) return html`<span class="mcsh-quiet mcsh-xs">${reason}</span>`;
  return html`
    <${Button} size="sm" variant="outline" icon="check-square" loading=${loading} onClick=${onSelectAll}>
      ${known ? `Select all ${countText(total)} matching ${many}` : `Select every matching ${noun}`}
    <//>
  `;
}

const RUN_LIVE = new Set(['queued', 'running']);
/** How often an open progress panel asks after its run. */
export const BULK_RUN_POLL_MS = 3000;

/** Whether a run has not finished yet: queued or running. */
export function bulkRunLive(run) {
  return RUN_LIVE.has(String(run?.status || ''));
}

const RUN_VERB = { suspend: 'Suspend', unsuspend: 'Unsuspend', terminate: 'Terminate', ban: 'Ban', pause: 'Pause' };

/** "Ban 9,876 customers", "Pause the owners of 12 servers": what a run does, as its title. */
export function bulkRunTitle(run) {
  const n = Number(run?.total) || 0;
  const verb = RUN_VERB[run?.action] || humanize(run?.action || 'act on');
  if (run?.target === 'servers') {
    const servers = `${countText(n)} server${n === 1 ? '' : 's'}`;
    return run?.action === 'ban' || run?.action === 'pause' ? `${verb} the owners of ${servers}` : `${verb} ${servers}`;
  }
  return `${verb} ${countText(n)} customer${n === 1 ? '' : 's'}`;
}

const FILTER_WORDS = {
  q: (v) => `“${v}”`,
  status_filter: (v) => `Status: ${humanize(v)}`,
  status: (v) => `Status: ${v === 'all' ? 'every status' : humanize(v)}`,
  tag: (v) => `Label: ${v}`,
  audience: (v) => `Audience: ${v === 'paid' ? 'paying' : v === 'free' ? 'free tier' : v}`,
  email_domain: (v) => `Email domain: ${v}`,
  created_after: (v) => `From ${v}`,
  created_before: (v) => `To ${v}`,
  discord: (v) => (v === 'linked' ? 'Discord linked' : v === 'unlinked' ? 'No Discord' : `Discord: ${v}`),
  pattern_id: (v) => `Pattern #${v}`,
  node_id: (v) => `Node #${v}`,
  customer_id: (v) => `Customer #${v}`,
  name: (v) => `Name: ${v}`,
  owner: (v) => `Owner: ${v}`,
  software: (v) => `Software: ${v}`,
};

/**
 * A run's filter in words, the way the list's chips read: "Email domain:
 * whateverbro.com · No Discord". `pattern` is the run's `pattern` block (or
 * its value), so a pattern reads by its value wherever the caller knows it:
 * "Pattern: whateverbro.com" rather than "Pattern #7".
 */
export function describeRunFilter(filter, { pattern = null } = {}) {
  if (!filter || typeof filter !== 'object') return '';
  const value = typeof pattern === 'string' ? pattern : pattern?.value;
  return Object.entries(filter)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => {
      if (k === 'pattern_id' && value) return `Pattern: ${value}`;
      return FILTER_WORDS[k] ? FILTER_WORDS[k](String(v)) : `${humanize(k)}: ${v}`;
    })
    .join(' · ');
}

/** Whether a rule's end date has passed. An ended block no longer applies, though its pattern still reads blocked. */
export function ruleEnded(rule, now = Date.now()) {
  const end = rule?.expires_at ? toDate(rule.expires_at)?.getTime() : null;
  return end != null && Number.isFinite(end) && end <= now;
}

/**
 * One run, kept fresh: asks `staff/abuse/bulk-runs/{uuid}` every `interval`
 * ms while the run is queued or running, skips a tick while the tab is
 * hidden, and stops when the run finishes or the component unmounts.
 * `initial` is the row the caller already holds (the answer that started
 * it, or a history row), shown until the first answer. `cancel()` stops the
 * run and answers the row the API sends back.
 */
export function useBulkRun(uuid, initial = null, { interval = BULK_RUN_POLL_MS } = {}) {
  const [run, setRun] = useState(initial);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => {
    if (!uuid) return undefined;
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState !== 'hidden') {
        try {
          const next = await staffApi.get(`staff/abuse/bulk-runs/${encodeURIComponent(uuid)}`);
          if (stopped) return;
          setRun(next);
          setError('');
          if (!bulkRunLive(next)) return;
        } catch (err) {
          if (!stopped) setError(describe(err));
        }
      }
      if (!stopped) timer = setTimeout(tick, interval);
    };
    // A finished run needs no polling; anything else is asked at once and then on the interval.
    if (initial && !bulkRunLive(initial)) return undefined;
    timer = setTimeout(tick, initial ? interval : 0);
    return () => { stopped = true; clearTimeout(timer); };
  }, [uuid, interval]);
  const cancel = async () => {
    const next = await staffApi.post(`staff/abuse/bulk-runs/${encodeURIComponent(uuid)}/cancel`);
    if (alive.current && next) setRun(next);
    return next;
  };
  return { run, error, cancel };
}

/**
 * What a run has done so far: its status, a bar of processed against total,
 * the applied and skipped counts and what it was asked to do. The last
 * error of a failed run shows under it. Display only; `useBulkRun` keeps
 * the row fresh and `BulkRunModal` puts the two together.
 */
export function BulkRunProgress({ run, error = '' }) {
  if (!run) return html`<${SkeletonRows} rows=${3} height="2.25rem" panel=${false} />`;
  const total = Number(run.total) || 0;
  const processed = Math.min(total, Number(run.processed) || 0);
  const tone = run.status === 'failed' ? 'danger' : run.status === 'cancelled' ? 'warn' : 'accent';
  const facts = [
    { label: 'Applied', value: countText(Number(run.applied) || 0) },
    { label: 'Skipped', value: countText(Number(run.skipped) || 0), help: 'Rows the action did not change: already in that state, gone since the run started, or refused one by one.' },
    { label: 'Reason', value: run.reason || '' },
    { label: 'Filter', value: describeRunFilter(run.filter, { pattern: run.pattern }) },
    { label: 'Started', value: run.started_at ? whenOf(run.started_at) : (run.status === 'queued' ? 'Waiting for the next minute' : '') },
    { label: 'Finished', value: run.finished_at ? whenOf(run.finished_at) : '' },
    { label: 'Tickets', value: run.open_ticket ? 'One per customer' : 'None' },
    { label: 'Emails', value: run.notify_customer ? 'Cancellation email' : 'None' },
    run.delete_after_days ? { label: 'Deletion', value: `After ${run.delete_after_days} days` } : null,
  ];
  return html`
    <div class="mcsh-stack">
      <div class="mcsh-staff-inline">
        <${StatusPill} status=${run.status} />
        <span class="mcsh-sm">${countText(processed)} of ${countText(total)} processed</span>
        <span class="mcsh-quiet mcsh-xs">${countText(Number(run.applied) || 0)} applied · ${countText(Number(run.skipped) || 0)} skipped</span>
      </div>
      <${Meter} value=${processed} max=${total || 1} tone=${tone} label="Processed" />
      ${run.status === 'failed' && html`<${Callout} tone="danger" title="The run stopped before the end" compact>${run.last_error || 'The worker gave no reason. What it already did stays done.'}<//>`}
      ${error && html`<${LoadError} message=${`Could not refresh the run · ${error}`} />`}
      <${Facts} cols=${2} items=${facts} />
    </div>
  `;
}

/**
 * A run in a dialog: `BulkRunProgress` kept fresh by `useBulkRun`, with
 * Cancel run… while it is queued or running (`canCancel`, Tier 3 support
 * and up) and Close. `onChange(run)` hears each new state, so the list
 * behind can reload once the run finishes.
 */
export function BulkRunModal({ uuid, run: initial = null, canCancel = true, onClose, onChange }) {
  const { run, error, cancel } = useBulkRun(uuid, initial);
  const { confirm, modal } = useStaffConfirm();
  const [stopping, setStopping] = useState(false);
  const live = bulkRunLive(run);
  const title = run ? bulkRunTitle(run) : 'Bulk run';
  useEffect(() => { if (run) onChange?.(run); }, [run?.status, run?.processed]);
  const stop = async () => {
    const ok = await confirm({
      title: `Cancel “${title}”?`,
      body: html`<p>The run stops before its next 100. What it already did stays done: ${countText(Number(run?.processed) || 0)} of ${countText(Number(run?.total) || 0)} so far.</p>`,
      confirmLabel: 'Cancel run',
      cancelLabel: 'Keep running',
      danger: true,
      icon: 'x-circle',
    });
    if (!ok) return;
    setStopping(true);
    try {
      const next = await cancel();
      showToast(`${title} canceled at ${countText(Number(next?.processed) || 0)} of ${countText(Number(next?.total) || 0)}`);
    } catch (err) {
      showToast(`Could not cancel “${title}” · ${describe(err)}`, 'error');
    } finally {
      setStopping(false);
    }
  };
  return html`
    <${StaffModal} title=${title} subtitle=${run?.created_at ? `Started ${whenOf(run.created_at)}` : undefined} icon="layers" size="md" onClose=${onClose}
      footer=${html`
        ${live && canCancel && html`<${Button} variant="danger" icon="x-circle" loading=${stopping} onClick=${stop}>Cancel run…<//>`}
        <${Button} onClick=${onClose} data-autofocus="true">Close<//>
      `}>
      <${BulkRunProgress} run=${run} error=${error} />
      ${modal}
    <//>
  `;
}
// --- departments ------------------------------------------------------------------

let departmentsCache = null;
let departmentsPromise = null;

/**
 * Support departments (slug, name, SLA) from `chat/staff/departments`, loaded
 * once per session. Tickets carry only the slug; every place that shows one
 * goes through `departmentName` so staff read "Billing", not `billing`.
 */
export function fetchDepartments({ force = false } = {}) {
  if (departmentsCache && !force) return Promise.resolve(departmentsCache);
  if (!departmentsPromise) {
    departmentsPromise = staffApi.get('chat/staff/departments')
      .then((rows) => {
        departmentsCache = Array.isArray(rows) ? rows : [];
        return departmentsCache;
      })
      .catch(() => departmentsCache || [])
      .finally(() => { departmentsPromise = null; });
  }
  return departmentsPromise;
}

export function useDepartments() {
  const [rows, setRows] = useState(departmentsCache || []);
  useEffect(() => {
    let alive = true;
    fetchDepartments().then((list) => { if (alive) setRows(list); });
    return () => { alive = false; };
  }, []);
  return rows;
}

export function departmentName(slug, departments = departmentsCache || []) {
  if (!slug) return '';
  const found = departments.find((d) => d.slug === slug);
  if (found?.name) return found.name;
  return humanize(slug);
}

/** `[{ value, label }]` for a `Select`; keeps an unknown current slug selectable. */
export function departmentOptions(departments, current) {
  const options = departments.map((d) => ({ value: d.slug, label: d.name || departmentName(d.slug) }));
  if (current && !options.some((o) => o.value === current)) options.push({ value: current, label: departmentName(current) });
  return options;
}

/** What `loader` reads, as a name the cache can hold: its text, what it was given and who is asking. */
function loadKey(loader, deps) {
  let given = '';
  try { given = JSON.stringify(deps); } catch { given = String(deps); }
  return `staff:${getAudience()}:${given}:${String(loader)}`;
}

/**
 * Read on mount and again when `deps` change, through the shared cache
 * (`lib/panel-resource.js`). A page that was open before draws what it read
 * last time at once and asks again without saying so (`loading` stays false),
 * so a tab or a sidebar link shows no skeleton for something seen a moment
 * ago. A page opened again within 15 s of a read, with no write since, asks
 * nothing at all. A key that was never read keeps the last answer on screen while
 * `loading` is true, so a filter dims the list it changes and never empties
 * it. `key` names the read by hand (`customers:21`) so a page can share it,
 * `warmLoad` it from a link, or `markStale` it after a write; without one the
 * loader's own text and `deps` are the name. `reload()` asks again now and
 * shows `loading` until the answer lands. `enabled: false` holds the read
 * back (it waits for the rows above it, or for its section to come near the
 * screen): nothing is asked, an answer the cache holds is drawn, and
 * `loading` is true while there is none, so the part keeps its loading shape
 * until the read is let go. A page's `StaffGate` never waits on such a read.
 */
export function useLoad(loader, deps, { key: named, enabled = true } = {}) {
  const key = named ? `staff:${named}` : loadKey(loader, deps);
  const [, redraw] = useState(0);
  const [asked, setAsked] = useState({ key: null, busy: false });
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const drawn = useRef('');
  const last = useRef(null);
  const alive = useRef(true);
  const mounted = useRef(false);
  useEffect(() => () => { alive.current = false; }, []);

  // An ask that was dropped (the cache was emptied while it was in flight) has no answer to show: the
  // refill below is what ends the wait.
  const landed = () => {
    if (alive.current && (peek(key) || lastError(key))) setAsked((now) => (now.key === key ? { key, busy: false } : now));
  };
  const ask = (force) => {
    const quiet = !force && Boolean(peek(key));
    if (!quiet) setAsked({ key, busy: true });
    return fetchInto(key, () => loaderRef.current(), { force })
      .catch(() => { /* `lastError` says */ })
      .finally(landed);
  };
  const askRef = useRef(ask);
  askRef.current = ask;
  const refill = () => {
    if (!alive.current || !enabled || peek(key) || lastError(key) || !isStaffLoggedIn()) return;
    fetchInto(key, () => loaderRef.current(), {}).catch(() => { /* `lastError` says */ }).finally(landed);
  };
  const refillRef = useRef(refill);
  refillRef.current = refill;

  useEffect(() => {
    // The storefront's own sign-in events empty the cache too, and the console mints a storefront session when
    // it opens: what is still on screen is read again, in place, and nothing waits on a request that was dropped.
    const stop = subscribe(key, () => { redraw((n) => n + 1); refillRef.current(); });
    if (version(key) !== drawn.current) redraw((n) => n + 1);
    // A read held back asks nothing yet; it starts here when it is let go.
    if (!enabled) return stop;
    // A page opened again within seconds of a read, with no write since, shows that answer and asks
    // nothing. A changed key, `reload()` and a write all still ask.
    const first = !mounted.current;
    mounted.current = true;
    if (!(first && readIsFresh(key))) askRef.current(false);
    return stop;
  }, [key, enabled]);

  const known = peek(key);
  if (known) last.current = known.data;
  drawn.current = version(key);
  const failed = lastError(key);
  const busy = asked.key === key ? asked.busy : !known;
  const reload = useRef(null);
  if (!reload.current || reload.current.key !== key) reload.current = { key, run: () => askRef.current(true) };
  return {
    data: known ? known.data : last.current,
    error: failed ? describe(failed) : '',
    loading: busy,
    reload: reload.current.run,
  };
}

/**
 * A page that reads more than one thing draws once. Until `ready` (everything
 * it needs has an answer, or an error) the page is `wait`, a stand-in of its
 * own; then the stand-in and the page swap in one commit, so a stat strip, a
 * claims table or a pair of panels that came from a second request never
 * pushes what is already on screen. The wait is capped (`cap`, 2.5 s) so one
 * slow request cannot hold the page back, and once open the gate stays open:
 * a filter that reads again dims the page and never returns to the stand-in.
 * A page seen before has its answers in the cache, so `ready` is true on the
 * first render and the stand-in never draws.
 */
export function StaffGate({ ready, wait, cap = 2500, children }) {
  const opened = useRef(false);
  const [capped, setCapped] = useState(false);
  if (ready || capped) opened.current = true;
  useEffect(() => {
    if (opened.current) return undefined;
    const timer = setTimeout(() => setCapped(true), cap);
    return () => clearTimeout(timer);
  }, []);
  return opened.current
    ? html`<${Fragment} key="page">${children}<//>`
    : html`<div key="wait" class="mcsh-staff-wait" aria-busy="true">${wait}</div>`;
}

/**
 * The stand-in for a page behind `StaffGate`: `tiles` (a number, or the
 * stats themselves in their loading shape) above one panel of `rows` grey
 * rows `height` tall. It is sized for a typical page; the swap to the real
 * page is the one move the visitor sees.
 */
export function StaffWait({ tiles = 0, rows = 6, height = '2.75rem', toolbar = true }) {
  const stats = typeof tiles === 'number'
    ? Array.from({ length: tiles }).map((_, i) => html`<${Stat} key=${i} label="\u00a0" loading />`)
    : tiles;
  return html`
    ${tiles ? html`<${StatStrip} cols=${stats.length}>${stats}<//>` : null}
    <section class="mcsh-panel mcsh-staff-wait__panel" aria-hidden="true">
      ${toolbar && html`<div class="mcsh-staff-wait__toolbar"><div class="mcsh-skel mcsh-staff-wait__field"></div></div>`}
      <div class="mcsh-panel__body mcsh-panel__body--flush mcsh-staff-table-skel">
        <${SkeletonRows} rows=${rows} height=${height} panel=${false} />
      </div>
    </section>
  `;
}

/** Read `key` ahead of the page that will show it (a link's hover or focus); the page then draws it at once. */
export function warmLoad(key, load, ttl) {
  return warm(`staff:${key}`, load, ttl);
}

/** Say what a page read under `key` (or `key:` and more) may be out of date, after a write. */
export function staleLoad(key) {
  markStale(`staff:${key}`);
}

/**
 * A free-text reason inside a dialog. A confirm's body is rendered once, so
 * there the field is uncontrolled and writes into `holder.value`, which the
 * caller reads after the confirm resolves. A dialog that re-renders passes
 * `value` and `onChange(text)` and owns the text itself; `holder` still gets
 * it when both are given.
 */
export function ReasonField({ holder, value, onChange, label: text = 'Reason', placeholder = 'Shown to the customer', hint = '', maxlength = 300, required = false, disabled = false, id }) {
  const write = (v) => {
    if (holder) holder.value = v;
    onChange?.(v);
  };
  return html`
    <label class="mcsh-field">
      <span class="mcsh-field__label"><span>${text}${required && html`<span class="mcsh-staff-field__req" aria-hidden="true">*</span>`}</span></span>
      <${TextArea} id=${id} rows=${2} maxlength=${maxlength} placeholder=${placeholder} value=${value} disabled=${disabled} aria-required=${required ? 'true' : undefined} onChange=${write} />
      ${hint && html`<span class="mcsh-hint">${hint}</span>`}
    </label>
  `;
}

export function describe(err) {
  if (!err) return 'Something went wrong';
  const detail = err.detail ?? err.message;
  if (typeof detail === 'string') return detail;
  if (detail && typeof detail === 'object') return detail.message || detail.detail || JSON.stringify(detail);
  return String(err);
}

export function LoadError({ message, onRetry }) {
  return html`
    <div class="mcsh-alert mcsh-alert--error mcsh-staff-alert" role="alert">
      <${Icon} name="alert-triangle" size=${16} />
      <span>${message}</span>
      ${onRetry && html`<${Button} variant="ghost" size="sm" onClick=${onRetry}>Retry<//>`}
    </div>
  `;
}

/** The customer-facing storefront path for a record, opened in a new tab. */
export function storefrontLink(path, text = 'Open in storefront') {
  return html`<${Button} href=${path} external variant="ghost" size="sm" icon="external-link">${text}<//>`;
}

export { html };
