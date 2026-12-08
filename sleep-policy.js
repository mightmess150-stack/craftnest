/**
 * Whether a server is on the free tier, read off whichever shape carries it.
 *
 * Its own module so `lib/account.js`, which the navbar reads, does not pull the
 * power controls (and the sleep panel behind them) onto every public page.
 * `server-power.js` re-exports both, so existing imports keep working.
 */

export function sleepPolicyOf(source) {
  return String(
    source?.sleep_policy
    || source?.sleep?.policy
    || source?.resource?.detail?.sleep_policy
    || source?.config?.sleep_policy
    || '',
  ).toLowerCase();
}

/** The backend's `sleep_policy === 'free'`, with list-row fallbacks. */
export function isFreeServer(source) {
  const policy = sleepPolicyOf(source);
  if (policy === 'free') return true;
  if (policy === 'none') return false;
  const memory = Number(
    source?.memory
    ?? source?.resource?.detail?.memory_mb
    ?? source?.config?.memory_mb
    ?? 0,
  );
  if (memory === 3584) return true;
  const raw = source?.amount ?? source?.pricing?.price ?? source?.monthly_price;
  if (raw == null || raw === '') return false;
  return Number(raw) === 0;
}
