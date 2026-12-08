/**
 * Customers: the brand's directory.
 *
 * The directory is a workspace list. The customer groups (VIP, at risk,
 * one-time, past due, no server, new) are its primary buckets, each with the
 * count the API gives; the status tiles above say how the accounts stand; the
 * toolbar holds the search, the picks, the saved views and the applied
 * filters, all of it in the address; and a row opens its record, or a quick
 * view of it, from the mouse or from `j`, `k` and Enter. Its search also runs
 * the desk search, so a hostname or invoice number typed into the top bar
 * lands here with the services and invoices it matched beside the people.
 *
 * The rows are what the page waits for. The tiles, the label list and the
 * views menu fill in when their answers arrive. One customer's record is
 * `staff-customer.js`, and the forms and bulk tools load when they are first
 * used.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { ORG_SLUG } from '../api.js';
import { getStaffToken } from '../staff-auth.js';
import { showToast } from '../components/toast.js';
import { Select } from '../components/select.js';
import { Tick } from '../components/staff-tick.js';
import { Icon } from '../lib/icons.js';
import { can, needsRole, readsInvoices, useAudience, useMe, withAudience } from '../lib/staff-view.js';
import {
  Avatar,
  BulkRunModal,
  Button,
  CustomerLink,
  DataTable,
  Drawer,
  EMPTY,
  Field,
  HelpTip,
  Inline,
  LoadError,
  Panel,
  RowSub,
  RowTitle,
  SearchField,
  Segmented,
  SelectAllMatching,
  StaffGate,
  StaffPage,
  StaffWait,
  Stat,
  StatStrip,
  StatusPill,
  TextInput,
  Toolbar,
  ViewsMenu,
  ago,
  customerName,
  cx,
  dateOnly,
  describe,
  humanize,
  money,
  num,
  useFirstPageOnAudience,
  useLoad,
  useQuickView,
  useSavedViews,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';
import { displayName } from '../lib/staff-names.js';
import { useLazy, warmWhenIdle } from '../lib/staff-lazy.js';
import { LIMITS } from '../lib/input-limits.js';

const html = htm.bind(h);

const PAGE = 50;
const loadCustomerForm = () => import('../components/staff-customer-form.js');
const loadChooser = () => import('../components/staff-impersonate.js');

/** The filters the address carries; `offset` goes back to 0 when any other changes. */
const FILTERS = { q: '', status: 'all', segment: '', tag: '', email_domain: '', created_after: '', created_before: '', discord: '', pattern_id: '', offset: 0 };

/** A group's count until the stats answer: blank figure spaces, so the button keeps the width its count will take. */
const COUNT_PENDING = '\u2007\u2007\u2007\u2007';

/** The Discord pick: a free server needs a linked Discord account of a certain age. */
const DISCORD_OPTIONS = [
  { value: '', label: 'Any Discord' },
  { value: 'linked', label: 'Discord linked' },
  { value: 'unlinked', label: 'No Discord' },
];
/** `status` is the page's word for the API's `status_filter`; a link written with the API's name lands too. */
const FILTER_ALIASES = { status: 'status_filter' };

/**
 * The customer groups, in the order of the strip: the API's words for the
 * `segment` filter, a label for each, and what it means until
 * `staff/customers/stats` answers with its own definitions.
 */
const SEGMENTS = [
  { value: 'vip', label: 'VIP', about: 'Lifetime spend in the top 5 percent of customers and at least five times the median payment.' },
  { value: 'at_risk', label: 'At risk', about: 'Two or more paid invoices and no payment in the last 60 to 180 days.' },
  { value: 'one_time', label: 'One-time', about: 'Exactly one paid invoice, paid more than 30 days ago.' },
  { value: 'past_due', label: 'Past due', about: 'Has an invoice past its due date.' },
  { value: 'no_server', label: 'No server', about: 'Has no active service.' },
  { value: 'new', label: 'New', about: 'Signed up in the last 30 days.' },
];

/** The built-in views of the Views menu: the groups, and the whole directory. */
const PRESETS = [
  { key: 'all', label: 'All customers', query: {} },
  ...SEGMENTS.map((s) => ({ key: s.value, label: s.label, query: { segment: s.value } })),
];

/** The stats answer's `definitions` as `{ word: sentence }`, whether the API sends a list of `{ key, description }` or a map. */
function definitionWords(definitions) {
  const out = {};
  if (Array.isArray(definitions)) {
    for (const d of definitions) if (d && typeof d === 'object' && d.key) out[d.key] = String(d.description || d.label || '');
  } else if (definitions && typeof definitions === 'object') {
    for (const [key, d] of Object.entries(definitions)) out[key] = typeof d === 'string' ? d : String(d?.description || '');
  }
  return out;
}

