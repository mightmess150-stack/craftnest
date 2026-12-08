/**
 * Support chat WebSocket for org customers.
 *
 * Soft-fail: callers keep REST usable when this is down. Health means open
 * *and* heard from recently. An open socket that has gone silent looks
 * identical to a healthy one from readyState, and a page that trusts that
 * alone will sit there showing nothing and polling nothing.
 *
 * Reconnect is exponential and jittered so an API reboot does not get every
 * tab back at the same instant. Visibility and online events skip the backoff.
 */
import { getToken, onAuthStorageChange } from '../auth.js';

const PING_INTERVAL_MS = 30000;
const SILENCE_LIMIT_MS = PING_INTERVAL_MS * 2 + 10000;
const WATCHDOG_TICK_MS = 5000;
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 15000;

function wsBaseUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/ws/chat`;
}

function backoffMs(attempt) {
  const ceiling = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** attempt);
  return Math.round(ceiling * (0.7 + Math.random() * 0.6));
}

/**
 * @param {object} handlers
 * @param {(msg: object) => void} [handlers.onMessage]
 * @param {() => void} [handlers.onOpen]
 * @param {(ev?: CloseEvent) => void} [handlers.onClose]
 * @param {(ev?: Event) => void} [handlers.onError]
 * @param {number} [handlers.reconnectMs]
 */
export function createSupportSocket(handlers = {}) {
  const { onMessage, onOpen, onClose, onError } = handlers;

  let ws = null;
  let closedByUser = false;
  let reconnectTimer = null;
  let watchdogTimer = null;
  let attempt = 0;
  let lastFrameAt = 0;
  const subscribed = new Map();
  let inbox = false;

  function clearReconnect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function isOpen() {
    return !!(ws && ws.readyState === WebSocket.OPEN);
  }

  function isHealthy() {
    return isOpen() && Date.now() - lastFrameAt < SILENCE_LIMIT_MS;
  }

  function send(payload) {
    if (!isOpen()) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function replaySubscriptions() {
    if (inbox) send({ type: 'subscribe_inbox' });
    for (const [id, sinceId] of subscribed) {
      const frame = { type: 'subscribe', conversation_id: id };
      if (sinceId) frame.since_id = sinceId;
      send(frame);
    }
  }

  function connect() {
    clearReconnect();
    if (closedByUser) return;
    const token = getToken();
    if (!token) {
      clearReconnect();
      return;
    }

    const url = `${wsBaseUrl()}?org_token=${encodeURIComponent(token)}`;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      onError?.(err);
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      attempt = 0;
      lastFrameAt = Date.now();
      onOpen?.();
      replaySubscriptions();
    };

    ws.onclose = (ev) => {
      onClose?.(ev);
      ws = null;
      if (!closedByUser) scheduleReconnect();
    };

    ws.onerror = (ev) => {
      onError?.(ev);
    };

    ws.onmessage = (ev) => {
      lastFrameAt = Date.now();
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (data?.type === 'ping') {
        send({ type: 'pong' });
        return;
      }
      if (data?.type === 'subscribed' && data.conversation_id) {
        const id = Number(data.conversation_id);
        const last = Math.max(
          0,
          ...(Array.isArray(data.messages) ? data.messages.map((m) => Number(m.id) || 0) : []),
        );
        if (id && last) subscribed.set(id, last);
      }
      onMessage?.(data);
    };
  }

  function scheduleReconnect() {
    clearReconnect();
    if (closedByUser) return;
    const wait = backoffMs(attempt);
    attempt += 1;
    reconnectTimer = setTimeout(connect, wait);
  }

  function reconnectNow() {
    if (closedByUser || isOpen()) return;
    attempt = 0;
    clearReconnect();
    connect();
  }

  function onWake() {
    if (document.visibilityState === 'hidden') return;
    if (isHealthy()) return;
    if (isOpen()) {
      try {
        ws.close();
      } catch {
        /* onclose reconnects */
      }
      return;
    }
    reconnectNow();
  }

  window.addEventListener('online', reconnectNow);
  document.addEventListener('visibilitychange', onWake);

  const stopAuth = onAuthStorageChange({
    onLogout() {
      clearReconnect();
      try { ws?.close(); } catch { /* ignore */ }
      ws = null;
    },
    onLogin() {
      if (!closedByUser) reconnectNow();
    },
  });

  watchdogTimer = setInterval(() => {
    if (closedByUser) return;
    if (!getToken()) {
      clearReconnect();
      return;
    }
    if (!ws) {
      if (!reconnectTimer) scheduleReconnect();
      return;
    }
    if (isOpen() && Date.now() - lastFrameAt >= SILENCE_LIMIT_MS) {
      try {
        ws.close();
      } catch {
        /* onclose still fires */
      }
    }
  }, WATCHDOG_TICK_MS);

  connect();

  return {
    get connected() {
      return isOpen();
    },
    get healthy() {
      return isHealthy();
    },
    send,
    subscribe(conversationId, sinceId) {
      const id = Number(conversationId);
      if (!id) return;
      if (sinceId) subscribed.set(id, Number(sinceId));
      else if (!subscribed.has(id)) subscribed.set(id, 0);
      const frame = { type: 'subscribe', conversation_id: id };
      const known = subscribed.get(id);
      if (known) frame.since_id = known;
      send(frame);
    },
    unsubscribe(conversationId) {
      const id = Number(conversationId);
      if (!id) return;
      subscribed.delete(id);
      send({ type: 'unsubscribe', conversation_id: id });
    },
    subscribeInbox() {
      inbox = true;
      send({ type: 'subscribe_inbox' });
    },
    noteMessage(conversationId, messageId) {
      const id = Number(conversationId);
      const mid = Number(messageId);
      if (!id || !mid) return;
      const prev = subscribed.get(id) || 0;
      if (mid > prev) subscribed.set(id, mid);
    },
    typing(conversationId, isTyping = true) {
      const id = Number(conversationId);
      if (!id) return false;
      return send({ type: 'typing', conversation_id: id, is_typing: !!isTyping });
    },
    markRead(conversationId, upToMessageId) {
      const id = Number(conversationId);
      if (!id || !upToMessageId) return false;
      return send({
        type: 'read',
        conversation_id: id,
        up_to_message_id: upToMessageId,
      });
    },
    close() {
      closedByUser = true;
      clearReconnect();
      try { stopAuth(); } catch { /* ignore */ }
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      window.removeEventListener('online', reconnectNow);
      document.removeEventListener('visibilitychange', onWake);
      subscribed.clear();
      inbox = false;
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      ws = null;
    },
  };
}
