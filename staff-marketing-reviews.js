/**
 * Marketing › Reviews and announcements: the Trustpilot review prompt and its invitation email, and a Discord
 * webhook the team posts announcements to.
 *
 * Every route needs an admin. `staff/marketing/reviews`: `GET` and `PUT` (`enabled`, `review_url`,
 * `min_account_age_days`, `dismiss_days`; the answer has `invitations` counts of the review invitation flow).
 * `staff/marketing/announcements`: `GET` answers `{ configured, channel_label, webhook_hint }` and never the
 * address, `PUT` takes `webhook_url` (null removes it) and `channel_label`, `POST post` takes `content`, `title`
 * and `link` (409 with no webhook, 429 past 10 an hour, 502 when Discord refuses), and `GET history`.
 * A refusal about one input answers `422 { detail, field }`.
 *
 * What the tab decides without drawing is in `lib/staff-marketing-audience.js`.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { can } from '../lib/staff-view.js';
import {
  Button, Callout, DataTable, EmptyState, Field, LoadError, Panel, RowSub, RowTitle, StaffGate, StaffSection, StaffWait, StatusPill, TextArea, TextInput, Toggle,
  ago, describe, needsRole, num, useStaffConfirm, when,
} from './staff-ui.js';
import {
  CONTENT_MAX, HISTORY_MAX, HISTORY_PAGE, LABEL_MAX, LINK_MAX, REVIEW_FIELDS, REVIEW_URL_MAX, TITLE_MAX, WEBHOOK_MAX, WEBHOOK_START, actorText, announceBody, announceDraftOf,
  announceOf, announceProblems, announceSaveLabel, channelText, characters, composedLength, emptyPost, historyOf, limitSentence, postBody, postFieldOf, postPill,
  postProblems, reviewBody, reviewDirty, reviewDraftOf, reviewFieldOf, reviewProblems, reviewWords, reviewsOf, settingsFieldOf, textOf, useRead,
} from '../lib/staff-marketing-audience.js';

const html = htm.bind(h);

const REVIEWS = 'staff/marketing/reviews';
const ANNOUNCE = 'staff/marketing/announcements';

const gate = (read) => (read.status === 403 || read.status === 404 ? read.status : 0);

/** A card the API refuses this member, or does not have: a quiet panel, not an error. */
function Quiet({ status, icon, name }) {
  return status === 403
    ? html`<${EmptyState} icon="lock" title="Admins change these" body=${`Only an admin can read or change ${name}. Ask one of them for what you need.`} compact />`
    : html`<${EmptyState} icon=${icon} title=${`${name[0].toUpperCase()}${name.slice(1)} are not available on this server`} body=${`The server did not answer with ${name}.`} compact />`;
}

