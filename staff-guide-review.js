/**
 * The review drawer for a proposed guide: what a moderator reads before
 * deciding. It opens from the Guides queue, loads
 * `staff/community/guides/articles/{id}/review` and shows the proposed guide
 * as readers will see it, what an edit changes against the live guide, and
 * the reviews it has had. Three decisions sit in the footer: publish (an
 * optional note), request changes and reject (a note of 3 to 1000 characters,
 * which the author receives by email). Each carries the `revision_id` the
 * reviewer read, so a guide that moved meanwhile answers 409 and the drawer
 * offers Reload instead of deciding on a page the reviewer did not see.
 *
 * Loaded on the first click (`useLazy`), never with the page.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import {
  Button,
  Callout,
  CustomerLink,
  DataTable,
  Drawer,
  EmptyState,
  Facts,
  Field,
  Inline,
  LoadError,
  StaffModal,
  StaffWait,
  StatusPill,
  Tabs,
  TextArea,
  Thumb,
  EMPTY,
  ago,
  describe,
  when,
  useLoad,
} from './staff-ui.js';
import {
  NOTE_MAX,
  authorName,
  decisionPill,
  fieldChanges,
  fieldLabel,
  fieldValue,
  foldDiff,
  isCoverField,
  noteIsValid,
  proposalPill,
  reviewerName,
  safeCover,
} from '../lib/staff-guide-review.js';

const html = htm.bind(h);

/** What each decision asks for, says, and sends. */
const DECISIONS = {
  approve: {
    path: 'approve',
    title: (a) => `Publish “${a.title}”?`,
    confirm: 'Publish guide',
    icon: 'check',
    field: 'Note for the author',
    placeholder: 'Thanks, or what you tidied up before publishing',
    optional: true,
    line: (a) => `The guide goes live for every visitor under ${authorName(a)}'s name. We email the author that it is published, with your note if you write one.`,
    body: (revisionId, note) => ({ revision_id: revisionId, note: note || null }),
  },
  changes: {
    path: 'request-changes',
    title: (a) => `Ask for changes to “${a.title}”?`,
    confirm: 'Send request',
    icon: 'message-square',
    field: 'What needs to change',
    placeholder: 'What to fix, in a sentence or two',
    line: () => 'We email the author your note, and they see it on My guides and in the editor. The guide stays as it is until they send it again.',
    body: (revisionId, note) => ({ revision_id: revisionId, note }),
  },
  reject: {
    path: 'reject',
    title: (a) => `Reject “${a.title}”?`,
    confirm: 'Reject guide',
    icon: 'x',
    danger: true,
    field: 'Why it cannot be published',
    placeholder: 'The reason, in a sentence or two',
    line: () => 'We email the author your note. They can still edit the guide and send it again.',
    body: (revisionId, note) => ({ revision_id: revisionId, reason: note }),
  },
};

/** The note box for one decision, over `StaffModal`; it asks nothing of the API until Send. */
function DecisionDialog({ kind, article, busy, error, onSend, onClose }) {
  const spec = DECISIONS[kind];
  const [note, setNote] = useState('');
  const text = note.trim();
  const ready = spec.optional ? text.length <= NOTE_MAX : noteIsValid(text);
  const submit = () => {
    if (ready && !busy) onSend(text);
  };
  return html`
    <${StaffModal} title=${spec.title(article)} icon=${spec.icon} tone=${spec.danger ? 'danger' : undefined} size="md" busy=${busy} onClose=${onClose}
      footer=${html`
        <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} variant=${spec.danger ? 'danger' : 'accent'} loading=${busy} disabled=${!ready} onClick=${submit}>${spec.confirm}<//>
      `}>
      <div class="mcsh-stack">
        <p>${spec.line(article)}</p>
        <${Field} label=${spec.field} required=${!spec.optional} optional=${spec.optional} hint=${spec.optional ? undefined : 'At least 3 characters. Keep it to what the author can act on.'} error=${error}>
          <${TextArea} rows=${4} maxlength=${NOTE_MAX} placeholder=${spec.placeholder} value=${note} data-autofocus="true" onChange=${setNote} />
        <//>
      </div>
    <//>
  `;
}

