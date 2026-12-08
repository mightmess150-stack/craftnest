/**
 * Inbox: the live desk.
 *
 * Seven views of the tickets (Queue, Mine, All open, Waiting on the customer,
 * On hold, Escalated, Closed) each with its count, six tiles that are the
 * same views seen from above, and one table. A row peeks in a drawer on a
 * click and opens the ticket from its title or `o`; the keyboard (`j` `k`
 * `Enter` `x`) is the table's own. Every filter lives in the URL, so a view
 * can be sent to a colleague, saved under a name, and the ticket page opens
 * with the same list beside it (rows link with the filters in `from`).
 *
 * The page follows the platform. The chat socket says when a ticket arrived
 * or changed and the page reloads (a new ticket is announced with a way to
 * open it); the 8s poll covers the time the socket is down, and a slower one
 * covers what the socket does not carry, a priority or a tag edit. Neither
 * runs while the tab is hidden.
 *
 * "Take next" claims the ticket at the front of the queue and opens it, so
 * the loop is take → answer → next. Keys of the page: `t` take next, `c` new
 * ticket, `/` search; `?` is the console's sheet. The ticket page is
 * `staff-thread.js`, the canned replies `staff-canned.js`, the team's figures
 * `staff-support-analytics.js`.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Tick } from '../components/staff-fleet-bulk.js';
import { Portal } from '../components/portal.js';
import { Icon } from '../lib/icons.js';
import { navigate } from '../router.js';
import { showToast } from '../components/toast.js';
import { Select } from '../components/select.js';
import { can, supportTier, useAudience, useMe, withAudience } from '../lib/staff-view.js';
import {
  ANALYTICS_ROLES_NOTE, INBOX_FILTERS, INBOX_PAGE, PRIORITIES, STATUSES, TICKETS_ROLES_NOTE, VIEWS, listRequest, migrateFilters, ticketColumn, ticketHref,
  ticketNumber, ticketPriorityColumn, ticketSlaColumn, ticketStatusColumn, TicketManagedMark, TicketTierMark, ticketTitle, ticketWaitingColumn, viewOf,
} from '../lib/staff-tickets.js';
import { draftTicketIds } from '../lib/staff-compose.js';
import { NewTicketModal } from '../components/staff-ticket-form.js';
import {
  Avatar,
  Button,
  Callout,
  DataTable,
  Facts,
  IconButton,
  Kbd,
  LiveIndicator,
  LoadError,
  Menu,
  Panel,
  SearchField,
  Segmented,
  StaffGate,
  StaffModal,
  StaffPage,
  StaffWait,
  Stat,
  StatStrip,
  StatusPill,
  Toolbar,
  ViewsMenu,
  ago,
  departmentName,
  departmentOptions,
  describe,
  dialogCount,
  duration,
  useDepartments,
  useInboxStream,
  usePoll,
  useQuickView,
  useSavedViews,
  useStaffConfirm,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

export { StaffThreadPage } from './staff-thread.js';
export { PRIORITIES, STATUSES, VIEWS };

const html = htm.bind(h);

const PAGE = INBOX_PAGE;
const LIST_POLL_MS = 8000;
/** While the socket is up it says when a ticket arrives or a message lands; this catches what it does not carry. */
const SAFETY_POLL_MS = 45000;

/** What the audience switch scopes the inbox to, as the page's one-line subtitle. */
const SUBTITLE = {
  all: 'Support tickets from every customer, paying ones first',
  paid: 'Support tickets from paying customers only',
  free: 'Support tickets from free-tier customers only',
};

/** The views a member can save or start from without building the filters by hand. */
const PRESETS = [
  { key: 'late', label: 'Past target', icon: 'alert-triangle', query: { view: 'open', late: '1' } },
  { key: 'critical', label: 'Critical and open', icon: 'zap', query: { view: 'open', priority: 'critical' } },
  { key: 'urgent', label: 'High priority in the queue', icon: 'arrow-up', query: { view: 'queue', priority: 'high' } },
];