/** The review prompt's switch, link and timing, and how the invitation email is doing. */
function ReviewsCard({ saved, canEdit, onSaved }) {
  const [draft, setDraft] = useState(() => reviewDraftOf(saved));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const seen = useRef(saved);
  const reason = canEdit ? '' : needsRole('admin');

  useEffect(() => {
    if (seen.current === saved) return;
    seen.current = saved;
    setDraft(reviewDraftOf(saved));
  }, [saved]);

  const edit = (key, value) => {
    setDraft((now) => ({ ...now, [key]: value }));
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
  };
  const dirty = reviewDirty(saved, draft);
  const inv = saved.invitations;

  const submit = async (e) => {
    e.preventDefault();
    if (!canEdit || busy || !dirty) return;
    const problems = reviewProblems(draft);
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      const answer = await staffApi.put(REVIEWS, reviewBody(saved, draft));
      onSaved(answer);
      const words = reviewWords(answer?.changed);
      showToast(words ? `Review settings saved · ${words}` : 'Review settings already had these values', 'success');
    } catch (err) {
      const field = reviewFieldOf(err);
      if (field) setErrors({ [field]: describe(err) });
      else showToast(`Could not save the review settings · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const cells = [['Scheduled', inv.scheduled], ['Sent', inv.sent], ['Skipped', inv.skipped], ['Failed', inv.failed, inv.failed > 0]];
  return html`
    <form class="mcsh-staff-reviews__card" noValidate onSubmit=${submit}>
      <${Panel} icon="star" title="Trustpilot reviews" subtitle="Ask signed-in customers for a review on your Trustpilot page."
        action=${html`<${StatusPill} status=${saved.enabled ? 'live' : 'draft'} label=${saved.enabled ? 'Asking for reviews' : 'Off'} size="sm" />`}
        footer=${html`
          <span class=${`mcsh-staff-reviews__unsaved${dirty ? ' is-dirty' : ''}`}>${dirty ? 'Unsaved changes' : 'Saved'}</span>
          ${dirty && html`<${Button} size="sm" variant="ghost" onClick=${() => { setDraft(reviewDraftOf(saved)); setErrors({}); }} disabled=${busy}>Discard<//>`}
          ${dirty && html`<${Button} type="submit" size="sm" variant="accent" icon="save" loading=${busy} disabledReason=${reason}>Save review settings<//>`}
        `}
      >
        <${Toggle} label="Ask customers for a review" description="A signed-in customer sees the prompt once their account is old enough. It needs a review link."
          checked=${draft.enabled} disabled=${!canEdit || busy} onChange=${(on) => edit('enabled', on)} />
        <${Field} label="Trustpilot review link" error=${errors.review_url}
          hint="Starts with https:// and is on trustpilot.com. The review invitation email uses the same link.">
          <${TextInput} mono inputmode="url" value=${draft.review_url} maxlength=${REVIEW_URL_MAX} placeholder="https://www.trustpilot.com/evaluate/example.com"
            autocomplete="off" spellcheck=${false} disabled=${!canEdit || busy} onChange=${(v) => edit('review_url', v)} />
        <//>
        <div class="mcsh-staff-reviews__fields">
          ${REVIEW_FIELDS.map((f) => html`
            <${Field} key=${f.key} label=${f.label} error=${errors[f.key]} hint=${`${f.hint} From ${f.min} to ${f.max}.`}>
              <${TextInput} type="number" min=${f.min} max=${f.max} maxlength=${3} step="1" value=${draft[f.key]} disabled=${!canEdit || busy} onChange=${(v) => edit(f.key, v)} />
            <//>
          `)}
        </div>
        <div class="mcsh-staff-reviews__invites">
          <div class="mcsh-staff-reviews__invites-head">
            <strong>Review invitation email</strong>
            <${StatusPill} status=${inv.enabled ? 'live' : 'draft'} label=${inv.enabled ? 'On' : 'Off'} size="sm" />
            <${Button} size="sm" variant="ghost" icon="zap" href="/staff/marketing?tab=flows">Open Email flows<//>
          </div>
          <dl class="mcsh-staff-reviews__counts">
            ${cells.map(([label, value, bad]) => html`
              <div key=${label} class="mcsh-staff-reviews__count">
                <dt>${label}</dt>
                <dd class=${bad ? 'is-bad' : ''}>${num(value)}</dd>
              </div>
            `)}
            <div class="mcsh-staff-reviews__count">
              <dt>Last sent</dt>
              <dd title=${inv.last_sent_at ? when(inv.last_sent_at) : undefined}>${inv.last_sent_at ? ago(inv.last_sent_at) : '—'}</dd>
            </div>
          </dl>
        </div>
      <//>
    </form>
  `;
}

/** The Discord webhook: its channel name, the write-only address, Replace and Remove. */
function WebhookCard({ saved, canEdit, busy, onSave, onRemove }) {
  const [draft, setDraft] = useState(() => announceDraftOf(saved));
  const [errors, setErrors] = useState({});
  const seen = useRef(saved);
  const reason = canEdit ? '' : needsRole('admin');

  useEffect(() => {
    if (seen.current === saved) return;
    seen.current = saved;
    setDraft(announceDraftOf(saved));
  }, [saved]);

  const edit = (key, value) => {
    setDraft((now) => ({ ...now, [key]: value }));
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
  };
  const body = announceBody(saved, draft);
  const dirty = Object.keys(body).length > 0;

  const submit = async (e) => {
    e.preventDefault();
    if (!canEdit || busy || !dirty) return;
    const problems = announceProblems(draft);
    setErrors(problems);
    if (Object.keys(problems).length) return;
    const refused = await onSave(body);
    if (refused) setErrors(refused);
  };

  return html`
    <form class="mcsh-staff-reviews__card" noValidate onSubmit=${submit}>
      <${Panel} id="announce-webhook" icon="megaphone" title="Discord webhook" subtitle="Where announcements are posted."
        action=${html`<${StatusPill} status=${saved.configured ? 'live' : 'draft'} label=${saved.configured ? 'Webhook saved' : 'No webhook'} size="sm" />`}
        footer=${(saved.configured || dirty) ? html`
          <span class="mcsh-staff-reviews__foot-start">
            ${saved.configured && html`<${Button} size="sm" variant="ghost" icon="trash" disabled=${Boolean(busy)} disabledReason=${reason} onClick=${onRemove}>Remove webhook…<//>`}
          </span>
          ${dirty && html`<${Button} size="sm" variant="ghost" onClick=${() => { setDraft(announceDraftOf(saved)); setErrors({}); }} disabled=${Boolean(busy)}>Discard<//>`}
          ${dirty && html`<${Button} type="submit" size="sm" variant="accent" icon="save" loading=${busy === 'settings'} disabledReason=${reason}>${announceSaveLabel(saved, body)}<//>`}
        ` : undefined}
      >
        <${Field} label="Channel name" optional error=${errors.channel_label} hint="Only your team sees it. It names the channel in the confirm before a post.">
          <${TextInput} value=${draft.channel_label} maxlength=${LABEL_MAX} placeholder="#announcements" autocomplete="off" disabled=${!canEdit || Boolean(busy)}
            onChange=${(v) => edit('channel_label', v)} />
        <//>
        <${Field} label=${saved.configured ? 'Replace the webhook' : 'Set the webhook'} error=${errors.webhook_url}
          hint=${saved.configured
            ? `A webhook is saved${saved.webhook_hint ? `, its ID ends in ${saved.webhook_hint}` : ''}. We never show the address again. Paste a new one to replace it.`
            : `In Discord, open the channel settings, then Integrations, then Webhooks, and copy the address. It starts with ${WEBHOOK_START}`}>
          <${TextInput} mono inputmode="url" value=${draft.webhook_url} maxlength=${WEBHOOK_MAX} autocomplete="off" spellcheck=${false}
            placeholder=${saved.configured ? 'Paste a new address to replace the saved one' : `${WEBHOOK_START}…`} disabled=${!canEdit || Boolean(busy)}
            onChange=${(v) => edit('webhook_url', v)} />
        <//>
      <//>
    </form>
  `;
}

/** Title, message and link, and Post with a confirm that shows the text and the channel. */
function ComposeCard({ saved, canEdit, busy, notice, failure, onPost, onSetWebhook }) {
  const [form, setForm] = useState(emptyPost);
  const [errors, setErrors] = useState({});
  const formRef = useRef(null);
  const reason = canEdit ? (saved.configured ? '' : 'Set the webhook first') : needsRole('admin');

  const edit = (key, value) => {
    setForm((now) => ({ ...now, [key]: value }));
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
  };
  const focusProblem = () => requestAnimationFrame(() => formRef.current?.querySelector('[aria-invalid="true"]')?.focus());
  const typed = String(form.content || '').length;
  const total = composedLength(form);

  const submit = async (e) => {
    e.preventDefault();
    if (!canEdit || busy || !saved.configured) return;
    const problems = postProblems(form);
    setErrors(problems);
    if (Object.keys(problems).length) {
      focusProblem();
      return;
    }
    const answer = await onPost(form);
    if (answer === true) setForm(emptyPost());
    else if (answer && typeof answer === 'object') {
      setErrors(answer);
      focusProblem();
    }
  };

  return html`
    <form ref=${formRef} class="mcsh-staff-reviews__card" noValidate onSubmit=${submit}>
      <${Panel} id="announce-post" icon="send" title="Post an announcement" subtitle="Sent to Discord at once. Mentions such as @everyone do nothing."
        footer=${html`
          <span class=${`mcsh-staff-reviews__unsaved${total > 2000 ? ' is-dirty' : ''}`}>${total > 0 ? `${num(total)} of 2,000 characters in the Discord message` : 'Discord takes 2,000 characters in a message'}</span>
          <${Button} type="submit" size="sm" variant="accent" icon="send" loading=${busy === 'post'} disabled=${Boolean(busy) && busy !== 'post'} disabledReason=${reason}>Post to Discord…<//>
        `}
      >
        ${!saved.configured && html`
          <${Callout} tone="muted" icon="lock" compact actions=${canEdit ? html`<${Button} size="sm" variant="outline" onClick=${onSetWebhook}>Set the webhook<//>` : undefined}>
            No webhook is saved, so nothing can be posted yet.
          <//>
        `}
        ${notice && html`
          <${Callout} tone="warn" compact actions=${html`<${Button} size="sm" variant="outline" onClick=${onSetWebhook}>Set the webhook<//>`}>${notice}<//>
        `}
        ${failure && html`<${Callout} tone="danger" title="Discord did not take the message">${failure}<//>`}
        <${Field} label="Title" optional error=${errors.title} hint="A bold first line.">
          <${TextInput} value=${form.title} maxlength=${TITLE_MAX} placeholder="Maintenance tonight" disabled=${!canEdit || Boolean(busy)} onChange=${(v) => edit('title', v)} />
        <//>
        <${Field} label="Message" required error=${errors.content}>
          <${TextArea} rows=${5} value=${form.content} maxlength=${CONTENT_MAX} placeholder="What your customers should know" disabled=${!canEdit || Boolean(busy)} onChange=${(v) => edit('content', v)} />
          <div class="mcsh-staff-reviews__counter">
            <span class=${`mcsh-staff-reviews__chars${typed >= CONTENT_MAX ? ' is-full' : ''}`}>${characters(typed, CONTENT_MAX)}</span>
          </div>
        <//>
        <${Field} label="Link" optional error=${errors.link} hint="Added after the message. It starts with https://.">
          <${TextInput} mono inputmode="url" value=${form.link} maxlength=${LINK_MAX} placeholder="https://status.example.com" autocomplete="off" spellcheck=${false}
            disabled=${!canEdit || Boolean(busy)} onChange=${(v) => edit('link', v)} />
        <//>
      <//>
    </form>
  `;
}

/** The announcements that were posted or refused, newest first. */
function HistoryPanel({ read, limit, onMore }) {
  const rows = historyOf(read.data);
  const columns = [
    {
      key: 'text', label: 'Message',
      render: (r) => html`
        ${textOf(r.title) && html`<${RowTitle}>${r.title}<//>`}
        <span class="mcsh-staff-reviews__text" title=${textOf(r.content)}>${textOf(r.content, '—')}</span>
        ${textOf(r.link) && html`<${RowSub} mono title=${r.link}>${r.link}<//>`}
      `,
    },
    {
      key: 'status', label: 'Status',
      render: (r) => {
        const pill = postPill(r.status);
        return html`<${StatusPill} status=${pill.status} label=${pill.label} size="sm" />${r.status === 'failed' && textOf(r.error) && html`<p class="mcsh-staff-reviews__error">${r.error}</p>`}`;
      },
    },
    { key: 'channel', label: 'Channel', hideBelow: 'md', render: (r) => html`<span class="mcsh-staff-reviews__who" title=${textOf(r.channel_label)}>${textOf(r.channel_label, '—')}</span>` },
    { key: 'who', label: 'Posted by', hideBelow: 'lg', render: (r) => html`<span class="mcsh-staff-reviews__who" title=${actorText(r)}>${actorText(r)}</span>` },
    { key: 'created_at', label: 'When', align: 'right', shrink: true, render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
  ];
  const more = rows.length >= limit && limit < HISTORY_MAX;
  return html`
    <${Panel} id="announce-history" icon="clock" title="Announcement history" subtitle="Every post and every refused post, newest first." flush
      footer=${more ? html`<${Button} size="sm" variant="ghost" onClick=${onMore}>Show older announcements<//>` : undefined}>
      <${DataTable} rows=${rows} rowKey=${(r) => r.id} columns=${columns} stack=${true} loading=${read.loading && !read.data}
        emptyIcon="megaphone" emptyTitle="Nothing posted yet" emptyBody="Posts and refused posts appear here, with who sent them." />
    <//>
  `;
}

/** Marketing › Reviews and announcements. `me` is the signed-in member; only an admin changes anything. */
export function ReviewsTab({ me }) {
  const canEdit = Boolean(me) && can(me, 'admin');
  const reviewsRead = useRead(REVIEWS);
  const announceRead = useRead(ANNOUNCE);
  const [limit, setLimit] = useState(HISTORY_PAGE);
  const historyRead = useRead(`${ANNOUNCE}/history?limit=${limit}`);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const { confirm, modal } = useStaffConfirm();

  const reviews = useMemo(() => (reviewsRead.data ? reviewsOf(reviewsRead.data) : null), [reviewsRead.data]);
  const announce = useMemo(() => (announceRead.data ? announceOf(announceRead.data) : null), [announceRead.data]);

  const toWebhook = () => {
    document.getElementById('announce-webhook')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    requestAnimationFrame(() => document.querySelector('#announce-webhook input[inputmode="url"]')?.focus({ preventScroll: true }));
  };

  const saveWebhook = async (body) => {
    setBusy('settings');
    try {
      const answer = await staffApi.put(ANNOUNCE, body);
      announceRead.set(answer);
      setNotice('');
      const parts = [];
      if ('webhook_url' in body) parts.push(announce?.configured ? 'Webhook replaced' : 'Webhook saved');
      if ('channel_label' in body) parts.push(body.channel_label ? 'channel name saved' : 'channel name removed');
      showToast(parts.join(' · ').replace(/^./, (c) => c.toUpperCase()), 'success');
      return null;
    } catch (err) {
      const field = settingsFieldOf(err);
      if (field) return { [field]: describe(err) };
      showToast(`Could not save the Discord settings · ${describe(err)}`, 'error');
      return null;
    } finally {
      setBusy('');
    }
  };

  const removeWebhook = async () => {
    const yes = await confirm({
      title: 'Remove the Discord webhook?',
      body: html`<p>Announcements stop until you save a new webhook address. Messages already posted stay in Discord and in the history.</p>`,
      confirmLabel: 'Remove webhook',
      danger: true,
      icon: 'trash',
    });
    if (!yes) return;
    setBusy('settings');
    try {
      const answer = await staffApi.put(ANNOUNCE, { webhook_url: null });
      announceRead.set(answer);
      showToast('Discord webhook removed', 'success');
    } catch (err) {
      showToast(`Could not remove the webhook · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const post = async (form) => {
    const channel = channelText(announce?.channel_label);
    const body = postBody(form);
    const yes = await confirm({
      title: `Post this to ${channel}?`,
      body: html`
        <div class="mcsh-staff-reviews__preview">
          ${body.title && html`<strong>${body.title}</strong>`}
          <p>${body.content}</p>
          ${body.link && html`<span class="mcsh-staff-reviews__preview-link">${body.link}</span>`}
        </div>
        <p class="mcsh-quiet mcsh-sm">It is posted at once. You cannot take it back from here.</p>
      `,
      confirmLabel: 'Post announcement',
      icon: 'send',
    });
    if (!yes) return false;
    setBusy('post');
    setNotice('');
    setFailure('');
    try {
      await staffApi.post(`${ANNOUNCE}/post`, body);
      showToast(`Announcement posted to ${channel}`, 'success');
      historyRead.reload();
      return true;
    } catch (err) {
      if (err?.status === 409) {
        setNotice(describe(err));
        announceRead.reload();
      } else if (err?.status === 429) {
        showToast(`Could not post the announcement · ${limitSentence(err, describe(err))}`, 'error');
      } else if (err?.status === 502) {
        setFailure(describe(err));
        historyRead.reload();
      } else if (postFieldOf(err) && postFieldOf(err) !== 'webhook_url') {
        return { [postFieldOf(err)]: describe(err) };
      } else {
        showToast(`Could not post the announcement · ${describe(err)}`, 'error');
      }
      return false;
    } finally {
      setBusy('');
    }
  };

  const failed = [reviewsRead, announceRead].find((r) => r.error && !gate(r));
  const ready = Boolean(reviewsRead.data || reviewsRead.error) && Boolean(announceRead.data || announceRead.error);
  if (gate(reviewsRead) && gate(reviewsRead) === gate(announceRead)) {
    return html`
      <div class="mcsh-staff-reviews">
        <${StaffSection} icon="star" title="Reviews and announcements" />
        ${gate(reviewsRead) === 403
          ? html`<${EmptyState} icon="lock" title="Admins change these" body="Only an admin can read or change review settings and announcements. Ask one of them for what you need." />`
          : html`<${EmptyState} icon="star" title="Reviews and announcements are not available on this server" body="The server did not answer with review settings or announcements." />`}
      </div>
    `;
  }
  return html`
    <div class="mcsh-staff-reviews">
      <${StaffSection} icon="star" title="Reviews and announcements" description="Ask customers for a Trustpilot review, and post messages to your Discord channel." />
      ${failed && html`<${LoadError} message=${describe(failed.error)} onRetry=${() => { reviewsRead.reload(); announceRead.reload(); historyRead.reload(); }} />`}
      <${StaffGate} ready=${ready} wait=${html`<${StaffWait} rows=${8} height="3rem" toolbar=${false} />`}>
        ${gate(reviewsRead)
          ? html`<${Quiet} status=${gate(reviewsRead)} icon="star" name="review settings" />`
          : reviews && html`<${ReviewsCard} saved=${reviews} canEdit=${canEdit} onSaved=${(answer) => reviewsRead.set(answer)} />`}
        ${gate(announceRead)
          ? html`<${Quiet} status=${gate(announceRead)} icon="megaphone" name="announcements" />`
          : announce && html`
            <${WebhookCard} saved=${announce} canEdit=${canEdit} busy=${busy} onSave=${saveWebhook} onRemove=${removeWebhook} />
            <${ComposeCard} saved=${announce} canEdit=${canEdit} busy=${busy} notice=${notice} failure=${failure} onPost=${post} onSetWebhook=${toWebhook} />
            ${gate(historyRead) ? null : html`<${HistoryPanel} read=${historyRead} limit=${limit} onMore=${() => setLimit(HISTORY_MAX)} />`}
          `}
      <//>
      ${modal}
    </div>
  `;
}