/** The account statuses, each a row in the status pick (Closed and Banned live only here). */
const STATUSES = [
  { value: 'all', label: 'Any status', icon: 'users', tone: 'muted', sub: 'Everyone in this audience' },
  { value: 'active', label: 'Active', icon: 'check-circle', tone: 'accent', sub: 'Can sign in and order' },
  { value: 'suspended', label: 'Suspended', icon: 'pause', tone: 'danger', sub: 'Locked out until lifted' },
  { value: 'closed', label: 'Closed', icon: 'user-x', tone: 'muted', sub: 'Anonymized for good' },
  { value: 'banned', label: 'Banned', icon: 'ban', tone: 'danger', sub: 'Locked out for good' },
];

/**
 * The tiles: the whole directory, the two audiences, the two accounts worth a
 * look and the one status that needs a person. Each is a `status_filter` the
 * API's list honours and a figure its `counts` carries, under the audience.
 */
const TILES = [
  STATUSES[0],
  { value: 'paying', label: 'Paying', icon: 'credit-card', tone: 'accent', sub: 'At least one paid server' },
  { value: 'free', label: 'Free', icon: 'gift', tone: 'muted', sub: 'Free tier, or no server yet' },
  { value: 'unverified', label: 'Unverified', icon: 'mail', tone: 'warn', sub: 'Email never confirmed' },
  { value: 'new_7d', label: 'New this week', icon: 'user-plus', tone: 'info', sub: 'Joined within 7 days' },
  STATUSES[2],
];

/** Every filter value with a label, for the chip and the pick. */
const FILTER_LABELS = [...TILES, ...STATUSES];

/** What the audience switch scopes the directory to, as the page's one-line subtitle. */
const SCOPE = {
  paid: 'Paying customers of this brand',
  free: 'Customers on the free tier',
  all: 'Everyone with an account on this brand',
};

