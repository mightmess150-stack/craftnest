/**
 * Assistant: the brand's storefront assistant chats, for the owner only.
 *
 * Chats lists every conversation the assistant had with a customer or a
 * visitor, newest first, with what went wrong in each: a failed reply, a tool
 * call that failed or was refused, something the assistant reported it could
 * not do, a reply rated down, a ticket it opened. "Needs a look" keeps the
 * chats with any of those. A row opens the whole chat. Insights sums a period
 * up; Team notes is what the owner tells the assistant, added to what it
 * knows; Delete chats purges them. The API behind it answers the owner and
 * nobody else (docs/architecture/ASSISTANT.md, Logs and review).
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { TextArea, TextInput } from '../components/staff-controls.js';
import { useStaffConfirm } from '../components/staff-dialog.js';
import { can, fetchMe, useMe } from '../lib/staff-view.js';
import { when } from '../lib/staff-format.js';
import {
  BarList, Button, Callout, Pagination, CustomerLink, DangerRow, DangerZone, DataTable, EmptyState, Facts, Field, LoadError, Panel,
  RowSub, RowTitle, Segmented, StaffPage, Stat, StatStrip, StatusPill, Tabs, Toolbar, describe, go, useLoad, useTab, useUrlFilters,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const HELP = 'Every chat the storefront assistant had with your customers and visitors, kept for a year. Needs a look keeps the chats where something went wrong: a failed reply, a tool error, something the assistant could not do, a reply rated down, a ticket it opened. Only the owner sees this page.';

const KINDS = [
  { value: 'needs_review', label: 'Needs a look' },
  { value: '', label: 'All chats' },
  { value: 'gap', label: 'Could not help' },
  { value: 'thumbs_down', label: 'Rated down' },
  { value: 'tool_error', label: 'Tool errors' },
  { value: 'error', label: 'Failed replies' },
  { value: 'handoff', label: 'Opened a ticket' },
  { value: 'refused', label: 'Refused' },
  { value: 'locked', label: 'Paused' },
  { value: 'sale', label: 'Bought something' },
  { value: 'offer', label: 'Shown an offer' },
];
const WHO = [
  { value: '', label: 'Everyone' },
  { value: 'signed_in', label: 'Signed in' },
  { value: 'visitor', label: 'Visitors' },
];
const TABS = [
  { key: 'chats', label: 'Chats' },
  { key: 'insights', label: 'Insights' },
  { key: 'notes', label: 'Team notes' },
  { key: 'delete', label: 'Delete chats' },
];
const PERIODS = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: 'Year' },
];
const GAP_WORDS = {
  missing_tool: 'No tool for it', not_allowed: 'Not allowed in chat', failed: 'Tried and failed',
  knowledge_missing: 'Did not know', customer_unhappy: 'Unhappy customer',
};
const EVENT_WORDS = {
  error: 'Reply failed', tool_error: 'Tool error', refused: 'Refused', name_mismatch: 'Name did not match',
  decision: 'Card', handoff: 'Ticket opened', locked: 'Paused', gap: 'Could not help', feedback: 'Rated',
};

const PAGE = 50;

function moneyText(byCurrency) {
  const parts = Object.entries(byCurrency || {}).map(([currency, amount]) => `${Number(amount).toFixed(2)} ${currency}`);
  return parts.length ? parts.join(' · ') : '—';
}

function dayAgo(days) {
  const d = new Date(Date.now() - Number(days) * 86400000);
  return d.toISOString().slice(0, 10);
}

function flags(row) {
  const out = [];
  if (row.error_count) out.push(['danger', `${row.error_count} failed`]);
  if (row.tool_error_count) out.push(['warning', `${row.tool_error_count} tool error${row.tool_error_count === 1 ? '' : 's'}`]);
  if (row.gap_count) out.push(['warning', `${row.gap_count} could not help`]);
  if (row.thumbs_down) out.push(['danger', `${row.thumbs_down} rated down`]);
  if (row.thumbs_up) out.push(['success', `${row.thumbs_up} rated up`]);
  if (row.handoff_ticket_id) out.push(['info', 'ticket']);
  if (row.locked) out.push(['muted', 'paused']);
  return out;
}

function Owner({ me, children }) {
  if (!me) return '';
  if (!can(me, 'owner')) {
    return html`<${EmptyState} icon="lock" title="Only the owner sees the assistant's chats" body="They hold your customers' own words and their servers' files and logs." />`;
  }
  return children;
}

export function StaffAssistantPage() {
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const [tab, setTab] = useTab(TABS, 'chats');
  return html`
    <${StaffPage} icon="message-circle" title="Assistant" subtitle="Chats, what went wrong, and team notes" help=${HELP}>
      <${Owner} me=${me}>
        <${Tabs} tabs=${TABS} value=${tab} onChange=${setTab} ariaLabel="Assistant" />
        ${tab === 'chats' && html`<${ChatsTab} />`}
        ${tab === 'insights' && html`<${InsightsTab} />`}
        ${tab === 'notes' && html`<${NotesTab} />`}
        ${tab === 'delete' && html`<${DeleteTab} />`}
      <//>
    <//>
  `;
}

function ChatsTab() {
  const defaults = { kind: 'needs_review', who: '', audience: '', offset: 0 };
  const { filters, update, reset, active } = useUrlFilters(defaults);
  const qs = new URLSearchParams();
  for (const k of ['kind', 'who', 'audience', 'offset']) if (filters[k]) qs.set(k, String(filters[k]));
  qs.set('limit', String(PAGE));
  const list = useLoad(() => staffApi.get(`staff/assistant/conversations?${qs}`), [qs.toString()]);
  const rows = list.data?.items || [];
  const off = list.data?.assistant && !list.data.assistant.enabled;
  const chips = active.filter((k) => k === 'who').map((k) => ({ key: k, label: WHO.find((w) => w.value === filters[k])?.label, onRemove: () => update({ [k]: '' }) }));
  return html`
    ${off && html`<${Callout} tone="info" compact title="The assistant is off on this storefront">Chats from when it was on stay here until they are a year old.<//>`}
    <${Panel} flush=${true}>
      <${Toolbar} active=${chips} onReset=${chips.length ? reset : undefined} count=${list.data?.total} countLabel=${list.data?.total === 1 ? 'chat' : 'chats'}>
        <${Segmented} ariaLabel="Which chats" value=${filters.kind} options=${KINDS.slice(0, 4)} onChange=${(v) => update({ kind: v, offset: 0 })} />
        <div class="mcsh-staff-toolbar__picks">
          <${Select} value=${filters.kind} options=${KINDS} onChange=${(v) => update({ kind: v, offset: 0 })} aria-label="Kind" class="mcsh-staff-pick" />
          <${Select} value=${filters.who} options=${WHO} onChange=${(v) => update({ who: v, offset: 0 })} aria-label="Who" class="mcsh-staff-pick" />
        </div>
      <//>
      ${list.error && html`<${LoadError} message=${`Could not load the chats · ${list.error}`} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        rowKey=${(r) => r.uuid}
        rowHref=${(r) => `/staff/assistant/${r.uuid}`}
        stack=${true}
        emptyIcon="message-circle"
        emptyTitle=${filters.kind === 'needs_review' ? 'Nothing needs a look' : 'No chats here'}
        emptyBody=${filters.kind === 'needs_review' ? 'Chats where something went wrong show up here.' : 'Chats appear here as customers talk to the assistant.'}
        emptyAction=${filters.kind ? html`<${Button} size="sm" variant="outline" onClick=${() => update({ kind: '', offset: 0 })}>Show all chats<//>` : undefined}
        footer=${list.data && (filters.offset > 0 || filters.offset + PAGE < list.data.total) && html`
          <${Pagination} offset=${filters.offset} limit=${PAGE} total=${list.data.total} count=${rows.length} onPageChange=${(next) => update({ offset: next })} />`}
        columns=${[
          { key: 'chat', label: 'Chat', fill: true, render: (r) => html`
            <${RowTitle} href=${`/staff/assistant/${r.uuid}`}>${r.preview || 'No message yet'}<//>
            <${RowSub}>${flags(r).map(([, text]) => text).join(' · ') || 'No problems'}<//>
          ` },
          { key: 'customer', label: 'Customer', shrink: true, render: (r) => (r.customer
            ? html`<${CustomerLink} customer=${r.customer} compact=${true} />`
            : html`<span class="mcsh-quiet">Visitor</span>`) },
          { key: 'flag', label: 'State', shrink: true, render: (r) => html`<${StatusPill} status=${r.needs_review ? 'warning' : 'active'} label=${r.needs_review ? 'Needs a look' : 'Fine'} />` },
          { key: 'last', label: 'Last message', align: 'right', shrink: true, render: (r) => html`<span title=${when(r.last_activity_at)}>${when(r.last_activity_at)}</span>` },
        ]}
      />
    <//>
  `;
}

function InsightsTab() {
  const [days, setDays] = useState('30');
  const data = useLoad(() => staffApi.get(`staff/assistant/insights?from=${dayAgo(days)}`), [days]);
  const d = data.data;
  return html`
    <${Toolbar}>
      <${Segmented} ariaLabel="Period" value=${days} options=${PERIODS} onChange=${setDays} />
    <//>
    ${data.error && html`<${LoadError} message=${`Could not load the insights · ${data.error}`} onRetry=${data.reload} />`}
    <${StatStrip} cols=${5}>
      <${Stat} icon="message-circle" label="Chats" value=${d?.chats} loading=${data.loading} />
      <${Stat} icon="alert-triangle" label="Need a look" value=${d?.needs_review} tone="warn" loading=${data.loading}
        href="/staff/assistant?tab=chats&kind=needs_review" />
      <${Stat} icon="thumbs-down" label="Rated down" value=${d?.thumbs_down} tone="danger" loading=${data.loading} />
      <${Stat} icon="thumbs-up" label="Rated up" value=${d?.thumbs_up} tone="accent" loading=${data.loading} />
      <${Stat} icon="ticket" label="Tickets opened" value=${d?.handoffs} loading=${data.loading} />
    <//>
    ${d && d.sales && html`
      <${StatStrip} cols=${4}>
        <${Stat} icon="tag" label="Offers shown" value=${d.sales.offers} />
        <${Stat} icon="credit-card" label="Purchases" value=${d.sales.sales} tone="accent" />
        <${Stat} icon="coins" label="Paid" value=${moneyText(d.sales.paid)} tone="accent" />
        <${Stat} icon="ticket" label="Tickets per 100 chats" value=${d.sales.handoffs_per_100_chats} />
      <//>`}
    <div class="mcsh-staff-assistant-grid">
      <${Panel} title="What it could not do">
        ${d && (d.gaps_by_kind || []).length
          ? html`<${BarList} items=${d.gaps_by_kind.map((g) => ({ label: GAP_WORDS[g.tool] || g.tool, value: g.count }))} />`
          : html`<${EmptyState} compact icon="check-circle" title="Nothing reported" />`}
        ${d && (d.gaps || []).slice(0, 15).map((g) => html`
          <p class="mcsh-staff-assistant-line"><a href=${`/staff/assistant/${g.conversation}`} onClick=${go(`/staff/assistant/${g.conversation}`)}>${GAP_WORDS[g.tool] || g.tool}</a> · ${g.detail}</p>`)}
      <//>
      <${Panel} title="Tools that fail">
        ${d && (d.failing_tools || []).length
          ? html`<${BarList} items=${d.failing_tools.map((t) => ({ label: t.tool, value: t.count }))} />`
          : html`<${EmptyState} compact icon="check-circle" title="No tool errors" />`}
      <//>
      <${Panel} title="Rated down">
        ${d && (d.rated_down || []).length
          ? d.rated_down.slice(0, 10).map((r) => html`
            <p class="mcsh-staff-assistant-line"><a href=${`/staff/assistant/${r.conversation}`} onClick=${go(`/staff/assistant/${r.conversation}`)}>${when(r.at)}</a> · ${r.reply}</p>`)
          : html`<${EmptyState} compact icon="thumbs-up" title="No reply rated down" />`}
      <//>
      <${Panel} title="Failed replies">
        ${d && (d.errors || []).length
          ? d.errors.slice(0, 10).map((e) => html`
            <p class="mcsh-staff-assistant-line"><a href=${`/staff/assistant/${e.conversation}`} onClick=${go(`/staff/assistant/${e.conversation}`)}>${when(e.at)}</a> · ${e.detail}${e.ref ? ` · ref ${e.ref}` : ''}</p>`)
          : html`<${EmptyState} compact icon="check-circle" title="No failed replies" />`}
      <//>
    </div>
  `;
}

function NotesTab() {
  const current = useLoad(() => staffApi.get('staff/assistant/notes'), []);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const text = draft ?? current.data?.notes ?? '';
  const tokens = Math.ceil(new TextEncoder().encode(text.trim()).length / 3);
  const max = current.data?.max_tokens || 2000;
  const save = async () => {
    setSaving(true);
    try {
      await staffApi.put('staff/assistant/notes', { notes: text });
      setDraft(null);
      current.reload();
      showToast('Saved. The assistant reads the notes in its next chats.');
    } catch (err) {
      showToast(`Could not save the notes · ${describe(err)}`, 'error');
    } finally {
      setSaving(false);
    }
  };
  return html`
    <${Panel} title="Team notes" subtitle="What the assistant should know or do"
      help="Write plain sentences about your store. The assistant reads them in its next chats and follows them over its other knowledge, never over its safety rules.">
      ${current.error && html`<${LoadError} message=${`Could not load the notes · ${current.error}`} onRetry=${current.reload} />`}
      <${Field} label="Notes" hint=${`${tokens.toLocaleString()} of ${max.toLocaleString()} tokens${current.data?.updated_at ? ` · saved ${when(current.data.updated_at)}` : ''}`}
        error=${tokens > max ? 'Too long: shorten the notes.' : undefined}>
        <${TextArea} rows=${14} value=${text} onChange=${setDraft} maxlength=${40000}
          placeholder="For example: When a customer asks about a refund for a plan bought today, explain the 24-hour window and offer a billing ticket." />
      <//>
      <div class="mcsh-staff-assistant-actions">
        <${Button} variant="accent" loading=${saving} disabled=${draft === null || tokens > max} onClick=${save}>Save notes<//>
        ${draft !== null && html`<${Button} variant="ghost" onClick=${() => setDraft(null)}>Discard changes<//>`}
      </div>
    <//>
  `;
}

function DeleteTab() {
  const { confirm, modal } = useStaffConfirm();
  const [customer, setCustomer] = useState('');
  const [before, setBefore] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (body, title) => {
    setBusy(true);
    try {
      const preview = await staffApi.post('staff/assistant/purge', { ...body, confirm: false });
      if (!preview.count) {
        showToast('No chats match, so nothing was deleted.');
        return;
      }
      const ok = await confirm({
        title, danger: true, phrase: 'DELETE', confirmLabel: `Delete ${preview.count} chat${preview.count === 1 ? '' : 's'}`,
        body: html`<p>${preview.count} chat${preview.count === 1 ? '' : 's'} and everything in ${preview.count === 1 ? 'it' : 'them'} (messages, tool calls, ratings) go for good. You confirm your password or authenticator first.</p>`,
      });
      if (!ok) return;
      const done = await staffApi.post('staff/assistant/purge', { ...body, confirm: true });
      showToast(`Deleted ${done.count} chat${done.count === 1 ? '' : 's'}`);
    } catch (err) {
      showToast(`Could not delete the chats · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`
    <${DangerZone} title="Delete chats" description="Chats are deleted on their own a year after their last message. Delete them sooner here. Deleting cannot be undone.">
      <${DangerRow} title="One customer's chats" description="Every chat of one customer, by their customer number."
        action=${html`<${Button} variant="danger" size="sm" loading=${busy} disabled=${!/^\d+$/.test(customer)} onClick=${() => run({ customer_id: Number(customer) }, `Delete customer #${customer}'s chats?`)}>Delete<//>`}>
        <${TextInput} value=${customer} onChange=${setCustomer} placeholder="Customer number" aria-label="Customer number" inputmode="numeric" maxlength=${12} />
      <//>
      <${DangerRow} title="Chats before a day" description="Every chat whose last message is older than the day you pick."
        action=${html`<${Button} variant="danger" size="sm" loading=${busy} disabled=${!before} onClick=${() => run({ before }, `Delete chats from before ${before}?`)}>Delete<//>`}>
        <${TextInput} type="date" value=${before} onChange=${setBefore} aria-label="Before this day" />
      <//>
      <${DangerRow} title="Every chat" description="All of your storefront's assistant chats."
        action=${html`<${Button} variant="danger" size="sm" loading=${busy} onClick=${() => run({ everything: true }, 'Delete every chat?')}>Delete all<//>`} />
    <//>
    ${modal}
  `;
}

/** One chat, in reading order. */
export function StaffAssistantChatPage({ uuid }) {
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const [full, setFull] = useState(false);
  const chat = useLoad(() => (me && can(me, 'owner') ? staffApi.get(`staff/assistant/conversations/${encodeURIComponent(uuid)}${full ? '?full=1' : ''}`) : Promise.resolve(null)), [uuid, full, me?.role]);
  const { confirm, modal } = useStaffConfirm();
  const c = chat.data?.conversation;
  const remove = async () => {
    const ok = await confirm({ title: 'Delete this chat?', danger: true, confirmLabel: 'Delete chat',
      body: html`<p>The chat and everything in it go for good. You confirm your password or authenticator first.</p>` });
    if (!ok) return;
    try {
      await staffApi.post('staff/assistant/purge', { conversation: uuid, confirm: true });
      showToast('Chat deleted');
      go('/staff/assistant')();
    } catch (err) {
      showToast(`Could not delete the chat · ${describe(err)}`, 'error');
    }
  };
  return html`
    <${StaffPage} icon="message-circle" title="Assistant chat" back=${{ href: '/staff/assistant', label: 'Assistant' }}
      actions=${c && html`<${Button} size="sm" variant="ghost" onClick=${() => setFull(!full)}>${full ? 'Shorten tool output' : 'Show tool output in full'}<//>`}>
      <${Owner} me=${me}>
        ${chat.error && html`<${LoadError} message=${`Could not open the chat · ${chat.error}`} onRetry=${chat.reload} />`}
        ${c && html`
          <${Panel}>
            <${Facts} cols=${3} items=${[
              { label: 'Customer', value: c.customer ? html`<${CustomerLink} customer=${c.customer} />` : 'Visitor' },
              { label: 'Started', value: when(c.started_at) },
              { label: 'Last message', value: when(c.last_activity_at) },
              { label: 'Problems', value: flags(c).map(([, t]) => t).join(' · ') || 'None' },
              { label: 'Ticket', value: c.handoff_ticket_id ? html`<a href=${`/staff/inbox/${c.handoff_ticket_id}`} onClick=${go(`/staff/inbox/${c.handoff_ticket_id}`)}>#${c.handoff_ticket_id}</a>` : '—' },
              { label: 'Model', value: c.model || '—' },
            ]} />
          <//>
          <${Panel} title="Conversation" flush=${true}>
            <ol class="mcsh-staff-transcript">
              ${chat.data.items.map((item, i) => html`<${TranscriptItem} key=${i} item=${item} />`)}
            </ol>
          <//>
          ${(chat.data.events || []).length > 0 && html`
            <${Panel} title="What happened">
              <${DataTable} rows=${chat.data.events} rowKey=${(e) => `${e.kind}-${e.at}-${e.seq}`} compact=${true}
                columns=${[
                  { key: 'kind', label: 'Event', shrink: true, render: (e) => EVENT_WORDS[e.kind] || e.kind },
                  { key: 'detail', label: 'Detail', fill: true, render: (e) => [e.tool, e.detail, e.ref && `ref ${e.ref}`].filter(Boolean).join(' · ') },
                  { key: 'at', label: 'When', align: 'right', shrink: true, render: (e) => when(e.at) },
                ]} />
            <//>`}
          ${chat.data.summary && html`<${Panel} title="The assistant's notes on the earlier part"><p class="mcsh-staff-assistant-note">${chat.data.summary}</p><//>`}
          <${DangerZone}>
            <${DangerRow} title="Delete this chat" description="It goes for good, with its messages, tool calls and ratings."
              action=${html`<${Button} variant="danger" size="sm" onClick=${remove}>Delete chat<//>`} />
          <//>
        `}
      <//>
      ${modal}
    <//>
  `;
}

