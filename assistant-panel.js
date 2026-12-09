/**
 * The assistant's chat panel: one column of messages, a box to write in, and a
 * card for each change waiting for the customer's confirm.
 *
 * Loaded on the first press of the assistant button (assistant-launcher.js).
 * The reply streams in as it is written. A change the assistant proposes runs
 * only when the customer presses Confirm on its card. mcserverhost_frontend/DESIGN.md
 * (**Assistant**) is the contract.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { renderChatMarkup } from '../lib/chat-markup.js';
import { linkBarePages } from '../lib/assistant-links.js';
import { getCurrentPath } from '../router.js';
import { Turnstile } from './turnstile.js';
import { turnstileSiteKey, useBranding } from '../lib/branding.js';
import {
  AssistantError,
  assistantConfig,
  decide,
  decideTask,
  loadConversation,
  loadTask,
  rateReply,
  rememberConversation,
  rememberedConversation,
  sendMessage,
  startConversation,
} from '../lib/assistant-api.js';

const html = htm.bind(h);
const tc = useT('common');
const MAX_MESSAGE = 2000;
const SERVER_PATH = /^\/(?:[a-z]{2}\/)?servers\/([0-9a-fA-F][0-9a-fA-F-]{6,35})(?:\/|$)/;

function serverOnPage(path) {
  const m = SERVER_PATH.exec(path || '');
  return m ? m[1] : null;
}

function errorText(err) {
  if (err instanceof AssistantError) {
    if (err.status === 429) return tc('assistant.limit');
    if (err.status === 423) return tc('assistant.paused');
    // A refusal the API wrote for the customer (sign in again, not allowed) says more than "something went wrong".
    if (err.status >= 400 && err.status < 500 && err.status !== 404 && err.message && !/^HTTP \d+$/.test(err.message)) {
      return err.message;
    }
  }
  return tc('assistant.error');
}

/** Whether `typed` names `expected` the way the API compares them: case and surrounding spaces do not count. */
/** A name as the card compares it: case, spaces and accents do not count ("dragao" is "dragão"), as on the API. */
function foldName(value) {
  return String(value || '').split(/\s+/).filter(Boolean).join(' ').toLocaleLowerCase()
    .normalize('NFKD').replace(/\p{M}/gu, '');
}

export function namesMatch(typed, expected) {
  const want = foldName(expected);
  return Boolean(want) && foldName(typed) === want;
}

/** A page of this site, opened in the app without leaving the chat. */
function siteLink(path, children) {
  return h('a', { class: 'mcsh-cchat-md-link', href: path, onClick: go(path) }, children);
}

/** An address a card may link to: a page of this site, or an https URL. Anything else gets no link. */
function linkable(href) {
  const value = String(href || '');
  return /^\/(?!\/)/.test(value) || /^https:\/\//i.test(value) ? value : null;
}

/**
 * The line that says what confirming accepts: "By confirming, you accept the [Terms of Service]." The words in
 * brackets link to `href` (a confirm's `terms`) and open in a new tab, so the chat and its card stay.
 */
function TermsLine({ href }) {
  const line = tc('assistant.termsAccept');
  const cut = /^([^[]*)\[([^\]]*)\]([\s\S]*)$/.exec(line);
  const [before, words, after] = cut ? cut.slice(1) : [line, '', ''];
  const to = linkable(href);
  return html`
    <p class="mcsh-assistant-card-terms">
      ${before}${to && words ? html`<a href=${to} target="_blank" rel="noopener noreferrer">${words}</a>` : words}${after}
    </p>`;
}

function Markup({ text }) {
  const parts = [];
  const linked = linkBarePages(text);
  for (let i = 0; i < linked.length; i += 4000) parts.push(linked.slice(i, i + 4000));
  return html`<div class="mcsh-assistant-text">${parts.map((part) => renderChatMarkup(part, { prefix: 'mcsh-cchat-md', siteLink }))}</div>`;
}