/** The filtered directory as a CSV, fetched with the staff token and saved by the browser. Returns the file name. */
async function downloadExport(params) {
  const res = await fetch(`/api/v1/orgs/${ORG_SLUG}/staff/customers/export.csv?${params}`, {
    headers: { Authorization: `Bearer ${getStaffToken()}`, 'Cache-Control': 'no-cache' },
    cache: 'no-store',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail?.message || err.detail || `The export was refused (${res.status})`);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'customers.csv';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

/** A count in a numeric column: zero reads quiet, anything else in its tone. */
function Num({ n, tone }) {
  const value = Number(n || 0);
  if (!value) return html`<span class="mcsh-quiet">0</span>`;
  return html`<span class=${cx('mcsh-staff-count', tone && `mcsh-staff-count--${tone}`)}>${num(value)}</span>`;
}

/** A directory row's Discord in its sub line: "Discord 812 days", "no Discord". */
function discordWords(d) {
  if (!d) return '';
  if (!d.linked) return 'no Discord';
  return d.age_days != null ? `Discord ${num(d.age_days)} day${Number(d.age_days) === 1 ? '' : 's'}` : 'Discord linked';
}

const DRAWER_KEYS = ['email_domain', 'created_after', 'created_before'];
const drawerPick = (value) => Object.fromEntries(DRAWER_KEYS.map((k) => [k, value[k] || '']));

/**
 * The directory's narrower questions: one email domain and a sign-up
 * window, the two things a wave of bot accounts shares. Apply hands back
 * only these keys and closes.
 */
function CustomerFilters({ value, onChange, onClose }) {
  const [draft, setDraft] = useState(() => drawerPick(value));
  const set = (key, v) => setDraft((prev) => ({ ...prev, [key]: v }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(drawerPick(value));
  const active = DRAWER_KEYS.some((k) => value[k]);
  const backwards = Boolean(draft.created_after && draft.created_before && draft.created_after > draft.created_before);
  const submit = (e) => {
    e?.preventDefault();
    if (backwards) return;
    if (dirty) onChange({ ...draft, email_domain: draft.email_domain.trim().replace(/^@/, '').toLowerCase() });
    onClose?.();
  };
  return html`
    <${Drawer} title="Filter customers" subtitle="Fields combine with the search and the picks" icon="filter" onClose=${onClose}
      footer=${html`
        ${active && html`<${Button} variant="ghost" icon="x" onClick=${() => { onChange(drawerPick({})); onClose?.(); }}>Clear these filters<//>`}
        <${Button} variant="accent" icon="filter" type="submit" form="staff-customer-filters" disabled=${!dirty || backwards}>Apply filters<//>
      `}>
      <form id="staff-customer-filters" class="mcsh-stack" onSubmit=${submit} aria-label="Customer filters">
        <${Field} label="Email domain" id="cf-domain" hint="Everything after the @, such as whateverbro.com">
          <${TextInput} value=${draft.email_domain} maxlength=${LIMITS.EMAIL_DOMAIN} placeholder="whateverbro.com" autofocus onChange=${(v) => set('email_domain', v)} />
        <//>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${Field} label="Signed up from" id="cf-from">
            <${TextInput} type="date" value=${draft.created_after} onChange=${(v) => set('created_after', v)} />
          <//>
          <${Field} label="Signed up to" id="cf-to" error=${backwards ? 'Pick a day on or after the first' : ''}>
            <${TextInput} type="date" value=${draft.created_before} onChange=${(v) => set('created_before', v)} />
          <//>
        </div>
      </form>
    <//>
  `;
}

/** A label chip in a cell: the staff's own words for an account, `n` more behind a count. */
function LabelChips({ tags, max = 2 }) {
  const list = Array.isArray(tags) ? tags.filter(Boolean) : [];
  if (!list.length) return html`<span class="mcsh-quiet">${EMPTY}</span>`;
  return html`
    <div class="mcsh-staff-tags mcsh-staff-tags--row">
      ${list.slice(0, max).map((t) => html`<span key=${t} class="mcsh-pill mcsh-staff-tag" title=${t}><${Icon} name="tag" size=${11} /><span class="mcsh-staff-tag__text">${t}</span></span>`)}
      ${list.length > max && html`<span class="mcsh-quiet mcsh-xs" title=${list.slice(max).join(', ')}>+${list.length - max}</span>`}
    </div>
  `;
}

export function StaffCustomersPage() {
  const { filters, update, reset, isFiltered } = useUrlFilters(FILTERS, { aliases: FILTER_ALIASES });
  const { q, status, tag, offset, email_domain: emailDomain, created_after: createdAfter, created_before: createdBefore, discord, pattern_id: patternId } = filters;
  // A group the API does not know (a mistyped link) is no group, so the list never answers 422 for it.
  const group = SEGMENTS.some((s) => s.value === filters.segment) ? filters.segment : '';
  const [audience] = useAudience();
  const me = useMe();
  const [exporting, setExporting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState(() => new Map());
  const [acting, setActing] = useState('');
  const [filtering, setFiltering] = useState(false);
  // Every match of the filter, not the ticked ids: an action then starts a bulk run.
  const [allMatching, setAllMatching] = useState(false);
  const [starting, setStarting] = useState('');
  const [openRun, setOpenRun] = useState(null);
  // A row's menu opens these two on that customer without leaving the list.
  const [ticketFor, setTicketFor] = useState(null);
  const [signingAs, setSigningAs] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const { node: quickNode } = useQuickView();
  // The forms and bulk tools are fetched when first needed, so the list does not wait for them.
  const customerForm = useLazy('staff-customer-form', loadCustomerForm);
  const ticketForm = useLazy('staff-ticket-form', () => import('../components/staff-ticket-form.js'));
  const chooser = useLazy('staff-impersonate', loadChooser);
  const bulk = useLazy('staff-customers-bulk', () => import('../components/staff-customers-bulk.js'));
  const fleetBulk = useLazy('staff-fleet-bulk', () => import('../components/staff-fleet-bulk.js'));
  // The label list only feeds the Label pick: it is asked for when the pointer or focus reaches the picks.
  const [wantLabels, setWantLabels] = useState(false);
  // Landing here from the top bar's search puts the cursor in the field.
  const [landedSearching] = useState(() => Boolean(filters.q));
  const filterDeps = [status, group, q, tag, audience, emailDomain, createdAfter, createdBefore, discord, patternId];

  useEffect(() => { setSelected(new Map()); setAllMatching(false); }, filterDeps);
  useEffect(() => { if (selected.size > 0) bulk.ready(); }, [selected.size > 0]);

  useFirstPageOnAudience(audience, offset, update);

  const filterParams = (extra = {}) => {
    const params = new URLSearchParams(extra);
    if (status !== 'all') params.set('status_filter', status);
    if (group) params.set('segment', group);
    if (q) params.set('q', q);
    if (tag) params.set('tag', tag);
    if (audience && audience !== 'all') params.set('audience', audience);
    if (emailDomain) params.set('email_domain', emailDomain);
    if (createdAfter) params.set('created_after', createdAfter);
    if (createdBefore) params.set('created_before', createdBefore);
    if (discord) params.set('discord', discord);
    if (patternId) params.set('pattern_id', patternId);
    return params;
  };
  /** The list's filter as a bulk run's `filter`: the same keys the list request sends. */
  const runFilter = () => Object.fromEntries(filterParams());

  const list = useLoad(() => staffApi.get(`staff/customers?${filterParams({ limit: String(PAGE), offset: String(offset) })}`), [...filterDeps, offset]);
  // The rows come first: the group counts and the desk search below are held back until the list has answered.
  const rowsIn = Boolean(list.data) || Boolean(list.error);
  // The count of each group, under the audience; the strip reads without them when an older API has no stats.
  const stats = useLoad(() => staffApi.get(withAudience('staff/customers/stats', audience)).catch(() => null), [audience], { enabled: rowsIn });
  // A pattern chip reads the pattern's value rather than its number.
  const patterns = useLoad(
    () => (patternId && can(me, 'support') ? staffApi.get('staff/abuse/patterns?status=all&limit=200').catch(() => null) : Promise.resolve(null)),
    [patternId, me?.role],
  );
  const pattern = patternId ? (patterns.data?.patterns || []).find((p) => String(p.id) === String(patternId)) : null;
  const vocab = useLoad(() => (wantLabels ? staffApi.get('staff/customers/tags').catch(() => ({ tags: [] })) : Promise.resolve(null)), [wantLabels]);
  // The desk search is what the top bar runs: it also finds services and
  // invoices by hostname / number, which the directory cannot, and they are
  // the "Also matching" tables under the list. It is asked once the list has
  // answered for the text, so the rows never wait behind it and a text that
  // is still being typed is searched once.
  const desk = useLoad(
    () => (q ? staffApi.get(withAudience(`staff/search?q=${encodeURIComponent(q)}`, audience)) : Promise.resolve(null)),
    [q, audience],
    { enabled: !q || !list.loading },
  );

  // The Views menu reads the same cache entry. A pinned view chip that lands after the rows would wrap the group bar and push the list down, so the page waits for the views too (the gate's cap bounds it).
  const savedViews = useSavedViews('customers');
  // The rows and the views are what the page waits for. The group counts, the pattern name and the desk search fill in when they arrive.
  const settled = !list.loading && Boolean(me) && savedViews.loaded;
  // The two dialogs a directory opens most are fetched once the rows are in and the browser is idle.
  useEffect(() => (settled ? warmWhenIdle([['staff-customer-form', loadCustomerForm], ['staff-impersonate', loadChooser]]) : undefined), [settled]);

  const data = list.data || {};
  const rows = data.customers || [];
  const counts = data.counts || {};
  const total = data.total;
  const extra = desk.data;
  const tagOptions = vocab.data?.tags || [];
  const canSelect = can(me, 'support');
  const words = definitionWords(stats.data?.definitions);

  useEffect(() => { if (list.data) setUpdatedAt(new Date()); }, [list.data]);
  const refresh = () => Promise.all([list.reload(), stats.reload()]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const name = await downloadExport(filterParams());
      showToast(`Exported ${total != null ? `${num(total)} ${total === 1 ? 'customer' : 'customers'}` : 'this view'} as ${name}`);
    } catch (err) {
      showToast(`Could not export the directory · ${describe(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  // Selection keeps the row, so the bar and the modal can name accounts
  // after the page has moved on. Closed accounts cannot be picked.
  const pickable = (r) => r.status !== 'closed';
  const toggle = (id) => setSelected((prev) => {
    const next = new Map(prev);
    if (next.has(id)) next.delete(id);
    else {
      const row = rows.find((r) => r.id === id);
      if (row && pickable(row)) next.set(id, row);
    }
    return next;
  });
  const pageRows = rows.filter(pickable);
  const pageSelected = pageRows.length > 0 && pageRows.every((r) => selected.has(r.id));
  const selectPage = () => setSelected((prev) => {
    const next = new Map(prev);
    if (pageSelected) pageRows.forEach((r) => next.delete(r.id));
    else pageRows.forEach((r) => next.set(r.id, r));
    return next;
  });
  const selectedRows = Array.from(selected.values());
  const pickColumn = canSelect ? [{
    key: 'pick',
    pick: true,
    label: html`<${Tick} checked=${pageSelected} indeterminate=${!pageSelected && pageRows.some((r) => selected.has(r.id))} onChange=${selectPage} label="Select every customer on this page" />`,
    width: '2.5rem',
    shrink: true,
    interactive: true,
    render: (r) => (pickable(r) ? html`<${Tick} checked=${selected.has(r.id)} onChange=${() => toggle(r.id)} label=${`Select ${r.email}`} />` : ''),
  }] : [];

  const statusLabel = FILTER_LABELS.find((s) => s.value === status)?.label || humanize(status);
  const groupLabel = SEGMENTS.find((s) => s.value === group)?.label;
  const chips = [
    patternId && { key: 'pattern', label: pattern?.value ? `Pattern: ${pattern.value}` : `Pattern #${patternId}`, onRemove: () => update({ pattern_id: '' }) },
    group && { key: 'segment', label: `Group: ${groupLabel}`, onRemove: () => update({ segment: '' }) },
    status !== 'all' && { key: 'status', label: `${STATUSES.some((s) => s.value === status) ? 'Status' : 'Showing'}: ${statusLabel}`, onRemove: () => update({ status: 'all' }) },
    tag && { key: 'tag', label: `Label: ${tag}`, onRemove: () => update({ tag: '' }) },
    emailDomain && { key: 'email_domain', label: `Email domain: ${emailDomain}`, onRemove: () => update({ email_domain: '' }) },
    createdAfter && createdBefore
      ? { key: 'created', label: `Signed up ${createdAfter} – ${createdBefore}`, onRemove: () => update({ created_after: '', created_before: '' }) }
      : (createdAfter || createdBefore) && { key: 'created', label: createdAfter ? `Signed up from ${createdAfter}` : `Signed up to ${createdBefore}`, onRemove: () => update({ created_after: '', created_before: '' }) },
    discord && { key: 'discord', label: DISCORD_OPTIONS.find((o) => o.value === discord)?.label || `Discord: ${discord}`, onRemove: () => update({ discord: '' }) },
    q && { key: 'q', label: `“${q}”`, onRemove: () => update({ q: '' }) },
  ];
  const drawerCount = DRAWER_KEYS.filter((k) => filters[k]).length;
  // Select every match: offered once the page is ticked and the filter holds more than the page.
  const hasRunFilter = Object.keys(runFilter()).length > 0;
  const selectAll = canSelect && pageSelected && total != null && Number(total) > pageRows.length ? html`
    <${SelectAllMatching} pageCount=${pageRows.length} total=${total} all=${allMatching} noun="customer"
      reason=${hasRunFilter ? undefined : 'Filter the list to act on every match'}
      onSelectAll=${() => setAllMatching(true)} onSelectPage=${() => setAllMatching(false)} />
  ` : null;
  const pickAction = async (key) => {
    if (!allMatching) { setActing(key); return; }
    if (await fleetBulk.ready()) setStarting(key);
  };
  const openCreate = async () => { if (await customerForm.ready()) setCreating(true); };
  const labelOptions = [
    { value: '', label: 'Any label' },
    ...tagOptions.map((t) => ({ value: t.tag, label: t.tag, hint: String(t.count) })),
    ...(tag && !tagOptions.some((t) => t.tag === tag) ? [{ value: tag, label: tag }] : []),
  ];
  // The pick is the statuses; a tile's filter shows in it while it is on, so the pick never reads "All" over a narrowed list.
  const statusOptions = [
    ...STATUSES,
    ...(status !== 'all' && !STATUSES.some((s) => s.value === status) ? [FILTER_LABELS.find((s) => s.value === status) || { value: status, label: humanize(status) }] : []),
  ].map((s) => ({ value: s.value, label: s.label, hint: counts[s.value] != null ? num(counts[s.value]) : undefined }));
  // An older API answers with the five status counts only; its tiles are the statuses.
  const legacyCounts = Boolean(list.data) && counts.unverified == null;
  const tiles = legacyCounts ? STATUSES : TILES;
  const tile = (s) => {
    const n = counts[s.value];
    return html`
      <${Stat} key=${s.value} icon=${s.icon} label=${s.value === 'all' ? 'All customers' : s.label} value=${n} sub=${s.sub}
        tone=${(s.tone === 'danger' || s.tone === 'warn') && !Number(n) ? 'muted' : s.tone} loading=${list.loading && !list.data}
        href=${s.value === 'all' ? '/staff/customers' : `/staff/customers?status=${s.value}`} active=${status === s.value} />
    `;
  };
  const groupOptions = [
    { value: 'all', label: 'All', count: stats.data ? stats.data.all : COUNT_PENDING, title: 'Every customer in this audience' },
    ...SEGMENTS.map((s) => ({ value: s.value, label: s.label, count: stats.data ? stats.data.segments?.[s.value] : COUNT_PENDING, title: words[s.value] || s.about })),
  ];

  // What a row's menu does, for the customer it is on.
  const rowMenu = (r) => [
    { label: 'Open customer', icon: 'user', href: `/staff/customers/${r.id}` },
    can(me, 'support')
      ? { label: 'Open a ticket…', icon: 'inbox', onClick: async () => { if (await ticketForm.ready()) setTicketFor(r); } }
      : { label: 'Open a ticket…', icon: 'inbox', disabled: true, hint: needsRole('support') },
    !can(me, 'support')
      ? { label: 'Sign in as…', icon: 'user-check', disabled: true, hint: needsRole('support') }
      : r.status !== 'active'
        ? { label: 'Sign in as…', icon: 'user-check', disabled: true, hint: 'Only an active account' }
        : { label: 'Sign in as…', icon: 'user-check', onClick: async () => { if (await chooser.ready()) setSigningAs(r); } },
    { separator: true },
    { label: 'Copy email', icon: 'copy', onClick: () => {
      navigator.clipboard?.writeText(String(r.email || '')).then(
        () => showToast(`Copied ${r.email}`),
        () => showToast('The browser blocked the clipboard. Select the text and copy it', 'error'),
      );
    } },
  ];

  return html`
    <${StaffPage} icon="users" title="Customers" subtitle=${SCOPE[audience] || SCOPE.all}
      onRefresh=${refresh} refreshing=${list.loading && Boolean(list.data)} updatedAt=${updatedAt}
      actions=${me && html`
        <${Button} size="sm" variant="accent" icon="user-plus" disabledReason=${can(me, 'support') ? undefined : needsRole('support')} loading=${customerForm.busy} onClick=${openCreate}>New customer…<//>
        <${Button} size="sm" icon="download" loading=${exporting} disabledReason=${can(me, 'billing') ? undefined : needsRole('billing')} onClick=${exportCsv} title="This view as a CSV">Export CSV<//>
      `}
    >
      ${creating && customerForm.mod && html`<${customerForm.mod.NewCustomerModal} onClose=${() => setCreating(false)} onCreated=${() => { setCreating(false); list.reload(); }} />`}
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}

      <${StaffGate} ready=${settled} wait=${html`<${StaffWait} tiles=${tiles.length} rows=${8} />`}>
      <${StatStrip} cols=${tiles.length}>
        ${tiles.map(tile)}
      <//>

      <${Panel} flush=${true}>
        <div class="mcsh-staff-segbar">
          <${Segmented} ariaLabel="Customer group" value=${group || 'all'} options=${groupOptions} onChange=${(v) => update({ segment: v === 'all' ? '' : v })} />
          <${HelpTip} label="What the groups mean" side="left">
            <div class="mcsh-staff-segbar__defs">
              ${SEGMENTS.map((s) => html`<p key=${s.value}><strong>${s.label}</strong> ${words[s.value] || s.about}</p>`)}
            </div>
          <//>
          <${ViewsMenu} class="mcsh-staff-segbar__views" entity="customers" filters=${filters} defaults=${FILTERS} presets=${PRESETS} onApply=${(patch) => update(patch)} />
        </div>
        <${Toolbar}
          active=${chips}
          onReset=${isFiltered ? reset : undefined}
          count=${list.loading && !list.data ? undefined : rows.length ? total : undefined}
          countLabel=${total === 1 ? 'customer' : 'customers'}
        >
          <${SearchField} value=${q} onChange=${(text) => update({ q: text })} debounce=${300} shortcut size="sm" autoFocus=${landedSearching}
            placeholder="Email, name, company, handle, hostname or invoice number · * matches anything" ariaLabel="Search customers" />
          <div class="mcsh-staff-toolbar__picks" onPointerOver=${() => setWantLabels(true)} onfocusin=${() => setWantLabels(true)}>
            <${Select} value=${status} options=${statusOptions} onChange=${(v) => update({ status: v })} aria-label="Status" class="mcsh-staff-pick" />
            <${Select} value=${tag} options=${labelOptions} onChange=${(v) => update({ tag: v })} aria-label="Label" class="mcsh-staff-pick" disabled=${vocab.data != null && labelOptions.length === 1} />
            <${Select} value=${discord} options=${DISCORD_OPTIONS} onChange=${(v) => update({ discord: v })} aria-label="Discord" class="mcsh-staff-pick" />
            <${Button} size="sm" icon="filter" variant=${drawerCount ? 'outline' : 'ghost'} onClick=${() => setFiltering(true)} title="Email domain and sign-up date">${drawerCount ? `Filters (${drawerCount})…` : 'Filters…'}<//>
          </div>
        <//>
        ${selected.size > 0 && bulk.mod && html`<${bulk.mod.CustomersBulkBar} rows=${selectedRows} me=${me} busy=${Boolean(acting || starting)} onPick=${pickAction}
          onClear=${() => { setSelected(new Map()); setAllMatching(false); }} selectAll=${selectAll} allCount=${allMatching ? total : null} />`}
        <${DataTable}
          loading=${list.loading}
          rows=${rows}
          emptyIcon="users"
          emptyTitle=${isFiltered ? 'No customers match these filters' : audience === 'all' ? 'No customers yet' : 'No customers in this audience'}
          emptyBody=${isFiltered ? 'Clear a filter to widen the view.' : audience === 'all' ? 'The first person to sign up on the brand appears here.' : 'Switch the audience above the navigation to see everyone.'}
          emptyAction=${isFiltered && html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>`}
          rowHref=${(row) => `/staff/customers/${row.id}`}
          quickView=${{ kind: 'customer', idKey: 'id' }}
          columnsId="staff-customers"
          rowMenu=${rowMenu}
          menuLabel=${(r) => `Actions for ${displayName(r)}`}
          rowClass=${(r) => (selected.has(r.id) ? 'is-selected' : '')}
          pagination=${{ offset, limit: PAGE, total, count: rows.length, onPageChange: (next) => update({ offset: next }) }}
          columns=${[
            ...pickColumn,
            // Six columns at most by default: what else is worth a column is one the member picks in Columns.
            { key: 'customer', label: 'Customer', fill: true, render: (r) => html`
              <div class="mcsh-staff-who mcsh-staff-who--static">
                <${Avatar} text=${r.email} size=${30} tone=${r.is_free ? 'muted' : 'accent'} />
                <div class="mcsh-staff-cell">
                  <${RowTitle}>${displayName(r)}${r.chat_handle ? html` <span class="mcsh-quiet">@${r.chat_handle}</span>` : ''}<//>
                  <${RowSub}>${[r.email, `#${r.id}`, r.company, r.is_free ? 'free tier' : ''].filter(Boolean).join(' · ')}<//>
                </div>
              </div>` },
            { key: 'status', label: 'Status', shrink: true, render: (r) => html`
              <${Inline}>
                <${StatusPill} status=${r.status} />
                ${r.email_verified === false ? html`<${StatusPill} status="unverified" size="sm" title="Email address never verified" />` : ''}
              <//>` },
            { key: 'services', label: 'Servers', align: 'num', shrink: true, title: 'Active servers, then every server they have ordered', render: (r) => html`<${Num} n=${r.services_active} />${Number(r.services_total) > Number(r.services_active) ? html`<span class="mcsh-quiet mcsh-xs" title=${`${num(r.services_total)} ordered in all`}> / ${num(r.services_total)}</span>` : ''}` },
            { key: 'unpaid', label: 'Unpaid', align: 'num', shrink: true, title: 'Unpaid invoices', render: (r) => html`<${Num} n=${r.unpaid_invoices} tone="warn" />` },
            { key: 'created_at', label: 'Joined', align: 'right', shrink: true, hideBelow: 'md', render: (r) => html`<span title=${when(r.created_at)}>${dateOnly(r.created_at)}</span>` },
            { key: 'tags', label: 'Labels', optional: true, shrink: true, hideBelow: 'md', render: (r) => html`<${LabelChips} tags=${r.tags} />` },
            { key: 'discord', label: 'Discord', optional: true, shrink: true, hideBelow: 'md', title: 'The linked Discord account and its age', render: (r) => (r.discord?.linked
              ? html`<span title="Discord account linked">${r.discord.age_days != null ? `${num(r.discord.age_days)} days old` : 'Linked'}</span>`
              : html`<span class="mcsh-quiet">None</span>`) },
            { key: 'last_login_at', label: 'Last sign-in', optional: true, align: 'right', shrink: true, hideBelow: 'md', render: (r) => (r.last_login_at ? html`<span title=${when(r.last_login_at)}>${ago(r.last_login_at)}</span>` : html`<span class="mcsh-quiet">Never</span>`) },
            { key: 'credit_balance', label: 'Credit', optional: true, align: 'num', shrink: true, hideBelow: 'md', title: 'Wallet balance', render: (r) => (Number(r.credit_balance) > 0 ? html`<span class="mcsh-staff-ok">${money(r.credit_balance, r.credit_currency || 'USD')}</span>` : html`<span class="mcsh-quiet">${money(0, r.credit_currency || 'USD')}</span>`) },
            { key: 'open_tickets', label: 'Tickets', optional: true, align: 'num', shrink: true, hideBelow: 'md', title: 'Open tickets', render: (r) => html`<${Num} n=${r.open_tickets} tone="warn" />` },
            { key: 'country_code', label: 'Country', optional: true, shrink: true, hideBelow: 'md', render: (r) => r.country_code || html`<span class="mcsh-quiet">${EMPTY}</span>` },
          ]}
        />
      <//>
      ${acting && bulk.mod && html`<${bulk.mod.CustomersBulkModal} action=${acting} rows=${selectedRows} onClose=${() => setActing('')} onDone=${() => { setActing(''); setSelected(new Map()); list.reload(); stats.reload(); }} />`}
      ${filtering && html`<${CustomerFilters} value=${filters} onChange=${(patch) => update(patch)} onClose=${() => setFiltering(false)} />`}
      ${ticketFor && ticketForm.mod && html`<${ticketForm.mod.NewTicketModal} customer=${ticketFor} onClose=${() => setTicketFor(null)} onCreated=${() => { setTicketFor(null); list.reload(); }} />`}
      ${signingAs && chooser.mod && html`<${chooser.mod.ImpersonateChooser} customerId=${signingAs.id} customerName=${displayName(signingAs)} customerEmail=${signingAs.email} me=${me} onClose=${() => setSigningAs(null)} />`}
      ${starting && fleetBulk.mod && html`<${fleetBulk.mod.BulkRunStartModal} target="customers" filter=${runFilter()} total=${total} me=${me} action=${starting} pattern=${pattern}
        onClose=${() => setStarting('')}
        onStarted=${(started) => { setStarting(''); setSelected(new Map()); setAllMatching(false); setOpenRun(started); }} />`}
      ${openRun && html`<${BulkRunModal} uuid=${openRun.uuid} run=${openRun} canCancel=${can(me, 'support')}
        onClose=${() => { setOpenRun(null); list.reload(); stats.reload(); }} />`}

      ${extra && (extra.services?.length || extra.invoices?.length) ? html`
        <div class="mcsh-dash__pair mcsh-staff-pair">
          ${extra.services?.length ? html`
            <${Panel} icon="package" title="Matching services" subtitle="By hostname or server UUID" flush=${true}>
              <${DataTable}
                rows=${extra.services}
                rowHref=${(r) => `/staff/orders/${r.id}`}
                columns=${[
                  { key: 'hostname', label: 'Service', fill: true, render: (r) => html`<${RowTitle}>${r.hostname || `Order #${r.id}`}<//>` },
                  { key: 'customer', label: 'Customer', render: (r) => html`<${CustomerLink} customer=${r.customer} compact=${true} />` },
                  { key: 'status', label: 'Status', render: (r) => html`<${StatusPill} status=${r.status} />` },
                ]}
              />
            <//>
          ` : null}
          ${extra.invoices?.length ? html`
            <${Panel} icon="receipt" title="Matching invoices" subtitle=${readsInvoices(me) ? 'By invoice number' : 'By invoice number · Tier 3 support and above open them'} flush=${true}>
              <${DataTable}
                rows=${extra.invoices}
                rowHref=${readsInvoices(me) ? (r) => `/staff/invoices/${r.id}` : undefined}
                columns=${[
                  { key: 'invoice_number', label: 'Invoice', fill: true, render: (r) => html`<${RowTitle}>${r.invoice_number || `Invoice #${r.id}`}<//>` },
                  { key: 'customer', label: 'Customer', render: (r) => html`<${CustomerLink} customer=${r.customer} compact=${true} />` },
                  { key: 'status', label: 'Status', render: (r) => html`<${StatusPill} status=${r.status} />` },
                  { key: 'total', label: 'Total', align: 'num', render: (r) => money(r.total, r.currency) },
                ]}
              />
            <//>
          ` : null}
        </div>
      ` : null}
      <//>
      ${quickNode}
    <//>
  `;
}
