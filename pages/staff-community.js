/**
 * Community moderation: the forum's reports and members, the guides queue,
 * the guide moderators, the public server listings, and the images customers
 * add to guides and the forum.
 *
 * The forum and the guides already had moderation for customer-moderators
 * through the portal; this is the same work from the staff side. Support acts
 * as a forum supervisor (members, not other staff); an org admin may act on
 * anyone and manages the guide moderators.
 *
 * Pattern 2 six times over: one tab each, a toolbar whose filters live in
 * the address, a table with a menu per row, and every action that takes
 * something away from a customer through a confirm that names them. Above
 * the tabs, the tiles count what waits for the member's tier and stay quiet
 * at zero. A menu item above the member's tier stays in the menu, dimmed,
 * with the role it needs.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import { showToast } from '../components/toast.js';
import { Select } from '../components/select.js';
import { can, fetchMe, needsRole, supportTier, useMe } from '../lib/staff-view.js';
import { useBranding } from '../lib/branding.js';
import { roleLabel } from '../lib/community-forum-api.js';
import { useLazy, warmWhenIdle } from '../lib/staff-lazy.js';
import { authorName, proposalPill } from '../lib/staff-guide-review.js';
import {
  Avatar,
  Button,
  CustomerLink,
  DataTable,
  EmptyState,
  Field,
  HelpTip,
  IconButton,
  LoadError,
  Menu,
  Panel,
  ReasonField,
  RowSub,
  RowTitle,
  SearchField,
  Segmented,
  StaffGate,
  StaffPage,
  StaffWait,
  Stat,
  StatStrip,
  StatusPill,
  Tabs,
  TextInput,
  Thumb,
  Toolbar,
  EMPTY,
  ago,
  bytes,
  customerHref,
  dateOnly,
  describe,
  humanize,
  toDate,
  useLoad,
  useStaffConfirm,
  useTab,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const TABS = [
  { key: 'reports', label: 'Forum reports', icon: 'flag' },
  { key: 'guides', label: 'Guides queue', icon: 'book-open' },
  { key: 'members', label: 'Forum members', icon: 'users' },
  { key: 'moderators', label: 'Guide moderators', icon: 'shield-check' },
  { key: 'listings', label: 'Server listings', icon: 'globe' },
  { key: 'images', label: 'Images', icon: 'image' },
];

const at = (handle) => (handle ? `@${handle}` : 'them');

/** The role a support tier asks for, as `needsRole` words it. */
const TIER_LEVEL = { 2: 'tier2', 3: 'support' };

/** A menu item the member's tier cannot use stays in the menu, dimmed, with the role it needs. */
const gate = (tier, need, item) => (tier >= need ? item : { ...item, disabled: true, onClick: undefined, hint: needsRole(TIER_LEVEL[need]) });

/** Tells the page a tab's list has arrived, so its header can say when. */
function useArrived(data, onLoaded) {
  useEffect(() => { if (data != null) onLoaded?.(); }, [data]);
}

/** "Could not suspend @jules · Already suspended": the error toast, with the API's reason. */
const fail = (what, err) => showToast(`Could not ${what} · ${describe(err)}`, 'error');

/**
 * One in-flight action at a time per tab: `act(key, request, toast, what)`
 * runs it, toasts, reloads; `what` is the verb phrase of the error toast
 * ("suspend @jules") when the request is refused.
 */
function useAct(reloads) {
  const [busy, setBusy] = useState('');
  const act = async (kind, fn, done, what) => {
    setBusy(kind);
    try {
      const out = await fn();
      if (done) showToast(typeof done === 'function' ? done(out) : done);
      for (const r of reloads) r?.();
      return out;
    } catch (err) {
      fail(what || 'finish that', err);
      return undefined;
    } finally {
      setBusy('');
    }
  };
  return [busy, act];
}

/** A row's storefront page in a new tab, beside its menu. */
function OpenLink({ href, label }) {
  if (!href) return null;
  return html`<${IconButton} icon="external-link" label=${label} href=${href} external />`;
}

/** The row's controls: the storefront link, then the menu. */
function RowActions({ children }) {
  return html`<span class="mcsh-staff-rowactions">${children}</span>`;
}

// --- forum reports -----------------------------------------------------------------

const REPORT_FILTERS = [{ value: 'open', label: 'Open' }, { value: 'quarantined', label: 'Quarantined' }, { value: 'resolved', label: 'Resolved' }, { value: 'all', label: 'All' }];

//: How long a mute from a report may run; Tiers 1 and 2 stop at a week.
const MUTE_CHOICES = [
  { hours: 1, label: 'An hour' },
  { hours: 24, label: 'A day' },
  { hours: 72, label: 'Three days' },
  { hours: 168, label: 'A week' },
  { hours: 720, label: 'Thirty days', tier: 3 },
];

/** The mute's length and reason, inside a confirm; both written into `holder`, which the caller reads once it resolves. */
function MuteFields({ holder, tier }) {
  const choices = MUTE_CHOICES.filter((c) => !c.tier || tier >= c.tier);
  const [hours, setHours] = useState(holder.hours);
  return html`
    <div class="mcsh-stack">
      <${Field} label="For" id="mute-for">
        <${Select} value=${String(hours)} options=${choices.map((c) => ({ value: String(c.hours), label: c.label }))}
          onChange=${(v) => { setHours(Number(v)); holder.hours = Number(v); }} aria-label="How long the mute lasts" />
      <//>
      <${ReasonField} holder=${holder} label="Reason" placeholder="What they did, for the record" hint="Recorded in the activity log. The member sees how long, not why." />
    </div>
  `;
}