const optionLabel = (options, value) => options.find((o) => o.value === value)?.label || value;

/** Who spoke last, so the preview reads as theirs or ours. */
function lastFromStaff(t) {
  return String(t.status) === 'awaiting_customer';
}

function ticketColumns({ showAssignee = true, departments = [], selected, onToggle, onToggleAll, allPicked, somePicked, drafts = new Set(), onTake = null, myName = '', selectable = true, filters }) {
  // The list names everyone with the ticket open, me included; the marker is about the others.
  const others = (t) => (Array.isArray(t.viewers) ? t.viewers.filter((v) => v && v !== myName) : []);
  return [
    selectable && {
      key: 'pick',
      pick: true,
      label: html`<${Tick} checked=${allPicked} indeterminate=${somePicked} onChange=${onToggleAll} label="Select every ticket on this page" />`,
      shrink: true,
      interactive: true,
      render: (t) => html`<${Tick} checked=${selected.has(t.id)} onChange=${() => onToggle(t.id)} label=${`Select ticket ${ticketNumber(t)}`} />`,
    },
    // The shared first column, with the inbox's marks: unread count, a draft, a teammate with it open, the last message.
    ticketColumn({
      departments,
      href: (t) => ticketHref(t, filters),
      title: (t) => html`
        ${t.unread_count > 0 && html`<span class="mcsh-staff-unread" title="Unread messages">${t.unread_count}</span>`}${ticketTitle(t)}
        <${TicketTierMark} ticket=${t} />
        <${TicketManagedMark} ticket=${t} />
        ${t.escalated_tier && html`<span class="mcsh-staff-rowmark mcsh-staff-rowmark--escalated" title=${`Escalated: only Tier ${t.escalated_tier} and above take it`}><${Icon} name="arrow-up" size=${11} />Tier ${t.escalated_tier}</span>`}
        ${drafts.has(t.id) && html`<span class="mcsh-staff-rowmark mcsh-staff-rowmark--draft" title="You have an unsent draft on this ticket"><${Icon} name="save" size=${11} />draft</span>`}
        ${others(t).length > 0 && html`<span class="mcsh-staff-rowmark mcsh-staff-rowmark--viewing" title=${`${others(t).join(', ')} ${others(t).length === 1 ? 'has' : 'have'} this open`}><${Icon} name="eye" size=${11} />${String(others(t)[0]).split(' ')[0]}${others(t).length > 1 ? ` +${others(t).length - 1}` : ''}</span>`}`,
      body: (t) => t.last_message_preview && html`<span class=${`mcsh-staff-lastmsg${lastFromStaff(t) ? ' mcsh-staff-lastmsg--staff' : ''}`} title=${t.last_message_preview}>${t.last_message_preview}</span>`,
      extra: (t) => [t.is_free ? 'free tier' : '', t.channel && t.channel !== 'chat' ? t.channel : '', t.tags?.length ? t.tags.filter((tag) => !(t.managed === true && tag === 'managed')).join(', ') : ''],
    }),
    ticketStatusColumn(),
    ticketPriorityColumn({ hide: true }),
    ticketSlaColumn(),
    ticketWaitingColumn(),
    showAssignee && {
      key: 'assigned',
      label: 'Assigned',
      shrink: true,
      hideBelow: 'lg',
      interactive: true,
      render: (t) => (t.assigned_agent_name || t.assigned_agent_id
        ? html`<span class="mcsh-staff-who mcsh-staff-who--static"><${Avatar} text=${t.assigned_agent_name || 'staff'} size=${22} tone="muted" /><span class="mcsh-staff-who__name">${t.assigned_agent_name || `#${t.assigned_agent_id}`}</span></span>`
        : onTake && String(t.status) !== 'closed'
          ? html`<${Button} size="sm" variant="ghost" icon="user-check" onClick=${() => onTake(t)} title="Assign to me and open it">Take<//>`
          : html`<span class="mcsh-quiet">Unassigned</span>`),
    },
    // Off until picked in the Columns menu.
    {
      key: 'escalated',
      label: 'Escalated',
      optional: true,
      shrink: true,
      render: (t) => (t.escalated_tier ? html`<${StatusPill} status="pending" label=${`Tier ${t.escalated_tier}`} />` : html`<span class="mcsh-quiet">—</span>`),
    },
    {
      key: 'csat',
      label: 'Rating',
      optional: true,
      shrink: true,
      align: 'num',
      render: (t) => (Number(t.csat_score) > 0 ? html`<span title=${`Rated ${t.csat_score} of 5`}>${t.csat_score} of 5</span>` : html`<span class="mcsh-quiet">—</span>`),
    },
    {
      key: 'opened',
      label: 'Opened',
      optional: true,
      shrink: true,
      render: (t) => html`<span title=${when(t.created_at)}>${ago(t.created_at)}</span>`,
    },
  ];
}

