/**
 * The ticket composer: a reply to the customer or a note for the team.
 *
 * A reply and a note are two drafts kept apart (`lib/staff-compose.js` stores
 * both per ticket), so a half-written reply survives a note, a reload and a
 * detour to the customer's page. A `/shortcut` at the start of a word opens
 * the canned replies as a keyboard list (arrows move, Enter or Tab inserts,
 * Escape puts it away), the ticket's department first. A reply that also sets
 * the ticket's status, priority or tags says so in a chip with an X; the page
 * applies those once the send has gone through. "Close after sending" sends
 * the reply and closes the ticket in the one call, and drops a status the
 * reply would have set. Each send carries a `client_request_id`, so a double
 * click or a retry after a lost answer posts once.
 *
 * `onSend({ mode, body, closeAfter, actions, requestId })` answers a promise
 * of `true` when it went through; only then does the composer empty itself.
 * `controlRef.current` is `{ focus(mode?) }` for the page's `r` and `n` keys.
 * `onReach()` runs when the pointer or the focus reaches the composer, which is
 * when the page reads the canned replies: a ticket that is only read never asks.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useLayoutEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Icon } from '../lib/icons.js';
import {
  actionChipText, cleanActions, clearDraft, fillPlaceholders, insertCannedText, loadDrafts, matchCanned, newRequestId, saveDraft, shortcutAt,
  unfilledPlaceholders,
} from '../lib/staff-compose.js';
import { showToast } from './toast.js';
import { Button, Checkbox, HelpTip, IconButton, Kbd, Menu, Segmented, TextArea, cx } from './staff-ui.js';

const html = htm.bind(h);

/** The tallest the box grows before it scrolls, in pixels. */
const MAX_BOX = 224;
const LIST_LIMIT = 8;

/** A canned reply counts as used once the message holding it has gone out. A failure here never reaches the sender. */
function reportUsed(ids) {
  for (const id of ids) staffApi.post(`chat/staff/canned-responses/${id}/used`).catch(() => {});
}

const LEGEND = 'Type / in the box for a canned reply. {{first_name}}, {{name}}, {{email}}, {{ticket}}, {{subject}}, {{agent_name}} and {{server}} are filled in from the ticket when you insert one; a name with nothing on file stays as written so you notice it.';