function ForumReports({ confirmDialog, refresh, tier, onLoaded }) {
  const { filters, update } = useUrlFilters({ status: 'open' });
  const status = REPORT_FILTERS.some((f) => f.value === filters.status) ? filters.status : 'open';
  const list = useLoad(() => staffApi.get(`staff/community/forum/reports?status=${status}`), [status, refresh]);
  useArrived(list.data, onLoaded);
  const [busy, act] = useAct([() => list.reload()]);
  const rows = list.data?.items || [];
  const thread = (r) => `“${r.thread_title || 'Thread'}”`;
  const resolve = (r, resolution) => act(`res-${r.id}`, () => staffApi.post(`staff/community/forum/reports/${r.id}/resolve`, { resolution }), resolution === 'actioned' ? `Report #${r.id} marked actioned` : `Report #${r.id} dismissed`, `${resolution === 'actioned' ? 'mark' : 'dismiss'} report #${r.id}`);
  const flag = (r, body, done, what) => act(`flag-${r.id}`, () => staffApi.post(`staff/community/forum/threads/${r.thread_id}/flags`, body), done, what);
  const dismiss = async (r) => {
    const ok = await confirmDialog({ title: `Dismiss report #${r.id}?`, body: html`<p>Nothing happens to ${at(r.target_handle)} or the thread; the report is closed as not needing action.</p>`, confirmLabel: 'Dismiss report' });
    if (ok) resolve(r, 'dismissed');
  };
  const hide = async (r) => {
    const ok = await confirmDialog({ title: `Hide “${r.thread_title || 'this thread'}”?`, body: html`<p>The whole thread leaves the forum for members; staff still see it. The report stays open until you resolve it.</p>`, confirmLabel: 'Hide thread', danger: true });
    if (ok) flag(r, { hidden: true }, `${thread(r)} hidden`, `hide ${thread(r)}`);
  };
  const suspend = async (r) => {
    const ok = await confirmDialog({ title: `Suspend ${at(r.target_handle)} from the forum?`, body: html`<p>They can read but not post until lifted; their role is restored afterward.</p>`, confirmLabel: 'Suspend member', danger: true });
    if (!ok) return;
    act(`sus-${r.id}`, () => staffApi.post(`staff/community/forum/members/${encodeURIComponent(r.target_handle)}/suspend`, { suspend: true, reason: `Report #${r.id}: ${r.reason || r.category || ''}`.trim() }), `${at(r.target_handle)} suspended`, `suspend ${at(r.target_handle)}`);
  };
  const what = (r) => (r.post_id ? 'the post' : 'the thread');
  const quarantine = async (r) => {
    const ok = await confirmDialog({ title: `Quarantine ${what(r)}?`, body: html`<p>It leaves the forum for members at once and waits in Quarantined for Tier 2 to restore or delete it. Every open report on it moves with it.</p>`, confirmLabel: 'Quarantine', danger: true, icon: 'eye-off' });
    if (!ok) return;
    act(`q-${r.id}`, () => staffApi.post(`staff/community/forum/reports/${r.id}/quarantine`), `${what(r).replace('the ', '')} quarantined for review`, `quarantine ${what(r)}`);
  };
  const mute = async (r) => {
    const who = at(r.author_handle || r.target_handle);
    const holder = { value: '', hours: 24 };
    const ok = await confirmDialog({ title: `Mute ${who}?`, body: html`<div class="mcsh-stack"><p>They cannot post in the forum or community chat until it runs out; a longer mute already running is kept.</p><${MuteFields} holder=${holder} tier=${tier} /></div>`, confirmLabel: 'Mute member', danger: true, icon: 'volume-x' });
    if (!ok) return;
    act(`m-${r.id}`, () => staffApi.post(`staff/community/forum/reports/${r.id}/mute`, { hours: holder.hours, reason: holder.value.trim() || undefined }), (out) => (out?.kept_longer_mute ? `${who} was already muted for longer` : `${who} muted until ${when(out?.muted_until)}`), `mute ${who}`);
  };
  const restore = async (r) => {
    const ok = await confirmDialog({ title: `Restore ${what(r)}?`, body: html`<p>It goes back on the forum as it was, and the report is closed as not needing action.</p>`, confirmLabel: 'Restore', icon: 'eye' });
    if (!ok) return;
    act(`rs-${r.id}`, () => staffApi.post(`staff/community/forum/reports/${r.id}/restore`), `${what(r).replace('the ', '')} restored`, `restore ${what(r)}`);
  };
  const removeContent = async (r) => {
    const ok = await confirmDialog({ title: `Delete ${what(r)}?`, body: html`<p>It leaves the forum for good and every report on it is closed. It stays on record for staff.</p>`, confirmLabel: 'Delete', danger: true, icon: 'trash' });
    if (!ok) return;
    act(`rm-${r.id}`, () => staffApi.post(`staff/community/forum/reports/${r.id}/remove`), `${what(r).replace('the ', '')} deleted`, `delete ${what(r)}`);
  };
  const content = (r) => Boolean(r.post_id || r.thread_id);
  const openItems = (r) => [
    { label: 'Mark actioned', icon: 'check', hint: 'Resolve: the report was right', onClick: () => resolve(r, 'actioned') },
    { label: 'Dismiss…', icon: 'x', hint: 'Resolve: nothing to do', onClick: () => dismiss(r) },
    r.thread_id && gate(tier, 3, { label: r.thread_locked ? 'Unlock thread' : 'Lock thread', icon: r.thread_locked ? 'unlock' : 'lock', onClick: () => flag(r, { is_locked: !r.thread_locked }, `${thread(r)} ${r.thread_locked ? 'unlocked' : 'locked'}`, `${r.thread_locked ? 'unlock' : 'lock'} ${thread(r)}`) }),
    { separator: true },
    content(r) && { label: `Quarantine ${what(r)}…`, icon: 'eye-off', hint: 'Hidden until Tier 2 decides', onClick: () => quarantine(r) },
    (r.author_handle || r.target_handle) && { label: `Mute ${at(r.author_handle || r.target_handle)}…`, icon: 'volume-x', hint: tier >= 3 ? 'Forum and chat, up to thirty days' : 'Forum and chat, up to a week', onClick: () => mute(r) },
    content(r) && gate(tier, 2, { label: `Delete ${what(r)}…`, icon: 'trash', danger: true, onClick: () => removeContent(r) }),
    r.thread_id && gate(tier, 3, { label: 'Hide thread…', icon: 'eye-off', danger: true, onClick: () => hide(r) }),
    r.target_handle && !r.target_suspended && gate(tier, 3, { label: `Suspend ${at(r.target_handle)}…`, icon: 'user-x', danger: true, onClick: () => suspend(r) }),
  ];
  const quarantinedItems = (r) => [
    gate(tier, 2, { label: `Restore ${what(r)}…`, icon: 'eye', hint: 'Back on the forum; the report was not worth acting on', onClick: () => restore(r) }),
    { separator: true },
    gate(tier, 2, { label: `Delete ${what(r)}…`, icon: 'trash', danger: true, onClick: () => removeContent(r) }),
    (r.author_handle || r.target_handle) && { label: `Mute ${at(r.author_handle || r.target_handle)}…`, icon: 'volume-x', onClick: () => mute(r) },
  ];
  // Open is the queue and the default view, so an empty one is good news;
  // any other bucket is a filter.
  const empty = status === 'open' ? { title: 'No open reports', body: 'Reports land here when a member flags a post; every one so far has been dealt with.' }
    : status === 'quarantined' ? { title: 'Nothing quarantined', body: 'What Tier 1 takes off the forum waits here for Tier 2 to restore or delete.' }
      : status === 'all' ? { title: 'No reports yet', body: 'Members report posts from the forum; they land here.' }
        : { title: 'No reports match these filters' };
  return html`
    <${Panel} flush=${true}>
      <${Toolbar} count=${list.data ? (list.data.total ?? rows.length) : undefined} countLabel=${(list.data?.total ?? rows.length) === 1 ? 'report' : 'reports'}>
        <${Segmented} ariaLabel="Report status" value=${status} onChange=${(v) => update({ status: v })} options=${REPORT_FILTERS} />
      <//>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        stack=${true}
        emptyIcon=${status === 'open' ? 'check-circle' : 'flag'}
        emptyTitle=${empty.title}
        emptyBody=${empty.body}
        emptyAction=${status === 'resolved' && html`<${Button} size="sm" onClick=${() => update({ status: 'open' })}>Clear filters<//>`}
        columns=${[
          { key: 'what', labelText: 'Report', label: html`Report <${HelpTip} text="The reporter picks a reason: spam, abuse, off topic, illegal, personal information or other, and may add a note. The quote under it is the post they flagged." label="What the report reasons are" />`, fill: true, render: (r) => html`
            <span class="mcsh-staff-cell">
              <${RowTitle} title=${`${humanize(r.category) || 'Report'}${r.reason ? ` · ${r.reason}` : ''}`}>${humanize(r.category) || 'Report'}${r.reason ? ` · ${r.reason}` : ''}<//>
              <${RowSub}>by ${r.reporter_handle ? at(r.reporter_handle) : 'a former member'}${(r.author_handle || r.target_handle) ? ` about ${at(r.author_handle || r.target_handle)}` : ''}${r.thread_title ? ` · in “${r.thread_title}”` : ''}<//>
              ${r.excerpt && html`<blockquote class="mcsh-staff-quote mcsh-staff-preview" title=${r.excerpt}>${r.excerpt}</blockquote>`}
              ${r.target_muted_until && toDate(r.target_muted_until) > new Date() && html`<${RowSub} class="mcsh-staff-late">${at(r.author_handle || r.target_handle)} muted until ${when(r.target_muted_until)}<//>`}
            </span>` },
          { key: 'status', label: 'Status', class: 'mcsh-staff-nowrap', render: (r) => html`<${StatusPill} status=${r.status === 'resolved' ? (r.resolution || 'resolved') : r.status} size="sm" />` },
          { key: 'thread', label: 'Thread', hideBelow: 'lg', class: 'mcsh-staff-nowrap', render: (r) => html`<span class="mcsh-staff-cell"><${StatusPill} status=${r.thread_locked ? 'locked' : 'open'} size="sm" />${r.target_suspended && html`<${RowSub}>${at(r.target_handle)} suspended<//>`}</span>` },
          { key: 'created_at', label: 'Reported', class: 'mcsh-staff-nowrap', render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (r) => html`
            <${RowActions}>
              <${OpenLink} href=${r.thread_url} label="Open the thread" />
              ${r.status === 'open' && html`<${Menu} ariaLabel=${`Actions for report #${r.id}`} disabled=${Boolean(busy)} items=${openItems(r).filter(Boolean)} />`}
              ${r.status === 'quarantined' && html`<${Menu} ariaLabel=${`Decide on report #${r.id}`} disabled=${Boolean(busy)} items=${quarantinedItems(r).filter(Boolean)} />`}
            <//>` },
        ]}
      />
    <//>
  `;
}

// --- guides queue --------------------------------------------------------------------

function GuidesQueue({ confirmDialog, refresh, onLoaded, onChanged }) {
  const queue = useLoad(() => staffApi.get('staff/community/guides/queue'), [refresh]);
  useArrived(queue.data, onLoaded);
  // A decision changes the tab's count too, so the page reloads the summary with the queue.
  const [busy, act] = useAct([() => (onChanged ? onChanged() : queue.reload())]);
  const loadReviewer = () => import('../components/staff-guide-review.js');
  const reviewer = useLazy('staff-guide-review', loadReviewer);
  useEffect(() => warmWhenIdle([['staff-guide-review', loadReviewer]]), []);
  const [reviewing, setReviewing] = useState(null);
  const openReview = async (a) => { if (await reviewer.ready()) setReviewing(a); };
  const decided = (kind, out, name) => {
    setReviewing(null);
    showToast(kind === 'approve' ? `“${name}” published` : kind === 'changes' ? `Changes requested on “${name}”` : `“${name}” rejected`);
    if (onChanged) onChanged(); else queue.reload();
  };
  const d = queue.data;
  const articles = d?.articles || [];
  const comments = d?.comments || [];
  const reports = d?.reports || [];
  const reject = async (kind, id, name, revisionId) => {
    const holder = { value: '' };
    const guide = kind === 'article';
    const ok = await confirmDialog({
      title: guide ? `Reject “${name}”?` : 'Reject this comment?',
      body: html`<div class="mcsh-stack"><p>${guide ? 'We email the author your reason. They can still edit the guide and send it again.' : 'The author is told, with your reason.'}</p><${ReasonField} holder=${holder} label=${guide ? 'Why it cannot be published' : 'Tell the author why'} maxlength=${1000} placeholder="Why it cannot be published, in a sentence or two" /></div>`,
      confirmLabel: guide ? 'Reject guide' : 'Reject comment',
      danger: true,
    });
    if (!ok) return;
    if (holder.value.trim().length < 3) { showToast(`Could not reject the ${guide ? 'guide' : 'comment'} · give the author a reason`, 'error'); return; }
    const what = guide ? `“${name}”` : 'the comment';
    const body = guide ? { revision_id: revisionId ?? null, reason: holder.value.trim() } : { reason: holder.value.trim() };
    act(`rej-${kind}-${id}`, () => staffApi.post(`staff/community/guides/${guide ? 'articles' : 'comments'}/${id}/reject`, body), guide ? `“${name}” rejected` : 'Comment rejected', `reject ${what}`);
  };
  const requestChanges = async (a) => {
    const holder = { value: '' };
    const ok = await confirmDialog({
      title: `Ask for changes to “${a.title}”?`,
      body: html`<div class="mcsh-stack"><p>We email the author your note, and they see it on My guides and in the editor. The guide stays as it is until they send it again.</p><${ReasonField} holder=${holder} label="What needs to change" maxlength=${1000} placeholder="What to fix, in a sentence or two" /></div>`,
      confirmLabel: 'Send request',
      icon: 'message-square',
    });
    if (!ok) return;
    if (holder.value.trim().length < 3) { showToast('Could not ask for changes · tell the author what to change', 'error'); return; }
    act(`chg-${a.id}`, () => staffApi.post(`staff/community/guides/articles/${a.id}/request-changes`, { revision_id: a.proposed_revision_id ?? null, note: holder.value.trim() }), `Changes requested on “${a.title}”`, `ask for changes to “${a.title}”`);
  };
  const approve = async (a) => {
    const ok = await confirmDialog({ title: `Publish “${a.title}”?`, body: html`<p>The guide goes live for every visitor under ${authorName(a)}'s name, and we email the author. Open Review first to read it.</p>`, confirmLabel: 'Publish guide', icon: 'book-open' });
    if (!ok) return;
    act(`ap-${a.id}`, () => staffApi.post(`staff/community/guides/articles/${a.id}/approve`, { revision_id: a.proposed_revision_id ?? null, note: null }), `“${a.title}” published`, `publish “${a.title}”`);
  };
  const loading = queue.loading && !d;
  const reportsPanel = html`
    <${Panel} icon="flag" title="Reported guides and comments" subtitle=${reports.length ? `${reports.length} open` : 'Nothing reported'} flush=${true}>
      <${DataTable}
        loading=${loading}
        rows=${reports}
        emptyIcon="flag"
        emptyTitle="No open reports"
        emptyBody="Readers report a guide or a comment from its page; it lands here."
        columns=${[
          { key: 'reason', label: 'Report', fill: true, render: (r) => html`
            <span class="mcsh-staff-cell">
              <${RowTitle} title=${r.reason || 'Reported'}>${r.reason || 'Reported'}<//>
              <${RowSub}>${r.comment_id ? 'Comment on ' : ''}${r.article_title || r.article_slug || 'a guide'}<//>
              ${r.comment_body && html`<blockquote class="mcsh-staff-quote mcsh-staff-preview" title=${r.comment_body}>${r.comment_body}</blockquote>`}
            </span>` },
          { key: 'created_at', label: 'When', hideBelow: 'md', class: 'mcsh-staff-nowrap', render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (r) => html`
            <${RowActions}>
              <${OpenLink} href=${r.public_path} label="Open the guide" />
              <${Menu} ariaLabel=${`Actions for report #${r.id}`} disabled=${Boolean(busy)} items=${[
                { label: 'Resolve', icon: 'check', hint: 'Close the report; nothing else changes', onClick: () => act(`rr-${r.id}`, () => staffApi.post(`staff/community/guides/reports/${r.id}/resolve`), `Report on “${r.article_title || r.article_slug || 'guide'}” resolved`, `resolve report #${r.id}`) },
                r.comment_id && { separator: true },
                r.comment_id && { label: 'Reject the comment…', icon: 'eye-off', danger: true, onClick: () => reject('comment', r.comment_id) },
              ]} />
            <//>` },
        ]}
      />
    <//>
  `;
  return html`
    <div class="mcsh-stack">
      ${queue.error && html`<${LoadError} message=${queue.error} onRetry=${queue.reload} />`}
      <${StaffGate} ready=${!queue.loading} wait=${html`<${StaffWait} rows=${4} toolbar=${false} />`}>
      ${reports.length > 0 && reportsPanel}
      <${Panel} icon="book-open" title="Proposed guides" subtitle=${articles.length ? `${articles.length} waiting for review` : 'Nothing proposed'} flush=${true}>
        <${DataTable}
          loading=${loading}
          rows=${articles}
          emptyIcon="book-open"
          emptyTitle="No guides waiting"
          emptyBody="A customer's proposed guide waits here until someone reads it."
          onRow=${openReview}
          stack=${true}
          columns=${[
            { key: 'title', label: 'Guide', fill: true, render: (a) => html`
              <span class="mcsh-staff-cell">
                <${RowTitle} title=${a.title}>${a.title}<//>
                <${RowSub}>${a.author_display_name || a.author_email || 'Unknown author'}${a.is_new === true ? ' · New guide' : a.is_new === false ? ' · Edit' : ''}<//>
                ${a.change_note && html`<blockquote class="mcsh-staff-quote mcsh-staff-preview" title=${a.change_note}>${a.change_note}</blockquote>`}
              </span>` },
            { key: 'status', label: 'Status', class: 'mcsh-staff-nowrap', render: (a) => html`<${StatusPill} ...${proposalPill(a.proposal_status || a.status)} size="sm" />` },
            { key: 'updated_at', label: 'Proposed', hideBelow: 'md', class: 'mcsh-staff-nowrap', render: (a) => html`<span title=${when(a.updated_at)}>${ago(a.updated_at)}</span>` },
            { key: 'actions', label: '', interactive: true, shrink: true, render: (a) => html`
              <${RowActions}>
                <${Button} size="sm" variant="outline" icon="eye" aria-label=${`Review ${a.title}`} onClick=${() => openReview(a)}>Review<//>
                <${Menu} ariaLabel=${`Actions for ${a.title}`} disabled=${Boolean(busy)} items=${[
                  { label: 'Publish…', icon: 'check', hint: 'Live for every visitor', onClick: () => approve(a) },
                  { label: 'Request changes…', icon: 'message-square', hint: 'The author is emailed your note', onClick: () => requestChanges(a) },
                  { separator: true },
                  { label: 'Reject…', icon: 'x', danger: true, hint: 'The author is emailed your reason', onClick: () => reject('article', a.id, a.title, a.proposed_revision_id) },
                ]} />
              <//>` },
          ]}
        />
      <//>
      <${Panel} icon="message-square" title="Comments awaiting approval" subtitle=${comments.length ? `${comments.length} waiting` : 'None waiting'} flush=${true}>
        <${DataTable}
          loading=${loading}
          rows=${comments}
          emptyIcon="message-square"
          emptyTitle="No comments waiting"
          emptyBody="A first comment from a reader is held until someone approves it."
          columns=${[
            { key: 'body', label: 'Comment', fill: true, render: (c) => html`<span class="mcsh-staff-cell"><${RowTitle} title=${c.body}>${c.body}<//><${RowSub}>${c.author_email || 'Unknown'} · on ${c.article_slug}<//></span>` },
            { key: 'created_at', label: 'Posted', hideBelow: 'md', class: 'mcsh-staff-nowrap', render: (c) => html`<span title=${when(c.created_at)}>${ago(c.created_at)}</span>` },
            { key: 'actions', label: '', interactive: true, shrink: true, render: (c) => html`
              <${Menu} ariaLabel="Actions for this comment" disabled=${Boolean(busy)} items=${[
                { label: 'Approve', icon: 'check', hint: 'Shows under the guide', onClick: () => act(`apc-${c.id}`, () => staffApi.post(`staff/community/guides/comments/${c.id}/approve`), `Comment by ${c.author_email || 'the reader'} approved`, 'approve the comment') },
                { separator: true },
                { label: 'Reject…', icon: 'x', danger: true, onClick: () => reject('comment', c.id) },
              ]} />` },
          ]}
        />
      <//>
      ${reports.length === 0 && reportsPanel}
      <//>
      ${reviewing && reviewer.mod && html`<${reviewer.mod.GuideReviewDrawer} id=${reviewing.id} title=${reviewing.title} onClose=${() => setReviewing(null)} onDecided=${decided} />`}
    </div>
  `;
}

// --- forum members --------------------------------------------------------------------

const MEMBER_FILTERS = [{ value: 'all', label: 'All' }, { value: 'staff', label: 'Forum staff' }, { value: 'suspended', label: 'Suspended' }];

function ForumMembers({ confirmDialog, isAdmin, refresh, onLoaded }) {
  const branding = useBranding();
  const { filters, update, reset, active } = useUrlFilters({ only: 'all', q: '' });
  const only = MEMBER_FILTERS.some((f) => f.value === filters.only) ? filters.only : 'all';
  const needle = String(filters.q || '').trim();
  const list = useLoad(() => staffApi.get(`staff/community/forum/members?only=${only}${needle ? `&q=${encodeURIComponent(needle)}` : ''}`), [only, needle, refresh]);
  useArrived(list.data, onLoaded);
  const [busy, act] = useAct([() => list.reload()]);
  const rows = list.data?.items || [];
  const assignable = list.data?.assignable || [];
  const suspend = async (m, on) => {
    if (on) {
      const ok = await confirmDialog({ title: `Suspend ${at(m.handle)} from the forum?`, body: html`<p>They can read but not post until lifted; their role is restored afterward.</p>`, confirmLabel: 'Suspend member', danger: true });
      if (!ok) return;
    }
    act(`s-${m.id}`, () => staffApi.post(`staff/community/forum/members/${encodeURIComponent(m.handle)}/suspend`, { suspend: on }), on ? `${at(m.handle)} suspended` : `${at(m.handle)}\u2019s suspension lifted`, on ? `suspend ${at(m.handle)}` : `lift ${at(m.handle)}\u2019s suspension`);
  };
  const chips = active.includes('q') ? [{ key: 'q', label: `“${needle}”`, onRemove: () => update({ q: '' }) }] : [];
  const filtered = Boolean(needle) || only !== 'all';
  return html`
    <${Panel} flush=${true}>
      <${Toolbar} active=${chips} onReset=${chips.length ? reset : undefined} count=${list.data ? rows.length : undefined} countLabel=${rows.length === 1 ? 'member' : 'members'}>
        <${SearchField} maxlength=${60} value=${needle} onChange=${(q) => update({ q })} debounce=${300} placeholder="Handle or email" size="sm" />
        <${Segmented} ariaLabel="Members" value=${only} onChange=${(v) => update({ only: v })} options=${MEMBER_FILTERS} />
      <//>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        emptyIcon="users"
        emptyTitle=${filtered ? 'No members match these filters' : 'No members yet'}
        emptyBody=${filtered ? (needle ? 'Handles and emails are matched in full.' : undefined) : 'Customers join the forum from the community pages.'}
        emptyAction=${filtered && html`<${Button} size="sm" onClick=${reset}>Clear filters<//>`}
        rowHref=${(m) => (m.customer_id ? customerHref(m.customer_id) : undefined)}
        stack=${true}
        columns=${[
          // The member, the customer account behind them, then their two
          // states (suspended or not, and the rank), then the figure.
          { key: 'handle', label: 'Member', fill: true, render: (m) => html`<span class="mcsh-staff-who mcsh-staff-who--static"><${Avatar} text=${m.handle} size=${26} tone=${m.is_suspended ? 'warn' : 'accent'} /><span class="mcsh-staff-who__text"><span class="mcsh-staff-who__name">${at(m.handle)}</span>${m.email && html`<span class="mcsh-staff-who__mail">${m.email}</span>`}</span></span>` },
          { key: 'customer', label: 'Customer', hideBelow: 'lg', render: (m) => (m.customer_id ? html`<${CustomerLink} id=${m.customer_id} email=${m.email} compact=${true} />` : html`<span class="mcsh-quiet">—</span>`) },
          { key: 'state', label: 'State', class: 'mcsh-staff-nowrap', render: (m) => html`<${StatusPill} status=${m.is_suspended ? 'suspended' : 'active'} size="sm" title=${m.is_suspended ? (m.suspended_reason || 'Suspended') : undefined} />` },
          { key: 'role', label: 'Rank', interactive: true, render: (m) => (assignable.includes(m.role) || isAdmin
            ? html`<${Select} value=${m.role} options=${(list.data?.roles || []).map((r) => ({ value: r, label: roleLabel(branding, r), disabled: !assignable.includes(r) && r !== m.role }))} onChange=${(v) => v !== m.role && act(`r-${m.id}`, () => staffApi.post(`staff/community/forum/members/${encodeURIComponent(m.handle)}/role`, { role: v }), `${at(m.handle)}\u2019s rank changed to ${roleLabel(branding, v)}`, `change ${at(m.handle)}\u2019s rank`)} disabled=${Boolean(busy)} aria-label=${`Rank of ${m.handle}`} class="mcsh-staff-pick mcsh-staff-pick--narrow" />`
            : html`<${StatusPill} status=${m.role} label=${roleLabel(branding, m.role)} size="sm" />`) },
          { key: 'posts', label: 'Posts', align: 'num', hideBelow: 'md', render: (m) => m.post_count ?? 0 },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (m) => html`
            <${Menu} ariaLabel=${`Actions for ${at(m.handle)}`} disabled=${Boolean(busy)} items=${[
              m.is_suspended && { label: 'Lift suspension', icon: 'check', hint: 'They can post again', onClick: () => suspend(m, false) },
              m.customer_id && { label: 'Open customer', icon: 'user', href: customerHref(m.customer_id) },
              !m.is_suspended && { separator: true },
              !m.is_suspended && { label: 'Suspend…', icon: 'volume-x', danger: true, hint: 'Read only until lifted', onClick: () => suspend(m, true) },
            ]} />` },
        ]}
      />
    <//>
  `;
}

// --- guide moderators -----------------------------------------------------------------

function GuideModerators({ isAdmin, confirmDialog, refresh, onLoaded }) {
  const list = useLoad(() => staffApi.get('staff/community/guides/moderators'), [refresh]);
  useArrived(list.data, onLoaded);
  const [busy, act] = useAct([() => list.reload()]);
  const [customerId, setCustomerId] = useState('');
  const rows = Array.isArray(list.data) ? list.data : [];
  const remove = async (m) => {
    const ok = await confirmDialog({ title: `Remove ${m.name || m.email} as a guide moderator?`, body: html`<p>They keep their account and their guides; they stop seeing the review queue.</p>`, confirmLabel: 'Remove moderator', danger: true });
    if (!ok) return;
    act(`rm-${m.id}`, () => staffApi.delete(`staff/community/guides/moderators/${m.customer_id}`), `${m.name || m.email} removed as a guide moderator`, `remove ${m.name || m.email}`);
  };
  const add = (e) => {
    e.preventDefault();
    const id = Number(customerId);
    if (!id) return;
    act('add', () => staffApi.post('staff/community/guides/moderators', { customer_id: id }), `Customer #${id} added as a guide moderator`, `add customer #${id}`).then((out) => { if (out !== undefined) setCustomerId(''); });
  };
  return html`
    <${Panel} icon="shield-check" title="Guide moderators" flush=${true}
      subtitle=${list.data ? `${rows.length} customer${rows.length === 1 ? '' : 's'} trusted to review proposed guides and comments` : 'Customers trusted to review proposed guides and comments'}
      action=${html`
        <form class="mcsh-staff-tags__form" onSubmit=${add} aria-label="Add a guide moderator">
          <${TextInput} size="sm" inputmode="numeric" pattern="[0-9]*" maxlength="10" placeholder="Customer ID" aria-label="Customer ID" value=${customerId} onChange=${(v) => setCustomerId(v.replace(/\D/g, ''))} disabled=${busy === 'add' || !isAdmin} />
          <${Button} type="submit" variant="accent" size="sm" icon="user-plus" disabled=${!Number(customerId)} disabledReason=${isAdmin ? undefined : needsRole('admin')} loading=${busy === 'add'}>Add moderator<//>
        </form>`}
    >
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        emptyIcon="shield-check"
        emptyTitle="No guide moderators yet"
        emptyBody=${isAdmin ? 'Add a customer by their ID; they see the review queue from the community pages.' : 'An admin adds them by customer ID.'}
        rowHref=${(m) => customerHref(m.customer_id)}
        columns=${[
          { key: 'who', label: 'Moderator', fill: true, render: (m) => html`<${CustomerLink} customer=${{ id: m.customer_id, name: m.name, email: m.email }} />` },
          { key: 'handle', label: 'Handle', hideBelow: 'md', render: (m) => (m.chat_handle ? at(m.chat_handle) : html`<span class="mcsh-quiet">—</span>`) },
          { key: 'since', label: 'Since', hideBelow: 'md', class: 'mcsh-staff-nowrap', render: (m) => html`<span title=${when(m.since)}>${dateOnly(m.since)}</span>` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (m) => html`
            <${Menu} ariaLabel=${`Actions for ${m.name || m.email}`} disabled=${Boolean(busy)} items=${[
              { label: 'Open customer', icon: 'user', href: customerHref(m.customer_id) },
              { separator: true },
              isAdmin
                ? { label: 'Remove…', icon: 'user-x', danger: true, onClick: () => remove(m) }
                : { label: 'Remove…', icon: 'user-x', danger: true, disabled: true, hint: needsRole('admin') },
            ]} />` },
        ]}
      />
    <//>
  `;
}