function ConfirmCard({ item, busy, onDecide }) {
  const waiting = item.state === 'pending';
  const [typed, setTyped] = useState('');
  const needsName = Boolean(item.confirmName);
  const ready = !needsName || namesMatch(typed, item.confirmName);
  const word = { done: tc('assistant.confirmed'), cancelled: tc('assistant.cancelled'), failed: tc('assistant.failed') }[item.state];
  const fieldId = `mcsh-assistant-type-${item.id}`;
  return html`
    <div id=${cardDomId(item.id)} class=${`mcsh-assistant-card mcsh-assistant-card--${item.state}${needsName ? ' mcsh-assistant-card--danger' : ''}${item.flash ? ' is-flash' : ''}`}
      role="group" aria-label=${tc('assistant.waiting')}>
      <p class="mcsh-assistant-card-summary">${item.summary}</p>
      ${item.price && (item.price.now || item.price.then) && html`
        <dl class="mcsh-assistant-price">
          ${item.price.now && html`<div><dt>${tc('assistant.priceToday')}</dt><dd translate="no">${item.price.now}</dd></div>`}
          ${item.price.then && html`<div><dt>${tc('assistant.priceRenews')}</dt><dd translate="no">${item.price.then}</dd></div>`}
        </dl>`}
      ${item.detail && html`<code class="mcsh-assistant-card-detail" translate="no">${item.detail}</code>`}
      ${waiting && needsName && html`
        <label class="mcsh-assistant-card-type" for=${fieldId}>
          ${tc('assistant.typeToConfirm', { name: item.confirmName })}
        </label>
        <input id=${fieldId} class="mcsh-assistant-card-input" type="text" autocomplete="off" spellcheck="false"
          maxlength="200" value=${typed} placeholder=${item.confirmName} onInput=${(e) => setTyped(e.target.value)} disabled=${busy} translate="no" />`}
      ${waiting && item.terms && html`<${TermsLine} href=${item.terms} />`}
      ${waiting
        ? html`
          <div class="mcsh-assistant-card-actions">
            <button type="button" class=${`mcsh-btn ${needsName ? 'mcsh-btn-danger' : 'mcsh-btn-accent'}`} disabled=${busy || !ready}
              onClick=${() => onDecide(item, true, needsName ? typed.trim() : null)}>${tc('actions.confirm')}</button>
            <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${() => onDecide(item, false)}>${tc('actions.cancel')}</button>
          </div>`
        : html`<p class="mcsh-assistant-card-state">${word}</p>`}
    </div>
  `;
}

const cardDomId = (id) => `mcsh-assistant-card-${id}`;

/** A message that only says "yes, do it": the customer means the card. Common words of the 18 languages. */
const CONFIRM_WORDS = /^(confirm(ed)?|yes|yep|ok(ay)?|apply|do it|go|sure|ja|s[ií]|oui|tak|sim|evet|da|да|так|haan|ha|ya|iya|vâng|có|نعم|हाँ|ano|confirmar|confirma|bestätigen|potwierdź|onayla|підтвердити|подтвердить|confermo|confirmă|потвърди|xác nhận|konfirmasi|पुष्टि)[\s.!]*$/i;

export function meansConfirm(text) {
  return CONFIRM_WORDS.test(String(text || '').trim());
}

const TASK_FINAL = new Set(['done', 'failed', 'cancelled']);
const STEP_MARK = { done: 'check', failed: 'x', running: 'loader', waiting: 'pause', pending: 'circle' };

/**
 * A whole job on one card (`app/assistant/tasks.py`): every step with its state, what it costs and what it deletes,
 * and one Confirm. While it runs, the panel reads it every few seconds; the assistant answers when it ends.
 */
