/**
 * What the platform says about the machine a server lives on.
 *
 * Every server the API returns carries `outage` beside `power`: `null` while
 * the machine answers, or a block for one the platform cannot reach. A call
 * that needs the machine answers 503 with `code: "node_unreachable"`.
 *
 * The block has two stages. While it is `checking`, the panel says so and
 * changes nothing else. Once it is `active` the outage is confirmed: nobody
 * knows what the server is doing, so the panel shows no power state, disables
 * what needs the machine and stops asking it. The plain server read goes on,
 * and it is what takes the notice away.
 *
 * Free of imports, so the list, the panel and the Node tests read one rule.
 */

/** The `code` of a call the machine could not answer. Its `detail` is a sentence for the customer. */
export const MACHINE_AWAY_CODE = 'node_unreachable';

function isBlock(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Where a holder may carry the block: a server, a services row, a live or resources answer. */
function places(holder) {
  return [holder, holder.resource, holder.resource?.detail, holder.detail].filter(isBlock);
}

/**
 * The outage block of a server payload, a services-list row, a live item or a
 * resources answer, or `null` when the machine answers.
 */
export function outageOf(holder) {
  if (!isBlock(holder)) return null;
  for (const place of places(holder)) {
    if (isBlock(place.outage)) return place.outage;
  }
  return null;
}

/** The outage is confirmed: show the notice, disable what needs the machine, stop asking it. */
export function outageActive(holder) {
  return outageOf(holder)?.active === true;
}

/**
 * `''`, `'checking'` or `'active'`: one word for an effect to depend on. A
 * block that is not active is the platform still checking: a light notice,
 * and nothing else changes.
 */
export function outageStage(holder) {
  const outage = outageOf(holder);
  if (!outage) return '';
  return outage.active === true ? 'active' : 'checking';
}

/** A call the machine could not answer. Its sentence is shown, and nothing retries it by timer. */
export function isMachineAwayError(err) {
  return err?.code === MACHINE_AWAY_CODE;
}

/**
 * When the machine stopped answering, as a `Date`, or `null`. `since` is UTC
 * with no offset, like `power.observed_at`; a block without it gives its age.
 */
export function outageStart(outage, now = Date.now()) {
  if (!isBlock(outage)) return null;
  if (outage.since) {
    const text = String(outage.since);
    const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? text : `${text.replace(' ', 'T')}Z`;
    const date = new Date(iso);
    if (!Number.isNaN(date.getTime())) return date;
  }
  const age = Number(outage.age_seconds);
  if (outage.age_seconds != null && Number.isFinite(age) && age >= 0) return new Date(now - age * 1000);
  return null;
}