export function TicketComposer({
  ticketId, department = '', closed = false, canReply = true, replyReason = '', canned = [], values = {}, sending = false, onSend, controlRef, onReach,
}) {
  const [stored] = useState(() => loadDrafts(ticketId));
  const [mode, setMode] = useState(() => (canReply ? stored.mode : 'note'));
  const [texts, setTexts] = useState(() => ({ reply: stored.reply, note: stored.note }));
  const [restored, setRestored] = useState(() => Boolean(stored.reply.trim() || stored.note.trim()));
  const [chip, setChip] = useState(null);
  const [closeAfter, setCloseAfter] = useState(false);
  const [slice, setSlice] = useState(null);
  const [pick, setPick] = useState(0);
  const [put, setPut] = useState(-1);
  const boxRef = useRef(null);
  const request = useRef({ id: '', text: '' });
  const pickRef = useRef(null);
  const inserted = useRef({ reply: new Set(), note: new Set() });

  const active = canReply ? mode : 'note';
  const text = texts[active];
  const field = () => boxRef.current?.querySelector('textarea');
  const matches = slice && slice.start !== put ? matchCanned(canned, slice.query, department, LIST_LIMIT) : [];
  const open = matches.length > 0;
  const at = Math.min(pick, Math.max(0, matches.length - 1));

  // The drafts follow every keystroke; the active mode is written last so it is the one that comes back first.
  useEffect(() => {
    const other = active === 'reply' ? 'note' : 'reply';
    saveDraft(ticketId, { body: texts[other], mode: other });
    saveDraft(ticketId, { body: texts[active], mode: active });
  }, [ticketId, active, texts.reply, texts.note]);

  useLayoutEffect(() => {
    const el = field();
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, MAX_BOX)}px`;
  }, [text, active]);

  useEffect(() => {
    if (!text.trim()) {
      setChip(null);
      inserted.current[active].clear();
    }
  }, [text]);

  useEffect(() => {
    pickRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [at, open]);

  const focus = (next) => {
    if (next && (next !== 'reply' || canReply)) setMode(next);
    requestAnimationFrame(() => {
      const el = field();
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  };
  useEffect(() => {
    if (!controlRef) return undefined;
    controlRef.current = { focus };
    return () => { controlRef.current = null; };
  });

  const write = (value) => setTexts((prev) => ({ ...prev, [active]: value }));

  const readCaret = (el) => {
    const next = shortcutAt(el.value, el.selectionStart);
    setSlice((prev) => {
      if (prev && next && prev.query === next.query && prev.start === next.start && prev.end === next.end) return prev;
      return next;
    });
    if (!next || next.start !== slice?.start) setPick(0);
    if (!next) setPut(-1);
  };

  const insert = (row, where = slice) => {
    if (!row) return;
    const raw = row.body || row.content || '';
    const filled = fillPlaceholders(raw, values);
    const missing = unfilledPlaceholders(raw, values);
    const before = text;
    const next = insertCannedText(before, where, filled);
    write(next);
    if (row.id != null) inserted.current[active].add(row.id);
    setSlice(null);
    setPut(-1);
    const actions = active === 'reply' ? cleanActions(row.actions) : null;
    setChip(actions ? { title: row.title || row.shortcut || 'Canned reply', actions } : null);
    if (missing.length) showToast(`Nothing on file for ${missing.map((k) => `{{${k}}}`).join(', ')}. Fill ${missing.length === 1 ? 'it' : 'them'} in by hand`, 'error');
    const caret = (where ? where.start : before.trimEnd().length + (before.trim() ? 2 : 0)) + filled.length;
    requestAnimationFrame(() => {
      const el = field();
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  const submit = async (e) => {
    e?.preventDefault?.();
    const body = text.trim();
    if (!body || sending) return;
    const same = request.current.text === body && request.current.id;
    const requestId = same ? request.current.id : newRequestId();
    request.current = { id: requestId, text: body };
    const reply = active === 'reply';
    const actions = reply ? chip?.actions || null : null;
    const ok = await onSend?.({
      mode: active,
      body,
      closeAfter: reply && !closed && (closeAfter || actions?.status === 'closed'),
      actions,
      requestId,
    });
    if (!ok) return;
    reportUsed(Array.from(inserted.current[active]));
    inserted.current[active].clear();
    setTexts((prev) => ({ ...prev, [active]: '' }));
    clearDraft(ticketId, active);
    request.current = { id: '', text: '' };
    setChip(null);
    setCloseAfter(false);
    setRestored(false);
    setSlice(null);
  };

  // Anywhere in the form, so the box, the checkbox and the buttons all answer Ctrl+Enter.
  const onFormKey = (e) => {
    if (e.isComposing || !(e.metaKey || e.ctrlKey) || e.key !== 'Enter') return;
    e.preventDefault();
    submit();
  };

  const onKeyDown = (e) => {
    if (e.isComposing || !open || e.metaKey || e.ctrlKey) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setPick((at + 1) % matches.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setPick((at - 1 + matches.length) % matches.length); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insert(matches[at]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPut(slice.start); }
  };

  const note = active === 'note';
  const closing = !note && !closed && closeAfter;
  const chipText = !note && chip ? actionChipText(chip.actions, { closing }) : '';
  const library = matchCanned(canned, '', department, 12);
  const replyLabel = closing ? 'Send and close' : closed ? 'Send and reopen' : 'Send reply';
  const sendLabel = note ? 'Add note' : replyLabel;
  const empty = !text.trim();

  return html`
    <form class=${cx('mcsh-staff-ticket-composer', note && 'is-note')} onSubmit=${submit} onKeyDown=${onFormKey} onPointerOver=${onReach} onfocusin=${onReach} aria-label=${note ? 'Add an internal note' : 'Reply to the customer'}>
      <div class="mcsh-staff-ticket-composer__head">
        <${Segmented} ariaLabel="Compose" value=${active} onChange=${(v) => focus(v)}
          options=${[
            { value: 'reply', label: 'Reply', icon: 'send', disabled: !canReply, title: canReply ? 'Write to the customer (R)' : replyReason || 'Only an internal note is open to you on this ticket' },
            { value: 'note', label: 'Note', icon: 'lock', title: 'Write a note only staff see (N)' },
          ]} />
        <div class="mcsh-staff-inline">
          <${Menu} label="Canned replies" icon="clipboard-list" variant="ghost" align="right" ariaLabel="Canned replies"
            items=${[
              ...library.map((c) => ({ label: c.title || `/${c.shortcut}`, hint: c.shortcut ? `/${c.shortcut}` : undefined, onClick: () => insert(c, null) })),
              library.length > 0 && { separator: true },
              { label: 'Manage canned replies', icon: 'pencil', href: '/staff/inbox/canned' },
            ].filter(Boolean)} />
          <${HelpTip} text=${LEGEND} label="How canned replies fill in" side="left" />
        </div>
      </div>
      <div class="mcsh-staff-ticket-composer__box" ref=${boxRef}>
        <${TextArea}
          class="mcsh-staff-ticket-composer__text"
          maxlength="10000"
          rows=${3}
          value=${text}
          aria-label=${note ? 'Internal note' : 'Reply to the customer'}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded=${open ? 'true' : 'false'}
          aria-controls=${open ? `canned-${ticketId}` : undefined}
          aria-activedescendant=${open ? `canned-${ticketId}-${at}` : undefined}
          onInput=${(e) => { write(e.target.value); readCaret(e.target); }}
          onKeyDown=${onKeyDown}
          onKeyUp=${(e) => { if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key) || !open) readCaret(e.target); }}
          onClick=${(e) => readCaret(e.target)}
          onBlur=${() => setSlice(null)}
          placeholder=${note ? 'Internal note for the next person on this ticket. Type / for a canned reply' : 'Reply to the customer. Type / for a canned reply'}
        />
        ${open && html`
          <ul class="mcsh-staff-ticket-pick" role="listbox" id=${`canned-${ticketId}`} aria-label="Canned replies" ref=${pickRef}>
            ${matches.map((c, i) => {
              const actions = cleanActions(c.actions);
              return html`
                <li key=${c.id} id=${`canned-${ticketId}-${i}`} role="option" aria-selected=${i === at ? 'true' : 'false'}
                  class=${cx('mcsh-staff-ticket-pick__row', i === at && 'is-on')}
                  onMouseDown=${(e) => { e.preventDefault(); insert(c); }} onMouseEnter=${() => setPick(i)}>
                  <code>${c.shortcut ? `/${c.shortcut}` : '—'}</code>
                  <span class="mcsh-staff-ticket-pick__title">${c.title}${c.department && c.department === department ? html`<span class="mcsh-quiet mcsh-xs"> · this department</span>` : ''}${actions ? html`<${Icon} name="zap" size=${11} class="mcsh-staff-ticket-pick__sets" />` : ''}</span>
                  <span class="mcsh-staff-ticket-pick__body">${c.body}</span>
                </li>
              `;
            })}
          </ul>
        `}
      </div>
      ${chipText && html`
        <div class="mcsh-staff-ticket-chip" role="status">
          <${Icon} name="zap" size=${13} />
          <span class="mcsh-staff-ticket-chip__text" title=${chip.title}>${chipText}</span>
          <${IconButton} icon="x" label="Do not set these when sending" size="sm" onClick=${() => setChip(null)} />
        </div>
      `}
      <div class="mcsh-staff-ticket-composer__foot">
        <span class="mcsh-quiet mcsh-xs mcsh-staff-ticket-composer__hint">
          ${restored && !empty && html`<span key="draft" class="mcsh-staff-draft"><${Icon} name="save" size=${11} /> Draft restored</span>`}
          <span key="says">${note ? 'Only staff see this note' : closed ? 'Sending reopens the ticket' : 'Sent to the customer and by email'}</span>
          <span key="keys"><${Kbd} keys=${['Ctrl', 'Enter']} /> to ${note ? 'add' : 'send'}</span>
        </span>
        <div class="mcsh-staff-ticket-composer__send">
          ${!note && !closed && html`<${Checkbox} label="Close after sending" checked=${closeAfter} onChange=${setCloseAfter} />`}
          <${Button} type="submit" size="sm" variant=${note ? 'outline' : 'accent'} icon=${note ? 'lock' : 'send'} loading=${sending}
            disabledReason=${empty ? (note ? 'Write a note first' : 'Write a reply first') : undefined} disabled=${empty}>${sendLabel}<//>
        </div>
      </div>
    </form>
  `;
}
