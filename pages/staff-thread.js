/**
 * One ticket opened: the ticket workspace.
 *
 * On a wide page it is three panes. On the left the list the member came
 * from (the inbox links carry their filters in `from`, so the pane re-reads
 * the same filtered list and `j` / `k` step through it); in the middle the
 * conversation and the composer; on the right the rail with the ticket's
 * facts, the customer, their servers, the timing and the notes. Narrower, the
 * list is gone ("Back to inbox" keeps the filters) and the rail stacks
 * under the thread.
 *
 * The page keeps itself current: the chat socket says when a ticket changed,
 * the page reloads the thread and the list, and an 8s poll covers the time
 * the socket is down (45s while it is up, for the changes it does not carry).
 * The socket follows this ticket too, so a message, a request card or the
 * customer's typing arrives as it happens. A heartbeat tells the API which
 * ticket is open so a teammate sees it.
 *
 * Actions keep their tier: Take it, Close and Reopen are the header's one
 * primary, and the rest (transfer, release, escalate, close as a duplicate)
 * sit behind the ⋯ menu. A role that cannot act on this ticket sees the
 * control with the reason it is off.
 *
 * Keys: `r` reply, `n` note, `t` take it, `e` close, `j` / `k` the next and
 * previous ticket of the list, `Esc` leaves the box.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { showToast } from '../components/toast.js';
import { SkeletonRows } from '../components/skeleton.js';
import { navigate } from '../router.js';
import { can, supportTier, useAudience, useMe } from '../lib/staff-view.js';
import { LogViewer } from '../components/staff-log-viewer.js';
import { rememberRecord } from '../components/staff-palette.js';
import { downloadWithToken } from '../components/staff-invoice-actions.js';
import { RequestModal } from '../components/staff-ticket-requests.js';
import { EscalateModal, ReleaseModal, Transfer } from '../components/staff-ticket-dialogs.js';
import { TicketComposer } from '../components/staff-ticket-composer.js';
import { TicketPane, positionText, useFillViewport, usePaneVisible } from '../components/staff-ticket-pane.js';
import { TicketRail } from '../components/staff-ticket-rail.js';
import { TicketThread } from '../components/staff-ticket-thread.js';
import { clearDraft, placeholderValues } from '../lib/staff-compose.js';
import {
  Button,
  Callout,
  CustomerLink,
  Link,
  LoadError,
  Menu,
  Panel,
  StaffGate,
  StaffPage,
  StatusPill,
  ago,
  departmentName,
  describe,
  dialogCount,
  useDepartments,
  useLoad,
  usePoll,
  useInboxStream,
  toDate,
  useStaffConfirm,
  when,
} from '../components/staff-ui.js';
import {
  INBOX_FILTERS, INBOX_PAGE, TICKETS_ROLES_NOTE, TicketManagedPill, TicketTierPill, firstReplyAt, inboxHref, listRequest, parseFrom, ticketHref, ticketNumber, ticketTitle, viewLabel,
} from '../lib/staff-tickets.js';

const html = htm.bind(h);

const THREAD_POLL_MS = 8000;
/** While the socket is up it says when a message arrives; this covers what it does not carry (a priority or tag edit). */
const SAFETY_POLL_MS = 45000;
/** The API forgets a ticket nobody has pinged in a minute. */
const HEARTBEAT_MS = 20000;
const LIST_POLL_MS = 20000;
/** How long the team list read for one ticket serves the next ones. */
const TEAM_FRESH_MS = 300000;
/** A typing frame that is not followed by another within this long means the customer stopped. */
const TYPING_LAPSE_MS = 4000;

/** Attachments come down with the staff token, so a plain href would 401. */
function downloadAttachment(conversationId, a) {
  const name = a.file_name || a.filename || a.name || 'attachment';
  downloadWithToken(`chat/staff/conversations/${conversationId}/attachments/${a.id}`, name)
    .catch((err) => showToast(`Could not download ${name} · ${describe(err)}`, 'error'));
}

/**
 * The one needs-attention callout of the page: a teammate with the ticket
 * open, a first reply past its target. One line per flag, one action each:
 * the same strip the customer and mail records carry.
 */
function Attention({ flags, busy }) {
  const rows = flags.filter(Boolean);
  if (!rows.length) return null;
  const one = rows.length === 1;
  const tone = rows.some((f) => f.tone === 'danger') ? 'danger' : 'warn';
  const act = (f) => f.action && html`<${Button} size="sm" variant="outline" icon=${f.action.icon} loading=${f.action.busy} disabled=${Boolean(busy)} onClick=${f.action.onClick}>${f.action.label}<//>`;
  return html`
    <${Callout} tone=${tone} icon=${one ? rows[0].icon : 'alert-triangle'} title=${one ? rows[0].title : 'Needs attention'} actions=${one ? act(rows[0]) : undefined}>
      ${one
        ? rows[0].text
        : rows.map((f) => html`
          <div key=${f.title} class="mcsh-staff-flag">
            <${Icon} name=${f.icon} size=${14} /><span>${f.title}. ${f.text}</span>
            <div>${act(f)}</div>
          </div>
        `)}
    <//>
  `;
}

