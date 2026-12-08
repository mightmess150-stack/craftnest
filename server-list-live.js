/**
 * Live `/servers` paints CPU / memory / disk and the status pill from the
 * Wings socket, about once a second. The original opens one connection per
 * visible row (`connect` + `subscribeToStats` + `subscribeToStatus`); a
 * REST poll of `portal/services/live` is only the first paint and a
 * fallback when a ticket cannot be issued.
 *
 * Installing / suspended rows are left off the socket, matching live: a
 * stopped frame during install is not "offline", and a suspended server
 * has nothing to stream. Neither has one being deleted, whose ticket the API
 * refuses.
 *
 * A row whose machine is confirmed away (`outage.active` on the row, which
 * `portal/services` reads from the database) gets no socket and is left out
 * of the REST poll: both would only ask a machine that is not answering. The
 * list's own read goes on, and the row comes back onto both the moment its
 * `outage` block is gone.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import { api } from '../api.js';
import { openConsole } from './console-socket.js';
import { serverUuidOf } from './server-ref.js';
import { outageActive } from './server-outage.js';
import { DELETING_STATUS } from './service-state.js';

const SKIP_SOCKET = new Set([
  'busy',
  'suspended',
  'installing',
  'installed',
  'install_failed',
  'pending',
  'provisioning',
  DELETING_STATUS,
]);

const REST_FALLBACK_MS = 5000;

export function liveByServiceId(items) {
  const map = new Map();
  (items || []).forEach((row) => {
    if (row?.service_id != null) map.set(Number(row.service_id), row);
  });
  return map;
}

/** Socket frames win; REST fills the gap until the first one lands. */
export function mergeLive(rest, stats, socketStatus) {
  if (!rest && !stats && !socketStatus) return null;
  return {
    ...(rest || {}),
    cpu_percent: stats?.cpu_absolute ?? stats?.cpu_percent ?? rest?.cpu_percent,
    memory_bytes: stats?.memory_bytes ?? rest?.memory_bytes,
    disk_bytes: stats?.disk_bytes ?? rest?.disk_bytes,
    state: socketStatus || stats?.state || rest?.state || null,
  };
}

export function applySocketStatus(current, next) {
  const now = String(current || '').toLowerCase();
  const incoming = String(next || '').toLowerCase();
  if (!incoming) return now || '';
  if (now === 'suspended') return now;
  if ((now === 'installing' || now === 'installed') && (incoming === 'stopped' || incoming === 'offline')) {
    return now;
  }
  return incoming;
}

function skipSocket(service) {
  return SKIP_SOCKET.has(String(service?.status || '').toLowerCase()) || outageActive(service);
}

/** The servers that get a socket: every row with a server but the ones `skipSocket` names. */
export function socketUuids(services) {
  const wanted = new Set();
  (services || []).forEach((service) => {
    const uuid = serverUuidOf(service);
    if (!uuid || skipSocket(service)) return;
    wanted.add(uuid);
  });
  return wanted;
}

/** The rows the REST poll may ask about: every row but one whose machine is away. */
export function pollableRows(services) {
  return (services || []).filter((s) => s?.id != null && !outageActive(s));
}

/** What the socket and poll effects key on: a new array of the same rows changes nothing. */
export function liveRowsKey(services) {
  return (services || [])
    .map((s) => `${s?.id}:${serverUuidOf(s) || ''}:${s?.status || ''}:${outageActive(s) ? 'away' : ''}`)
    .join(',');
}

function openListSocket(uuid, { onStats, onStatus, onOpen, onClose }) {
  return openConsole({
    getTicket: () => api.get(`portal/servers/${uuid}/websocket`),
    sendLogs: false,
    autoReconnect: true,
    onStatus,
    onStats,
    onOpen,
    onClose,
  });
}