function TaskCard({ item, busy, onTask }) {
  const task = item.task;
  const [typed, setTyped] = useState('');
  const [token, setToken] = useState('');
  const branding = useBranding();
  const siteKey = turnstileSiteKey(branding);
  const pending = task.state === 'pending';
  const paused = task.state === 'waiting' || task.state === 'interrupted';
  const nameOk = !task.confirm_name || namesMatch(typed, task.confirm_name);
  const checkOk = !task.needs_turnstile || Boolean(token) || !siteKey;
  const price = task.price || {};
  const fieldId = `mcsh-assistant-task-${task.id}`;
  const word = {
    running: tc('assistant.taskRunning'), done: tc('assistant.taskDone'), failed: tc('assistant.taskFailed'),
    waiting: tc('assistant.taskWaiting'), interrupted: tc('assistant.taskInterrupted'), cancelled: tc('assistant.cancelled'),
  }[task.state];
  return html`
    <div id=${cardDomId(task.id)} class=${`mcsh-assistant-card mcsh-assistant-task mcsh-assistant-task--${task.state}${task.confirm_name ? ' mcsh-assistant-card--danger' : ''}${item.flash ? ' is-flash' : ''}`}
      role="group" aria-label=${tc('assistant.waiting')}>
      <p class="mcsh-assistant-card-summary">${task.summary}</p>
      <ol class="mcsh-assistant-steps">
        ${task.steps.map((step, i) => html`
          <li key=${i} class=${`mcsh-assistant-step is-${step.state}`}>
            <${Icon} name=${STEP_MARK[step.state] || 'circle'} size=${14} />
            <span>${step.line}${step.detail && step.state !== 'pending' ? html`<small>${step.detail}</small>` : ''}</span>
          </li>`)}
      </ol>
      ${(price.now || price.then) && html`
        <dl class="mcsh-assistant-price">
          ${price.now && html`<div><dt>${tc('assistant.priceToday')}</dt><dd translate="no">${price.now}</dd></div>`}
          ${price.credit && html`<div><dt>${tc('assistant.taskCredit')}</dt><dd translate="no">${price.credit}</dd></div>`}
          ${price.net && html`<div><dt>${tc('assistant.taskNet')}</dt><dd translate="no">${price.net}</dd></div>`}
          ${price.then && html`<div><dt>${tc('assistant.priceRenews')}</dt><dd translate="no">${price.then}</dd></div>`}
        </dl>`}
      ${price.deleted && pending && html`<p class="mcsh-assistant-task-warn">${tc('assistant.taskDeleted', { what: price.deleted })}</p>`}
      ${pending && task.confirm_name && html`
        <label class="mcsh-assistant-card-type" for=${fieldId}>${tc('assistant.typeToConfirm', { name: task.confirm_name })}</label>
        <input id=${fieldId} class="mcsh-assistant-card-input" type="text" autocomplete="off" spellcheck="false"
          maxlength="200" value=${typed} placeholder=${task.confirm_name} onInput=${(e) => setTyped(e.target.value)} disabled=${busy} translate="no" />`}
      ${pending && task.needs_turnstile && siteKey && html`
        <div class="mcsh-assistant-task-check"><p class="mcsh-hint">${tc('assistant.taskCheck')}</p>
          <${Turnstile} siteKey=${siteKey} onToken=${(t) => setToken(t || '')}
            fallback=${html`<p class="mcsh-assistant-task-warn">${tc('assistant.taskCheckBlocked')}</p>`} /></div>`}
      ${task.pay && html`<a class="mcsh-btn mcsh-btn-accent mcsh-assistant-link mcsh-assistant-pay" href=${task.pay.url} onClick=${go(task.pay.url)}>
        <${Icon} name="credit-card" size=${14} />${task.pay.total ? tc('assistant.payTotal', { total: task.pay.total }) : tc('assistant.payInvoice')}</a>`}
      ${pending && (!nameOk || !checkOk) && html`<p class="mcsh-assistant-card-why">
        ${!nameOk ? tc('assistant.taskWhyName', { name: task.confirm_name }) : tc('assistant.taskWhyCheck')}</p>`}
      ${paused && task.error && html`<p class="mcsh-assistant-card-why">${task.error}</p>`}
      ${pending && html`
        <div class="mcsh-assistant-card-actions">
          <button type="button" class=${`mcsh-btn ${task.confirm_name ? 'mcsh-btn-danger' : 'mcsh-btn-accent'}`} disabled=${busy || !nameOk || !checkOk}
            onClick=${() => onTask(item, 'confirm', { typed: typed.trim(), turnstileToken: token })}>${tc('actions.confirm')}</button>
          <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${() => onTask(item, 'cancel')}>${tc('actions.cancel')}</button>
        </div>`}
      ${paused && html`
        <div class="mcsh-assistant-card-actions">
          <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy} onClick=${() => onTask(item, 'resume')}>${tc('assistant.taskResume')}</button>
          <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${() => onTask(item, 'cancel')}>${tc('actions.cancel')}</button>
        </div>`}
      ${task.state === 'running' && html`
        <div class="mcsh-assistant-card-actions">
          <p class="mcsh-assistant-card-state">${word}</p>
          <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${() => onTask(item, 'cancel')}>${tc('actions.cancel')}</button>
        </div>`}
      ${!pending && !paused && task.state !== 'running' && html`<p class="mcsh-assistant-card-state">${word}</p>`}
      ${item.error && html`<p class="mcsh-assistant-note mcsh-assistant-note--error" role="alert">${item.error}</p>`}
    </div>
  `;
}

/** The saved chat as list items: its messages, then the changes still waiting for a confirm. */
function restore(conv) {
  const out = conv.messages.map((m) => ({ kind: 'msg', role: m.role, text: m.text, seq: m.seq || null, rating: m.rating || null }));
  for (const p of conv.pending) {
    out.push({ kind: 'confirm', id: p.id, summary: p.summary, confirmName: p.confirm_name || null, price: p.price || null, terms: p.terms || null, state: 'pending' });
  }
  for (const task of conv.tasks || []) out.push({ kind: 'task', id: task.id, task });
  return out;
}

