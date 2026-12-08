/**
 * A ticket's conversation, drawn for the ticket workspace.
 *
 * Customer messages sit on the left and staff replies on the right, an
 * internal note is a card of its own with a lock, a system event is a
 * hairline, a day starts with a separator and a staff message the customer
 * has read says "Seen". The text is drawn as text: an address becomes a link
 * (`linkParts` reads only http and https), nothing in a message is markup.
 *
 * The box scrolls on its own. A new message scrolls it to the end only when
 * the member was already at the end; a member reading older messages gets a
 * "New messages" pill instead, so a reply never moves the page under them.
 * `jumpKey` is a number the page bumps when the member sends, which always
 * goes to the end. `typing` is the name of who is writing, and the line under
 * the box that says so keeps its height while nobody is, so the box does not
 * shrink under a member who is reading the end.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useLayoutEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { linkParts, withDays } from '../lib/staff-compose.js';
import { SkeletonRows } from './skeleton.js';
import { isLogFile } from './staff-log-viewer.js';
import { RequestCard } from './staff-ticket-requests.js';
import { Avatar, Button, LoadError, bytes, cx, toDate, when } from './staff-ui.js';

const html = htm.bind(h);

/** How near the end counts as being at the end, in pixels. */
const AT_END = 72;

const clock = (at) => {
  const d = toDate(at);
  return !d ? '—' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};

/** The kind of a message: what decides its side, its tint and its label. */
export function messageKind(message) {
  if (message?.is_internal) return 'note';
  const from = String(message?.sender_type || '');
  if (from === 'customer' || from === 'user') return 'customer';
  if (from === 'system') return 'system';
  return 'staff';
}

/** Text with its web addresses as links; everything else is a text node, so a tag in a message stays text. */
function Linked({ body }) {
  return html`${linkParts(body).map((part, i) => (part.href
    ? html`<a key=${i} class="mcsh-staff-ticket-link" href=${part.href} target="_blank" rel="noopener noreferrer nofollow">${part.text}</a>`
    : part.text))}`;
}

function Files({ message, onDownload, onViewLog }) {
  const files = Array.isArray(message.attachments) ? message.attachments : [];
  if (!files.length) return null;
  return html`
    <ul class="mcsh-staff-ticket-files" aria-label="Attachments">
      ${files.map((a) => {
        const name = a.file_name || a.filename || a.name || 'attachment';
        const size = Number(a.file_size ?? a.size);
        const image = String(a.mime_type || a.content_type || '').startsWith('image/');
        return html`
          <li key=${a.id || a.url || name} class="mcsh-staff-ticket-file">
            <${Icon} name=${image ? 'image' : 'file-text'} size=${14} />
            <span class="mcsh-staff-ticket-file__name" title=${name}>${name}</span>
            ${size > 0 && html`<span class="mcsh-quiet mcsh-xs">${bytes(size)}</span>`}
            ${isLogFile(a) && onViewLog && html`<${Button} size="sm" variant="quiet" icon="eye" onClick=${() => onViewLog(a)} title=${`Read ${name} here`}>View<//>`}
            <${Button} size="sm" variant="quiet" iconOnly icon="download" label=${`Download ${name}`} onClick=${() => onDownload?.(a)} />
          </li>
        `;
      })}
    </ul>
  `;
}

function Message({ message, customer, seen, requestProps, onDownload, onViewLog }) {
  const kind = messageKind(message);
  const name = kind === 'customer' ? (message.sender_name || customer || 'Customer') : (message.sender_name || 'Staff');
  const body = message.request
    ? html`${message.request.note && html`<p class="mcsh-staff-ticket-msg__body"><${Linked} body=${message.request.note} /></p>`}<${RequestCard} request=${message.request} ...${requestProps} />`
    : html`<p class="mcsh-staff-ticket-msg__body"><${Linked} body=${message.body || message.content || ''} /></p>`;

  if (kind === 'system') {
    return html`
      <li class="mcsh-staff-ticket-event" title=${when(message.created_at)}>
        <span class="mcsh-staff-ticket-event__text">${message.body || message.content || 'Ticket updated'}</span>
        <span class="mcsh-staff-ticket-event__time">${clock(message.created_at)}</span>
      </li>
    `;
  }
  return html`
    <li class=${cx('mcsh-staff-ticket-msg', `mcsh-staff-ticket-msg--${kind}`)}>
      ${kind !== 'note' && html`<${Avatar} text=${name} size=${28} tone=${kind === 'customer' ? 'accent' : 'muted'} />`}
      <div class="mcsh-staff-ticket-msg__bubble">
        <div class="mcsh-staff-ticket-msg__meta">
          ${kind === 'note' && html`<span class="mcsh-staff-ticket-msg__lock"><${Icon} name="lock" size=${12} />Internal note</span>`}
          <span class="mcsh-staff-ticket-msg__who">${name}</span>
          <span class="mcsh-quiet" title=${when(message.created_at)}>${clock(message.created_at)}</span>
        </div>
        ${body}
        <${Files} message=${message} onDownload=${onDownload} onViewLog=${onViewLog} />
        ${seen && html`<p class="mcsh-staff-ticket-msg__seen" title=${when(message.read_at)}><${Icon} name="check-check" size=${12} />Seen</p>`}
      </div>
    </li>
  `;
}