export function useServerListLive(services) {
  const [restItems, setRestItems] = useState([]);
  const [statsByUuid, setStatsByUuid] = useState(() => new Map());
  const [statusByUuid, setStatusByUuid] = useState(() => new Map());
  const [connectedTick, setConnectedTick] = useState(0);
  const socketsRef = useRef(new Map());
  const connectedRef = useRef(new Set());
  // What the daemon itself last said, apart from the local guesses a power
  // button writes through `setSocketStatus`. A Stop that cancels a queued
  // free start needs to know the container never came up.
  const daemonRef = useRef(new Map());
  const servicesRef = useRef(services);
  servicesRef.current = services;

  const markConnected = useCallback((uuid, up) => {
    const set = connectedRef.current;
    const was = set.has(uuid);
    if (up) set.add(uuid);
    else set.delete(uuid);
    if (was === Boolean(up)) return;
    setConnectedTick((n) => n + 1);
  }, []);

  const setSocketStatus = useCallback((uuid, next) => {
    if (!uuid || next == null) return;
    setStatusByUuid((prev) => {
      const incoming = applySocketStatus(prev.get(uuid), next);
      if (prev.get(uuid) === incoming) return prev;
      const copy = new Map(prev);
      copy.set(uuid, incoming);
      return copy;
    });
  }, []);

  const idKey = liveRowsKey(services);

  useEffect(() => {
    const wanted = socketUuids(servicesRef.current);

    socketsRef.current.forEach((handle, uuid) => {
      if (wanted.has(uuid)) return;
      handle.close();
      socketsRef.current.delete(uuid);
      markConnected(uuid, false);
    });

    // What the daemon said before its machine went away is not what the server
    // is doing when it comes back, so the row starts again from nothing.
    (servicesRef.current || []).forEach((service) => {
      const uuid = serverUuidOf(service);
      if (!uuid || !outageActive(service)) return;
      daemonRef.current.delete(uuid);
      const drop = (prev) => {
        if (!prev.has(uuid)) return prev;
        const copy = new Map(prev);
        copy.delete(uuid);
        return copy;
      };
      setStatsByUuid(drop);
      setStatusByUuid(drop);
      setRestItems((prev) => {
        const kept = prev.filter((row) => Number(row?.service_id) !== Number(service?.id));
        return kept.length === prev.length ? prev : kept;
      });
    });

    wanted.forEach((uuid) => {
      if (socketsRef.current.has(uuid)) return;
      const handle = openListSocket(uuid, {
        onStats: (raw) => {
          if (raw == null) return;
          setStatsByUuid((prev) => {
            const last = prev.get(uuid);
            if (
              last
              && last.cpu_absolute === raw.cpu_absolute
              && last.cpu_percent === raw.cpu_percent
              && last.memory_bytes === raw.memory_bytes
              && last.disk_bytes === raw.disk_bytes
              && last.state === raw.state
            ) {
              return prev;
            }
            const copy = new Map(prev);
            copy.set(uuid, raw);
            return copy;
          });
          const next = raw.state || raw.current_state;
          if (next) {
            daemonRef.current.set(uuid, String(next).toLowerCase());
            setSocketStatus(uuid, next);
          }
        },
        onStatus: (next) => {
          if (next) daemonRef.current.set(uuid, String(next).toLowerCase());
          setSocketStatus(uuid, next);
        },
        onOpen: () => markConnected(uuid, true),
        onClose: () => markConnected(uuid, false),
      });
      socketsRef.current.set(uuid, handle);
    });
    // services is read through idKey so a new array of the same rows
    // does not tear the sockets down and open them again.
  }, [idKey, markConnected, setSocketStatus]);

  useEffect(() => () => {
    socketsRef.current.forEach((handle) => handle.close());
    socketsRef.current.clear();
    connectedRef.current.clear();
    daemonRef.current.clear();
  }, []);

  useEffect(() => {
    const rows = pollableRows(servicesRef.current);
    if (!rows.length) return undefined;
    let alive = true;
    const pull = ({ force = false } = {}) => {
      const ids = rows
        .filter((s) => {
          const uuid = serverUuidOf(s);
          return !uuid || !connectedRef.current.has(uuid);
        })
        .map((s) => s.id);
      if (!ids.length) return;
      const params = new URLSearchParams();
      params.set('ids', ids.join(','));
      if (force) params.set('refresh', 'true');
      api
        .get(`portal/services/live?${params}`)
        .then((data) => {
          if (alive) setRestItems(data?.items || data || []);
        })
        .catch(() => {});
    };
    pull();
    // Forced reads skip the server's cache and ask the nodes, so never from a
    // background tab, and never for a row whose machine is away (`rows`).
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') pull({ force: true });
    }, REST_FALLBACK_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // connectedTick re-runs the filter once sockets come up so we stop probing.
  }, [idKey, connectedTick]);

  const restMap = useMemo(() => liveByServiceId(restItems), [restItems]);

  const liveOf = useCallback((service) => {
    const uuid = serverUuidOf(service);
    const rest = service?.id != null ? restMap.get(Number(service.id)) : null;
    return mergeLive(
      rest,
      uuid ? statsByUuid.get(uuid) : null,
      uuid ? statusByUuid.get(uuid) : null,
    );
  }, [restMap, statsByUuid, statusByUuid]);

  /** The daemon's own last word on this server: the socket first, REST when there is none. */
  const daemonStateOf = useCallback((service) => {
    const uuid = serverUuidOf(service);
    const fromSocket = uuid ? daemonRef.current.get(uuid) : null;
    if (fromSocket) return fromSocket;
    const rest = service?.id != null ? restMap.get(Number(service.id)) : null;
    return rest?.state ? String(rest.state).toLowerCase() : null;
  }, [restMap]);

  return { liveOf, setSocketStatus, daemonStateOf };
}