function Item({ item, busy, onDecide, onRetry, onRate, onTask }) {
  if (item.kind === 'confirm') return html`<${ConfirmCard} item=${item} busy=${busy} onDecide=${onDecide} />`;
  if (item.kind === 'task') return html`<${TaskCard} item=${item} busy=${busy} onTask=${onTask} />`;
  if (item.kind === 'pay') {
    return html`<a class="mcsh-btn mcsh-btn-accent mcsh-assistant-link mcsh-assistant-pay" href=${item.url} onClick=${go(item.url)}>
      <${Icon} name="credit-card" size=${14} />${item.total ? tc('assistant.payTotal', { total: item.total }) : tc('assistant.payInvoice')}</a>`;
  }
  if (item.kind === 'link') {
    return html`<a class="mcsh-btn mcsh-btn-accent mcsh-assistant-link" href=${item.url} onClick=${go(item.url)}>${tc('actions.continue')}<${Icon} name="arrow-right" size=${14} /></a>`;
  }
  if (item.kind === 'ticket') {
    return html`<p class="mcsh-assistant-note">${tc('assistant.ticketOpened')} <a href=${`/support/${item.id}`} onClick=${go(`/support/${item.id}`)}>${tc('assistant.viewTicket')}</a></p>`;
  }
  if (item.kind === 'error') {
    return html`
      <div class="mcsh-assistant-note mcsh-assistant-note--error" role="alert">
        <span>${item.text}</span>
        ${item.ref && html` <span class="mcsh-assistant-ref" translate="no">${tc('assistant.reference', { ref: item.ref })}</span>`}
        ${item.retry && onRetry && html` <button type="button" class="mcsh-assistant-retry" disabled=${busy} onClick=${onRetry}>${tc('actions.tryAgain')}</button>`}
      </div>`;
  }
  return html`
    <div class=${`mcsh-assistant-msg mcsh-assistant-msg--${item.role}`}>
      ${item.role === 'assistant' ? html`<${Markup} text=${item.text} />` : html`<div class="mcsh-assistant-text">${item.text}</div>`}
      ${item.role === 'assistant' && item.seq && !item.streaming && onRate && html`<${Thumbs} item=${item} onRate=${onRate} />`}
    </div>
  `;
}

/** Thumbs up or down on one finished reply. The pressed one stays lit; pressing the other changes the rating. */
function Thumbs({ item, onRate }) {
  return html`
    <div class="mcsh-assistant-rate" role="group" aria-label=${tc('assistant.rateLabel')}>
      ${['up', 'down'].map((rating) => html`
        <button type="button" key=${rating} class=${`mcsh-assistant-rate-btn${item.rating === rating ? ' is-on' : ''}`}
          aria-pressed=${item.rating === rating ? 'true' : 'false'}
          title=${rating === 'up' ? tc('assistant.helpful') : tc('assistant.notHelpful')}
          aria-label=${rating === 'up' ? tc('assistant.helpful') : tc('assistant.notHelpful')}
          onClick=${() => onRate(item, rating)}>
          <${Icon} name=${rating === 'up' ? 'thumbs-up' : 'thumbs-down'} size=${14} />
        </button>`)}
      ${item.rating && html`<span class="mcsh-assistant-rate-thanks">${tc('assistant.thanks')}</span>`}
    </div>
  `;
}

/**
 * `context`, when a host passes it, is a function that answers `{ page, server, cloud_server }` for the page on
 * screen. A host with addresses of its own (another storefront that mounts this panel) knows them better than
 * this app's router does. Without it the panel reads the page from the router and the server from `/servers/<id>`.
 *
 * Three more props are optional. A host that passes none of them gets the floating panel as it always was.
 *
 * `onMaximize` is a function. The header then has one more button, between New chat and Close, that calls it.
 *
 * `layout` is `'page'` when the panel is part of a page. It then carries `mcsh-assistant--page` and fills the
 * box its host gives it, is shown whatever `open` says, leaves Escape and the focus alone, is a labelled region,
 * has a Close button only when `onClose` is a function, and never has the maximize button.
 *
 * `footer` is a function. The panel calls it with `{ busy }` and draws what it answers in the form, on a row of
 * its own above the text field. A host puts its model switch there.
 *
 * The rest are for a host that keeps a list of chats (a page with a sidebar). They are optional too.
 *
 * `conversation` says which chat the panel shows. Left out, the panel keeps the one chat this tab remembers in
 * `sessionStorage`, as it always has. A string is the uuid of a chat of the signed-in customer: the panel reads
 * it and sends to it. `null` is a new chat that does not exist yet: the first message creates it. With either,
 * the panel never touches the remembered chat. When the value changes the panel shows the other chat, and what
 * still arrives for the old one is dropped. A value equal to the chat the panel has created changes nothing, so
 * a host can follow `onConversation` while the first answer is still being written.
 *
 * `onConversation(uuid)` is called once for each chat the panel creates. `onTurn(uuid)` is called when a turn
 * ends, whether the answer finished or failed. `onMissing()` is called when the chosen chat answers 404 (it is
 * another customer's, or it is gone). Without it the panel shows its own error line.
 *
 * `firstMessage` is a string. With `conversation` at `null` the panel sends it as the first message, as if the
 * customer had typed and sent it, and calls `onFirstMessage()`. The same string is never sent twice.
 *
 * `chrome` at `false` leaves out the header and the note under the field, for a host that draws its own.
 *
 * `createBody` is a function that answers the JSON body of the request that creates a chat (`{ server }` links
 * it to a server). Without it the request has no body.
 */