/** The facts at the top of the drawer: who sent it, when, and what it is about. */
function Header({ review, proposed }) {
  const article = review.article || {};
  const isNew = Boolean(review.is_new);
  const facts = [
    { label: 'Author', value: html`<${CustomerLink} customer=${{ id: article.author_customer_id, email: article.author_email, name: article.author_display_name }} compact=${true} />` },
    { label: 'Submitted', value: html`<span title=${when(article.updated_at)}>${ago(article.updated_at)}</span>` },
    proposed?.category && { label: 'Category', value: proposed.category },
    proposed?.difficulty && { label: 'Level', value: proposed.difficulty },
    Array.isArray(proposed?.tags) && proposed.tags.length > 0 && { label: 'Tags', value: proposed.tags.join(', ') },
  ].filter(Boolean);
  return html`
    <${Inline}>
      <${StatusPill} status=${isNew ? 'active' : 'info'} label=${isNew ? 'New guide' : 'Edit to a live guide'} size="sm" />
      ${article.proposal_status && html`<${StatusPill} ...${proposalPill(article.proposal_status)} size="sm" />`}
    <//>
    <${Facts} items=${facts} cols=${2} />
  `;
}

function Preview({ proposed }) {
  if (!proposed) {
    return html`<${EmptyState} icon="file-text" title="No proposed version" body="The guide has nothing waiting. Reload it to see where it stands." compact />`;
  }
  const cover = safeCover(proposed.cover);
  // A link in a guide opens beside the review, never over it.
  const onClick = (e) => {
    const link = e.target?.closest?.('a[href]');
    if (!link) return;
    e.preventDefault();
    const href = link.getAttribute('href') || '';
    if (!href.startsWith('#')) window.open(link.href, '_blank', 'noopener');
  };
  return html`
    <div class="mcsh-stack">
      ${cover && html`<img class="mcsh-guide-cover" src=${cover} alt="Cover of the proposed guide" loading="lazy" />`}
      ${proposed.summary && html`<p class="mcsh-guide-lede">${proposed.summary}</p>`}
      ${proposed.body_html
        ? html`<div class="mcsh-guide-prose" onClick=${onClick} dangerouslySetInnerHTML=${{ __html: proposed.body_html }} />`
        : html`<${Callout} tone="warn" compact=${true}>The server sent no preview of the guide text.<//>`}
    </div>
  `;
}

/** One side of a changed field: text, or a picture for a cover. */
function Side({ field, value, op }) {
  if (isCoverField(field)) {
    const src = safeCover(value);
    if (!src) return html`<span>No cover</span>`;
    return html`<${Thumb} src=${src} label=${op === 'delete' ? 'Live cover' : 'Proposed cover'} icon="image" />`;
  }
  return html`<span>${fieldValue(value)}</span>`;
}

function FieldChange({ change }) {
  return html`
    <li>
      <strong>${fieldLabel(change.field)}</strong>
      <div class="mcsh-staff-diff">
        <del class="mcsh-staff-diff__line"><span class="mcsh-staff-diff__mark" aria-hidden="true">−</span><span class="mcsh-staff-diff__text"><span class="mcsh-sr-only">Live: </span><${Side} field=${change.field} value=${change.live} op="delete" /></span></del>
        <ins class="mcsh-staff-diff__line"><span class="mcsh-staff-diff__mark" aria-hidden="true">+</span><span class="mcsh-staff-diff__text"><span class="mcsh-sr-only">Proposed: </span><${Side} field=${change.field} value=${change.proposed} op="insert" /></span></ins>
      </div>
    </li>
  `;
}

const LINE_TAG = { insert: 'ins', delete: 'del', equal: 'div' };
const LINE_MARK = { insert: '+', delete: '−', equal: '' };

function DiffLine({ line }) {
  const Tag = LINE_TAG[line.op];
  return html`
    <${Tag} class=${`mcsh-staff-diff__line is-${line.op}`}>
      <span class="mcsh-staff-diff__mark" aria-hidden="true">${LINE_MARK[line.op]}</span>
      <span class="mcsh-staff-diff__text">${line.text || '\u00a0'}</span>
    <//>
  `;
}

function Changes({ review }) {
  const [open, setOpen] = useState({});
  const fields = fieldChanges(review.field_diff);
  const body = foldDiff(review.body_diff);
  return html`
    <div class="mcsh-stack">
      ${fields.length > 0
        ? html`<ul class="mcsh-guide-diff">${fields.map((c) => html`<${FieldChange} key=${c.field} change=${c} />`)}</ul>`
        : html`<${Callout} tone="muted" compact=${true}>No field changed. The title, summary, category, tags and cover match the live guide.<//>`}
      <h3 class="mcsh-staff-diff__heading">Guide text</h3>
      ${body.changed
        ? html`
          <p class="mcsh-muted">${body.inserts} added, ${body.deletes} removed. Added lines are green, removed lines are red.</p>
          <div class="mcsh-staff-diff" role="group" aria-label="Changes to the guide text">
            ${body.segments.map((seg) => (seg.type === 'lines'
              ? seg.lines.map((line, i) => html`<${DiffLine} key=${i} line=${line} />`)
              : open[seg.id]
                ? seg.lines.map((line, i) => html`<${DiffLine} key=${i} line=${line} />`)
                : html`
                  <div class="mcsh-staff-diff__fold">
                    <${Button} variant="quiet" size="sm" icon="chevron-down" onClick=${() => setOpen((o) => ({ ...o, [seg.id]: true }))}>Show ${seg.lines.length} unchanged lines<//>
                  </div>`))}
          </div>`
        : html`<p class="mcsh-muted">The guide text matches the live guide.</p>`}
    </div>
  `;
}

function Reviews({ reviews }) {
  return html`
    <${DataTable}
      rows=${reviews}
      rowKey=${(r) => r.id ?? `${r.decision}-${r.created_at}`}
      stack=${true}
      emptyIcon="message-square"
      emptyTitle="No reviews yet"
      emptyBody="Nobody has decided on this guide before."
      columns=${[
        { key: 'decision', label: 'Decision', class: 'mcsh-staff-nowrap', render: (r) => html`<${StatusPill} ...${decisionPill(r.decision) || { status: 'pending' }} size="sm" />` },
        { key: 'note', label: 'Note', fill: true, render: (r) => (r.note ? html`<span class="mcsh-staff-review-note">${r.note}</span>` : html`<span class="mcsh-muted">${EMPTY}</span>`) },
        { key: 'reviewer', label: 'By', render: (r) => reviewerName(r.reviewer) },
        { key: 'created_at', label: 'When', class: 'mcsh-staff-nowrap', render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
      ]}
    />
  `;
}

/**
 * `id` is the article, `title` the queue row's (shown while the review
 * loads), `onClose` closes it and `onDecided(kind, out)` runs after the API
 * took a decision, so the page can toast and reload its queue.
 */
export function GuideReviewDrawer({ id, title, onClose, onDecided }) {
  const review = useLoad(() => staffApi.get(`staff/community/guides/articles/${id}/review`), [id], { key: `guide-review:${id}` });
  const [tab, setTab] = useState('preview');
  const [deciding, setDeciding] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState('');
  const conflictRef = useRef(null);
  const d = review.data;
  const article = d?.article || {};
  const proposed = d?.proposed || null;
  const reviews = Array.isArray(d?.reviews) ? d.reviews : [];
  const waiting = Boolean(d && proposed);
  const isNew = Boolean(d?.is_new);
  const earlier = reviews.find((r) => r.decision === 'changes_requested' || r.decision === 'rejected');
  const showTab = tab === 'changes' && isNew ? 'preview' : tab;

  const reload = async () => {
    setConflict('');
    await review.reload();
  };

  // The decision is made from the footer, often with the drawer scrolled down to the end of the guide.
  useEffect(() => {
    if (conflict) conflictRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [conflict]);

  const send = async (note) => {
    const spec = DECISIONS[deciding];
    setBusy(true);
    setError('');
    try {
      const out = await staffApi.post(`staff/community/guides/articles/${id}/${spec.path}`, spec.body(d?.proposed_revision_id ?? null, note));
      const kind = deciding;
      setDeciding('');
      onDecided?.(kind, out, article.title || title);
    } catch (err) {
      if (err?.status === 409) {
        setDeciding('');
        setConflict(describe(err));
      } else {
        setError(describe(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const tabs = [
    { key: 'preview', label: 'Preview', icon: 'file-text' },
    !isNew && d && { key: 'changes', label: 'Changes', icon: 'layers' },
    d && { key: 'reviews', label: 'Reviews', icon: 'message-square', count: reviews.length || undefined },
  ].filter(Boolean);

  const footer = d && html`
    <${Button} variant="danger" icon="x" size="sm" disabled=${!waiting || busy || Boolean(conflict)} onClick=${() => { setError(''); setDeciding('reject'); }}>Reject…<//>
    <${Button} variant="outline" icon="message-square" size="sm" disabled=${!waiting || busy || Boolean(conflict)} onClick=${() => { setError(''); setDeciding('changes'); }}>Request changes…<//>
    <${Button} variant="accent" icon="check" size="sm" disabled=${!waiting || busy || Boolean(conflict)} onClick=${() => { setError(''); setDeciding('approve'); }}>Publish…<//>
  `;

  return html`
    <${Drawer} title=${article.title || title || 'Guide'} subtitle=${d ? (isNew ? 'A guide waiting to be published' : 'A change waiting to go live') : undefined}
      icon="book-open" size="xl" busy=${busy} onClose=${onClose} footer=${footer}>
      ${review.error && !d && html`<${LoadError} message=${`Could not load this guide for review · ${review.error}`} onRetry=${review.reload} />`}
      ${!d && !review.error && html`<${StaffWait} rows=${4} toolbar=${false} />`}
      ${d && html`
        <div class="mcsh-stack">
          ${conflict && html`<div ref=${conflictRef}><${Callout} tone="warn" actions=${html`<${Button} size="sm" variant="outline" icon="refresh-cw" loading=${review.loading} onClick=${reload}>Reload<//>`}>${conflict}<//></div>`}
          ${!waiting && !conflict && html`<${Callout} tone="muted" actions=${html`<${Button} size="sm" variant="outline" icon="refresh-cw" loading=${review.loading} onClick=${reload}>Reload<//>`}>This guide has nothing waiting for review.<//>`}
          <${Header} review=${d} proposed=${proposed} />
          ${d.change_note && html`<${Callout} tone="info" icon="message-square" title="Note from the author" compact=${true}>${d.change_note}<//>`}
          ${earlier && html`<${Callout} tone="warn" compact=${true} title=${`Earlier review: ${(decisionPill(earlier.decision) || {}).label || 'decided'}`}>${earlier.note || 'No note was left.'} (${reviewerName(earlier.reviewer)}, ${ago(earlier.created_at)})<//>`}
          <${Tabs} tabs=${tabs} value=${showTab} onChange=${setTab} ariaLabel="Parts of the review" />
          ${showTab === 'preview' && html`<${Preview} proposed=${proposed} />`}
          ${showTab === 'changes' && html`<${Changes} review=${d} />`}
          ${showTab === 'reviews' && html`<${Reviews} reviews=${reviews} />`}
        </div>
      `}
      ${deciding && d && html`<${DecisionDialog} kind=${deciding} article=${{ ...article, title: article.title || title }} busy=${busy} error=${error} onSend=${send} onClose=${() => { if (!busy) { setDeciding(''); setError(''); } }} />`}
    <//>
  `;
}
