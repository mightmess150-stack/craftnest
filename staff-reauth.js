/**
 * The step-up registry: `staff-api.js` asks it to prove the member again
 * when a route answers `reauth_required`, and the dialog mounted in the
 * staff shell answers. Kept import-free so the API client can depend on it
 * without a cycle.
 *
 * Concurrent requests that all trip the step-up share one prompt: the first
 * opens the dialog and the rest wait on the same promise.
 */
let prompt = null;
let inflight = null;

/** The shell registers the function that opens the dialog; it resolves `true` when the member proved themselves, `false` when they gave up. */
export function registerReauthPrompt(fn) {
  prompt = typeof fn === 'function' ? fn : null;
  return () => { if (prompt === fn) prompt = null; };
}

/** Ask the member to step up. Resolves `false` at once when no shell is mounted to ask. */
export function requestReauth(reason) {
  if (!prompt) return Promise.resolve(false);
  if (inflight) return inflight;
  inflight = Promise.resolve()
    .then(() => prompt(reason))
    .then((ok) => Boolean(ok))
    .catch(() => false)
    .finally(() => { inflight = null; });
  return inflight;
}

/** Whether an API error is the step-up refusal. */
export function isReauthRequired(status, detail) {
  return status === 403 && detail && typeof detail === 'object' && detail.error === 'reauth_required';
}