function BulkBar({ count, busy, departments, onAct, onClear }) {
  // On document.body, fixed to the viewport, so selecting never moves the list.
  return html`
    <${Portal}>
    <div class="mcsh-staff-bulk" role="toolbar" aria-label="Selected tickets">
      <strong>${count} selected</strong>
      <${Button} size="sm" variant="accent" icon="user-check" disabled=${busy} onClick=${() => onAct('assign_me')}>Take<//>
      <${Button} size="sm" icon="user-minus" disabled=${busy} onClick=${() => onAct('unassign')}>Drop<//>
      <${Button} size="sm" icon="check" disabled=${busy} onClick=${() => onAct('close')}>Close…<//>
      <${Menu} label="Set priority" variant="ghost" disabled=${busy} align="left"
        items=${PRIORITIES.filter((p) => p.value).map((p) => ({ label: p.label, onClick: () => onAct('priority', p.value) }))} />
      <${Menu} label="Set department" variant="ghost" disabled=${busy} align="left"
        items=${departmentOptions(departments).map((d) => ({ label: d.label, onClick: () => onAct('department', d.value) }))} />
      <${Button} size="sm" icon="x" onClick=${onClear}>Clear<//>
    </div>
    <//>
  `;
}

const keys = (...list) => html`${list.map((k, i) => html`${i > 0 && ' '}<${Kbd} key=${k}>${k}<//>`)}`;

/** This page's keys: in the header's help tip and behind the menu's "Keyboard shortcuts"; `?` is the console's own sheet. */
function KeyHelp() {
  return html`
    <${Facts} layout="rows" items=${[
      { label: keys('j', 'k'), value: 'Move down / up' },
      { label: keys('Enter'), value: 'Peek at the highlighted ticket' },
      { label: keys('o'), value: 'Open the highlighted ticket' },
      { label: keys('x'), value: 'Select / deselect it' },
      { label: keys('t'), value: 'Take the next ticket in the queue and open it' },
      { label: keys('c'), value: 'New ticket for a customer' },
      { label: keys('/'), value: 'Search' },
      { label: keys('r', 'n', 't', 'e'), value: 'On a ticket: reply, note, take it, close' },
      { label: keys('j', 'k'), value: 'On a ticket: the next and the previous ticket of the list' },
      { label: keys('?'), value: 'Every shortcut in the console' },
    ]} />
  `;
}