// --- server listings ------------------------------------------------------------------

const LISTING_FILTERS = [{ value: 'all', label: 'All' }, { value: 'published', label: 'Public' }, { value: 'featured', label: 'Featured' }, { value: 'held', label: 'Held for review' }, { value: 'hidden', label: 'Hidden by staff' }];

function Listings({ confirmDialog, refresh, tier, onLoaded }) {
  const { filters, update, reset, active } = useUrlFilters({ only: 'all', q: '' });
  const only = LISTING_FILTERS.some((f) => f.value === filters.only) ? filters.only : 'all';
  const needle = String(filters.q || '').trim();
  const list = useLoad(() => staffApi.get(`staff/community/listings?only=${only}${needle ? `&q=${encodeURIComponent(needle)}` : ''}`), [only, needle, refresh]);
  useArrived(list.data, onLoaded);
  const [busy, act] = useAct([() => list.reload()]);
  const rows = Array.isArray(list.data) ? list.data : [];
  const name = (l) => `“${l.display_name}”`;
  const hide = async (l) => {
    const holder = { value: '' };
    const ok = await confirmDialog({
      title: `Hide ${name(l)} from the public list?`,
      body: html`<div class="mcsh-stack"><p>It leaves the list and the sitemap at once; the customer's own publish switch stays as they set it.</p><${ReasonField} holder=${holder} label="Reason" placeholder="Why it is hidden" hint="Kept on record; the customer does not see it" /></div>`,
      confirmLabel: 'Hide listing',
      danger: true,
    });
    if (!ok) return;
    act(`h-${l.id}`, () => staffApi.patch(`staff/community/listings/${l.id}`, { hidden: true, reason: holder.value.trim() || undefined }), `${name(l)} hidden`, `hide ${name(l)}`);
  };
  const hold = async (l) => {
    const holder = { value: '' };
    const ok = await confirmDialog({
      title: `Hold ${name(l)} for review?`,
      body: html`<div class="mcsh-stack"><p>It leaves the public list at once and waits under Held for review until Tier 2 releases, hides or deletes it. Its owner sees it is held.</p><${ReasonField} holder=${holder} label="What needs a second look" placeholder="Misleading name, adult content, a copy of another server…" hint="For the reviewer; kept on record" /></div>`,
      confirmLabel: 'Hold listing',
      danger: true,
      icon: 'pause',
    });
    if (!ok) return;
    if (holder.value.trim().length < 3) { showToast(`Could not hold ${name(l)} · say what needs a second look`, 'error'); return; }
    act(`hd-${l.id}`, () => staffApi.post(`staff/community/listings/${l.id}/hold`, { reason: holder.value.trim() }), `${name(l)} held for review`, `hold ${name(l)}`);
  };
  const release = (l) => act(`rl-${l.id}`, () => staffApi.post(`staff/community/listings/${l.id}/release`), `${name(l)} released; back as its owner left it`, `release ${name(l)}`);
  const destroy = async (l) => {
    const ok = await confirmDialog({
      title: `Delete ${name(l)}?`,
      body: html`<p>The listing and its ratings are deleted; its owner may list the server again from scratch. To keep it down, hide it instead. What it said stays in the activity log.</p>`,
      confirmLabel: 'Delete listing',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    act(`d-${l.id}`, () => staffApi.delete(`staff/community/listings/${l.id}`), `${name(l)} deleted`, `delete ${name(l)}`);
  };
  const chips = active.includes('q') ? [{ key: 'q', label: `“${needle}”`, onRemove: () => update({ q: '' }) }] : [];
  const filtered = Boolean(needle) || only !== 'all';
  return html`
    <${Panel} flush=${true}>
      <${Toolbar} active=${chips} onReset=${chips.length ? reset : undefined} count=${list.data ? rows.length : undefined} countLabel=${rows.length === 1 ? 'listing' : 'listings'}>
        <${SearchField} maxlength=${80} value=${needle} onChange=${(q) => update({ q })} debounce=${300} placeholder="Name, slug or customer email" size="sm" />
        <${Segmented} ariaLabel="Listings" value=${only} onChange=${(v) => update({ only: v })} options=${LISTING_FILTERS} />
      <//>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        emptyIcon="globe"
        emptyTitle=${filtered ? 'No listings match these filters' : 'No listings yet'}
        emptyBody=${filtered ? (needle ? 'Names, slugs and customer emails are matched.' : undefined) : 'Customers list a server from its Community tab.'}
        emptyAction=${filtered && html`<${Button} size="sm" onClick=${reset}>Clear filters<//>`}
        columns=${[
          { key: 'name', label: 'Listing', fill: true, render: (l) => html`
            <span class="mcsh-staff-cell">
              <${RowTitle} title=${l.display_name}>${l.featured && html`<${Icon} name="star" size=${12} class="mcsh-staff-inline-icon" />`}${l.display_name}<//>
              <${RowSub}>/${l.slug}${l.category ? ` · ${humanize(l.category)}` : ''}${l.hostname ? ` · ${l.hostname}` : ''}<//>
              ${l.staff_hidden && l.staff_hidden_reason && html`<${RowSub} class="mcsh-staff-late">${l.held ? `Held: ${l.staff_hidden_reason}` : l.staff_hidden_reason}<//>`}
            </span>` },
          { key: 'customer', label: 'Customer', hideBelow: 'md', render: (l) => (l.customer_id ? html`<${CustomerLink} id=${l.customer_id} email=${l.customer_email} compact=${true} />` : html`<span class="mcsh-quiet">—</span>`) },
          { key: 'state', label: 'State', class: 'mcsh-staff-nowrap', render: (l) => html`<${StatusPill} status=${l.held ? 'held for review' : l.staff_hidden ? 'hidden by staff' : l.published ? 'public' : 'unpublished'} size="sm" />` },
          { key: 'updated', label: 'Updated', hideBelow: 'lg', class: 'mcsh-staff-nowrap', render: (l) => html`<span title=${when(l.updated_at)}>${ago(l.updated_at)}</span>` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (l) => html`
            <${RowActions}>
              <${OpenLink} href=${l.published && !l.staff_hidden ? l.public_path : null} label="Open the listing" />
              <${Menu} ariaLabel=${`Actions for ${l.display_name}`} disabled=${Boolean(busy)} items=${[
                gate(tier, 3, { label: l.featured ? 'Stop featuring' : 'Feature', icon: 'star', hint: l.featured ? 'Back into the list' : 'Pinned at the top of the list', onClick: () => act(`f-${l.id}`, () => staffApi.patch(`staff/community/listings/${l.id}`, { featured: !l.featured }), l.featured ? `${name(l)} taken off featured` : `${name(l)} featured`, `${l.featured ? 'stop featuring' : 'feature'} ${name(l)}`) }),
                l.held && gate(tier, 2, { label: 'Release', icon: 'eye', hint: 'The hold was not needed; back as its owner left it', onClick: () => release(l) }),
                l.staff_hidden && !l.held && gate(tier, 2, { label: 'Restore', icon: 'eye', hint: 'Back on the public list', onClick: () => act(`u-${l.id}`, () => staffApi.patch(`staff/community/listings/${l.id}`, { hidden: false }), `${name(l)} restored`, `restore ${name(l)}`) }),
                l.customer_id && { label: 'Open customer', icon: 'user', href: customerHref(l.customer_id) },
                { separator: true },
                !l.staff_hidden && { label: 'Hold for review…', icon: 'pause', hint: 'Hidden until Tier 2 decides', onClick: () => hold(l) },
                (l.held || !l.staff_hidden) && gate(tier, 2, { label: 'Hide…', icon: 'eye-off', danger: true, hint: 'Off the public list and the sitemap', onClick: () => hide(l) }),
                gate(tier, 2, { label: 'Delete…', icon: 'trash', danger: true, hint: 'The listing and its ratings', onClick: () => destroy(l) }),
              ].filter(Boolean)} />
            <//>` },
        ]}
      />
    <//>
  `;
}

// --- images ---------------------------------------------------------------------------

/** The kinds of image the site stores (the API's `purpose`), in the tab's words. */
const IMAGE_KINDS = [
  { value: 'guide_image', label: 'Guide image', many: 'Guide images' },
  { value: 'guide_cover', label: 'Guide cover', many: 'Guide covers' },
  { value: 'forum_image', label: 'Forum image', many: 'Forum images' },
  { value: 'forum_avatar', label: 'Avatar', many: 'Avatars' },
  { value: 'forum_banner', label: 'Banner', many: 'Banners' },
];
const IMAGE_KIND_PICKS = [{ value: '', label: 'Every kind' }, ...IMAGE_KINDS.map((k) => ({ value: k.value, label: k.many }))];
const IMAGE_FILTERS = [{ value: 'active', label: 'Active' }, { value: 'removed', label: 'Removed' }];
const IMAGE_PAGE = 50;

/** Where an image was first used (`used_in.kind`). */
const IMAGE_USES = {
  guide: 'Guide', guide_comment: 'Guide comment', forum_post: 'Forum post', wall_post: 'Wall post', wall_comment: 'Wall comment', profile: 'Forum profile',
};
/** The uses whose `label` is a customer's handle rather than a title or a slug. */
const HANDLE_USES = new Set(['wall_post', 'wall_comment', 'profile']);

/** The API matches an image by its token, so a media address pasted into the search is cut down to the token in it. */
const MEDIA_TOKEN = /\/media\/([a-z2-7]{26})-/;

const kindOf = (m) => IMAGE_KINDS.find((k) => k.value === m?.purpose)?.label || 'Image';
const imageKey = (m) => m?.id ?? m?.token;

/** The customer who added an image, or 0 when staff added it or it moved from the old storage. */
function uploaderId(m) {
  const n = Number(m?.uploader?.customer_id);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** The customer who added an image, for a sentence: handle, then name, then email. */
function uploaderName(m) {
  const u = m?.uploader;
  if (!uploaderId(m)) return '';
  if (u.handle) return at(u.handle);
  return u.name || u.email || `customer #${u.customer_id}`;
}

function hostOf(address) {
  try {
    return new URL(String(address)).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Who removed an image, from `removed_by`: `staff:<user id>`, `admin:<id>`
 * (the platform's own console), `member:<customer id>` (the customer who
 * added an image nothing used, taking it back) or `cleanup` (nothing used it
 * in time). `team` maps a user id to a name.
 */
function removedBy(m, me, team) {
  const [who, id = ''] = String(m?.removed_by || '').split(':');
  if (who === 'cleanup') return 'Automatically';
  if (who === 'admin') return 'By the platform team';
  if (who === 'staff') {
    if (me?.user_id != null && id === String(me.user_id)) return 'By you';
    return team.get(id) ? `By ${team.get(id)}` : 'By a staff member';
  }
  if (who === 'member') return id && id === String(uploaderId(m)) ? `By ${uploaderName(m)}` : 'By a customer';
  return '';
}

/** "the guide “optimizing-paper”", "@jules’s profile": the page an image was first used on, inside a sentence. */
function usePhrase(use) {
  const label = use && typeof use === 'object' ? use.label : null;
  if (!label) return '';
  switch (use.kind) {
    case 'guide': return `the guide “${label}”`;
    case 'guide_comment': return `a comment on the guide “${label}”`;
    case 'forum_post': return `the post in “${label}”`;
    case 'wall_post': return `a post on ${at(label)}\u2019s wall`;
    case 'wall_comment': return `a comment on ${at(label)}\u2019s wall`;
    case 'profile': return `${at(label)}\u2019s profile`;
    default: return '';
  }
}

/** What removing does to the site. Only the first use is on record, so a used image may be on other pages too. */
function removeEffect(m) {
  if (!m.used) return 'This deletes it from storage. No saved page uses it. Nobody can add the same file again.';
  const first = usePhrase(m.used_in);
  return `This deletes it from storage. Any page that shows it${first ? `, such as ${first},` : ''} shows a broken image until someone edits it. Nobody can add the same file again.`;
}

/** The thumbnail beside the image's kind, size and origin: the first cell, and the confirm's picture of what goes. */
function ImageSummary({ m }) {
  const kind = kindOf(m);
  const gone = m.status === 'removed';
  const host = m.source === 'link' ? hostOf(m.source_url) : '';
  const facts = [
    Number(m.width) > 0 && Number(m.height) > 0 ? `${m.width} × ${m.height}` : '',
    bytes(m.bytes),
    m.animated ? 'Animated' : '',
    host ? `from ${host}` : '',
  ].filter((f) => f && f !== EMPTY).join(' · ');
  return html`
    <span class="mcsh-staff-who mcsh-staff-who--static">
      <${Thumb} src=${gone ? null : m.preview || m.url} href=${gone ? null : m.url} width=${m.width} height=${m.height}
        label=${gone ? `${kind}, deleted from storage` : `Open the ${kind.toLowerCase()} in a new tab`} />
      <span class="mcsh-staff-who__text">
        <span class="mcsh-staff-who__name">${kind}</span>
        ${facts && html`<span class="mcsh-staff-who__mail" title=${m.source_url || facts}>${facts}</span>`}
      </span>
    </span>
  `;
}

/** Who removed it, when and why, under the image. */
function ImageRemoval({ m, me, team }) {
  const line = [removedBy(m, me, team), m.removed_at ? ago(m.removed_at) : ''].filter(Boolean).join(' · ');
  return html`
    <span class="mcsh-staff-inline">
      <${StatusPill} status="removed" size="sm" />
      ${line && html`<${RowSub} title=${m.removed_at ? when(m.removed_at) : line}>${line}<//>`}
    </span>
    ${m.removed_reason && html`<blockquote class="mcsh-staff-quote mcsh-staff-preview" title=${m.removed_reason}>${m.removed_reason}</blockquote>`}
  `;
}

/**
 * Who added it: the customer (a link to their page), the platform team, or
 * nobody on record for a moved image. The move stores an inline picture as
 * `move` and an outside link it copied as `link`, both without an uploader.
 */
function ImageAddedBy({ m }) {
  const u = m.uploader || {};
  if (uploaderId(m)) {
    return html`<${CustomerLink} customer=${{ id: uploaderId(m), display_name: u.handle ? at(u.handle) : u.name, email: u.email }} compact=${true} />`;
  }
  if (u.admin_id != null && u.admin_id !== '') return html`<span title="Added from the platform’s own console">Platform team</span>`;
  if (m.source === 'move' || m.source === 'link') return html`<span class="mcsh-quiet" title="Copied in from where the site kept images before, so nobody knows who added it">Moved from the old storage</span>`;
  return html`<span class="mcsh-quiet">${EMPTY}</span>`;
}

/** The page that first used it, on the site in a new tab. */
function ImageUse({ m }) {
  const use = m.used_in && typeof m.used_in === 'object' ? m.used_in : null;
  if (use) {
    const kind = IMAGE_USES[use.kind] || 'Page';
    const text = use.label ? (HANDLE_USES.has(use.kind) ? at(use.label) : String(use.label)) : kind;
    return html`
      <span class="mcsh-staff-cell">
        ${use.path
          ? html`<a class="mcsh-staff-link mcsh-staff-preview mcsh-staff-preview--short" href=${use.path} target="_blank" rel="noopener" title=${text} aria-label=${`${text} (opens in a new tab)`}>${text}</a>`
          : html`<span class="mcsh-staff-preview mcsh-staff-preview--short" title=${text}>${text}</span>`}
        <${RowSub}>${kind}<//>
      </span>
    `;
  }
  if (m.used) return html`<span class="mcsh-staff-cell"><span>Used</span><${RowSub}>First used on a page since deleted<//></span>`;
  return html`<span class="mcsh-quiet" title="If no saved page uses it soon, the site removes it automatically">Not used yet</span>`;
}

function Images({ confirmDialog, refresh, tier, me, onLoaded }) {
  const { filters, update } = useUrlFilters({ status: 'active', purpose: '', q: '', member: 0, page: 1 });
  const status = IMAGE_FILTERS.some((f) => f.value === filters.status) ? filters.status : 'active';
  const purpose = IMAGE_KINDS.some((k) => k.value === filters.purpose) ? filters.purpose : '';
  const member = Number.isInteger(filters.member) && filters.member > 0 ? filters.member : 0;
  const page = Number.isInteger(filters.page) && filters.page > 1 ? filters.page : 1;
  const typed = String(filters.q || '').trim();
  const needle = (typed.match(MEDIA_TOKEN)?.[1] || typed).slice(0, 120);
  const query = new URLSearchParams({ status });
  if (purpose) query.set('purpose', purpose);
  if (needle) query.set('q', needle);
  if (member) query.set('member', String(member));
  if (page > 1) query.set('page', String(page));
  const list = useLoad(() => staffApi.get(`staff/community/media?${query}`), [query.toString(), refresh]);
  useArrived(list.data, onLoaded);
  // Names for "By Alan Turing" under a removed image; the active list names nobody but you.
  const removedView = status === 'removed';
  const team = useLoad(() => (removedView ? staffApi.get('staff/team').catch(() => []) : Promise.resolve([])), [removedView]);
  const names = new Map((Array.isArray(team.data) ? team.data : []).filter(Boolean).map((t) => [String(t.user_id), t.name || t.email]));
  const [busy, act] = useAct([]);
  // A removal shows on its row at once; the list is not reloaded under the
  // moderator, and the image leaves the Active list on the next load.
  const [gone, setGone] = useState({});
  const data = list.data && typeof list.data === 'object' ? list.data : null;
  const rows = (Array.isArray(data?.items) ? data.items : [])
    .filter((m) => m && typeof m === 'object')
    .map((m) => (gone[imageKey(m)] && m.status !== 'removed' ? { ...m, ...gone[imageKey(m)] } : m));
  const total = Number.isFinite(Number(data?.total)) ? Number(data.total) : rows.length;
  const per = Number(data?.page_size) > 0 ? Number(data.page_size) : IMAGE_PAGE;

  const remove = async (m) => {
    const kind = kindOf(m).toLowerCase();
    const by = uploaderName(m);
    const reason = await confirmDialog({
      title: by ? `Remove the ${kind} ${by} added?` : `Remove this ${kind}?`,
      body: html`<div class="mcsh-stack"><${ImageSummary} m=${m} /><p>${removeEffect(m)}</p></div>`,
      confirmLabel: 'Remove image',
      danger: true,
      icon: 'trash',
      reason: { placeholder: 'What is wrong with it', hint: 'Kept with the image and in the activity log.' },
    });
    if (!reason) return;
    const whose = by ? `${by}\u2019s ${kind}` : `the ${kind}`;
    const done = await act(
      `rm-${imageKey(m)}`,
      () => staffApi.post(`staff/community/media/${encodeURIComponent(m.token)}/remove`, { reason }).then(() => true),
      by ? `${whose} removed` : `${kindOf(m)} removed`,
      `remove ${whose}`,
    );
    if (!done) return;
    const removal = { status: 'removed', removed_at: new Date().toISOString(), removed_by: `staff:${me?.user_id ?? ''}`, removed_reason: reason };
    setGone((prev) => ({ ...prev, [imageKey(m)]: removal }));
  };

  const memberRow = member ? rows.find((m) => uploaderId(m) === member) : null;
  const chips = [
    typed && { key: 'q', label: `“${typed}”`, onRemove: () => update({ q: '' }) },
    member && { key: 'member', label: `Added by ${memberRow ? uploaderName(memberRow) : `customer #${member}`}`, onRemove: () => update({ member: 0 }) },
  ].filter(Boolean);
  const filtered = Boolean(needle || purpose || member);
  const clear = () => update({ q: '', purpose: '', member: 0 });
  const beyond = page > 1 && total > 0;
  const empty = beyond ? { icon: 'image', title: 'Nothing on this page', body: 'The list ends before this page.', action: html`<${Button} size="sm" onClick=${() => update({ page: 1 })}>First page<//>` }
    : filtered ? { icon: 'image', title: 'No images match these filters', body: needle ? 'Handles, names, emails and image addresses are matched.' : undefined, action: html`<${Button} size="sm" onClick=${clear}>Clear filters<//>` }
      : removedView ? { icon: 'trash', title: 'No removed images', body: 'An image that staff remove, or that nothing used, shows here with who removed it and why.' }
        : { icon: 'image', title: 'No images yet', body: 'Customers add images to guides, forum posts and their profiles, and each one shows here.' };

  return html`
    <${Panel} flush=${true}>
      <${Toolbar} active=${chips} onReset=${chips.length ? clear : undefined} count=${data ? total : undefined} countLabel=${total === 1 ? 'image' : 'images'}>
        <${SearchField} maxlength=${120} value=${filters.q} onChange=${(q) => update({ q })} debounce=${300} placeholder="Handle, email or image address" size="sm" />
        <div class="mcsh-staff-toolbar__picks">
          <${Select} value=${purpose} options=${IMAGE_KIND_PICKS} onChange=${(v) => update({ purpose: v })} aria-label="Kind of image" class="mcsh-staff-pick" />
        </div>
        <${Segmented} ariaLabel="Image status" value=${status} onChange=${(v) => update({ status: v })} options=${IMAGE_FILTERS} />
      <//>
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      <${DataTable}
        loading=${list.loading}
        rows=${rows}
        rowKey=${imageKey}
        stack=${true}
        emptyIcon=${empty.icon}
        emptyTitle=${empty.title}
        emptyBody=${empty.body}
        emptyAction=${empty.action}
        pagination=${rows.length ? { offset: (page - 1) * per, limit: per, total, onPageChange: (offset) => update({ page: Math.floor(offset / per) + 1 }) } : undefined}
        columns=${[
          { key: 'image', label: 'Image', fill: true, render: (m) => html`
            <span class="mcsh-staff-cell">
              <${ImageSummary} m=${m} />
              ${m.status === 'removed' && html`<${ImageRemoval} m=${m} me=${me} team=${names} />`}
            </span>` },
          { key: 'by', label: 'Added by', render: (m) => html`<${ImageAddedBy} m=${m} />` },
          { key: 'used', label: 'First used in', render: (m) => html`<${ImageUse} m=${m} />` },
          { key: 'created_at', label: 'Added', class: 'mcsh-staff-nowrap', render: (m) => html`<span title=${when(m.created_at)}>${ago(m.created_at)}</span>` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (m) => html`
            <${Menu} ariaLabel=${`Actions for this ${kindOf(m).toLowerCase()}`} disabled=${Boolean(busy)} items=${[
              uploaderId(m) && uploaderId(m) !== member && { label: 'Images by this customer', icon: 'filter', hint: uploaderName(m), onClick: () => update({ member: uploaderId(m) }) },
              { separator: true },
              m.status !== 'removed' && gate(tier, 2, { label: 'Remove image…', icon: 'trash', danger: true, hint: 'Deletes the file for good', onClick: () => remove(m) }),
            ]} />` },
        ]}
      />
    <//>
  `;
}

// --- the page ---------------------------------------------------------------------------

export function StaffCommunityPage() {
  const [tab, setTab] = useTab(TABS, 'reports');
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  // Each tab loads its own list; Refresh bumps a counter they all depend on
  // and reloads the summary the tabs' counts come from.
  const [refresh, setRefresh] = useState(0);
  const summary = useLoad(() => staffApi.get('staff/community/summary').catch(() => null), [refresh], { key: `community:summary:${refresh}` });
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  // When the open tab's list last arrived; a tab that has not loaded yet says nothing.
  const [updatedAt, setUpdatedAt] = useState(null);
  const arrived = useCallback(() => setUpdatedAt(new Date()), []);
  useEffect(() => { setUpdatedAt(null); }, [tab]);
  const s = summary.data;
  const isAdmin = can(me, 'admin');
  const tier = supportTier(me);
  // A count on a tab is what waits for a moderator, as the sidebar's badge
  // and the subtitle count it; suspended members, hidden listings and images
  // are no queue, so those tabs carry none. Tiers 1 and 2 triage reports and
  // listings and look through images (the API lists them from Tier 1 and
  // removes them from Tier 2); the rest is Tier 3's.
  const tabs = TABS.filter((t) => tier >= 3 || t.key === 'reports' || t.key === 'listings' || (t.key === 'images' && tier >= 1)).map((t) => ({
    ...t,
    count: t.key === 'reports' ? (s ? s.open_reports + (tier >= 2 ? s.quarantined_reports || 0 : 0) : undefined)
      : t.key === 'guides' ? (s ? s.pending_guides + s.pending_comments + s.guide_reports : undefined)
        : t.key === 'listings' && tier >= 2 ? (s?.held_listings || undefined) : undefined,
  }));
  const shownTab = tabs.some((t) => t.key === tab) ? tab : 'reports';
  const forumOff = s && !s.forum_enabled && (shownTab === 'reports' || shownTab === 'members');
  const guidesOff = s && !s.guides_enabled && (shownTab === 'guides' || shownTab === 'moderators');
  const open = s ? Number(s.total_open ?? (s.open_reports + s.pending_guides + s.pending_comments + s.guide_reports)) : null;

  // What waits for this tier: each tile is the tab, or the filter of the tab, that holds it, and is quiet at zero.
  // Tier 1 has one queue, and its tab already carries the count, so it gets no strip.
  const waiting = [
    { key: 'open', icon: 'flag', tone: 'warn', label: 'Open reports', value: s?.open_reports, sub: 'Flagged forum posts', href: '/staff/community', min: 1 },
    { key: 'quarantined', icon: 'eye-off', tone: 'warn', label: 'Quarantined', value: s?.quarantined_reports, sub: 'Waiting for Tier 2', href: '/staff/community?status=quarantined', min: 2 },
    { key: 'held', icon: 'pause', tone: 'warn', label: 'Held listings', value: s?.held_listings, sub: 'Off the public list', href: '/staff/community?tab=listings&only=held', min: 2 },
    { key: 'guides', icon: 'book-open', tone: 'info', label: 'Proposed guides', value: s?.pending_guides, sub: 'Waiting for review', href: '/staff/community?tab=guides', min: 3 },
    { key: 'comments', icon: 'message-square', tone: 'info', label: 'Comments', value: s?.pending_comments, sub: 'Waiting for approval', href: '/staff/community?tab=guides', min: 3 },
    { key: 'guide-reports', icon: 'alert-triangle', tone: 'warn', label: 'Guide reports', value: s?.guide_reports, sub: 'Readers flagged a guide', href: '/staff/community?tab=guides', min: 3 },
  ].filter((t) => tier >= t.min);

  return html`
    <${StaffPage} icon="flag" title="Moderation"
      subtitle=${open ? `${open} thing${open === 1 ? '' : 's'} waiting for a moderator` : 'Forum reports, the guides queue, forum members, guide moderators, the public server list and community images'}
      help="Tier 1 triages: it dismisses reports, quarantines what was reported, mutes for up to a week and holds listings. Tier 2 restores or deletes what was quarantined, decides on held listings and removes images. Tier 3 acts as a forum supervisor on members and threads, not other staff; an admin may act on anyone and manages who moderates the guides."
      onRefresh=${() => setRefresh((n) => n + 1)} refreshing=${summary.loading && Boolean(s)} updatedAt=${updatedAt}>
      ${waiting.length > 1 && html`
        <${StatStrip} cols=${waiting.length}>
          ${waiting.map((t) => html`
            <${Stat} key=${t.key} icon=${t.icon} tone=${t.tone} label=${t.label} value=${s ? Number(t.value) || 0 : undefined} sub=${t.sub}
              loading=${!s && summary.loading} quiet=${Boolean(s) && !Number(t.value)} href=${t.href} />
          `)}
        <//>
      `}
      <${Tabs} tabs=${tabs} value=${shownTab} onChange=${setTab} ariaLabel="Moderation" />
      ${forumOff && html`<${Panel}><${EmptyState} icon="message-circle" title="The community forum is off for this brand" body="The platform team switches the forum on for a brand; it is not a setting in this console. Once it is on, reports and members appear here." /><//>`}
      ${guidesOff && html`<${Panel}><${EmptyState} icon="book-open" title="Community guides are off for this brand" body="The platform team switches guides on for a brand; it is not a setting in this console. Once they are on, the queue and moderators appear here." /><//>`}
      ${!forumOff && shownTab === 'reports' && html`<${ForumReports} confirmDialog=${confirmDialog} refresh=${refresh} tier=${tier} onLoaded=${arrived} />`}
      ${!guidesOff && shownTab === 'guides' && html`<${GuidesQueue} confirmDialog=${confirmDialog} refresh=${refresh} onLoaded=${arrived} onChanged=${() => setRefresh((n) => n + 1)} />`}
      ${!forumOff && shownTab === 'members' && html`<${ForumMembers} confirmDialog=${confirmDialog} isAdmin=${isAdmin} refresh=${refresh} onLoaded=${arrived} />`}
      ${!guidesOff && shownTab === 'moderators' && html`<${GuideModerators} isAdmin=${isAdmin} confirmDialog=${confirmDialog} refresh=${refresh} onLoaded=${arrived} />`}
      ${shownTab === 'listings' && html`<${Listings} confirmDialog=${confirmDialog} refresh=${refresh} tier=${tier} onLoaded=${arrived} />`}
      ${shownTab === 'images' && html`<${Images} confirmDialog=${confirmDialog} refresh=${refresh} tier=${tier} me=${me} onLoaded=${arrived} />`}
      ${confirmModal}
    <//>
  `;
}
