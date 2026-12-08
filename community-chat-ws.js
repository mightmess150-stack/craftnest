/**
 * Community chat WebSocket helper.
 *
 * Same shape as the support socket, subscribing to a channel room instead of a
 * conversation. Soft-fail throughout: the page polls when this is down, so a lost
 * socket costs freshness rather than the feature.
 *
 * The important word there is "down". An open socket that has quietly stopped
 * delivering looks identical to a healthy one from `readyState`, and a page that
 * trusts `readyState` alone will sit there showing nothing and polling nothing
 * until somebody refreshes. So health here means open *and* subscribed *and*
 * heard from recently. The server pings every thirty seconds, so silence past
 * two of those means the connection is gone whatever the browser believes.
 *
 * Everyone gets a socket. Signed-in visitors ride the authenticated one with the
 * ticket chat; everyone else gets `/ws/community`, which can only read, and only
 * from the same allowlist. Most people on the page are in the second group, and
 * pushing to them is cheaper than the fast poll it replaces as well as instant.
 *
 * Several tabs of the same browser share one real socket via BroadcastChannel.
 * A socket per tab let a household behind one address use up the per-worker
 * cap, and made every tab reconnect at once after an API recycle. Followers
 * still catch up over HTTP, but they do not each hold a connection. The shared
 * socket stays subscribed to every channel any tab is looking at, because
 * switching to #general in one tab must not silence #off-topic in another.
 */
import { getToken, onAuthChange } from '../auth.js';
import { ORG_SLUG } from '../api.js';

/** Matches the server's ping cadence (`chat_ws_ping_interval`). */
const PING_INTERVAL_MS = 30000;
/** Two missed pings plus slack. Past this the socket is dead, open or not. */
const SILENCE_LIMIT_MS = PING_INTERVAL_MS * 2 + 10000;
const WATCHDOG_TICK_MS = 5000;
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 15000;
const LEADER_BEAT_MS = 2000;
const LEADER_STALE_MS = 5000;
const BC_NAME = `community-chat:${ORG_SLUG}`;

/** The authenticated socket when we have a token, the read-only one otherwise. */
function socketUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const origin = `${proto}://${window.location.host}`;
  const token = getToken();
  return token
    ? `${origin}/ws/chat?org_token=${encodeURIComponent(token)}`
    : `${origin}/ws/community?org_slug=${encodeURIComponent(ORG_SLUG)}`;
}

function authMode() {
  return getToken() ? 'auth' : 'public';
}

function roomMatchesChannel(room, id) {
  if (!room || !id) return false;
  const roomId = String(room);
  const channel = String(id);
  return roomId === channel || roomId.endsWith(`:${channel}`);
}

/** Exponential, jittered. Without jitter a dropped node gets every tab back at once. */
function backoffMs(attempt) {
  const ceiling = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** attempt);
  return Math.round(ceiling * (0.7 + Math.random() * 0.6));
}