function TranscriptItem({ item }) {
  if (item.type === 'customer') {
    return html`<li class="mcsh-staff-transcript__item mcsh-staff-transcript__item--customer">
      <span class="mcsh-staff-transcript__who">Customer</span>
      <p class="mcsh-staff-transcript__text">${item.text}</p>
      ${item.context && html`<span class="mcsh-staff-transcript__meta">${item.context}</span>`}
    </li>`;
  }
  if (item.type === 'assistant') {
    return html`<li class="mcsh-staff-transcript__item mcsh-staff-transcript__item--assistant">
      <span class="mcsh-staff-transcript__who">Assistant${item.rating ? html` · <${StatusPill} status=${item.rating === 'up' ? 'active' : 'failed'} label=${item.rating === 'up' ? 'Rated up' : 'Rated down'} />` : ''}</span>
      <p class="mcsh-staff-transcript__text">${item.text}</p>
    </li>`;
  }
  if (item.type === 'note') {
    return html`<li class="mcsh-staff-transcript__item mcsh-staff-transcript__item--note"><span class="mcsh-staff-transcript__meta">${item.text}</span></li>`;
  }
  const failed = item.result?.is_error;
  return html`<li class=${`mcsh-staff-transcript__item mcsh-staff-transcript__item--tool${failed ? ' is-failed' : ''}`}>
    <details>
      <summary><span class="mcsh-staff-transcript__who">${failed ? 'Tool failed' : 'Tool'}</span> <code class="mcsh-mono">${item.name || 'result'}</code></summary>
      ${item.input && html`<pre class="mcsh-staff-transcript__code">${item.input}</pre>`}
      ${item.result && html`<pre class="mcsh-staff-transcript__code">${item.result.text}</pre>`}
    </details>
  </li>`;
}