export function AssistantPanel({ open, onClose, context, onMaximize, layout, footer, conversation, onConversation, onTurn, onMissing, firstMessage, onFirstMessage, chrome, createBody }) {
  const inPage = layout === 'page';
  const shown = inPage || Boolean(open);
  // The host chooses the chat. The chat this tab remembers is then neither read nor written.
  const hosted = conversation !== undefined;
  const [config, setConfig] = useState(null);
  const here = () => {
    const own = typeof context === 'function' ? context() : null;
    if (own) return { page: own.page || null, server: own.server || null, cloud_server: own.cloud_server || null };
    const page = getCurrentPath();
    return { page, server: serverOnPage(page), cloud_server: null };
  };
  const [uuid, setUuid] = useState(() => (hosted ? null : rememberedConversation()));
  const [items, setItems] = useState([]);
  const uuidRef = useRef(uuid);
  uuidRef.current = uuid;
  const lastText = useRef('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState('');
  const [loading, setLoading] = useState(false);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  // What the host asked for, as it is now: a reply can end long after the render that sent its message.
  const host = useRef(null);
  host.current = { onConversation, onTurn, onMissing, onFirstMessage, createBody };
  const tell = (name, ...args) => { if (typeof host.current[name] === 'function') host.current[name](...args); };
  // Counts the chats this panel has shown. Work that started for an earlier chat finds another number and stops.
  const shownChat = useRef(0);
  const firstSent = useRef(null);

  useEffect(() => {
    assistantConfig().then(setConfig).catch(() => setConfig({ enabled: false }));
  }, []);

  useEffect(() => {
    if (hosted || !uuid) return;
    loadConversation(uuid).then((conv) => {
      setItems(restore(conv));
    }).catch(() => { rememberConversation(null); setUuid(null); });
  }, []);

  /** Show another chat: nothing of the one before stays, and nothing that still arrives for it is drawn. */
  const showChat = (id) => {
    shownChat.current += 1;
    uuidRef.current = id;
    lastText.current = '';
    setUuid(id);
    setItems([]);
    setBusy(false);
    setActivity('');
    setLoading(false);
  };

  // The host chose a chat. One the panel made itself (the host followed `onConversation`) is on screen already.
  useEffect(() => {
    if (!hosted) return;
    const want = conversation || null;
    if (want === uuidRef.current) return;
    showChat(want);
    if (!want) return;
    const mine = shownChat.current;
    setLoading(true);
    loadConversation(want).then((conv) => {
      if (mine !== shownChat.current) return;
      setItems(restore(conv));
      setLoading(false);
    }).catch((err) => {
      if (mine !== shownChat.current) return;
      setLoading(false);
      if (err instanceof AssistantError && err.status === 404 && typeof host.current.onMissing === 'function') {
        host.current.onMissing();
        return;
      }
      setItems([{ kind: 'error', text: errorText(err) }]);
    });
  }, [hosted, conversation]);

  // A floating panel takes the focus when it opens. A page keeps the focus where its visitor put it.
  useEffect(() => {
    if (!inPage && open && inputRef.current) inputRef.current.focus();
  }, [open, inPage]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [items, activity]);

  // Escape closes a floating panel. A page has nothing to close.
  useEffect(() => {
    if (!open || inPage) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, inPage]);

  const onEvent = (event) => {
    if (event.type === 'text') {
      setActivity('');
      setItems((list) => {
        const last = list[list.length - 1];
        if (last && last.kind === 'msg' && last.role === 'assistant' && last.streaming) {
          return [...list.slice(0, -1), { ...last, text: last.text + event.text }];
        }
        return [...list, { kind: 'msg', role: 'assistant', text: event.text, streaming: true }];
      });
    } else if (event.type === 'message') {
      // The reply just streamed is saved as `seq`: the thumbs under it rate that.
      setItems((list) => {
        const i = list.map((it) => it.kind === 'msg' && it.role === 'assistant' && it.streaming).lastIndexOf(true);
        if (i < 0) return list;
        return [...list.slice(0, i), { ...list[i], seq: event.seq }, ...list.slice(i + 1)];
      });
    } else if (event.type === 'tool') {
      setActivity(tc('assistant.lookingUp'));
      setItems((list) => list.map((it) => (it.streaming ? { ...it, streaming: false } : it)));
    } else if (event.type === 'confirm') {
      setItems((list) => [...list.map((it) => (it.streaming ? { ...it, streaming: false } : it)),
        { kind: 'confirm', id: event.id, summary: event.summary, detail: event.detail, confirmName: event.confirm_name || null, price: event.price || null, terms: event.terms || null, state: 'pending' }]);
    } else if (event.type === 'task_cancelled') {
      setItems((list) => list.map((it) => (it.kind === 'task' && it.id === event.id ? { ...it, task: { ...it.task, state: 'cancelled', replied: true } } : it)));
    } else if (event.type === 'task') {
      const { type, ...task } = event;
      setItems((list) => [...list.map((it) => (it.streaming ? { ...it, streaming: false } : it)), { kind: 'task', id: task.id, task }]);
    } else if (event.type === 'remind') {
      showCard(event.id);
    } else if (event.type === 'pay') {
      setItems((list) => [...list, { kind: 'pay', invoiceId: event.invoice_id, total: event.total || null, url: event.url }]);
    } else if (event.type === 'decided') {
      setItems((list) => list.map((it) => (it.kind === 'confirm' && it.id === event.id ? { ...it, state: event.state } : it)));
    } else if (event.type === 'link') {
      setItems((list) => [...list, { kind: 'link', url: event.url }]);
    } else if (event.type === 'ticket') {
      setItems((list) => [...list, { kind: 'ticket', id: event.id }]);
    } else if (event.type === 'locked') {
      setItems((list) => [...list, { kind: 'error', text: tc('assistant.paused') }]);
    } else if (event.type === 'error') {
      // A refused name keeps its card waiting; any other error can be sent again.
      setItems((list) => [...list, { kind: 'error', text: event.message || tc('assistant.error'), ref: event.ref || null, retry: !event.id }]);
    } else if (event.type === 'done') {
      setActivity('');
      setItems((list) => list.map((it) => (it.streaming ? { ...it, streaming: false } : it)));
    }
  };

  /**
   * One turn. `work` gets `turn`: `uuid` is the chat the turn belongs to (`sendText` sets it when it creates
   * one), `emit` draws an event, and `current()` says whether that chat is still the one on screen.
   */
  const run = async (work) => {
    const mine = shownChat.current;
    const turn = { uuid: uuidRef.current, current: () => mine === shownChat.current };
    turn.emit = (event) => { if (turn.current()) onEvent(event); };
    setBusy(true);
    setActivity(tc('assistant.thinking'));
    try {
      await work(turn);
    } catch (err) {
      if (!turn.current()) return;
      // A stream that dropped (a network hiccup, a proxy) leaves the work running on the server, which saves
      // everything it does: read the chat back instead of calling it a failure.
      if (!(err instanceof AssistantError) && turn.uuid && await recover(turn.uuid, turn.current)) return;
      if (turn.current()) setItems((list) => [...list, { kind: 'error', text: errorText(err), retry: true }]);
    } finally {
      if (turn.current()) {
        setBusy(false);
        setActivity('');
      }
      if (turn.uuid) tell('onTurn', turn.uuid);
    }
  };

  /** Poll the saved chat until the reply in flight has landed (about a minute at most), then show it. */
  const recover = async (id, current) => {
    let last = '';
    for (let i = 0; i < 20; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 3000); });
      if (!current()) return true;
      let conv;
      try {
        conv = await loadConversation(id);
      } catch {
        continue;
      }
      if (!current()) return true;
      const tail = conv.messages[conv.messages.length - 1];
      const shape = `${conv.messages.length}:${conv.pending.length}`;
      if (tail && tail.role === 'assistant' && shape === last) {
        setItems(restore(conv));
        return true;
      }
      last = shape;
    }
    return false;
  };

  /** Create a chat for `turn` and tell the host. A chat of a host that chooses stays out of the tab's storage. */
  const create = async (turn) => {
    const body = typeof host.current.createBody === 'function' ? host.current.createBody() : null;
    const id = await (hosted || body != null ? startConversation({ body, remember: !hosted }) : startConversation());
    turn.uuid = id;
    // The customer moved to another chat while this one was being made: it is theirs, and `onTurn` names it.
    if (!turn.current()) return id;
    uuidRef.current = id;
    setUuid(id);
    tell('onConversation', id);
    return id;
  };

  const sendText = (text) => run(async (turn) => {
      const message = { text, ...here() };
      let id = turn.uuid;
      if (!id) id = await create(turn);
      try {
        await sendMessage(id, message, turn.emit);
      } catch (err) {
        // The chat is gone, or this tab lost its key: start a new one and send once more.
        if (!(err instanceof AssistantError) || err.status !== 404) throw err;
        id = await create(turn);
        await sendMessage(id, message, turn.emit);
      }
    });

  const waitingCard = items.find((it) => (it.kind === 'confirm' && it.state === 'pending') || (it.kind === 'task' && it.task.state === 'pending'));
  // Read while a task runs, and once more after it ends until the assistant has answered. A paused task waits for the
  // customer, so nothing is read until they press Resume.
  const liveTasks = items.filter((it) => it.kind === 'task'
    && (it.task.state === 'running' || (TASK_FINAL.has(it.task.state) && !it.task.replied))).map((it) => it.id).join(',');

  // A running task is read every 3 seconds; once it has ended and the assistant has answered, the chat is read again.
  useEffect(() => {
    if (!uuid || !liveTasks) return undefined;
    let stop = false;
    const timer = setInterval(async () => {
      for (const id of liveTasks.split(',')) {
        try {
          const task = await loadTask(uuid, id);
          if (stop) return;
          setItems((list) => list.map((it) => (it.kind === 'task' && it.id === id ? { ...it, task } : it)));
          if (TASK_FINAL.has(task.state) && task.replied) {
            const conv = await loadConversation(uuid);
            if (!stop) setItems([...restore(conv), { kind: 'task', id, task }]);
          }
        } catch { /* the next tick tries again */ }
      }
    }, 3000);
    return () => { stop = true; clearInterval(timer); };
  }, [uuid, liveTasks]);

  const onTask = async (item, decision, opts = {}) => {
    if (!uuid) return;
    const mine = shownChat.current;
    try {
      const task = await decideTask(uuid, item.id, decision, opts);
      if (mine !== shownChat.current) return;
      setItems((list) => list.map((it) => (it.kind === 'task' && it.id === item.id ? { kind: 'task', id: item.id, task } : it)));
    } catch (err) {
      if (mine !== shownChat.current) return;
      const message = (err && err.message) || tc('assistant.error');
      setItems((list) => list.map((it) => (it.kind === 'task' && it.id === item.id ? { ...it, error: message } : it)));
    }
  };

  /** Bring a waiting card into view and make it blink once, so a customer who typed "confirm" finds it. */
  function showCard(id) {
    setItems((list) => list.map((it) => ((it.kind === 'confirm' || it.kind === 'task') && it.id === id ? { ...it, flash: Date.now() } : it)));
    requestAnimationFrame(() => {
      const el = document.getElementById(cardDomId(id));
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  /** Put the customer's message in the list and send it. */
  const post = (text) => {
    lastText.current = text;
    setItems((list) => [...list, { kind: 'msg', role: 'user', text }]);
    sendText(text);
  };

  const submit = (e) => {
    if (e) e.preventDefault();
    const text = draft.trim();
    if (!text || busy || loading) return;
    if (waitingCard && meansConfirm(text)) showCard(waitingCard.id);
    setDraft('');
    post(text);
  };

  // The host's first message for a new chat. It runs after the effect that shows the chat, so the list is empty.
  useEffect(() => {
    if (typeof firstMessage !== 'string') {
      firstSent.current = null;
      return;
    }
    if (conversation !== null || uuidRef.current || firstSent.current === firstMessage) return;
    const text = firstMessage.trim().slice(0, MAX_MESSAGE);
    if (!text) return;
    firstSent.current = firstMessage;
    post(text);
    tell('onFirstMessage');
  }, [conversation, firstMessage]);

  /** Send the last message again, after an error, without adding it to the list a second time. */
  const retry = () => {
    if (busy || !lastText.current) return;
    setItems((list) => list.filter((it) => !(it.kind === 'error' && it.retry)));
    sendText(lastText.current);
  };

  const onRate = (item, rating) => {
    if (!uuid || !item.seq) return;
    const before = item.rating;
    const mine = shownChat.current;
    const mark = (value) => setItems((list) => list.map((it) => (it.kind === 'msg' && it.seq === item.seq ? { ...it, rating: value } : it)));
    mark(rating);
    rateReply(uuid, item.seq, rating).catch(() => { if (mine === shownChat.current) mark(before || null); });
  };

  const onDecide = (item, confirm, typed = null) => {
    if (!uuid || busy) return;
    run((turn) => decide(uuid, item.id, confirm, turn.emit, typed));
  };

  const newChat = () => {
    if (busy) return;
    if (hosted) {
      showChat(null);
      return;
    }
    rememberConversation(null);
    setUuid(null);
    setItems([]);
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) submit(e);
  };

  if (!shown) return null;
  const name = (config && config.name) || '';
  const signedIn = Boolean(config && config.signed_in);
  const canMaximize = !inPage && typeof onMaximize === 'function';
  const canClose = !inPage || typeof onClose === 'function';
  const hasFooter = typeof footer === 'function';
  const hasChrome = chrome !== false;

  return html`
    <section class=${inPage ? 'mcsh-assistant mcsh-assistant--page' : 'mcsh-assistant'} role=${inPage ? 'region' : 'dialog'}
      aria-modal=${inPage ? null : 'false'} aria-label=${name || tc('assistant.open')}>
      ${hasChrome && html`<header class="mcsh-assistant-head">
        <span class="mcsh-assistant-dot" aria-hidden="true"></span>
        <h2 class="mcsh-assistant-title" translate="no">${name}</h2>
        <button type="button" class="mcsh-assistant-icon" onClick=${newChat} disabled=${busy} title=${tc('assistant.newChat')} aria-label=${tc('assistant.newChat')}>
          <${Icon} name="plus-circle" size=${18} />
        </button>
        ${canMaximize && html`
          <button type="button" class="mcsh-assistant-icon" onClick=${() => onMaximize()} title=${tc('assistant.maximize')} aria-label=${tc('assistant.maximize')}>
            <${Icon} name="maximize" size=${18} />
          </button>`}
        ${canClose && html`
          <button type="button" class="mcsh-assistant-icon" onClick=${onClose} title=${tc('actions.close')} aria-label=${tc('actions.close')}>
            <${Icon} name="x" size=${18} />
          </button>`}
      </header>`}
      <div class="mcsh-assistant-list" ref=${listRef} aria-live="polite" aria-busy=${loading ? 'true' : null}>
        <div class="mcsh-assistant-msg mcsh-assistant-msg--assistant">
          <div class="mcsh-assistant-text">${signedIn ? tc('assistant.greetingSignedIn') : tc('assistant.greetingVisitor')}</div>
          ${config && !signedIn && html`<a class="mcsh-assistant-signin" href="/login" onClick=${go(`/login?next=${encodeURIComponent(here().page || getCurrentPath())}`)}>${tc('assistant.signIn')}</a>`}
        </div>
        ${items.map((item, i) => html`<${Item} key=${i} item=${item} busy=${busy} onDecide=${onDecide} onRetry=${retry} onRate=${onRate} onTask=${onTask} />`)}
        ${activity && html`<p class="mcsh-assistant-activity">${activity}</p>`}
      </div>
      ${waitingCard && (waitingCard.kind === 'confirm' && !waitingCard.confirmName
        ? html`
          <div class="mcsh-assistant-waiting" role="group" aria-label=${tc('assistant.cardWaiting')}>
            <${Icon} name="bell" size=${14} />
            <button type="button" class="mcsh-assistant-waiting-text" onClick=${() => showCard(waitingCard.id)}>${waitingCard.summary}</button>
            <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy} onClick=${() => onDecide(waitingCard, true)}>${tc('actions.confirm')}</button>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => onDecide(waitingCard, false)}>${tc('actions.cancel')}</button>
          </div>`
        : html`
          <button type="button" class="mcsh-assistant-waiting" onClick=${() => showCard(waitingCard.id)}>
            <${Icon} name="bell" size=${14} /><span>${tc('assistant.cardWaiting')}</span><strong>${tc('assistant.showCard')}</strong>
          </button>`)}
      <form class=${hasFooter ? 'mcsh-assistant-form mcsh-assistant-form--footer' : 'mcsh-assistant-form'} onSubmit=${submit}>
        ${hasFooter && html`<div class="mcsh-assistant-footer">${footer({ busy })}</div>`}
        <textarea
          ref=${inputRef}
          class="mcsh-assistant-input"
          rows="2"
          maxlength=${MAX_MESSAGE}
          placeholder=${tc('assistant.placeholder')}
          aria-label=${tc('assistant.placeholder')}
          value=${draft}
          onInput=${(e) => setDraft(e.currentTarget.value)}
          onKeyDown=${onKeyDown}
        ></textarea>
        <button type="submit" class="mcsh-assistant-send" disabled=${busy || loading || !draft.trim()} aria-label=${tc('assistant.send')} title=${tc('assistant.send')}>
          <${Icon} name="send" size=${18} />
        </button>
      </form>
      ${hasChrome && html`<footer class="mcsh-assistant-foot">
        <span>${tc('assistant.notice')}</span>
        <a href="/support/new" onClick=${go('/support/new')}>${tc('assistant.ticket')}</a>
      </footer>`}
    </section>
  `;
}
