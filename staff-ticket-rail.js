/**
 * The right rail of the ticket workspace: what staff look at while they
 * answer. The ticket's own facts (status, priority, department, who holds
 * it), the customer, the server the ticket is about, the timing against the
 * targets, the customer's other tickets and the notes staff left on them.
 *
 * It draws what the page hands it and asks nothing itself: the page loads
 * the customer's record (`hub`) and servers (`fleet`) and owns every action,
 * so the rail never decides what a role may do. A card with nothing to say
 * is left out rather than drawn empty.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { can, roleLabel } from '../lib/staff-view.js';
import { PRIORITIES, STATUSES, firstReplyAt, isManagedTicket, isPriorityTicket, summarizeServices, ticketNumber } from '../lib/staff-tickets.js';
import { SkeletonRows } from './skeleton.js';
import {
  Avatar, Button, CopyText, Facts, IconButton, Link, PickField, RowSub, StatusPill, TextInput, ago, cx, customerName, dateOnly, departmentName as nameOf, departmentOptions,
  duration, humanize, money, toDate, when,
} from './staff-ui.js';

const html = htm.bind(h);

/** Gone or going: the customer no longer has these. */
const ENDED = ['terminated', 'pending_termination', 'cancelled', 'canceled'];

function RailCard({ title, icon, action, children, class: cls = '' }) {
  return html`
    <section class=${cx('mcsh-staff-ticket-card', cls)}>
      <header class="mcsh-staff-ticket-card__head">
        <h3 class="mcsh-staff-ticket-card__title">${icon && html`<${Icon} name=${icon} size=${13} />`}${title}</h3>
        ${action}
      </header>
      <div class="mcsh-staff-ticket-card__body">${children}</div>
    </section>
  `;
}

/** What a fleet row says about a server, as the status word the pill colors: its install state, else the daemon's power word. */
function serverWord(row, service) {
  if (service && service.server_uuid && !row) return { status: 'pending', label: 'Not provisioned' };
  if (!row) return { status: String(service?.status || 'closed'), label: humanize(service?.status) };
  const status = String(row.status || '');
  if (['install_failed', 'installing', 'suspended', 'transferring'].includes(status)) return { status, label: status === 'transferring' ? 'Moving' : humanize(status) };
  const power = String(row.power_state || '');
  if (power && power !== 'unknown') return { status: power, label: humanize(power) };
  return { status: 'active', label: humanize(status) || 'Ready' };
}

