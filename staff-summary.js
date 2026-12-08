/**
 * The one read of `staff/ops-summary` the shell and the Desk share. Each polls
 * it under one cache key (`summaryKey`), so between them they make one request
 * a minute and the sidebar's badges and the Desk's tiles always show the same
 * answer: whichever asks first makes the request and the other draws it
 * (`usePoll` with a key, `lib/staff-live.js`). `readSummary` is the request
 * itself. A caller within `maxAge` of another gets the read already made
 * (finished or still on its way) instead of its own, which covers a caller
 * that does not go through the cache. A failed read is forgotten at once, so
 * the next caller asks again.
 */
import { staffApi } from '../staff-api.js';
import { withAudience } from './staff-view.js';

/** How long a read answers later callers, in ms. */
export const SUMMARY_SHARE_MS = 1500;

const reads = new Map();

const named = (audience) => (!audience || audience === 'all' ? 'all' : String(audience));

/** The cache key every reader of an audience's summary polls under (`usePoll`'s `key`). */
export function summaryKey(audience) {
  return `summary:${named(audience)}`;
}

/** The ops summary for an audience (`all` when none), as one shared read. */
export function readSummary(audience, { maxAge = SUMMARY_SHARE_MS } = {}) {
  const key = named(audience);
  const held = reads.get(key);
  if (held && Date.now() - held.at < maxAge) return held.promise;
  const entry = { at: Date.now(), promise: Promise.resolve(staffApi.get(withAudience('staff/ops-summary', key))) };
  reads.set(key, entry);
  entry.promise.catch(() => { if (reads.get(key) === entry) reads.delete(key); });
  return entry.promise;
}

/** Forget what was read, for a test or a sign-out. */
export function forgetSummaries() {
  reads.clear();
}