/** The last staff message with a `read_at`: the one "Seen" goes under, since reading it means reading the ones before. */
function seenId(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (messageKind(m) === 'staff' && m.read_at) return m.id;
  }
  return null;
}

/**
 * `messages` is the conversation in order; `loading` shows its shape before
 * the first answer; `conversationId` tells a new ticket from a new message.
 */
export function TicketThread({ messages, loading = false, error = '', onRetry, conversationId, customer = '', requestProps, onDownload, onViewLog, jumpKey = 0, typing = '', class: cls = '' }) {
  const list = Array.isArray(messages) ? messages : [];
  const boxRef = useRef(null);
  const atEnd = useRef(true);
  const seenFor = useRef(null);
  const known = useRef(0);
  const [fresh, setFresh] = useState(0);

  const toEnd = (smooth = false) => {
    const box = boxRef.current;
    if (!box) return;
    if (smooth && typeof box.scrollTo === 'function') box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
    else box.scrollTop = box.scrollHeight;
    atEnd.current = true;
    setFresh(0);
  };

  useLayoutEffect(() => {
    if (!list.length) return;
    // A different ticket starts at its end.
    if (seenFor.current !== conversationId) {
      seenFor.current = conversationId;
      known.current = list.length;
      toEnd();
      return;
    }
    const added = list.length - known.current;
    known.current = list.length;
    if (added <= 0) return;
    if (atEnd.current) toEnd();
    else setFresh((n) => n + added);
  }, [conversationId, list.length, list[list.length - 1]?.id]);

  useEffect(() => { if (jumpKey) toEnd(true); }, [jumpKey]);

  const onScroll = () => {
    const box = boxRef.current;
    if (!box) return;
    atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < AT_END;
    if (atEnd.current && fresh) setFresh(0);
  };

  const seen = seenId(list);
  const days = withDays(list);

  return html`
    <div class=${cx('mcsh-staff-ticket-thread', cls)}>
      <div class="mcsh-staff-ticket-scroll" ref=${boxRef} onScroll=${onScroll} tabindex="0" role="log" aria-label="Conversation" aria-live="off">
        ${error && html`<div class="mcsh-staff-ticket-scroll__error"><${LoadError} message=${error} onRetry=${onRetry} /></div>`}
        <ol class="mcsh-staff-ticket-list">
          ${list.length === 0 && loading && html`<li aria-hidden="true"><${SkeletonRows} rows=${3} height="3.5rem" panel=${false} /></li>`}
          ${list.length === 0 && !loading && html`<li class="mcsh-staff-ticket-event"><span class="mcsh-staff-ticket-event__text mcsh-quiet">No messages yet</span></li>`}
          ${days.flatMap(({ message, label }) => [
            label ? html`<li key=${`d${message.id}`} class="mcsh-staff-ticket-day"><span>${label}</span></li>` : null,
            html`<${Message} key=${message.id} message=${message} customer=${customer} seen=${message.id === seen} requestProps=${requestProps}
              onDownload=${onDownload} onViewLog=${onViewLog} />`,
          ])}
        </ol>
      </div>
      <p class="mcsh-staff-ticket-typing" role="status">${typing && html`<${Icon} name="pencil" size=${12} /><span>${typing} is typing…</span>`}</p>
      ${fresh > 0 && html`
        <div class="mcsh-staff-ticket-pill">
          <${Button} size="sm" variant="accent" icon="arrow-down" onClick=${() => toEnd(true)}>New messages${fresh > 1 ? ` (${fresh})` : ''}<//>
        </div>
      `}
    </div>
  `;
}