export function StaffInboxPage() {
  const { filters, update, active: changed } = useUrlFilters(INBOX_FILTERS);
  const view = viewOf(filters);
  const { status, priority, department, q: needle, late, escalated, assigned_to: assignedTo } = filters;
  const page = Math.max(1, Number(filters.page) || 1);
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState('');
  const [creating, setCreating] = useState(false);
  const [help, setHelp] = useState(false);
  const [arrival, setArrival] = useState(null);
  const [audience] = useAudience();
  const departments = useDepartments();
  const me = useMe();
  const tier = supportTier(me);
  // Every ticket route answers 403 to the read-only role, reads included.
  const blocked = Boolean(me) && tier < 1;
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const peek = useQuickView();

  // An older link names its bucket by a status or a flag: it is rewritten to the view it means.
  useEffect(() => {
    const patch = migrateFilters(filters);
    if (patch) update(patch);
  }, [filters.view]);

  const request = listRequest(filters, { audience });
  const key = `${JSON.stringify(filters)}|${audience}`;

  // --- following the platform --------------------------------------------------------------------
  const arrivals = useRef({ timer: 0, pending: null, own: new Set(), announced: new Set() });
  const stream = useInboxStream({
    enabled: !blocked,
    onEvent: (frame) => {
      if (frame.reason === 'new' && frame.conversation_id != null && !arrivals.current.announced.has(frame.conversation_id)) arrivals.current.pending = frame.conversation_id;
      clearTimeout(arrivals.current.timer);
      arrivals.current.timer = setTimeout(() => { reloadAll(); }, 120);
    },
  });
  useEffect(() => () => clearTimeout(arrivals.current.timer), []);

  // The tickets and the counts are two reads: the list does not wait for the counts.
  const poll = usePoll(async () => {
    const rows = await staffApi.get(request.path);
    return { key, rows: Array.isArray(rows) ? rows : [] };
  }, { interval: stream.live ? SAFETY_POLL_MS : LIST_POLL_MS, enabled: !blocked, key: `inbox:${key}` });
  const statsPoll = usePoll(
    () => staffApi.get(withAudience('chat/staff/stats', audience)).catch(() => null),
    { interval: stream.live ? SAFETY_POLL_MS : LIST_POLL_MS, enabled: !blocked, key: `inbox-stats:${audience}` },
  );
  const reloadAll = () => { statsPoll.reload(); return poll.reload(); };

  // The Views menu reads the same cache entry and fills in when it lands; the page does not wait for it.
  useSavedViews('inbox');

  // A change of view or filter asks at once (the poll does), and the selection does not follow it.
  useEffect(() => { setSelected(new Set()); }, [key]);

  const fresh = poll.data?.key === key;
  const fetched = poll.data?.rows || [];
  const rows = request.narrow(fetched);
  const s = statsPoll.data || null;
  const drafts = draftTicketIds();
  const narrowed = changed.filter((k) => k !== 'view').length > 0;

  // A ticket that arrived: named from the reloaded list, or asked for when this view does not list it.
  useEffect(() => {
    const id = arrivals.current.pending;
    if (id == null || !poll.updatedAt) return;
    arrivals.current.pending = null;
    if (arrivals.current.announced.has(id) || arrivals.current.own.has(id)) return;
    arrivals.current.announced.add(id);
    const found = fetched.find((t) => Number(t.id) === Number(id));
    const announce = (t) => {
      if (!t) return;
      showToast(`New ticket: ${ticketNumber(t)} ${ticketTitle(t)}`);
      setArrival({ id: t.id, number: ticketNumber(t), subject: ticketTitle(t) });
    };
    if (found) announce(found);
    else staffApi.get(`chat/staff/conversations/${id}`).then(announce).catch(() => {});
  }, [poll.updatedAt]);

  /** Claim one row and open it. */
  const takeOne = async (t) => {
    if (busy) return;
    setBusy('take');
    try {
      await staffApi.post(`chat/staff/conversations/${t.id}/assign`, { agent_id: me?.user_id ?? me?.user?.id });
      showToast(`Ticket ${ticketNumber(t)} taken`);
      navigate(ticketHref(t, filters));
    } catch (err) {
      showToast(`Could not take ticket ${ticketNumber(t)} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  /** Claim the ticket at the front of the queue and open it. */
  const takeNext = async () => {
    if (busy) return;
    setBusy('take');
    try {
      const next = await staffApi.post(withAudience('chat/staff/queue/take-next', audience));
      if (!next?.id) {
        showToast('Nobody is waiting in the queue');
        reloadAll();
        return;
      }
      showToast(`Ticket ${ticketNumber(next)} taken`);
      navigate(ticketHref(next, filters));
    } catch (err) {
      showToast(`Could not take the next ticket · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const allPicked = rows.length > 0 && rows.every((t) => selected.has(t.id));
  const toggleAll = () => setSelected(allPicked ? new Set() : new Set(rows.map((t) => t.id)));

  const bulk = async (action, value) => {
    const ids = Array.from(selected);
    if (!ids.length) return;
    const tickets = `${ids.length} ticket${ids.length === 1 ? '' : 's'}`;
    if (action === 'close') {
      const ok = await confirmDialog({ title: `Close ${ids.length} ticket${ids.length === 1 ? '' : 's'}?`, body: html`<p>Each customer is told their ticket is resolved and can reopen it by replying.</p>`, confirmLabel: ids.length === 1 ? 'Close ticket' : 'Close tickets' });
      if (!ok) return;
    }
    setBusy('bulk');
    try {
      const out = await staffApi.post('chat/staff/conversations/bulk', { ids, action, value });
      const n = out?.changed ?? ids.length;
      const what = action === 'assign_me' ? 'taken' : action === 'unassign' ? 'dropped' : action === 'close' ? 'closed'
        : action === 'priority' ? `set to ${optionLabel(PRIORITIES, value).toLowerCase()} priority` : `moved to ${departmentName(value, departments)}`;
      showToast(`${n === ids.length ? tickets : `${n} of ${tickets}`} ${what}`);
      setSelected(new Set());
      reloadAll();
    } catch (err) {
      const verb = action === 'assign_me' ? 'take' : action === 'unassign' ? 'drop' : action === 'close' ? 'close' : action === 'priority' ? 'reprioritize' : 'move';
      showToast(`Could not ${verb} ${tickets} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  // The table owns `j` `k` `Enter` `o` `x`. This page adds `c` and `t`, and Escape drops the selection; nothing fires while a field has focus.
  const keysRef = useRef(null);
  keysRef.current = { takeNext, setCreating, setSelected, setHelp, can: (level) => can(me, level) };
  useEffect(() => {
    const onKey = (e) => {
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) {
        if (e.key === 'Escape') e.target.blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || dialogCount() > 0) return;
      const now = keysRef.current;
      if (e.key === 'c' && now.can('support')) { e.preventDefault(); now.setCreating(true); }
      else if (e.key === 't' && now.can('tier1')) { e.preventDefault(); now.takeNext(); }
      else if (e.key === 'Escape') { now.setSelected(new Set()); now.setHelp(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const clearNarrowing = () => update({ status: '', priority: '', department: '', q: '', late: false, escalated: false, assigned_to: '' });
  const holder = assignedTo ? (s?.claims || []).find((c) => Number(c.user_id) === Number(assignedTo)) : null;
  const chips = [
    late && { key: 'late', label: 'Past target only', onRemove: () => update({ late: false }) },
    escalated && view !== 'escalated' && { key: 'escalated', label: 'Escalated only', onRemove: () => update({ escalated: false }) },
    assignedTo && { key: 'assigned_to', label: `On ${holder?.name || `#${assignedTo}`}'s name`, onRemove: () => update({ assigned_to: '' }) },
    status && { key: 'status', label: `Status: ${optionLabel(STATUSES, status)}`, onRemove: () => update({ status: '' }) },
    priority && { key: 'priority', label: `Priority: ${optionLabel(PRIORITIES, priority)}`, onRemove: () => update({ priority: '' }) },
    department && { key: 'department', label: `Department: ${departmentName(department, departments)}`, onRemove: () => update({ department: '' }) },
    needle && { key: 'q', label: `“${needle}”`, onRemove: () => update({ q: '' }) },
  ];
  const support = can(me, 'support');
  const canWork = tier >= 1;
  // At their claim limit an engineer answers what they hold before taking more.
  const atLimit = s?.claim_limit != null && (s?.my_open ?? 0) >= s.claim_limit;
  const limitNote = atLimit ? `You hold ${s.my_open} of the ${s.claim_limit} tickets your tier may; close or release one first` : '';
  const loadingStats = !s && statsPoll.loading;

  const viewOptions = VIEWS.filter((v) => !v.tier || tier >= v.tier).map((v) => ({
    ...v,
    count: {
      queue: s?.total_waiting,
      mine: s?.my_open,
      open: s?.total_active ?? s?.open,
      waiting: s?.by_status?.awaiting_customer,
      hold: s?.total_on_hold,
      escalated: s?.escalated_waiting,
      closed: s?.by_status?.closed,
    }[v.value],
  }));

  // Filtered (a narrowing or the late marker) reads one way everywhere; a view's own empty says what it means.
  const empty = late
    ? { icon: 'check-circle', title: 'No tickets match these filters', body: 'Nothing in this view is past its target.' }
    : narrowed
      ? { icon: 'inbox', title: 'No tickets match these filters', body: needle ? `Nothing in this view matches “${needle}”.` : 'Nothing in this view matches the filters.' }
      : {
        queue: { icon: 'check-circle', title: 'No tickets waiting', body: 'Every open ticket has been taken or answered.' },
        mine: { icon: 'check-circle', title: 'No tickets on my name', body: s?.total_waiting ? 'Take the next ticket from the queue.' : 'The queue is clear too.' },
        open: { icon: 'inbox', title: 'No open tickets', body: 'The first ticket a customer opens lands here.' },
        waiting: { icon: 'check-circle', title: 'Nobody is being waited on', body: 'Tickets land here once staff replied and the customer owes the next message.' },
        hold: { icon: 'check-circle', title: 'Nothing on hold', body: 'A ticket parked until someone else answers shows here.' },
        escalated: { icon: 'check-circle', title: 'Nothing escalated', body: 'A ticket passed up to a higher tier shows here.' },
        closed: { icon: 'inbox', title: 'No closed tickets', body: 'Resolved tickets show here.' },
      }[view];

  // Tier 1 sees the queue and its own tickets; the brand-wide figures and
  // the escalations are for the tiers that read every ticket.
  const mineSub = s?.claim_limit != null
    ? `${s?.my_open ?? 0} of ${s.claim_limit} you may hold`
    : s?.my_awaiting_agent ? `${s.my_awaiting_agent} awaiting my reply` : 'Open on my name';
  const tiles = [
    html`<${Stat} key="waiting" icon="clock" tone="warn" label="Waiting" value=${s?.total_waiting} loading=${loadingStats} quiet=${s != null && !s.total_waiting}
      sub=${s?.oldest_waiting_seconds != null && s.total_waiting ? `Oldest ${duration(s.oldest_waiting_seconds)}` : 'Unassigned, no reply yet'}
      href="/staff/inbox" active=${view === 'queue' && !late && !narrowed} />`,
    html`<${Stat} key="mine" icon="user-check" tone=${atLimit ? 'warn' : 'mem'} label="Yours" value=${s?.my_open} loading=${loadingStats} quiet=${s != null && !s.my_open}
      sub=${mineSub} href="/staff/inbox?view=mine" active=${view === 'mine' && !narrowed} />`,
    tier >= 2 && html`<${Stat} key="open" icon="activity" tone="info" label="Open" value=${s?.open ?? s?.total_active} loading=${loadingStats}
      sub=${s?.total_on_hold ? `${s.total_on_hold} more on hold` : 'Still being worked'} href="/staff/inbox?view=open" active=${view === 'open' && !late && !narrowed} />`,
    html`<${Stat} key="late" icon="alert-triangle" tone="danger" label="Past SLA" value=${s?.sla_breached ?? 0} loading=${loadingStats} quiet=${s != null && !s.sla_breached}
      sub=${s?.sla_breached ? 'Reply or resolution late' : 'Every target is met'} href="/staff/inbox?view=open&late=1" active=${Boolean(late)} />`,
    tier >= 2 && html`<${Stat} key="first" icon="timer" tone="muted" label="First reply" value=${s?.avg_first_response_seconds != null ? duration(s.avg_first_response_seconds) : '—'} loading=${loadingStats}
      sub="Average, last 30 days" href=${support ? '/staff/inbox/analytics' : undefined} />`,
    tier >= 2 && html`<${Stat} key="closed" icon="check-circle" tone="accent" label="Closed today" value=${s?.closed_today ?? 0} loading=${loadingStats} quiet=${s != null && !s.closed_today}
      sub="Since midnight, brand time" href="/staff/inbox?view=closed" active=${view === 'closed' && !narrowed} />`,
  ].filter(Boolean);

  if (blocked) {
    return html`
      <${StaffPage} icon="inbox" title="Inbox" subtitle="Support tickets">
        <${Callout} tone="info" icon="lock" compact>${TICKETS_ROLES_NOTE}<//>
      <//>
    `;
  }

  return html`
    <${StaffPage} icon="inbox" title="Inbox" subtitle=${SUBTITLE[audience] || SUBTITLE.all}
      badge=${html`<${LiveIndicator} live=${stream.live} at=${stream.lastEventAt} />`}
      help=${html`<${KeyHelp} />`}
      onRefresh=${reloadAll} updatedAt=${poll.updatedAt}
      actions=${html`
        ${canWork && html`<${Button} size="sm" variant="accent" icon="user-check" disabled=${!s?.total_waiting || atLimit} loading=${busy === 'take'} onClick=${takeNext} title=${limitNote || 'Claim the ticket at the front of the queue and open it (T)'}>Take next${s?.total_waiting ? ` (${s.total_waiting})` : ''}<//>`}
        ${support && html`<${Button} size="sm" icon="bar-chart" href="/staff/inbox/analytics" title=${ANALYTICS_ROLES_NOTE}>Analytics<//>`}
        <${Menu} ariaLabel="More" items=${[
          support && { label: 'New ticket…', icon: 'plus', hint: 'C', onClick: () => setCreating(true) },
          { label: 'Canned replies', icon: 'clipboard-list', href: '/staff/inbox/canned' },
          { label: 'Keyboard shortcuts', icon: 'keyboard', onClick: () => setHelp(true) },
        ].filter(Boolean)} />
      `}
    >
      ${creating && html`<${NewTicketModal} onClose=${() => setCreating(false)} onCreated=${(made) => { setCreating(false); if (made?.id != null) arrivals.current.own.add(made.id); reloadAll(); }} />`}
      ${help && html`
        <${StaffModal} title="Keyboard shortcuts" icon="keyboard" size="sm" onClose=${() => setHelp(false)}
          footer=${html`<${Button} variant="accent" onClick=${() => setHelp(false)}>Close<//>`}>
          <${KeyHelp} />
        <//>
      `}
      ${poll.error && !poll.data && html`<${LoadError} message=${poll.error} onRetry=${poll.reload} />`}
      ${poll.error && poll.data && html`<${Callout} tone="warn" compact>Could not refresh the list · ${poll.error}. It shows what loaded ${ago(poll.updatedAt)}.<//>`}
      ${arrival && html`
        <${Callout} tone="accent" icon="inbox" title=${`New ticket ${arrival.number}`}
          actions=${html`
            <${Button} size="sm" variant="outline" href=${ticketHref({ id: arrival.id }, filters)} onClick=${() => setArrival(null)}>Open<//>
            <${IconButton} icon="x" label="Dismiss" onClick=${() => setArrival(null)} />
          `}>${arrival.subject}<//>
      `}

      <${StaffGate} ready=${!poll.loading} wait=${html`<${StaffWait} tiles=${tiles} rows=${8} />`}>
      <${StatStrip} cols=${tiles.length}>${tiles}<//>

      <div class="mcsh-staff-inbox-views">
        <${Segmented} ariaLabel="View" value=${view} options=${viewOptions}
          onChange=${(v) => update({ view: v, status: '', escalated: false, assigned_to: '', late: false })} />
        <${ViewsMenu} entity="inbox" filters=${filters} defaults=${INBOX_FILTERS} presets=${PRESETS} onApply=${(patch) => update(patch)} />
      </div>

      <${Panel} flush>
        <${Toolbar}
          active=${chips}
          onReset=${narrowed ? clearNarrowing : undefined}
          count=${page === 1 && rows.length > 0 && rows.length < PAGE ? rows.length : undefined}
          countLabel=${rows.length === 1 ? 'ticket' : 'tickets'}
        >
          <${SearchField} size="sm" shortcut debounce=${400} value=${needle} onChange=${(text) => update({ q: text })} onSubmit=${(text) => update({ q: text.trim() })}
            placeholder="Subject, message text, customer email or #number" ariaLabel="Search tickets" />
          <div class="mcsh-staff-toolbar__picks">
            <${Select} value=${status} options=${STATUSES} onChange=${(v) => update({ status: v })} aria-label="Status" class="mcsh-staff-pick" />
            <${Select} value=${priority} options=${PRIORITIES} onChange=${(v) => update({ priority: v })} aria-label="Priority" class="mcsh-staff-pick" />
            <${Select} value=${department} options=${[{ value: '', label: 'Any department' }, ...departmentOptions(departments, department)]} onChange=${(v) => update({ department: v })} aria-label="Department" class="mcsh-staff-pick" />
          </div>
        <//>
        ${support && selected.size > 0 && html`<${BulkBar} count=${selected.size} busy=${busy === 'bulk'} departments=${departments} onAct=${bulk} onClear=${() => setSelected(new Set())} />`}
        <${DataTable}
          columnsId="inbox"
          keyboard
          stack
          quickView=${{ kind: 'ticket', idKey: 'id', open: peek.open }}
          loading=${!fresh}
          rows=${rows}
          emptyIcon=${empty.icon}
          emptyTitle=${empty.title}
          emptyBody=${empty.body}
          emptyAction=${narrowed || late
            ? html`<${Button} size="sm" variant="outline" onClick=${clearNarrowing}>Clear filters<//>`
            : view === 'mine' && canWork && !atLimit && s?.total_waiting ? html`<${Button} size="sm" variant="accent" icon="user-check" loading=${busy === 'take'} onClick=${takeNext}>Take next<//>` : undefined}
          rowHref=${(t) => ticketHref(t, filters)}
          rowClass=${(t) => (selected.has(t.id) ? 'is-selected' : '')}
          rowMenu=${(t) => [
            { label: 'Open ticket', icon: 'arrow-up-right', href: ticketHref(t, filters) },
            t.customer_id && { label: 'Open customer', icon: 'user', href: `/staff/customers/${t.customer_id}` },
          ].filter(Boolean)}
          menuLabel=${(t) => `Actions for ticket ${ticketNumber(t)}`}
          pagination=${{ offset: (page - 1) * PAGE, limit: PAGE, count: fetched.length, onPageChange: (offset) => update({ page: Math.floor(offset / PAGE) + 1 }) }}
          columns=${ticketColumns({
            showAssignee: view !== 'mine', departments, selected, drafts, filters,
            onToggle: toggle, onToggleAll: toggleAll, allPicked, somePicked: selected.size > 0 && !allPicked,
            onTake: canWork && !atLimit && me?.user_id ? takeOne : null,
            myName: me?.name || me?.user?.name || '',
            selectable: support,
          })}
        />
      <//>
      <//>
      ${peek.node}
      ${confirmModal}
    <//>
  `;
}
