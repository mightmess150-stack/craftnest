/**
 * When did the console last change something? A page that comes back to a
 * list it read a few seconds ago shows that answer without asking again
 * (`useLoad`, and a `usePoll` with a key), unless a write has gone through
 * since: the person who just saved a change has to see it. Every write the
 * console makes goes through `staffApi.post`, `put`, `patch` or `delete`, so
 * wrapping them once here sees them all. The mark is set when a write starts
 * and again when it ends.
 *
 * A call that changes nothing a page reads leaves the mark alone (`QUIET`).
 * Without that, a ticket left open would void every read in the console three
 * times a minute, and a form that previews as the member types would on every
 * pause.
 */
import { staffApi } from '../staff-api.js';
import { isFresh, peek } from './panel-resource.js';

let last = 0;

/** The calls that are a POST or a DELETE by form and change no list and no record a page draws. */
const QUIET = [
  // Sign-in, session and push-device calls: they change who is signed in and where alerts go, and no list.
  /^\/?(?:api\/v1\/orgs\/[^/]+\/)?staff\/(?:auth|push)\//,
  // The ticket heartbeat, every 20 s while a ticket is open: "I am looking at this one". Its answer (who else
  // is) goes straight to the page that sent it, and no read holds it.
  /^\/?(?:api\/v1\/orgs\/[^/]+\/)?chat\/staff\/conversations\/[^/]+\/viewing(?:[?#]|$)/,
  // A preview renders what a form holds (an email, an error page, a campaign link, the count a bulk run
  // would reach) and stores nothing: the API answers it from the read database.
  /^\/?(?:api\/v1\/orgs\/[^/]+\/)?staff\/[^?#]+\/preview(?:[?#]|$)/,
];

/** Whether a write to `path` leaves every cached read as good as it was. */
export function isQuietWrite(path) {
  const text = String(path || '');
  return QUIET.some((pattern) => pattern.test(text));
}

for (const verb of ['post', 'put', 'patch', 'delete']) {
  const send = staffApi[verb];
  staffApi[verb] = function write(...args) {
    if (isQuietWrite(args[0])) return send.apply(this, args);
    last = Date.now();
    const done = () => { last = Date.now(); };
    const sent = send.apply(this, args);
    sent.then(done, done);
    return sent;
  };
}

/** How long a read stays good for a page that opens again (a Back step); `useResource` has its own, 20 s. */
export const READ_FRESH_MS = 15000;

/**
 * True when `key` was read within `maxAge` (`READ_FRESH_MS` unless told) and
 * nothing has been written since. A poll passes its own interval: an answer
 * younger than that is the one its next tick would have fetched.
 */
export function readIsFresh(key, maxAge = READ_FRESH_MS) {
  const seen = peek(key);
  return Boolean(seen && isFresh(key, maxAge) && seen.at >= last);
}
