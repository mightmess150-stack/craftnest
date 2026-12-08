/**
 * A single support ticket: the conversation, the composer and the wrap-up.
 *
 * Live over the chat WebSocket, with a poll behind it so a dropped socket
 * degrades to "slightly late" rather than "silently stuck".
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { navigate, prefetchRoute } from '../router.js';
import { markStale, peek, publish } from '../lib/panel-resource.js';
import { ErrorState, useConfirm } from '../components/ui.js';
import { Portal } from '../components/portal.js';
import { useScrollLock } from '../components/scroll-lock.js';
import { showToast } from '../components/toast.js';
import { isLoggedIn, getToken } from '../auth.js';
import { createSupportSocket } from '../lib/support-ws.js';
import {
  clearDraft,
  draftKey,
  loadDraft,
  newClientRequestId,
  openSupportSync,
  saveDraft,
} from '../lib/support-sync.js';
import { Icon } from '../lib/icons.js';
import { useBranding, brandName } from '../lib/branding.js';
import { useT } from '../lib/i18n.js';
import { serviceHref, serviceState, toneClass } from '../lib/service-state.js';
import { useServices } from '../lib/use-services.js';
import { SectionTitle, SupportShell, SupportBody } from '../components/support-parts.js';
import { SupportRequestCard } from '../components/support-request.js';

function serviceTitle(s) {
  return s?.hostname || s?.name || s?.resource?.label || s?.product_name || t('thread.serverNumber', { id: s?.id || '' });
}
import {
  ChannelChip,
  SupportLoginWall,
  ManagedBadge,
  SupportTierBadge,
  TicketPriorityBadge,
  TicketStatusBadge,
} from '../components/support-parts.js';
import {
  attachmentUrl,
  closeTicket,
  dayKey,
  departmentLabel,
  dayLabel,
  fetchMessages,
  fetchSupportMeta,
  fetchTicket,
  peekSupportMeta,
  firstResponseState,
  formatBytes,
  formatMinutes,
  isPriorityTicket,
  promisedMinutes,
  useSupportTier,
  formatClock,
  formatDateTime,
  isClosed,
  isEmailChannel,
  isImageAttachment,
  markTicketRead,
  rateTicket,
  relativeTime,
  reopenTicket,
  sendReply,
  ticketNumber,
  ticketTitle,
  uploadAttachment,
} from '../lib/support-data.js';

const html = htm.bind(h);
const t = useT('support');

const WINDOW_STEP = 50;
const POLL_MS = 20000;

function isMine(message) {
  const t = String(message?.sender_type || '').toLowerCase();
  return t === 'user' || t === 'customer';
}

function isSystem(message) {
  return String(message?.sender_type || '').toLowerCase() === 'system';
}

function mergeIncoming(prev, incoming) {
  if (!incoming) return prev;
  const rid = incoming.client_request_id;
  const idx = prev.findIndex((m) => (
    (incoming.id && m.id === incoming.id)
    || (rid && m.client_request_id === rid)
  ));
  if (idx >= 0) {
    const next = prev.slice();
    next[idx] = { ...next[idx], ...incoming, pending: false };
    return next;
  }
  return [...prev, incoming];
}

function senderName(message, branding) {
  if (isMine(message)) return t('thread.you');
  return message.sender_name || t('thread.brandSupport', { brand: brandName(branding) });
}

/**
 * Thumbnails come back as authenticated bytes, so an image element cannot
 * fetch them directly. The tile pulls the blob and gives the image an
 * object URL.
 */