/** Whether a keystroke is going into a field, a dialog or an open menu: the page's keys leave it alone. */
function typingIn(e) {
  const tag = String(e.target?.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(e.target?.isContentEditable);
}

const somethingOpen = () => dialogCount() > 0 || Boolean(document.querySelector('[data-staff-popover], .mcsh-pick.is-open'));

/**
 * The ticket at the front of the queue that is not this one. `tickKey` says
 * when to read: it is the ticket's status, empty until the ticket is on
 * screen. So the queue is read once the ticket is shown and again when its
 * status changes (closing it is what sends the member to the next one), and
 * the thread's poll leaves it alone.
 */
function useNextInQueue(id, tickKey) {
  const next = useLoad(() => staffApi.get('chat/staff/queue?limit=2').catch(() => []), [id, tickKey], { key: `thread:next:${id}:${tickKey}`, enabled: Boolean(tickKey) });
  const rows = Array.isArray(next.data) ? next.data : [];
  return rows.find((r) => Number(r.id) !== Number(id)) || null;
}

export function StaffThreadPage({ id }) {
  const me = useMe();
  const tier = supportTier(me);
  // Every ticket route answers 403 to the read-only role, reads included.
  const blocked = Boolean(me) && tier < 1;
  const [audience] = useAudience();
  const departments = useDepartments();
  // The team feeds the Assigned to pick and the transfer dialog, and the canned replies the composer's picker:
  // each is read when the pointer or the focus first reaches the part that uses it, so a ticket that is only
  // read asks for neither. (The team is also read for a ticket somebody holds: see below.)
  const [wantTeam, setWantTeam] = useState(false);
  const [wantCanned, setWantCanned] = useState(false);
  const canned = useLoad(() => staffApi.get('chat/staff/canned-responses').catch(() => []), [], { key: 'thread:canned', enabled: wantCanned });
  const reachTeam = () => setWantTeam(true);
  const reachCanned = () => setWantCanned(true);
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();

  const [busy, setBusy] = useState('');
    const [jump, setJump] = useState(0);
  const [viewers, setViewers] = useState([]);
  const [requesting, setRequesting] = useState(null);
  const [reading, setReading] = useState(null);
  const [transferring, setTransferring] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [escalating, setEscalating] = useState(false);
  const myIdRef = useRef(null);
  myIdRef.current = me?.user_id ?? me?.user?.id ?? null;
  const composer = useRef(null);
  const paneRef = useRef(null);
  const gridRef = useRef(null);
  // The grid exists once the ticket has loaded; the hook re-fits then and whenever the callout above it comes or goes.

  // --- the socket ----------------------------------------------------------------------------
  // It says when a ticket changed; the page then asks again for what it shows. Frames that come
  // close together are one reload, and the thread reloads only when one of them was this ticket's.
  const frames = useRef({ timer: 0, ours: false });
  // Who is writing: the customer's own typing frames, which lapse after four quiet seconds.
  const [typing, setTyping] = useState(false);
  const typingTimer = useRef(0);
  const stream = useInboxStream({
    enabled: !blocked,
    conversationId: id,
    onEvent: (frame) => {
      if (frame.type === 'typing') {
        if (frame.actor_type === 'agent' || frame.actor_type === 'staff') return;
        clearTimeout(typingTimer.current);
        setTyping(frame.is_typing !== false);
        if (frame.is_typing !== false) typingTimer.current = setTimeout(() => setTyping(false), TYPING_LAPSE_MS);
        return;
      }
      if (frame.type === 'new_message') { clearTimeout(typingTimer.current); setTyping(false); }
      if (frame.conversation_id == null || Number(frame.conversation_id) === Number(id)) frames.current.ours = true;
      clearTimeout(frames.current.timer);
      frames.current.timer = setTimeout(() => {
        rowsPoll.reload();
        if (frames.current.ours) { frames.current.ours = false; poll.reload(); }
      }, 120);
    },
  });
  useEffect(() => () => clearTimeout(frames.current.timer), []);
  useEffect(() => {
    setTyping(false);
    return () => clearTimeout(typingTimer.current);
  }, [id]);

  // --- the ticket and its thread -----------------------------------------------------------
  const poll = usePoll(async () => {
    const [ticket, messages] = await Promise.all([
      staffApi.get(`chat/staff/conversations/${id}`),
      staffApi.get(`chat/staff/conversations/${id}/messages`),
    ]);
    return { id, ticket, messages: Array.isArray(messages) ? messages : [] };
  }, { interval: stream.live ? SAFETY_POLL_MS : THREAD_POLL_MS, enabled: !blocked, key: `thread:${id}` });
  const current = poll.data && poll.data.id === id ? poll.data : null;
  const t = current?.ticket || null;
  // A ticket somebody holds shows the holder's role beside the name, which only the team list knows, so the team is
  // read once such a ticket is on screen. It changes rarely: the answer is kept for five minutes across tickets, and
  // stepping through a list asks for it once.
  const team = usePoll(() => staffApi.get('staff/team').catch(() => []), { interval: TEAM_FRESH_MS, enabled: !blocked && (wantTeam || Boolean(t?.assigned_agent_id)), key: 'thread:team' });
  const list = current?.messages || [];
  useFillViewport(gridRef, [Boolean(t)]);
  const paneOn = usePaneVisible(paneRef, [Boolean(t)]);

  // --- the list the member came from -------------------------------------------------------
  const fromText = new URLSearchParams(window.location.search).get('from') || '';
  const guess = useRef(null);
  if (guess.current == null && t) guess.current = !fromText && t.assigned_agent_id && Number(t.assigned_agent_id) === Number(myIdRef.current) ? 'mine' : 'queue';
  const filters = fromText ? parseFrom(fromText) : { ...INBOX_FILTERS, view: guess.current || 'queue' };
  const listKey = `${JSON.stringify(filters)}|${audience}`;
  const request = listRequest(filters, { audience });
  const rowsPoll = usePoll(async () => {
    const rows = await staffApi.get(request.path);
    return { key: listKey, rows: request.narrow(rows), count: Array.isArray(rows) ? rows.length : 0 };
  }, { interval: (paneOn ? LIST_POLL_MS : LIST_POLL_MS * 3) * (stream.live ? 3 : 1), enabled: !blocked && Boolean(me), key: `thread:rows:${listKey}` });
  const pane = rowsPoll.data && rowsPoll.data.key === listKey ? rowsPoll.data : null;
  const paneRows = pane?.rows || [];
  const at = paneRows.findIndex((r) => Number(r.id) === Number(id));
  // A row opens carrying the filters it was found under, so the list stays the same as the member steps through it.
  const sameList = (row) => ticketHref(row, fromText ? filters : null);

  // A new ticket or a new list is a new key: the poll draws what it kept for it and asks again at once.

  const hub = useLoad(() => (t?.customer_id ? staffApi.get(`staff/customers/${t.customer_id}`).catch(() => null) : Promise.resolve(null)), [t?.customer_id]);
  const customerId = t?.customer_id;
  // The fleet is Tier 2's to watch; below it the services' own status stands in.
  const fleet = useLoad(() => (customerId && can(me, 'tier2') ? staffApi.get(`staff/servers?customer_id=${customerId}&limit=20`).catch(() => null) : Promise.resolve(null)), [customerId, me?.role]);
  const nextTicket = useNextInQueue(id, t ? String(t.status || 'open') : '');

  // --- presence --------------------------------------------------------------------------------
  // "I have this one open": the answer says who else does, and the row stays fresh for as long as it is sent.
  const heartbeat = () => {
    if (blocked) return;
    staffApi.post(`chat/staff/conversations/${id}/viewing`)
      .then((out) => {
        const rows = Array.isArray(out?.viewers) ? out.viewers.filter((v) => v && typeof v === 'object') : [];
        const mine = myIdRef.current;
        setViewers(mine == null ? rows : rows.filter((v) => Number(v.user_id) !== Number(mine)));
      })
      .catch(() => {});
  };
  useEffect(() => {
    setViewers([]);
    setTransferring(false);
    setRequesting(null);
    setReading(null);
    setReleasing(false);
    setEscalating(false);
    heartbeat();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') heartbeat(); }, HEARTBEAT_MS);
    const onShow = () => { if (document.visibilityState === 'visible') heartbeat(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onShow); };
  }, [id, blocked]);

  const isClosed = String(t?.status || '') === 'closed';
  const number = t?.conversation_number || id;
  const name = `Ticket #${number}`;

  // The header's refresh spins for the click, not for the poll.
  const refresh = () => { hub.reload(); fleet.reload(); rowsPoll.reload(); return poll.reload(); };

  // The palette's recent records: named once the ticket is on screen, not on every poll.
  useEffect(() => {
    if (!t) return;
    rememberRecord({
      path: `/staff/inbox/${id}`,
      label: ticketTitle(t),
      kind: 'ticket',
      hint: [ticketNumber(t), t.user_name || t.user_email || t.email_from].filter(Boolean).join(' · '),
    });
  }, [id, t?.subject]);

  /**
   * Runs one action; `true` when it went through, so a follow-up can depend on
   * it. `failed` is what the error toast opens with ("Could not close ticket #12").
   */
  async function act(kind, fn, done, failed = `Could not update ${name}`) {
    setBusy(kind);
    try {
      await fn();
      if (done) showToast(done);
      poll.reload();
      return true;
    } catch (err) {
      showToast(`${failed} · ${describe(err)}`, 'error');
      return false;
    } finally {
      setBusy('');
    }
  }

  /** An action on the customer's record or a server of theirs: only the rail's own data is asked again. */
  async function run(key, fn, done, failed) {
    setBusy(key);
    try {
      await fn();
      if (done) showToast(done);
      hub.reload();
      return true;
    } catch (err) {
      showToast(`${failed} · ${describe(err)}`, 'error');
      return false;
    } finally {
      setBusy('');
    }
  }

  /** The API's rule, mirrored: below Tier 3 an engineer acts on an unclaimed ticket at their tier, or their own. */
  const mayAct = (tk) => {
    if (!tk) return false;
    const own = tk.assigned_agent_id && myIdRef.current && Number(tk.assigned_agent_id) === Number(myIdRef.current);
    return tier >= 3 || Boolean(own) || (!tk.assigned_agent_id && (Number(tk.escalated_tier) || 1) <= tier);
  };

  /** Canned replies that also set the ticket's status, priority or tags: applied after the reply is in. */
  const applyActions = async (actions, closed) => {
    const changes = {};
    if (actions?.status && actions.status !== 'closed' && !closed) changes.status = actions.status;
    if (actions?.priority) changes.priority = actions.priority;
    if (actions?.add_tags?.length) changes.tags = [...new Set([...(Array.isArray(t?.tags) ? t.tags : []), ...actions.add_tags])].slice(0, 10);
    if (!Object.keys(changes).length) return;
    try {
      await staffApi.patch(`chat/staff/conversations/${id}`, changes);
    } catch (err) {
      showToast(`Reply sent, but could not apply the canned reply's changes to ${name.toLowerCase()} · ${describe(err)}`, 'error');
    }
  };

  const send = ({ mode, body, closeAfter, actions, requestId }) => {
    const sendMode = mayAct(t) ? mode : 'note';
    return act('send', async () => {
      if (sendMode === 'note') await staffApi.post(`chat/staff/conversations/${id}/internal-note`, { body, client_request_id: requestId });
      else await staffApi.post(`chat/staff/conversations/${id}/messages`, { body, close: closeAfter, client_request_id: requestId });
      clearDraft(id, sendMode);
      setJump((n) => n + 1);
      hub.reload();
      if (sendMode === 'reply' && actions) await applyActions(actions, closeAfter);
    }, sendMode === 'note' ? `Note added to ${name.toLowerCase()}` : closeAfter ? `Reply sent and ${name.toLowerCase()} closed` : isClosed ? `Reply sent and ${name.toLowerCase()} reopened` : 'Reply sent',
    sendMode === 'note' ? 'Could not add the note' : 'Could not send the reply');
  };

  /** Close, then go straight to the next ticket waiting: the queue loop. */
  const closeAndNext = async () => {
    const target = nextTicket;
    const ok = await confirmDialog({
      title: 'Close this ticket and open the next?',
      body: html`<p>The customer is told it is resolved and can reopen it by replying. ${target ? html`Next up: <strong>${ticketTitle(target)}</strong>.` : 'Nobody else is waiting; you land on the inbox.'}</p>`,
      confirmLabel: target ? 'Close and open next' : 'Close and go to inbox',
    });
    if (!ok) return;
    const done = await act('close', () => staffApi.post(`chat/staff/conversations/${id}/close`), `${name} closed`, `Could not close ${name.toLowerCase()}`);
    if (done) navigate(target ? `/staff/inbox/${target.id}` : '/staff/inbox');
  };

  const patch = (changes, done) => act('patch', () => staffApi.patch(`chat/staff/conversations/${id}`, changes), done);
  const agentName = (agentId) => (team.data || []).find((m) => Number(m.user_id) === Number(agentId))?.name || 'a teammate';
  const assign = (agentId) => act('assign', () => staffApi.post(`chat/staff/conversations/${id}/assign`, { agent_id: agentId ? Number(agentId) : null }),
    agentId && Number(agentId) === Number(myIdRef.current) ? `${name} taken` : agentId ? `${name} assigned to ${agentName(agentId)}` : `${name} unassigned`,
    agentId ? `Could not assign ${name.toLowerCase()}` : `Could not unassign ${name.toLowerCase()}`);

  const transfer = ({ agent_id, department, note }) => act('transfer', async () => {
    await staffApi.post(`chat/staff/conversations/${id}/transfer`, { agent_id, department });
    if (note) await staffApi.post(`chat/staff/conversations/${id}/internal-note`, { body: `Transferred: ${note}` });
  }, `${name} transferred`, `Could not transfer ${name.toLowerCase()}`);

  const close = async () => {
    const ok = await confirmDialog({
      title: 'Close this ticket?',
      body: html`<p>The customer is told it is resolved and can reopen it by replying.</p>`,
      confirmLabel: 'Close ticket',
    });
    if (!ok) return;
    act('close', () => staffApi.post(`chat/staff/conversations/${id}/close`), `${name} closed`, `Could not close ${name.toLowerCase()}`);
  };

  const reopen = () => act('reopen', () => staffApi.post(`chat/staff/conversations/${id}/reopen`), `${name} reopened`, `Could not reopen ${name.toLowerCase()}`);

  /** Close this one as a duplicate of another of the customer's, and go work that one. */
  const duplicateOf = async (other) => {
    const ok = await confirmDialog({
      title: `Same issue as ${ticketNumber(other)}?`,
      body: html`<p>This ticket is closed with a line telling the customer the conversation carries on in <strong>${ticketNumber(other)} ${other.subject || ''}</strong>, which gets an internal note pointing back here. You land on that ticket.</p>`,
      confirmLabel: 'Close as duplicate',
    });
    if (!ok) return;
    const done = await act('duplicate', () => staffApi.post(`chat/staff/conversations/${id}/duplicate`, { of: other.id }), `${name} closed as a duplicate of ${ticketNumber(other)}`, `Could not close ${name.toLowerCase()} as a duplicate`);
    if (done) { clearDraft(id); navigate(`/staff/inbox/${other.id}`); }
  };

  const release = (note) => act('release', async () => {
    await staffApi.post(`chat/staff/conversations/${id}/release`, { note: note || undefined });
    setReleasing(false);
  }, `${name} is back in the queue`, `Could not release ${name.toLowerCase()}`);

  const escalateTier = (target, note) => act('escalate-tier', async () => {
    await staffApi.post(`chat/staff/conversations/${id}/escalate-tier`, { tier: target, note: note || undefined });
    setEscalating(false);
  }, target ? `${name} escalated to Tier ${target}` : `${name} is open to any tier again`, `Could not escalate ${name.toLowerCase()}`);

  const ask = (payload) => act('request', async () => {
    await staffApi.post(`chat/staff/conversations/${id}/requests`, payload);
    setRequesting(null);
  }, payload.kind === 'logs' ? 'Log request sent to the customer' : 'Access request sent to the customer', 'Could not send the request');
  const cancelRequest = (r) => act(`cancel-${r.id}`, () => staffApi.post(`chat/staff/conversations/${id}/requests/${r.id}/cancel`), 'Request withdrawn', 'Could not withdraw the request');
  const releaseRequest = (r) => act(`release-${r.id}`, () => staffApi.post(`chat/staff/conversations/${id}/requests/${r.id}/release`), `Access to ${r.server_name || 'the server'} released`, 'Could not release the access');

  const escalate = async () => {
    const ok = await confirmDialog({
      title: 'Escalate to Coritan support?',
      body: html`<p>This opens a conversation with Coritan support on your Coritan account, titled [Escalated] and this ticket's subject, and adds a line here with its number. It carries only that subject, so add what Coritan needs to know on your Coritan dashboard. This ticket stays open here.</p>`,
      confirmLabel: 'Escalate to Coritan support',
    });
    if (!ok) return;
    act('escalate', () => staffApi.post(`chat/staff/conversations/${id}/escalate`), `${name} escalated to Coritan support`, `Could not escalate ${name.toLowerCase()} to Coritan support`);
  };

  // The customer's records, from the rail: a server's power, a port, a note, a verification email.
  const power = (s, signal) => run(`power-${s.id}`, () => staffApi.post(`staff/servers/${s.server_uuid}/power`, { signal }), `${s.hostname || 'The server'} restarted`, `Could not restart ${s.hostname || 'the server'}`);
  // A port-request ticket: granting it is one call, and the reply can quote the port the toast names.
  const portRequest = Array.isArray(t?.tags) && t.tags.includes('port-request');
  const addPort = (s) => run(`port-${s.id}`, async () => {
    const alloc = await staffApi.post(`staff/servers/${s.server_uuid}/allocations`, { notes: `port request #${t?.conversation_number || t?.id}` });
    showToast(alloc?.port ? `Port ${alloc.port} added to ${s.hostname || 'the server'}` : `Port added to ${s.hostname || 'the server'}`);
    fleet.reload();
  }, null, `Could not add a port to ${s.hostname || 'the server'}`);
  const customer = hub.data?.customer;
  const who = customer?.display_name || customer?.email || t?.user_name || t?.user_email || 'the customer';
  const resend = () => run('verify', () => staffApi.post(`staff/customers/${customerId}/resend-verification`), `Verification email sent to ${customer?.email}`, `Could not resend the verification email to ${customer?.email}`);
  // A note about the customer, not the ticket: it is there on their next ticket too, which an internal note on this one is not.
  const addNote = (body) => run('note', async () => { await staffApi.post(`staff/customers/${customerId}/notes`, { body }); }, `Note saved on ${who}`, `Could not save the note on ${who}`);

  // --- keys --------------------------------------------------------------------------------------
  const step = (delta) => {
    if (at < 0 || !paneRows.length) return;
    const next = paneRows[at + delta];
    if (next) navigate(sameList(next));
  };
  const keys = useRef(null);
  keys.current = { step, close, assign, t };
  useEffect(() => {
    const onKey = (e) => {
      if (typingIn(e)) {
        if (e.key === 'Escape') e.target.blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || somethingOpen()) return;
      const now = keys.current;
      const tk = now.t;
      if (e.key === 'r') { e.preventDefault(); composer.current?.focus('reply'); }
      if (e.key === 'n') { e.preventDefault(); composer.current?.focus('note'); }
      if (e.key === 'j') { e.preventDefault(); now.step(1); }
      if (e.key === 'k') { e.preventDefault(); now.step(-1); }
      if (e.key === 'e' && tk && String(tk.status) !== 'closed') { e.preventDefault(); now.close(); }
      if (e.key === 't' && tk && String(tk.status) !== 'closed' && myIdRef.current && Number(tk.assigned_agent_id) !== Number(myIdRef.current)) { e.preventDefault(); now.assign(myIdRef.current); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (blocked) {
    return html`
      <${StaffPage} icon="inbox" title=${`Ticket #${id}`} back=${{ href: '/staff/inbox', label: 'Inbox' }}>
        <${Callout} tone="info" icon="lock" compact>${TICKETS_ROLES_NOTE}<//>
      <//>
    `;
  }
  if (poll.error && !current) {
    return html`<${StaffPage} icon="inbox" title="Ticket" back=${{ href: '/staff/inbox', label: 'Inbox' }}><${LoadError} message=${poll.error} onRetry=${poll.reload} /><//>`;
  }
  const standIn = html`
    <div class="mcsh-staff-ticket-grid">
      <div class="mcsh-staff-ticket-grid__pane"><${SkeletonRows} rows=${6} height="3.25rem" panel=${false} /></div>
      <${Panel} class="mcsh-staff-ticket-main"><${SkeletonRows} rows=${5} height="3.5rem" panel=${false} /><//>
      <${Panel} class="mcsh-staff-ticket-grid__rail"><${SkeletonRows} rows=${6} height="2.25rem" panel=${false} /><//>
    </div>
  `;
  if (!t) {
    return html`
      <${StaffPage} class="mcsh-staff-ticket-page" icon="inbox" title=${`Ticket #${id}`} back=${{ href: '/staff/inbox', label: 'Inbox' }}>
        ${standIn}
      <//>
    `;
  }

  const closed = isClosed;
  const myId = myIdRef.current;
  const mine = t.assigned_agent_id && myId && Number(t.assigned_agent_id) === Number(myId);
  // What the API lets this tier do here: below Tier 3, act on an unclaimed
  // ticket at your tier or on your own; anything else is a note at most.
  const ticketTier = Number(t.escalated_tier) || 1;
  const canAct = mayAct(t);
  const canTake = !mine && !closed && Boolean(myId) && ticketTier <= tier && (tier >= 3 || !t.assigned_agent_id);
  const holderName = t.assigned_agent_name || (t.assigned_agent_id ? `#${t.assigned_agent_id}` : '');
  const holdReason = t.assigned_agent_id
    ? `${holderName} holds this ticket. Tier 3 can reassign it`
    : `Escalated to Tier ${ticketTier}. Only that tier and above take it`;
  const teamRows = team.data || [];
  const customerLabel = t.user_name || t.user_email || t.email_from || '';
  const values = placeholderValues({ ticket: t, customer: hub.data?.customer, me, services: hub.data?.services || [] });
  // "Overdue" only while the customer has heard nothing: a reply in the thread
  // counts even when the API's stamp has not caught up.
  const repliedAt = firstReplyAt(t, list);
  const firstDue = t.sla_first_response_due_at && !repliedAt ? toDate(t.sla_first_response_due_at) : null;
  const overdue = firstDue != null && firstDue < new Date();
  const otherOpen = (hub.data?.tickets || []).filter((o) => Number(o.id) !== Number(t.id) && String(o.status) !== 'closed').slice(0, 4);
  const where = positionText(at, paneRows.length, (pane?.count || 0) >= INBOX_PAGE);

  // Actions on the ticket, then where to go from here, then the one that
  // changes its priority for the whole team.
  const escalateLabel = tier >= 3 && t.escalated_tier ? 'Change the escalation…' : tier < 2 ? 'Escalate to Tier 2 or 3…' : 'Escalate to Tier 3…';
  const more = [
    !closed && canAct && canTake && { label: 'Close ticket…', icon: 'check', onClick: close, disabled: Boolean(busy) },
    !closed && canAct && { label: 'Close and next…', icon: 'check-circle', hint: nextTicket ? `then ${ticketNumber(nextTicket)}` : 'then the inbox', onClick: closeAndNext, disabled: Boolean(busy) },
    !closed && canAct && { label: 'Transfer…', icon: 'arrow-right-left', onClick: () => { reachTeam(); setTransferring(true); }, disabled: Boolean(busy) },
    !closed && canAct && t.assigned_agent_id && { label: 'Release to the queue…', icon: 'user-minus', onClick: () => setReleasing(true), disabled: Boolean(busy) },
    !closed && canAct && { label: escalateLabel, icon: 'arrow-up', onClick: () => setEscalating(true), disabled: Boolean(busy) },
    !closed && canAct && otherOpen.length > 0 && { heading: 'Same issue as…' },
    ...(!closed && canAct ? otherOpen.map((o) => ({ label: `${ticketNumber(o)} ${o.subject || ''}`.trim(), icon: 'git-branch', onClick: () => duplicateOf(o), disabled: Boolean(busy) })) : []),
    !closed && canAct && { separator: true },
    nextTicket && { label: 'Open next waiting', icon: 'chevron-right', hint: nextTicket.subject || '', href: `/staff/inbox/${nextTicket.id}` },
    t.customer_id && { label: 'Open customer', icon: 'user', href: `/staff/customers/${t.customer_id}`, hint: customerLabel || undefined },
    t.service_id && { label: 'Open order', icon: 'package', href: `/staff/orders/${t.service_id}`, hint: `Order #${t.service_id}` },
    { label: 'Canned replies', icon: 'clipboard-list', href: '/staff/inbox/canned' },
    !closed && can(me, 'support') && { separator: true },
    !closed && can(me, 'support') && { label: 'Escalate to Coritan support…', icon: 'life-buoy', onClick: escalate, disabled: Boolean(busy) },
  ].filter(Boolean);

  const primary = closed
    ? html`<${Button} size="sm" variant="accent" icon="rotate-cw" loading=${busy === 'reopen'} disabled=${Boolean(busy) && busy !== 'reopen'} disabledReason=${canAct ? undefined : holdReason} onClick=${reopen}>Reopen ticket<//>`
    : canTake
      ? html`<${Button} size="sm" variant="accent" icon="user-check" disabled=${!myId} loading=${busy === 'assign'} onClick=${() => assign(myId)} title="Assign the ticket to me (T)">Take it<//>`
      : html`<${Button} size="sm" icon="check" disabled=${(Boolean(busy) && busy !== 'close') || !canAct} loading=${busy === 'close'} disabledReason=${canAct ? undefined : holdReason} onClick=${close} title="Close the ticket (E)">Close ticket…<//>`;

  const crumbs = html`
    <nav class="mcsh-staff-ticket-crumbs" aria-label="Breadcrumb">
      <${Link} href="/staff/inbox" class="mcsh-staff-link">Inbox<//>
      <span aria-hidden="true">›</span>
      <${Link} href=${inboxHref(fromText ? filters : null)} class="mcsh-staff-link">${viewLabel(filters)}<//>
      <span aria-hidden="true">›</span>
      <span class="mcsh-staff-ticket-crumbs__here">${ticketNumber(t)}</span>
      ${where && html`<span class="mcsh-staff-ticket-crumbs__count">${where}</span>`}
    </nav>
  `;

  return html`
    <${StaffPage}
      class="mcsh-staff-ticket-page"
      icon="inbox"
      title=${ticketTitle(t)}
      badge=${html`<${StatusPill} status=${t.status} /> <${StatusPill} status=${t.priority} /> <${TicketTierPill} ticket=${t} /> <${TicketManagedPill} ticket=${t} />${t.escalated_tier ? html` <${StatusPill} status="pending" label=${`Tier ${t.escalated_tier}`} title=${`Escalated: only Tier ${t.escalated_tier} and above take it`} />` : ''}`}
      meta=${[
        paneOn ? crumbs : null,
        t.customer_id ? html`<${CustomerLink} id=${t.customer_id} email=${t.user_email || t.email_from} customer=${t.user_name ? { id: t.customer_id, name: t.user_name, email: t.user_email } : null} compact />` : (t.email_from || ''),
        html`<span title=${when(t.created_at)}>opened ${ago(t.created_at)}</span>`,
        t.department ? departmentName(t.department, departments) : 'No department',
        t.channel && t.channel !== 'chat' ? `by ${t.channel}` : '',
      ]}
      back=${{ href: inboxHref(fromText ? filters : null), label: 'Back to inbox' }}
      onRefresh=${refresh} updatedAt=${poll.updatedAt}
      actions=${html`
        ${primary}
        <${Menu} ariaLabel="More actions" items=${more} />
      `}
    >
      <${Attention} busy=${busy} flags=${[
        overdue && {
          tone: 'danger', icon: 'clock',
          title: `First reply overdue by ${ago(firstDue).replace(' ago', '')}`,
          text: `The target was ${when(firstDue)}; the customer has heard nothing yet.`,
          action: !mine && myId && canTake
            ? { label: 'Take it', icon: 'user-check', busy: busy === 'assign', onClick: () => assign(myId) }
            : canAct ? { label: 'Reply now', icon: 'send', onClick: () => composer.current?.focus('reply') } : undefined,
        },
        viewers.length > 0 && {
          tone: 'warn', icon: 'eye',
          title: `${viewers.map((v) => v.name).join(', ')} ${viewers.length === 1 ? 'has' : 'have'} this ticket open too`,
          text: 'Check before you both answer.',
        },
        !canAct && !closed && {
          tone: 'warn', icon: 'lock',
          title: t.assigned_agent_id ? `${holderName} holds this ticket` : `Escalated to Tier ${ticketTier}`,
          text: t.assigned_agent_id
            ? 'You can add an internal note; Tier 3 can reassign it.'
            : `Only Tier ${ticketTier} and above take it; you can add an internal note.`,
        },
      ]} />
      <div class="mcsh-staff-ticket-grid" ref=${gridRef}>
        <div class="mcsh-staff-ticket-grid__pane" ref=${paneRef}>
          <${TicketPane} filters=${filters} rows=${paneRows} loading=${!pane && rowsPoll.loading} error=${pane ? '' : rowsPoll.error} onRetry=${rowsPoll.reload}
            activeId=${id} hrefFor=${sameList} pageSize=${INBOX_PAGE} />
        </div>
        <section class="mcsh-staff-ticket-main" aria-label="Conversation">
          <${TicketThread} messages=${list} loading=${poll.loading} error=${poll.error} onRetry=${poll.reload} conversationId=${id} customer=${customerLabel} jumpKey=${jump}
            typing=${typing ? customerLabel || 'The customer' : ''}
            requestProps=${{ myId, tier, busy, onCancel: cancelRequest, onRelease: releaseRequest }}
            onDownload=${(a) => downloadAttachment(id, a)}
            onViewLog=${(a) => setReading({ path: `chat/staff/conversations/${id}/attachments/${a.id}`, fileName: a.file_name || 'log' })} />
          <${TicketComposer} key=${id} ticketId=${id} department=${t.department || ''} closed=${closed} canReply=${canAct} replyReason=${holdReason}
            canned=${Array.isArray(canned.data) ? canned.data : []} values=${values} sending=${busy === 'send'} onSend=${send} controlRef=${composer} onReach=${reachCanned} />
        </section>
        <div class="mcsh-staff-ticket-grid__rail">
          <${StaffGate} ready=${!hub.loading && !fleet.loading} wait=${html`<${Panel}><${SkeletonRows} rows=${6} height="2.25rem" panel=${false} /><//>`}>
          <${TicketRail} ticket=${t} messages=${list} me=${me} hub=${hub} fleet=${Array.isArray(fleet.data) ? fleet.data : null} departments=${departments} team=${teamRows}
            canAct=${canAct} busy=${busy} portRequest=${portRequest}
            onPatch=${patch} onAssign=${assign} onPower=${power} onAddPort=${addPort} onRequest=${canAct ? setRequesting : null}
            onDuplicate=${canAct ? duplicateOf : null} onNote=${addNote} onResend=${resend} onReachTeam=${reachTeam} />
          <//>
        </div>
      </div>
      ${transferring && html`<${Transfer} team=${teamRows} departments=${departments} current=${t.department || ''} busy=${busy === 'transfer'} onTransfer=${transfer} onClose=${() => setTransferring(false)} />`}
      ${requesting && html`<${RequestModal} kind=${requesting} services=${hub.data?.services || []} busy=${busy === 'request'} onSubmit=${ask} onClose=${() => setRequesting(null)} />`}
      ${reading && html`<${LogViewer} path=${reading.path} fileName=${reading.fileName} onClose=${() => setReading(null)} />`}
      ${releasing && html`<${ReleaseModal} busy=${busy === 'release'} onRelease=${release} onClose=${() => setReleasing(false)} />`}
      ${escalating && html`<${EscalateModal} tier=${tier} current=${Number(t.escalated_tier) || null} busy=${busy === 'escalate-tier'} onEscalate=${escalateTier} onClose=${() => setEscalating(false)} />`}
      ${confirmModal}
    <//>
  `;
}
