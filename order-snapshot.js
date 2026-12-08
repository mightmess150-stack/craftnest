/**
 * The snapshot a new server is being ordered from.
 *
 * Two ways in: `?snapshot=` on the URL, which is how the snapshot list and the
 * plan picker hand one to checkout, and the checkout's own "start from one of
 * my snapshots" choice, which reads the account's snapshots and lets the
 * customer pick right there. Either way the result is the same state, and the
 * choice is mirrored back into the URL so a refresh or a shared link keeps it.
 *
 * Null while unknown or when there is none, so both pages render exactly as
 * they always did for everyone else. A snapshot that cannot be read (somebody
 * else's, deleted, or the visitor is logged out) is reported as such rather
 * than silently dropped, because the visitor arrived to restore it.
 */
import { useCallback, useEffect, useState } from '../vendor/hooks.mjs';
import { api } from '../api.js';
import { isLoggedIn } from '../auth.js';
import { getQuery } from '../router.js';

export const ORDER_SNAPSHOT_PARAM = 'snapshot';

/** The config key the API reads. Kept here so both pages spell it the same way. */
export const ORDER_SNAPSHOT_CONFIG_KEY = 'restore_snapshot_uuid';

export function orderSnapshotUuid(query = getQuery()) {
  return String(query?.[ORDER_SNAPSHOT_PARAM] || '').trim();
}

/** Only a finished archive can seed a server; the picker offers nothing else. */
export function selectableSnapshots(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((s) => String(s?.status || '').toLowerCase() === 'completed')
    .filter((s) => String(s?.kind || 'container') === 'container');
}

/** Write or drop `?snapshot=` without a navigation, so the form keeps its state. */
function syncUrl(uuid) {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  const params = new URLSearchParams(window.location.search);
  if (uuid) params.set(ORDER_SNAPSHOT_PARAM, uuid);
  else params.delete(ORDER_SNAPSHOT_PARAM);
  const query = params.toString();
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash || ''}`,
  );
}

export function useOrderSnapshot() {
  const [state, setState] = useState(() => ({
    uuid: orderSnapshotUuid(),
    snapshot: null,
    error: '',
    loading: Boolean(orderSnapshotUuid()),
  }));
  // The account's snapshots, fetched only when the checkout opens the choice.
  const [list, setList] = useState(null);
  const [listError, setListError] = useState('');
  const [listLoading, setListLoading] = useState(false);

  useEffect(() => {
    const uuid = orderSnapshotUuid();
    if (!uuid) return undefined;
    let alive = true;
    api.get(`portal/snapshots/${encodeURIComponent(uuid)}`)
      .then((row) => {
        if (alive) setState({ uuid, snapshot: row, error: '', loading: false });
      })
      .catch((err) => {
        if (!alive) return;
        const status = Number(err?.status);
        setState({
          uuid,
          snapshot: null,
          error: status === 401 || status === 403 ? 'login' : 'missing',
          loading: false,
        });
      });
    return () => { alive = false; };
  }, []);

  const loadList = useCallback(async () => {
    if (!isLoggedIn()) {
      setList([]);
      setListError('login');
      return;
    }
    setListLoading(true);
    try {
      const rows = await api.get('portal/snapshots');
      setList(selectableSnapshots(Array.isArray(rows) ? rows : rows?.snapshots || []));
      setListError('');
    } catch (err) {
      setList([]);
      setListError(Number(err?.status) === 401 ? 'login' : 'failed');
    } finally {
      setListLoading(false);
    }
  }, []);

  const select = useCallback((snapshot) => {
    const uuid = String(snapshot?.uuid || '');
    if (!uuid) return;
    setState({ uuid, snapshot, error: '', loading: false });
    syncUrl(uuid);
  }, []);

  const clear = useCallback(() => {
    setState({ uuid: '', snapshot: null, error: '', loading: false });
    syncUrl('');
  }, []);

  return { ...state, list, listError, listLoading, loadList, select, clear };
}