function Servers({ ticket, services, fleet, me, busy, onPower, onAddPort, portRequest, onRequest }) {
  const about = ticket?.service_id;
  const rows = [...services].sort((a, b) => (Number(a.id) === Number(about) ? -1 : Number(b.id) === Number(about) ? 1 : 0)).slice(0, 4);
  const summary = summarizeServices(services);
  const byUuid = new Map((Array.isArray(fleet) ? fleet : []).map((f) => [f.uuid, f]));
  const withServer = services.some((s) => s.server_uuid);
  return html`
    <div class="mcsh-staff-ticket-servers">
      <p class="mcsh-staff-ticket-sum">${summary.total
        ? `${summary.total} service${summary.total === 1 ? '' : 's'} · ${summary.paid ? 'paying customer' : 'free tier only'}`
        : 'No services on the account'}</p>
      ${rows.length > 0 && html`
        <ul class="mcsh-staff-ticket-servers__list">
          ${rows.map((s) => {
            const live = s.server_uuid && Array.isArray(fleet) ? byUuid.get(s.server_uuid) : null;
            const state = s.server_uuid && Array.isArray(fleet) ? serverWord(live, s) : { status: String(s.status || 'closed'), label: humanize(s.status) };
            const isAbout = Number(s.id) === Number(about);
            return html`
              <li key=${s.id} class=${cx(isAbout && 'is-about')}>
                <div class="mcsh-staff-ticket-servers__row">
                  <${Link} href=${s.server_uuid ? `/staff/servers/${s.server_uuid}` : `/staff/orders/${s.id}`} class="mcsh-staff-link mcsh-staff-ticket-servers__name">${s.hostname || s.product_name || `#${s.id}`}<//>
                  <${StatusPill} status=${state.status} label=${state.label} size="sm" />
                </div>
                ${isAbout && html`<span class="mcsh-staff-ticket-servers__about">This ticket is about it</span>`}
                ${live?.last_error && html`<p class="mcsh-staff-context__err" title=${live.last_error}>${live.last_error}</p>`}
                ${live?.address && html`<code class="mcsh-staff-code mcsh-xs">${live.address}</code>`}
                ${s.server_uuid && can(me, 'tier2') && String(s.status) === 'active' && html`
                  <div class="mcsh-staff-inline">
                    ${can(me, 'support') && html`<${Button} size="sm" icon="rotate-cw" disabled=${Boolean(busy)} loading=${busy === `power-${s.id}`} onClick=${() => onPower(s, 'restart')} title="Restart the server">Restart<//>`}
                    <${Button} size="sm" icon="terminal" href=${`/staff/servers/${s.server_uuid}?tab=console`} title=${can(me, 'support') ? 'Console, files, power' : 'Watch the console and read the logs'}>${can(me, 'support') ? 'Console' : 'Watch console'}<//>
                    ${isAbout && portRequest && onAddPort && html`<${Button} size="sm" variant="accent" icon="network" disabled=${Boolean(busy)} loading=${busy === `port-${s.id}`} onClick=${() => onAddPort(s)} title="Grant the port this ticket asks for: the next free node port is added to the server">Add a port<//>`}
                  </div>
                `}
                ${isAbout && portRequest && live && live.extra_ports > 0 && html`<p class="mcsh-quiet mcsh-xs">${live.extra_ports} extra port${live.extra_ports === 1 ? '' : 's'} on this server already · <${Link} href=${`/staff/servers/${s.server_uuid}?tab=network`} class="mcsh-staff-link">Network tab<//></p>`}
              </li>
            `;
          })}
        </ul>
      `}
      ${withServer && onRequest && html`
        <div class="mcsh-staff-inline">
          ${can(me, 'tier1') && html`<${Button} size="sm" variant="outline" icon="file-text" onClick=${() => onRequest('logs')} title="Ask the customer to share a server's logs into this ticket">Ask for logs…<//>`}
          ${can(me, 'tier2') && html`<${Button} size="sm" variant="outline" icon="key" onClick=${() => onRequest('server_access')} title="Ask the customer to add you to a server as a subuser until this ticket closes">Ask for access…<//>`}
        </div>
      `}
    </div>
  `;
}

function Notes({ notes, me, busy, onNote }) {
  const [text, setText] = useState('');
  const latest = notes.slice(0, 3);
  const submit = async (e) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    if (await onNote(body)) setText('');
  };
  return html`
    ${latest.length > 0 && html`
      <ul class="mcsh-staff-context__notes">
        ${latest.map((n) => html`<li key=${n.id}><${RowSub} title=${`${n.author_email || 'staff'} · ${when(n.created_at)}`}>${n.author_email || 'staff'} · ${ago(n.created_at)}<//><p>${n.body}</p></li>`)}
      </ul>
    `}
    ${latest.length === 0 && html`<p class="mcsh-quiet mcsh-sm">No notes on this customer yet</p>`}
    ${can(me, 'tier1') && html`
      <form class="mcsh-staff-context__note" onSubmit=${submit}>
        <${TextInput} size="sm" maxlength="2000" value=${text} onChange=${setText} disabled=${busy} placeholder="Note for whoever helps them next" aria-label="Note on the customer" />
        <${IconButton} type="submit" icon="file-text" label="Save note on the customer" variant="ghost" disabled=${busy || !text.trim()} loading=${busy}
          title="Saved on the customer and shown on every ticket of theirs" />
      </form>
    `}
  `;
}

/**
 * The ticket's own facts as pickers: what Take it, Release and the pickers change.
 * For a ticket nobody holds, the team is read when the pointer or the focus
 * reaches the pickers (`onReach`); for one somebody holds, the page reads it
 * once the ticket is on screen, because the pick shows the holder's role.
 * Until the team is in, the Assigned to pick holds the one name the ticket
 * itself carries.
 */
function Properties({ ticket, departments, team, canAct, busy, me, onPatch, onAssign, onReach }) {
  const t = ticket;
  const off = Boolean(busy) || !canAct;
  const name = `Ticket ${ticketNumber(t)}`;
  const holder = t.assigned_agent_id ? String(t.assigned_agent_id) : '';
  const mine = holder && Number(holder) === Number(me?.user_id ?? me?.user?.id);
  const teamOptions = [
    { value: '', label: 'Unassigned' },
    ...team.map((m) => ({ value: String(m.user_id), label: `${m.name}${m.is_me ? ' (you)' : ''}`, hint: m.can_sign_in ? roleLabel(m.role) : 'no password yet', disabled: !m.can_sign_in })),
    ...(holder && !team.some((m) => String(m.user_id) === holder) ? [{ value: holder, label: `${t.assigned_agent_name || `#${holder}`}${mine ? ' (you)' : ''}` }] : []),
  ];
  return html`
    <div class="mcsh-staff-ticket-props" onPointerOver=${onReach} onfocusin=${onReach}>
      <${PickField} id="tk-status" label="Status" size="sm" class="mcsh-staff-ticket-props__wide" value=${t.status} disabled=${off}
        options=${STATUSES.filter((s) => s.value).map((s) => ({ value: s.value, label: s.label }))}
        onChange=${(v) => v !== t.status && onPatch({ status: v }, `${name} marked ${humanize(v).toLowerCase()}`)} />
      <${PickField} id="tk-priority" label="Priority" size="sm" value=${t.priority} disabled=${off}
        options=${PRIORITIES.filter((p) => p.value).map((p) => ({ value: p.value, label: p.label }))}
        onChange=${(v) => v !== t.priority && onPatch({ priority: v }, `${name} set to ${humanize(v).toLowerCase()} priority`)} />
      <${PickField} id="tk-dept" label="Department" size="sm" value=${t.department || ''} disabled=${off}
        options=${[{ value: '', label: 'No department' }, ...departmentOptions(departments, t.department)]}
        onChange=${(v) => v !== (t.department || '') && onPatch({ department: v || null }, v ? `${name} moved to ${nameOf(v, departments)}` : `${name} taken out of its department`)} />
      <${PickField} id="tk-assign" label="Assigned to" size="sm" class="mcsh-staff-ticket-props__wide" value=${t.assigned_agent_id ? String(t.assigned_agent_id) : ''} disabled=${Boolean(busy) || !can(me, 'support')}
        help=${can(me, 'support') ? undefined : 'Take it, release it or transfer it; handing a ticket to someone is for Tier 3'}
        options=${teamOptions}
        onChange=${(v) => v !== (t.assigned_agent_id ? String(t.assigned_agent_id) : '') && onAssign(v)} />
    </div>
    ${Array.isArray(t.tags) && t.tags.length > 0 && html`
      <ul class="mcsh-staff-ticket-tags" aria-label="Tags">${t.tags.map((tag) => html`<li key=${tag}>${tag}</li>`)}</ul>
    `}
  `;
}

function Timing({ ticket, messages }) {
  const t = ticket;
  const replied = firstReplyAt(t, messages);
  const due = toDate(t.sla_first_response_due_at);
  const dueOk = due != null;
  const opened = toDate(t.created_at);
  const repliedAt = toDate(replied);
  const took = repliedAt && opened ? Math.max(0, (repliedAt.getTime() - opened.getTime()) / 1000) : null;
  const overdue = dueOk && !replied && due.getTime() < Date.now();
  const slaNote = dueOk ? (replied ? (repliedAt <= due ? ' · met' : ' · missed') : overdue ? ' · overdue' : '') : '';
  const resolveBy = toDate(t.sla_resolution_due_at);
  const resolveLate = resolveBy && String(t.status) !== 'closed' && resolveBy.getTime() < Date.now();
  const score = Number(t.csat_score);
  return html`
    <${Facts} cols=${1} layout="rows" items=${[
      { label: 'Opened', value: when(t.created_at) },
      isPriorityTicket(t) ? { label: 'Support', value: 'Priority Support' } : null,
      isManagedTicket(t) ? { label: 'Server', value: 'Server Management' } : null,
      { label: 'First reply', value: replied ? `${when(replied)}${took != null ? ` · after ${duration(took) || 'a moment'}` : ''}` : 'Not yet' },
      dueOk ? { label: 'SLA due', value: html`<span class=${overdue ? 'mcsh-staff-late' : ''}>${when(due)}${slaNote}</span>` } : null,
      t.sla_resolution_due_at ? { label: 'Resolve by', value: html`<span class=${resolveLate || t.sla_breached_resolution ? 'mcsh-staff-late' : ''}>${when(t.sla_resolution_due_at)}</span>` } : null,
      t.closed_at ? { label: 'Closed', value: when(t.closed_at) } : null,
      t.reopened_count ? { label: 'Reopened', value: `${t.reopened_count}×` } : null,
      Number.isFinite(score) && score > 0 ? { label: 'Rating', value: `${score} of 5${t.csat_comment ? ` · ${t.csat_comment}` : ''}`, title: t.csat_comment || undefined } : null,
    ]} />
  `;
}

function Others({ tickets, canAct, ticket, busy, onDuplicate }) {
  const rows = tickets.slice(0, 6);
  return html`
    <ul class="mcsh-staff-ticket-others">
      ${rows.map((o) => html`
        <li key=${o.id}>
          <${Link} href=${`/staff/inbox/${o.id}`} class="mcsh-staff-link mcsh-staff-ticket-others__title" title=${o.subject || ''}>${ticketNumber(o)} ${o.subject || ''}<//>
          <span class="mcsh-staff-ticket-others__meta">
            <${StatusPill} status=${o.status} size="sm" />
            ${o.last_message_at && html`<span class="mcsh-quiet mcsh-xs" title=${when(o.last_message_at)}>${ago(o.last_message_at)}</span>`}
            ${onDuplicate && canAct && String(o.status) !== 'closed' && String(ticket.status) !== 'closed' && html`
              <${IconButton} icon="git-branch" label=${`Close this ticket as a duplicate of ${ticketNumber(o)}`} disabled=${Boolean(busy)} onClick=${() => onDuplicate(o)} />
            `}
          </span>
        </li>
      `)}
    </ul>
  `;
}

/**
 * @param {object} props
 * @param {object} props.ticket  `chat/staff/conversations/{id}`
 * @param {object} props.hub     the `useLoad` of `staff/customers/{id}` ({ data: { customer, services, tickets, notes, … } })
 * @param {Array|null} props.fleet  `staff/servers?customer_id=` rows, null until they load or when the role may not read them
 */
export function TicketRail({
  ticket, messages = [], me, hub, fleet, departments = [], team = [], canAct, busy = '', portRequest = false,
  onPatch, onAssign, onPower, onAddPort, onRequest, onDuplicate, onNote, onResend, onReachTeam,
}) {
  const t = ticket;
  const c = hub?.data?.customer;
  const who = t.user_name || t.user_email || t.email_from || '';
  const services = (hub?.data?.services || []).filter((s) => !ENDED.includes(String(s.status)));
  const tickets = (hub?.data?.tickets || []).filter((o) => Number(o.id) !== Number(t.id));
  const openTickets = (hub?.data?.tickets || []).filter((o) => String(o.status) !== 'closed').length;
  const unpaid = (hub?.data?.invoices || []).filter((inv) => ['unpaid', 'overdue'].includes(String(inv.status)));
  const placeholder = c?.status === 'unclaimed';
  const flags = c ? [
    placeholder && { tone: 'info', icon: 'info', text: 'A forum author from the old site who has not moved their account' },
    !placeholder && c.status !== 'active' && { tone: 'danger', icon: 'alert-triangle', text: `Account ${humanize(c.status).toLowerCase()}`, action: html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" href=${`/staff/customers/${t.customer_id}?tab=account`}>Account<//>` },
    !placeholder && c.email_verified === false && { tone: 'warn', icon: 'mail', text: 'Email not verified', action: can(me, 'support') && html`<${Button} size="sm" variant="outline" icon="send" disabled=${Boolean(busy)} loading=${busy === 'verify'} onClick=${onResend}>Resend verification<//>` },
    unpaid.length > 0 && { tone: 'warn', icon: 'receipt', text: `${unpaid.length} unpaid invoice${unpaid.length === 1 ? '' : 's'} · ${money(unpaid.reduce((n, inv) => n + Number(inv.total || 0), 0), c.currency)}`, action: html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" href=${`/staff/customers/${t.customer_id}?tab=billing`}>Billing<//>` },
  ].filter(Boolean) : [];

  return html`
    <aside class="mcsh-staff-ticket-rail" aria-label="Ticket details">
      <${RailCard} title="Ticket" icon="inbox">
        <${Properties} ticket=${t} departments=${departments} team=${team} canAct=${canAct} busy=${busy} me=${me} onPatch=${onPatch} onAssign=${onAssign} onReach=${onReachTeam} />
      <//>

      <${RailCard} title="Customer" icon="user"
        action=${t.customer_id && html`<${Button} size="sm" variant="quiet" iconRight="chevron-right" href=${`/staff/customers/${t.customer_id}`}>Customer record<//>`}>
        ${t.customer_id ? html`
          <div class="mcsh-staff-ticket-who">
            <${Avatar} text=${c?.email || t.user_email || who} size=${40} />
            <div class="mcsh-staff-ticket-who__copy">
              <${Link} href=${`/staff/customers/${t.customer_id}`} class="mcsh-staff-ticket-who__name" title=${who}>${c ? customerName(c) : (who || `Customer #${t.customer_id}`)}<//>
              ${(c?.email || t.user_email) && html`<${CopyText} value=${c?.email || t.user_email} label="Copy email" />`}
            </div>
          </div>
          ${!c && hub?.loading && html`<${SkeletonRows} rows=${3} height="1.5rem" panel=${false} />`}
          ${c && html`
            <div class="mcsh-staff-ticket-badges">
              <${StatusPill} status=${c.status} />
              ${c.is_free && html`<span class="mcsh-quiet mcsh-xs">free tier</span>`}
            </div>
            <${Facts} cols=${2} items=${[
              { label: 'Lifetime paid', value: c.lifetime_paid != null ? money(c.lifetime_paid, c.currency || 'USD') : null },
              { label: 'Open tickets', value: String(openTickets) },
              { label: 'Wallet', value: money(c.credit_balance, c.credit_currency || 'USD') },
              { label: 'Customer since', value: dateOnly(c.created_at) },
            ]} />
            ${flags.length > 0 && html`
              <div class="mcsh-staff-flags">
                ${flags.map((f) => html`
                  <div key=${f.text} class=${`mcsh-staff-flag mcsh-staff-flag--${f.tone}`}>
                    <${Icon} name=${f.icon} size=${14} /><span>${f.text}</span>
                    ${f.action && html`<div>${f.action}</div>`}
                  </div>
                `)}
              </div>
            `}
          `}
        ` : html`<p class="mcsh-muted mcsh-sm">${t.email_from ? `From ${t.email_from}, which matches no customer` : 'No customer attached'}</p>`}
        ${t.service_id && html`<${Button} size="sm" icon="package" block href=${`/staff/orders/${t.service_id}`}>About order #${t.service_id}<//>`}
      <//>

      ${c && services.length > 0 && html`
        <${RailCard} title="Servers" icon="server">
          <${Servers} ticket=${t} services=${services} fleet=${fleet} me=${me} busy=${busy} onPower=${onPower} onAddPort=${onAddPort}
            portRequest=${portRequest} onRequest=${String(t.status) === 'closed' ? null : onRequest} />
        <//>
      `}

      <${RailCard} title="Timing" icon="clock"><${Timing} ticket=${t} messages=${messages} /><//>

      ${tickets.length > 0 && html`
        <${RailCard} title="Their other tickets" icon="inbox">
          <${Others} tickets=${tickets} ticket=${t} canAct=${canAct} busy=${busy} onDuplicate=${onDuplicate} />
        <//>
      `}

      ${t.customer_id && html`
        <${RailCard} title="Notes on the customer" icon="file-text">
          <${Notes} notes=${hub?.data?.notes || []} me=${me} busy=${busy === 'note'} onNote=${onNote} />
        <//>
      `}
    </aside>
  `;
}