function AttachmentTile({ conversationId, attachment, onOpen }) {
  const [thumb, setThumb] = useState(null);

  useEffect(() => {
    if (!isImageAttachment(attachment)) return undefined;
    let url = null;
    let alive = true;
    api.getBlob(attachmentUrl(conversationId, attachment.id, { thumbnail: true }))
      .then((blob) => {
        if (!alive) return;
        url = URL.createObjectURL(blob);
        setThumb(url);
      })
      .catch(() => { /* falls back to the file chip */ });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [conversationId, attachment.id]);

  if (thumb) {
    return html`
      <button
        type="button"
        class="mcsh-sup-thumb"
        onClick=${() => onOpen(attachment)}
        title=${attachment.file_name}
      >
        <img src=${thumb} alt=${attachment.file_name || t('thread.attachment')} loading="lazy" />
      </button>
    `;
  }

  return html`
    <button type="button" class="mcsh-sup-attach" onClick=${() => onOpen(attachment)}>
      <span class="mcsh-truncate">${attachment.file_name || t('thread.downloadFile')}</span>
      ${attachment.file_size ? html`<span class="mcsh-muted">${formatBytes(attachment.file_size)}</span>` : null}
    </button>
  `;
}

function Lightbox({ open, name, url, onClose }) {
  useScrollLock(open);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return html`
    <${Portal}>
    <div class="mcsh-sup-lightbox" role="presentation" onClick=${onClose}>
      <div class="mcsh-sup-lightbox-inner" role="dialog" aria-label=${name} onClick=${(e) => e.stopPropagation()}>
        <img src=${url} alt=${name} />
        <div class="mcsh-sup-lightbox-bar">
          <span class="mcsh-truncate">${name}</span>
          <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${url} download=${name}>${t('thread.download')}</a>
          <button class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" type="button" onClick=${onClose}>${t('thread.close')}</button>
        </div>
      </div>
    </div>
    <//>
  `;
}

function CsatCard({ ticket, onRated }) {
  const [score, setScore] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  if (ticket.csat_score) {
    return html`
      <section class="mcsh-panel mcsh-sup-csat">
        <${SectionTitle}>${t('thread.thanksForTheFeedback')}<//>
        <p class="mcsh-muted">
          ${t('thread.youRatedThisTicket', { score: ticket.csat_score })}
        </p>
      </section>
    `;
  }

  async function submit(e) {
    e.preventDefault();
    if (!score || busy) return;
    setBusy(true);
    try {
      const result = await rateTicket(ticket.id, score, comment);
      showToast(result?.already_rated ? t('thread.feedbackAlreadyRecorded') : t('thread.thanksFeedbackRecorded'));
      onRated(result?.csat_score || score, result?.csat_comment || comment);
    } catch (err) {
      showToast(err.message || t('thread.couldNotSaveYourRating'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <form class="mcsh-panel mcsh-sup-csat" onSubmit=${submit}>
      <${SectionTitle}>${t('thread.howDidThatGo')}<//>
      <p class="mcsh-muted mcsh-sup-lede-tight">
        ${t('thread.oneClickTellsTheTeam')}
      </p>
      <div class="mcsh-sup-stars" role="radiogroup" aria-label=${t('thread.ratingOutOfFive')}>
        ${[1, 2, 3, 4, 5].map((n) => html`
          <button
            key=${n}
            type="button"
            role="radio"
            aria-checked=${score === n}
            aria-label=${t('thread.nOutOf5', { n })}
            class=${`mcsh-sup-star${score >= n ? ' is-on' : ''}`}
            onClick=${() => setScore(n)}
          >★</button>
        `)}
      </div>
      <textarea dir="auto"
        class="mcsh-textarea"
        rows="2"
        maxlength="500"
        placeholder=${t('thread.csatPlaceholder')}
        value=${comment}
        onInput=${(e) => setComment(e.target.value)}
      ></textarea>
      <div class="mcsh-sup-csat-actions">
        <button class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" type="submit" disabled=${!score || busy}>
          ${busy ? t('thread.sending') : t('thread.sendFeedback')}
        </button>
      </div>
    </form>
  `;
}

/** One ticket's page is one component for as long as the ticket stays open, and a new one for the next ticket. */
export function SupportThreadPage({ id }) {
  return html`<${SupportThread} key=${id} id=${id} />`;
}

/** How near the bottom of the page counts as reading the end of the thread. */
const NEAR_END_PX = 120;

function SupportThread({ id }) {
  const loggedIn = isLoggedIn();
  const branding = useBranding();
  const ticketId = Number(id);
  const valid = Number.isFinite(ticketId) && ticketId > 0;
  // A ticket opened before draws its last answer at once and asks again
  // (MineSMP's DESIGN.md, section 10, rule 3).
  const cacheKey = `ticket:${ticketId}`;
  const [cached] = useState(() => (valid ? peek(cacheKey)?.data || null : null));
  const firstUnreadRef = useRef(cached?.firstUnreadId ?? null);

  const [ticket, setTicket] = useState(cached?.ticket || null);
  const [messages, setMessages] = useState(cached?.messages || []);
  const [visible, setVisible] = useState(WINDOW_STEP);
  const [loading, setLoading] = useState(!cached);
  const [loadError, setLoadError] = useState(null);
  const [nonce, setNonce] = useState(0);
  const [body, setBody] = useState('');
  const [pending, setPending] = useState([]);
  const [sending, setSending] = useState(false);
  const [acting, setActing] = useState(false);
  const { confirm, modal: confirmModal } = useConfirm();
  const [typing, setTyping] = useState(false);
  const [wsUp, setWsUp] = useState(false);
  const [dragging, setDragging] = useState(false);
  const { items: services } = useServices({ poll: false });
  const { tier } = useSupportTier({ enabled: loggedIn });
  const [lightbox, setLightbox] = useState(null);
  const [firstUnreadId, setFirstUnreadId] = useState(cached?.firstUnreadId ?? null);
  const [limits, setLimits] = useState(() => peekSupportMeta()?.attachments || { max_size_mb: 25, max_files: 5 });
  const [departments, setDepartments] = useState(() => peekSupportMeta()?.departments || []);

  const endRef = useRef(null);
  const fileRef = useRef(null);
  const typingTimer = useRef(null);
  const socketRef = useRef(null);
  const seenIdRef = useRef(0);
  const syncRef = useRef(null);
  const replyDraftKey = draftKey('reply', ticketId);

  const closed = isClosed(ticket);

  useEffect(() => {
    const draft = loadDraft(replyDraftKey);
    if (draft?.body) setBody(draft.body);
  }, [replyDraftKey]);

  useEffect(() => {
    saveDraft(replyDraftKey, { body });
  }, [replyDraftKey, body]);

  useEffect(() => {
    fetchSupportMeta().then((m) => {
      setLimits(m.attachments);
      setDepartments(m.departments);
    }).catch(() => {});
  }, []);

  const markRead = useCallback(async (rows) => {
    const lastId = Math.max(0, ...rows.map((m) => Number(m.id) || 0));
    if (!lastId || lastId <= seenIdRef.current) return;
    seenIdRef.current = lastId;
    try {
      await markTicketRead(ticketId, lastId);
      socketRef.current?.markRead(ticketId, lastId);
      // The lists that count this ticket's unread replies ask again when next opened.
      markStale('support:tickets');
    } catch {
      /* soft-fail: the socket may still carry it */
    }
  }, [ticketId]);

  const applyMessages = useCallback((rows, { initial = false } = {}) => {
    setMessages(rows);
    if (initial) {
      // Where the "new" line goes, captured before the read call clears it.
      const unread = rows.find((m) => !isMine(m) && !m.read_at);
      firstUnreadRef.current = unread ? unread.id : null;
      setFirstUnreadId(firstUnreadRef.current);
    }
    markRead(rows);
  }, [markRead]);

  const reload = useCallback(async ({ initial = false } = {}) => {
    const conv = await fetchTicket(ticketId);
    setTicket(conv);
    const rows = Array.isArray(conv.messages) && conv.messages.length
      ? conv.messages.filter((m) => !m.is_internal)
      : await fetchMessages(ticketId, { limit: WINDOW_STEP });
    applyMessages(rows, { initial });
    return conv;
  }, [ticketId, applyMessages]);

  /** A request card's new state, from the socket or from the answer just given. */
  const patchRequest = useCallback((card) => {
    if (!card?.id) return;
    setMessages((prev) => prev.map((m) => (m.request?.id === card.id ? { ...m, request: card } : m)));
  }, []);

  useEffect(() => {
    if (!valid || !ticket) return;
    publish(cacheKey, {
      ticket,
      messages: messages.filter((m) => !m.pending),
      firstUnreadId: firstUnreadRef.current,
    });
  }, [cacheKey, valid, ticket, messages]);

  useEffect(() => {
    if (!loggedIn || !valid) {
      setLoading(false);
      return undefined;
    }
    let alive = true;
    seenIdRef.current = 0;
    (async () => {
      if (!cached) setLoading(true);
      setLoadError(null);
      try {
        await reload({ initial: !cached });
      } catch (err) {
        if (alive) {
          setLoadError(err.status === 403 || err.status === 404
            ? t('thread.notOnYourAccount')
            : (err.message || t('thread.failedToLoadThisTicket')));
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [loggedIn, valid, reload, nonce]);

  // Related service, so the thread can link back to what it is about. Read
  // from the shared list, which is already loaded and already kept current.
  const service = ticket?.service_id
    ? (services || []).find((s) => Number(s.id) === Number(ticket.service_id)) || null
    : null;

  useEffect(() => {
    if (!loggedIn || !valid || !getToken()) return undefined;

    const sock = createSupportSocket({
      onOpen: () => setWsUp(true),
      onClose: () => setWsUp(false),
      onError: () => setWsUp(false),
      onMessage: (data) => {
        if (!data || typeof data !== 'object') return;
        const convId = Number(data.conversation_id || data.conversation?.id || 0);
        if (convId && convId !== ticketId) return;

        if (data.type === 'new_message' && data.message) {
          if (data.message.is_internal) return;
          socketRef.current?.noteMessage(ticketId, data.message.id);
          setMessages((prev) => {
            const next = mergeIncoming(prev, data.message);
            markRead(next);
            return next;
          });
          setTyping(false);
          // A system line (access given or removed, the ticket closed) can
          // change a request card further up; the thread is read again.
          if (isSystem(data.message)) reload().catch(() => {});
          return;
        }
        if (data.type === 'request_updated' && data.request) {
          patchRequest(data.request);
          return;
        }
        if (data.type === 'conversation_updated' || data.type === 'inbox_event') {
          fetchTicket(ticketId).then(setTicket).catch(() => {});
          return;
        }
        if (data.type === 'typing') {
          if (data.actor_type === 'customer' || data.actor_type === 'user') return;
          setTyping(!!data.is_typing);
          if (data.is_typing) {
            clearTimeout(typingTimer.current);
            typingTimer.current = setTimeout(() => setTyping(false), 2500);
          }
          return;
        }
        if (data.type === 'subscribed' && Array.isArray(data.messages)) {
          const rows = data.messages.filter((m) => !m.is_internal);
          setMessages((prev) => {
            let next = prev;
            rows.forEach((row) => { next = mergeIncoming(next, row); });
            markRead(next);
            return next;
          });
        }
      },
    });
    socketRef.current = sock;
    sock.subscribe(ticketId, seenIdRef.current);

    const sync = openSupportSync({
      onEvent: (ev) => {
        if (!ev || Number(ev.conversationId) !== ticketId) return;
        if (ev.type === 'ticket-updated' || ev.type === 'tickets-changed') {
          reload().catch(() => {});
        }
      },
    });
    syncRef.current = sync;

    const catchUp = async () => {
      const afterId = seenIdRef.current;
      try {
        const extra = afterId
          ? await fetchMessages(ticketId, { afterId, limit: 80 })
          : [];
        if (extra.length) {
          setMessages((prev) => {
            let next = prev;
            extra.forEach((row) => { next = mergeIncoming(next, row); });
            markRead(next);
            return next;
          });
        } else {
          await reload();
        }
      } catch {
        reload().catch(() => {});
      }
    };

    const onWake = () => {
      if (document.visibilityState === 'hidden') return;
      if (sock.healthy) return;
      catchUp();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onWake);

    const poll = setInterval(() => {
      if (sock.healthy) return;
      catchUp();
    }, POLL_MS);

    return () => {
      clearInterval(poll);
      clearTimeout(typingTimer.current);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('online', onWake);
      sync.close();
      syncRef.current = null;
      sock.unsubscribe(ticketId);
      sock.close();
      socketRef.current = null;
    };
  }, [loggedIn, valid, ticketId, reload, applyMessages, markRead, patchRequest]);

  useEffect(() => {
    const last = Math.max(0, ...messages.map((m) => Number(m.id) || 0));
    if (last) {
      seenIdRef.current = Math.max(seenIdRef.current, last);
      socketRef.current?.noteMessage(ticketId, last);
      socketRef.current?.subscribe(ticketId, last);
    }
  }, [messages, ticketId]);

  // What the customer is reading stays where it is. The end of the thread
  // comes into view only for a customer who was already reading the end, or
  // who just sent a reply, and it comes in one step in the commit that adds
  // it, so the composer under it does not travel. A ticket opens at its top.
  const atEnd = useRef(false);
  const stickToEnd = useRef(false);
  useLayoutEffect(() => {
    if (loading) return;
    if (atEnd.current || stickToEnd.current) endRef.current?.scrollIntoView({ block: 'end' });
    stickToEnd.current = false;
    atEnd.current = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight) < NEAR_END_PX;
  }, [messages.length, loading]);
  useEffect(() => {
    const note = () => {
      atEnd.current = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight) < NEAR_END_PX;
    };
    window.addEventListener('scroll', note, { passive: true });
    return () => window.removeEventListener('scroll', note);
  }, []);

  const shown = useMemo(
    () => (messages.length > visible ? messages.slice(-visible) : messages),
    [messages, visible],
  );

  function addFiles(incoming) {
    const list = Array.from(incoming || []);
    if (!list.length) return;
    const maxBytes = (Number(limits.max_size_mb) || 25) * 1024 * 1024;
    const maxFiles = Number(limits.max_files) || 5;
    const oversized = list.find((f) => f.size > maxBytes);
    if (oversized) showToast(t('compose.fileOverLimit', { name: oversized.name, size: limits.max_size_mb }), 'error');
    const ok = list.filter((f) => f.size <= maxBytes);
    if (!ok.length) return;
    setPending((prev) => [...prev, ...ok].slice(0, maxFiles));
  }

  async function send(e) {
    e?.preventDefault?.();
    if (closed || sending) return;
    const text = body.trim();
    const files = [...pending];
    if (!text && !files.length) return;

    setSending(true);
    stickToEnd.current = true;
    // Show the reply immediately; a support thread that pauses after Send
    // reads as a dropped message.
    const optimisticId = `tmp-${Date.now()}`;
    const prior = loadDraft(replyDraftKey);
    const requestId = (prior?.lastBody === text && prior?.lastRequestId)
      ? prior.lastRequestId
      : newClientRequestId();
    if (text) {
      setMessages((prev) => [...prev, {
        id: optimisticId,
        sender_type: 'user',
        body: text,
        content_type: 'text',
        attachments: [],
        created_at: new Date().toISOString(),
        pending: true,
        client_request_id: requestId,
      }]);
    }
    setBody('');
    setPending([]);
    saveDraft(replyDraftKey, { lastBody: text, lastRequestId: requestId });

    try {
      if (text) await sendReply(ticketId, text, requestId);
      for (const file of files) {
        await uploadAttachment(ticketId, file);
      }
      socketRef.current?.typing(ticketId, false);
      clearDraft(replyDraftKey);
      syncRef.current?.post({ type: 'ticket-updated', conversationId: ticketId });
      markStale('support:tickets');
      await reload();
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      setBody(text);
      setPending(files);
      saveDraft(replyDraftKey, { body: text });
      showToast(err.message || t('thread.sendFailed'), 'error');
    } finally {
      setSending(false);
    }
  }

  function onComposerInput(value) {
    setBody(value);
    if (closed) return;
    socketRef.current?.typing(ticketId, true);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => socketRef.current?.typing(ticketId, false), 1500);
  }

  async function openAttachment(attachment) {
    try {
      const blob = await api.getBlob(attachmentUrl(ticketId, attachment.id));
      const url = URL.createObjectURL(blob);
      if (isImageAttachment(attachment)) {
        setLightbox({ url, name: attachment.file_name || t('thread.attachment') });
        return;
      }
      const a = document.createElement('a');
      a.href = url;
      a.download = attachment.file_name || 'attachment';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast(err.message || t('thread.downloadFailed'), 'error');
    }
  }

  function closeLightbox() {
    if (lightbox?.url) URL.revokeObjectURL(lightbox.url);
    setLightbox(null);
  }

  async function act(fn, okMessage) {
    setActing(true);
    try {
      await fn();
      showToast(okMessage);
      syncRef.current?.post({ type: 'ticket-updated', conversationId: ticketId });
      markStale('support:tickets');
      await reload();
      
    } catch (err) {
      showToast(err.message || t('thread.thatDidNotWork'), 'error');
    } finally {
      setActing(false);
    }
  }

  if (!loggedIn) return html`<${SupportLoginWall} />`;

  if (!valid) {
    return html`
      <${SupportShell} className="mcsh-fade-in">
        <${SupportBody}>
          <${ErrorState} message=${t('thread.linkDoesNotPoint')} />
          <a class="mcsh-btn mcsh-btn-ghost" href="/support/tickets" onClick=${(e) => { e.preventDefault(); navigate('/support/tickets'); }}>${t('thread.backToTickets')}</a>
        <//>
      <//>
    `;
  }

  if (loading) {
    return html`
      <${SupportShell} className="mcsh-fade-in">
        <${SupportBody}>
          <div class="mcsh-sup-skel mcsh-sup-skel--head" aria-hidden="true"></div>
          <div class="mcsh-sup-skel mcsh-sup-skel--thread" aria-hidden="true"></div>
        <//>
      <//>
    `;
  }

  if (loadError || !ticket) {
    return html`
      <${SupportShell} className="mcsh-fade-in">
        <${SupportBody}>
          <${ErrorState} message=${loadError} onRetry=${() => setNonce((n) => n + 1)} />
          <a class="mcsh-btn mcsh-btn-ghost" href="/support/tickets" onClick=${(e) => { e.preventDefault(); navigate('/support/tickets'); }}>${t('thread.backToTickets')}</a>
        <//>
      <//>
    `;
  }

  const sla = firstResponseState(ticket);
  const promised = isPriorityTicket(ticket) ? promisedMinutes(ticket, tier) : null;
  const emailish = isEmailChannel(ticket.channel);
  let lastDay = '';

  return html`
    <${SupportShell} className="mcsh-fade-in mcsh-sup-thread-page">
      <${SupportBody}>
      ${/* Same back link as the rest of the area, rather than a text arrow
           and a class of its own. */ ''}
      <a
        class="mcsh-acct-back mcsh-sup-back"
        href="/support/tickets"
        onClick=${(e) => { e.preventDefault(); navigate('/support/tickets'); }}
        onPointerEnter=${() => prefetchRoute('/support/tickets')}
        onPointerDown=${() => prefetchRoute('/support/tickets')}
      ><${Icon} name="chevron-left" size=${16} />${t('thread.allTickets')}</a>

      <header class="mcsh-panel mcsh-sup-thread-head">
        <div class="mcsh-sup-thread-head-main">
          <h1 class="mcsh-sup-thread-title">${ticketTitle(ticket)}</h1>
          <div class="mcsh-sup-thread-tags">
            <span class="mcsh-trow-num">${ticketNumber(ticket)}</span>
            <${TicketStatusBadge} status=${ticket.status} />
            <${SupportTierBadge} conv=${ticket} />
            <${ManagedBadge} conv=${ticket} />
            <${TicketPriorityBadge} priority=${ticket.priority} always=${true} />
            <${ChannelChip} channel=${ticket.channel} />
            ${ticket.department && html`
              <span class="mcsh-tdept">${departmentLabel(ticket.department, departments)}</span>
            `}
          </div>
        </div>
        <div class="mcsh-sup-thread-actions">
          ${!closed && html`
            <button
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              type="button"
              disabled=${acting}
              onClick=${async () => {
                const ok = await confirm({
                  title: t('thread.closeThisTicket'),
                  body: t('thread.youCanReopenItLater'),
                  confirmLabel: t('thread.closeTicket'),
                });
                if (ok) act(() => closeTicket(ticketId), t('thread.ticketClosed'));
              }}
            >${t('thread.closeTicket')}</button>
          `}
          ${closed && html`
            <button
              class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
              type="button"
              disabled=${acting}
              onClick=${() => act(() => reopenTicket(ticketId), t('thread.ticketReopened'))}
            >${t('thread.reopen')}</button>
          `}
        </div>
      </header>

      <dl class="mcsh-panel mcsh-sup-facts">
        <div><dt>${t('thread.opened')}</dt><dd>${formatDateTime(ticket.created_at)}</dd></div>
        <div>
          <dt>${t('thread.firstReply')}</dt>
          <dd class=${sla?.tone === 'late' ? 'mcsh-warn-text' : ''}>${sla?.short || '—'}</dd>
        </div>
        <div><dt>${t('thread.lastActivity')}</dt><dd>${relativeTime(ticket.last_message_at || ticket.created_at) || '—'}</dd></div>
        ${isPriorityTicket(ticket) && html`
          <div>
            <dt>${t('thread.support')}</dt>
            <dd>${promised
              ? t('thread.prioritySupport', { time: formatMinutes(promised) })
              : t('thread.prioritySupportPlain')}</dd>
          </div>
        `}
        ${ticket.service_id && html`
          <div>
            <dt>${t('thread.service')}</dt>
            <dd>
              <a
                class="mcsh-link"
                href=${serviceHref(service || { id: ticket.service_id })}
                onClick=${(e) => { e.preventDefault(); navigate(serviceHref(service || { id: ticket.service_id })); }}
              >${service ? serviceTitle(service) : t('thread.serverNumber', { id: ticket.service_id })}</a>
              ${service && html`
                <span class=${`mcsh-slist-pill mcsh-sup-service-pill ${toneClass(serviceState(service).tone)}`}>
                  ${serviceState(service).label}
                </span>
              `}
            </dd>
          </div>
        `}
      </dl>

      ${emailish && html`
        <p class="mcsh-sup-email-note">
          ${t('thread.emailNoteBefore')}
          ${ticket.email_from ? html` ${t('thread.emailNoteTo')} <strong>${ticket.email_from}</strong>` : ''}${t('thread.emailNoteAfter')}
        </p>
      `}

      <section
        class=${`mcsh-panel mcsh-sup-thread${dragging ? ' is-dragging' : ''}`}
        onDragOver=${(e) => { if (!closed) { e.preventDefault(); setDragging(true); } }}
        onDragLeave=${() => setDragging(false)}
        onDrop=${(e) => {
          if (closed) return;
          e.preventDefault();
          setDragging(false);
          addFiles(e.dataTransfer?.files);
        }}
      >
        <div class="mcsh-sup-thread-body">
          ${messages.length > visible && html`
            <div class="mcsh-sup-earlier">
              <button
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                type="button"
                onClick=${() => setVisible((v) => v + WINDOW_STEP)}
              >${t('thread.showEarlierMessages')}</button>
            </div>
          `}
          ${!messages.length && html`<p class="mcsh-muted">${t('thread.noMessagesYet')}</p>`}
          ${shown.map((m) => {
            const key = dayKey(m.created_at);
            const separator = key && key !== lastDay ? dayLabel(m.created_at) : null;
            lastDay = key || lastDay;
            const divider = firstUnreadId && m.id === firstUnreadId;
            if (isSystem(m)) {
              return html`
                <${Fragment} key=${m.id}>
                  ${separator && html`<div class="mcsh-sup-day"><span>${separator}</span></div>`}
                  <div class="mcsh-sup-system">${m.body || t('thread.ticketUpdated')}</div>
                <//>
              `;
            }
            return html`
              <${Fragment} key=${m.id}>
                ${separator && html`<div class="mcsh-sup-day"><span>${separator}</span></div>`}
                ${divider && html`<div class="mcsh-sup-newline"><span>${t('thread.new')}</span></div>`}
                <article class=${`mcsh-sup-msg${isMine(m) ? ' is-mine' : ''}${m.pending ? ' is-pending' : ''}`}>
                  <div class="mcsh-sup-msg-meta">
                    <span class="mcsh-sup-msg-who">${senderName(m, branding)}</span>
                    <span>${m.pending ? t('thread.sending') : formatClock(m.created_at)}</span>
                  </div>
                  ${m.request
                    ? html`
                      ${m.request.note && html`<div class="mcsh-sup-msg-body">${m.request.note}</div>`}
                      <${SupportRequestCard}
                        ticketId=${ticketId}
                        request=${m.request}
                        who=${senderName(m, branding)}
                        closed=${closed}
                        confirm=${confirm}
                        onAnswered=${(card) => {
                          patchRequest(card);
                          syncRef.current?.post({ type: 'ticket-updated', conversationId: ticketId });
                          reload().catch(() => {});
                        }}
                        onStale=${() => reload().catch(() => {})}
                      />`
                    : m.body && html`<div class="mcsh-sup-msg-body">${m.body}</div>`}
                  ${(m.attachments || []).length > 0 && html`
                    <div class="mcsh-sup-msg-files">
                      ${(m.attachments || []).map((a) => html`
                        <${AttachmentTile}
                          key=${a.id}
                          conversationId=${ticketId}
                          attachment=${a}
                          onOpen=${openAttachment}
                        />
                      `)}
                    </div>
                  `}
                </article>
              <//>
            `;
          })}
          <div class=${`mcsh-sup-typing${typing ? '' : ' is-idle'}`} aria-hidden=${typing ? undefined : 'true'}>${t('thread.supportIsTyping')}</div>
          <div ref=${endRef}></div>
        </div>

        ${closed ? html`
          <div class="mcsh-sup-composer mcsh-sup-composer--closed">
            <p class="mcsh-muted">${t('thread.thisTicketIsClosed')}</p>
            <button
              class="mcsh-btn mcsh-btn-accent"
              type="button"
              disabled=${acting}
              onClick=${() => act(() => reopenTicket(ticketId), t('thread.ticketReopened'))}
            >${t('thread.reopenToReply')}</button>
          </div>
        ` : html`
          <form class="mcsh-sup-composer" onSubmit=${send}>
            ${pending.length > 0 && html`
              <div class="mcsh-sup-chips">
                ${pending.map((f, i) => html`
                  <span key=${`${f.name}-${i}`} class="mcsh-sup-chip">
                    <span class="mcsh-truncate">${f.name}</span>
                    <button
                      type="button"
                      aria-label=${t('thread.removeFile', { name: f.name })}
                      onClick=${() => setPending((prev) => prev.filter((_, j) => j !== i))}
                    >×</button>
                  </span>
                `)}
              </div>
            `}
            <textarea dir="auto"
              class="mcsh-textarea mcsh-sup-composer-input"
              rows="3"
              maxlength="10000"
              placeholder=${emailish ? t('thread.writeAReplyEmailed') : t('thread.writeAReply')}
              value=${body}
              onInput=${(e) => onComposerInput(e.target.value)}
              onPaste=${(e) => {
                const files = Array.from(e.clipboardData?.files || []);
                if (files.length) {
                  e.preventDefault();
                  addFiles(files);
                }
              }}
              onKeyDown=${(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  send();
                }
              }}
            ></textarea>
            <div class="mcsh-sup-composer-bar">
              <input
                ref=${fileRef}
                type="file"
                class="mcsh-sup-file-input"
                multiple
                onChange=${(e) => { addFiles(e.target.files); e.target.value = ''; }}
              />
              <button
                type="button"
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                onClick=${() => fileRef.current?.click()}
              >${t('thread.attach')}</button>
              <span class="mcsh-muted mcsh-sup-composer-hint">
                ${t('thread.composerHint')}${wsUp ? '' : ` · ${t('thread.reconnecting')}`}
              </span>
              <button
                class="mcsh-btn mcsh-btn-accent"
                type="submit"
                disabled=${sending || (!body.trim() && !pending.length)}
              >${sending ? t('thread.sending') : t('thread.send')}</button>
            </div>
          </form>
        `}
      </section>

      ${closed && html`
        <${CsatCard}
          ticket=${ticket}
          onRated=${(score, comment) => setTicket((t) => ({ ...t, csat_score: score, csat_comment: comment }))}
        />
      `}

      ${confirmModal}

      <${Lightbox}
        open=${Boolean(lightbox)}
        name=${lightbox?.name}
        url=${lightbox?.url}
        onClose=${closeLightbox}
      />
      <//>
    <//>
  `;
}
