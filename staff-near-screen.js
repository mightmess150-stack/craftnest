/**
 * A part of a page that sits under the first screen reads when it is about to
 * be seen. The page puts a ref on the part (or on a zero-height sentinel in
 * front of it), and holds the read back until `useNearScreen` says the
 * element is near: `useLoad(..., { enabled: near })`, or `enabled` on a poll.
 * Until then the part shows its loading shape, and the page's `StaffGate`
 * does not wait for it.
 */
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';

/** How far above the screen an element still counts: every page is shorter than this, so one the reader has passed is near. */
const PASSED = '1000000px';

/**
 * True once the element `ref` holds comes within `margin` of the screen, and
 * true from then on, so a section low on the page asks for its figures only
 * when it is about to be read. An element the reader has gone past counts
 * too: a jump to the end of the page (the End key, a link to a section) reads
 * every section above it, so none of them is left as a skeleton beside what
 * the reader is looking at. True at once in a browser without
 * `IntersectionObserver`. The element may mount on a later render than the
 * page (behind `StaffGate`), so every render looks for it until it is watched.
 */
export function useNearScreen(ref, margin = '600px') {
  const [near, setNear] = useState(() => typeof IntersectionObserver !== 'function');
  const watch = useRef(null);
  const stop = () => {
    if (watch.current) watch.current.observer.disconnect();
    watch.current = null;
  };
  useEffect(() => {
    const el = ref.current;
    if (near) {
      stop();
      return;
    }
    if (!el || watch.current?.el === el) return;
    stop();
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setNear(true);
    }, { rootMargin: `${PASSED} 0px ${margin} 0px` });
    observer.observe(el);
    watch.current = { el, observer };
  });
  useEffect(() => stop, []);
  return near;
}
