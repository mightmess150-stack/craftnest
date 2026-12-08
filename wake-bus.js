/**
 * Tell every surface on this page that a free-server wake just ran.
 *
 * Sidebar Start and the dashboard panel each own their own sleep state. A
 * click on one used to leave the other on Asleep until the next poll. This
 * event lets them share the wake response immediately.
 */
const EVENT = 'mcsh:free-wake';

export function publishWake(uuid, sleep) {
  if (!uuid || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { uuid, sleep: sleep || null } }));
}

export function subscribeWake(uuid, onSleep) {
  if (!uuid || typeof window === 'undefined') return () => {};
  const handler = (event) => {
    if (event.detail?.uuid !== uuid) return;
    onSleep?.(event.detail.sleep || null);
  };
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
