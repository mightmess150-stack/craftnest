/**
 * Preact binding for the shared snapshot-allowance store.
 *
 * Kept apart from the store itself, as `use-services.js` is from
 * `services-store.js`, so the store can be imported and driven under node
 * without a renderer.
 *
 * The reading we already hold is returned at once and a refetch is issued if
 * it is stale, so a surface mounting after a delete elsewhere shows the last
 * number immediately and the corrected one a moment later. A failed refetch
 * leaves the last reading in place; the surfaces are the ones to decide what a
 * missing meter means for them.
 */
import { useEffect, useState } from '../vendor/hooks.mjs';
import { snapshotAllowanceStore } from './snapshot-allowance.js';

export function useSnapshotAllowance({ maxAge } = {}) {
  const [allowance, setAllowance] = useState(() => snapshotAllowanceStore.snapshot());
  useEffect(() => {
    const unsubscribe = snapshotAllowanceStore.subscribe(setAllowance);
    setAllowance(snapshotAllowanceStore.snapshot());
    snapshotAllowanceStore.ensure(maxAge == null ? undefined : { maxAge }).catch(() => {});
    return unsubscribe;
  }, [maxAge]);
  return allowance;
}