function newTabId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createCommunitySocket(handlers = {}) {
  const { onMessage, onMessageDeleted, onSubscribed, onOpen, onClose } = handlers;

  const tabId = newTabId();
  let ws = null;
  let generation = 0;
  let closedByUser = false;
  let reconnectTimer = null;
  let watchdogTimer = null;
  let beatTimer = null;
  let channelId = null;
  let subscribedRoom = null;
  const subscribedRooms = new Set();
  const wantedChannels = new Set();
  let attempt = 0;
  let lastFrameAt = 0;
  let currentMode = authMode();
  let currentToken = getToken() || '';
  let isLeader = true;
  let leaderId = tabId;
  let lastLeaderBeat = Date.now();
  let leaderHealthy = false;
  let leaderConnected = false;
  let bc = null;
  let unsubAuth = () => {};

  try {
    bc = new BroadcastChannel(BC_NAME);
  } catch {
    bc = null;
  }

  function post(payload) {
    if (!bc) return;
    try {
      bc.postMessage({ ...payload, tabId });
    } catch {
      /* ignore */
    }
  }

  function clearReconnect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function send(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function isOpen() {
    return !!(ws && ws.readyState === WebSocket.OPEN);
  }

  function hasRoomFor(id) {
    if (roomMatchesChannel(subscribedRoom, id)) return true;
    for (const room of subscribedRooms) {
      if (roomMatchesChannel(room, id)) return true;
    }
    return false;
  }

  function localHealthy() {
    return isOpen() && hasRoomFor(channelId) && Date.now() - lastFrameAt < SILENCE_LIMIT_MS;
  }

  function isHealthy() {
    if (isLeader) return localHealthy();
    return leaderHealthy && hasRoomFor(channelId) && Date.now() - lastLeaderBeat < LEADER_STALE_MS + 2000;
  }

  function publishState() {
    if (!isLeader) return;
    post({
      type: 'state',
      healthy: localHealthy(),
      connected: isOpen(),
      room: subscribedRoom,
      rooms: [...subscribedRooms],
    });
  }

  function applySubscribe() {
    if (!isOpen()) return;
    if (channelId) wantedChannels.add(channelId);
    for (const id of wantedChannels) {
      send({ type: 'subscribe_room', channel_id: id });
    }
  }

  function detachSocket() {
    const old = ws;
    ws = null;
    subscribedRooms.clear();
    subscribedRoom = null;
    if (!old) return;
    old.onopen = null;
    old.onclose = null;
    old.onerror = null;
    old.onmessage = null;
    try {
      old.close();
    } catch {
      /* ignore */
    }
  }

  function connect() {
    clearReconnect();
    if (closedByUser || !isLeader) return;

    const gen = ++generation;
    detachSocket();
    currentMode = authMode();
    currentToken = getToken() || '';

    let next;
    try {
      next = new WebSocket(socketUrl());
    } catch {
      scheduleReconnect();
      return;
    }
    ws = next;

    next.onopen = () => {
      if (gen !== generation || ws !== next) return;
      attempt = 0;
      lastFrameAt = Date.now();
      onOpen?.();
      applySubscribe();
      publishState();
    };

    next.onclose = (ev) => {
      if (gen !== generation || (ws !== next && ws !== null)) return;
      subscribedRoom = null;
      ws = null;
      onClose?.();
      publishState();
      if (closedByUser || !isLeader) return;
      // 4001: the token in the URL is no longer accepted. Drop to whatever
      // the page has now (a refresh, or the public socket after logout).
      if (ev && ev.code === 4001) {
        currentMode = authMode();
        attempt = 0;
      }
      scheduleReconnect();
    };

    next.onerror = () => {};

    next.onmessage = (ev) => {
      if (gen !== generation || ws !== next) return;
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
      if (data?.type === 'room_subscribed') {
        if (data.room) subscribedRooms.add(data.room);
        subscribedRoom = data.room || subscribedRoom;
        // The gap between subscribing and the first push is the caller's to
        // close, and it can only do that if it knows the subscription landed.
        onSubscribed?.(data.room);
        post({ type: 'subscribed', room: data.room });
        publishState();
        return;
      }
      if (data?.type === 'error') {
        // A refused subscription leaves `subscribedRoom` unset, so the socket
        // never reports healthy and the caller's poll keeps carrying the
        // conversation. There is nothing more useful to do from here.
        return;
      }
      if (data?.type === 'room_message' && data.message) {
        onMessage?.(data.message);
        post({ type: 'msg', message: data.message });
        return;
      }
      if (data?.type === 'room_message_deleted' && data.message) {
        onMessageDeleted?.(data.message);
        post({ type: 'del', message: data.message });
      }
    };
  }

  function scheduleReconnect() {
    clearReconnect();
    if (closedByUser || !isLeader) return;
    const wait = backoffMs(attempt);
    attempt += 1;
    reconnectTimer = setTimeout(connect, wait);
  }

  /** A network or tab that just came back should not wait out the backoff. */
  function reconnectNow() {
    if (closedByUser) return;
    if (!isLeader) {
      post({ type: 'wake' });
      return;
    }
    if (isOpen() && localHealthy()) return;
    attempt = 0;
    clearReconnect();
    connect();
  }

  function onWake() {
    if (document.visibilityState === 'hidden') return;
    reconnectNow();
  }

  function becomeLeader() {
    if (isLeader) return;
    isLeader = true;
    leaderId = tabId;
    lastLeaderBeat = Date.now();
    attempt = 0;
    if (channelId) wantedChannels.add(channelId);
    connect();
  }

  function stepDown(nextLeader) {
    if (!isLeader) {
      leaderId = nextLeader;
      return;
    }
    isLeader = false;
    leaderId = nextLeader;
    clearReconnect();
    detachSocket();
    onClose?.();
  }

  function considerPeer(otherId) {
    if (!otherId) return;
    if (otherId < leaderId) {
      stepDown(otherId);
    }
  }

  function onChannelMessage(ev) {
    const data = ev?.data;
    if (!data || data.tabId === tabId) return;
    if (data.type === 'elect' || data.type === 'hello') {
      considerPeer(data.tabId);
      lastLeaderBeat = Date.now();
      if (isLeader) publishState();
      return;
    }
    if (data.type === 'state') {
      considerPeer(data.tabId);
      lastLeaderBeat = Date.now();
      leaderHealthy = !!data.healthy;
      leaderConnected = !!data.connected;
      if (Array.isArray(data.rooms)) {
        subscribedRooms.clear();
        for (const room of data.rooms) subscribedRooms.add(room);
        if (data.rooms.length) subscribedRoom = data.rooms[data.rooms.length - 1];
      } else if (!isLeader && data.room) {
        subscribedRooms.add(data.room);
        subscribedRoom = data.room;
      }
      // Election window: this tab may have asked to subscribe before anyone
      // was listening. Ask again if the shared socket is not on our channel.
      if (!isLeader && channelId && !hasRoomFor(channelId)) {
        post({ type: 'subscribe', channelId });
      }
      return;
    }
    if (data.type === 'msg' && data.message) {
      lastLeaderBeat = Date.now();
      if (!isLeader) onMessage?.(data.message);
      return;
    }
    if (data.type === 'del' && data.message) {
      lastLeaderBeat = Date.now();
      if (!isLeader) onMessageDeleted?.(data.message);
      return;
    }
    if (data.type === 'subscribed') {
      lastLeaderBeat = Date.now();
      if (!isLeader) {
        if (data.room) subscribedRooms.add(data.room);
        subscribedRoom = data.room || subscribedRoom;
        onSubscribed?.(data.room);
      }
      return;
    }
    if (data.type === 'subscribe' && isLeader && data.channelId) {
      wantedChannels.add(data.channelId);
      applySubscribe();
      return;
    }
    if (data.type === 'wake' && isLeader) {
      reconnectNow();
    }
  }

  function electTick() {
    if (closedByUser) return;
    post({ type: 'elect' });
    if (!isLeader && Date.now() - lastLeaderBeat >= LEADER_STALE_MS) {
      leaderId = tabId;
      becomeLeader();
    }
    if (isLeader) publishState();
  }

  function onAuth() {
    if (closedByUser) return;
    const next = authMode();
    const nextToken = getToken() || '';
    if (next === currentMode && nextToken === currentToken) return;
    currentMode = next;
    currentToken = nextToken;
    if (!isLeader) return;
    attempt = 0;
    clearReconnect();
    connect();
  }

  window.addEventListener('online', reconnectNow);
  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('pageshow', onWake);
  document.addEventListener('resume', reconnectNow);
  unsubAuth = onAuthChange(onAuth);

  if (bc) {
    bc.onmessage = onChannelMessage;
    post({ type: 'hello' });
    // Give a slightly older tab a moment to claim before we open a socket.
    isLeader = false;
    leaderId = tabId;
    setTimeout(() => {
      if (closedByUser) return;
      if (leaderId === tabId || Date.now() - lastLeaderBeat >= LEADER_STALE_MS) {
        becomeLeader();
      }
    }, 80);
  } else {
    connect();
  }

  beatTimer = setInterval(electTick, LEADER_BEAT_MS);

  watchdogTimer = setInterval(() => {
    if (closedByUser) return;
    if (!isLeader) {
      if (Date.now() - lastLeaderBeat >= LEADER_STALE_MS) {
        leaderId = tabId;
        becomeLeader();
      }
      return;
    }
    if (!ws) {
      // No socket and no pending attempt: the browser dropped an onclose, or a
      // reconnect threw before it could schedule the next one.
      if (!reconnectTimer) scheduleReconnect();
      return;
    }
    if (isOpen() && Date.now() - lastFrameAt >= SILENCE_LIMIT_MS) {
      try {
        ws.close();
      } catch {
        /* onclose still fires, or the watchdog catches it next tick */
      }
    }
  }, WATCHDOG_TICK_MS);

  return {
    get connected() {
      return isLeader ? isOpen() : leaderConnected;
    },
    /** Open, subscribed and recently heard from: the only state worth trusting. */
    get healthy() {
      return isHealthy();
    },
    subscribe(nextChannelId) {
      if (!nextChannelId) return;
      wantedChannels.add(nextChannelId);
      if (nextChannelId === channelId) {
        if (isLeader && !hasRoomFor(channelId)) applySubscribe();
        else if (!isLeader && !hasRoomFor(channelId)) post({ type: 'subscribe', channelId });
        return;
      }
      channelId = nextChannelId;
      if (isLeader) applySubscribe();
      else post({ type: 'subscribe', channelId });
    },
    close() {
      closedByUser = true;
      clearReconnect();
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      if (beatTimer) {
        clearInterval(beatTimer);
        beatTimer = null;
      }
      window.removeEventListener('online', reconnectNow);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('pageshow', onWake);
      document.removeEventListener('resume', reconnectNow);
      unsubAuth();
      try {
        bc?.close();
      } catch {
        /* ignore */
      }
      bc = null;
      detachSocket();
    },
  };
}
