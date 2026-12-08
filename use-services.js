/**
 * Preact bindings for the shared services store.
 *
 * Kept apart from the store itself, so code without a renderer can import the
 * store and drive its polling, staleness and tombstone behaviour.
 *
 * A component re-renders only when the list, the error or the first-load flag
 * changes. The store's own bookkeeping (when it last asked, what cadence it is
 * on) moves on every poll and is nobody's business up here.
 *
 * `poll` distinguishes a surface that is showing the list, and so wants it
 * kept live, from one like the navbar that only has to be right when somebody
 * looks at it. Pass `false` and you still hear every update; you just do not
 * hold a costly endpoint open behind a page that is not showing servers.
 */
import { useEffect, useMemo, useState } from '../vendor/hooks.mjs';
import { ownServers, servicesStore } from './services-store.js';

function visible(state) {
  return { items: state.items, error: state.error, loading: state.loading };
}

function same(before, after) {
  return before.items === after.items
    && before.error === after.error
    && before.loading === after.loading;
}

/** Every service the customer has, including the ones that have ended. */
export function useServices({ poll = true } = {}) {
  const [snapshot, setSnapshot] = useState(() => visible(servicesStore.snapshot()));
  useEffect(() => servicesStore.subscribe((next) => {
    const picked = visible(next);
    setSnapshot((prev) => (same(prev, picked) ? prev : picked));
  }, { poll }), [poll]);
  return snapshot;
}

/**
 * The customer's servers, as the navbar and `/servers` show them: everything
 * that has not ended, with `ready` false only while the very first answer is
 * still outstanding.
 */
export function useMyServers(options) {
  const { items, error, loading } = useServices(options);
  const servers = useMemo(() => (items == null ? [] : ownServers(items)), [items]);
  return {
    servers, error, loading, ready: items != null,
  };
}
