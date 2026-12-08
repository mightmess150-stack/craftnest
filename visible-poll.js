/**
 * A timer's poll that a hidden tab does not send.
 *
 * `tick` runs every `ms` while the tab is visible, with `{ timer: true }`.
 * While the tab is hidden the interval passes without a call. When the tab is
 * shown again `tick` runs once, at once, with `{ timer: false }`, for whatever
 * happened while nobody was looking. Answers the way to stop.
 *
 * The first read is the caller's own: a page asks when it opens, whatever the
 * tab's state.
 */
export function pollWhileVisible(tick, ms, env = {}) {
  const {
    doc = typeof document !== 'undefined' ? document : null,
    startTimer = (fn, every) => setInterval(fn, every),
    stopTimer = (id) => clearInterval(id),
  } = env;
  const hidden = () => Boolean(doc && doc.hidden === true);
  const timer = startTimer(() => {
    if (!hidden()) tick({ timer: true });
  }, ms);
  const onVisibility = () => {
    if (!hidden()) tick({ timer: false });
  };
  doc?.addEventListener?.('visibilitychange', onVisibility);
  return () => {
    stopTimer(timer);
    doc?.removeEventListener?.('visibilitychange', onVisibility);
  };
}
