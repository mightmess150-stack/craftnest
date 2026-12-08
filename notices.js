/**
 * The brand's live notices, fetched once per page load.
 *
 * The notice bar sits above the banner and the navbar, so a bar that arrives
 * after the first paint pushes the whole page down. Boot starts this request
 * beside the chrome translations and waits for it (for a short while) before
 * mounting, and the bar reads the answer on its first render.
 */
import { api } from '../api.js';
import { isLoggedIn } from '../auth.js';

let pending = null;
let latest = null;

export function loadNotices() {
  if (!pending) {
    const loggedIn = isLoggedIn();
    pending = api
      .get(loggedIn ? 'portal/notices' : 'storefront/notices', { public: !loggedIn })
      .then((data) => (Array.isArray(data?.notices) ? data.notices : []))
      .catch(() => [])
      .then((list) => {
        latest = list;
        return list;
      });
  }
  return pending;
}

/** What `loadNotices` answered, or null while it is still out. */
export function loadedNotices() {
  return latest;
}
