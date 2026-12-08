/**
 * The room a placement holds while its answer is on the way.
 *
 * A placement that draws after a request lands pushes what is under it down,
 * or, when the room was held and it draws nothing, pulls it up. So it holds
 * the height it had the last time on this browser (per server, slot and
 * width), and holds 0, which is no element at all, when it drew nothing. A
 * server not seen before uses the last height of any server, which is the
 * store's own answer, and only the very first visit has the typical height to
 * go on.
 */
import { useEffect, useRef } from '../vendor/hooks.mjs';
import { readReserve, reserveKey, writeReserve } from './server-addons.js';

function browserStorage() {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * `{ box, reserved }`: put `box` on the placement's root element, and draw an
 * empty `reserved` px tall element while it loads (nothing when it is 0).
 * `typical` is the height on a desktop for a first visit, and `typicalNarrow`
 * the height on a phone. `settled` is true once the answer is in, and is when
 * the height is remembered.
 */
export function useReserve(uuid, slot, typical, settled, typicalNarrow = typical) {
  const narrow = typeof window !== 'undefined' && window.innerWidth < 640;
  const key = reserveKey(uuid, slot, narrow);
  const anyKey = reserveKey('any', slot, narrow);
  const box = useRef(null);
  const reserved = useRef(null);
  if (reserved.current === null) {
    reserved.current = readReserve(browserStorage(), key, readReserve(browserStorage(), anyKey, narrow ? typicalNarrow : typical));
  }
  useEffect(() => {
    if (!settled) return;
    const px = box.current ? box.current.offsetHeight : 0;
    writeReserve(browserStorage(), key, px);
    writeReserve(browserStorage(), anyKey, px);
  });
  return { box, reserved: reserved.current };
}
