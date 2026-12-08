/**
 * A server whose node is not answering, in the words staff read.
 *
 * Every server object and every fleet row carries `outage` beside `power`
 * (docs/architecture/NODE_OUTAGES.md). It is null while the node answers,
 * else `{ active, state, reason, since, age_seconds, team_notified, message }`:
 *
 *   - `state: "checking"` from the first pass that cannot reach the node.
 *     Nothing is switched off and nothing stops asking.
 *   - `active: true` once the platform confirms the outage, about two
 *     minutes in. The pages then stop asking the node (the fleet's live poll,
 *     the resources poll) and switch off the actions that need it.
 *   - `message` is the sentence the customer is shown, which staff quote
 *     when they answer a ticket.
 *
 * The words are the same in both consoles. A node is *not answering* while
 * the platform checks it, *down* once the outage is confirmed and *in
 * maintenance* when the platform team took it out of service. Nothing here
 * draws: the pages put these words in the kit's `StatusPill`, `Callout` and
 * `Facts`, and a test can import this module in Node.
 */
import { duration, toDate, when } from './staff-format.js';

/** The `code` of the 503 a call that needs the node answers with while the node does not. */
export const NODE_UNREACHABLE = 'node_unreachable';

/**
 * How often a page reads its own record again while the record's node is
 * down. That read comes from the database and never reaches the node, and it
 * is the one thing that says the node is back.
 */
export const OUTAGE_RECHECK_MS = 60_000;

const ALERTED = 'The platform team has been alerted.';
const NOT_ALERTED = 'The platform team has not been alerted yet.';
const FAILS = 'Power, the console and files fail until the node answers.';
const CONFIRMS = 'The platform confirms an outage after about two minutes.';

/** The record's `outage` block, or null while its node answers. */
export function outageOf(record) {
  const outage = record?.outage;
  return outage && typeof outage === 'object' ? outage : null;
}

/** Whether the outage is confirmed. This is the one flag a page gates on. */
export function outageActive(record) {
  return outageOf(record)?.active === true;
}

/** Whether the node has stopped answering and the platform is still checking it. */
export function outageChecking(record) {
  const outage = outageOf(record);
  return Boolean(outage) && outage.active !== true;
}

/** Whether a failed call says the node did not answer: the API's 503 with `code: "node_unreachable"`. */
export function isNodeUnreachable(err) {
  return Boolean(err) && err.code === NODE_UNREACHABLE;
}

const inMaintenance = (outage) => outage?.reason === 'maintenance';

/** The node's name off a fleet row or a server record; '' when neither names it. */
function nodeOf(record) {
  const name = record?.node_name || record?.infrastructure?.node_name;
  return name ? String(name) : '';
}

const subject = (node) => (node ? `Node ${node}` : 'The node');

/** "a", "a and b", "a, b and c". */
function words(list) {
  if (list.length < 2) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** "14m": how long the node has not answered, by the API's own `age_seconds` (the clock that dated `since`), else worked out from `since`. '' when the block dates nothing. */
function silentFor(outage, now) {
  const since = toDate(outage?.since);
  const seconds = outage?.age_seconds ?? (since ? Math.max(0, (now - since.getTime()) / 1000) : null);
  const text = seconds == null ? '' : duration(seconds);
  return text && text !== '—' ? text : '';
}

const sinceWhen = (outage) => (toDate(outage?.since) ? when(outage.since) : '');

/** "stopped answering 14m ago (21 Sep 2026, 10:46)", with whatever the block can date. */
function stopped(outage, now, { exact = true } = {}) {
  const rel = silentFor(outage, now);
  const at = exact ? sinceWhen(outage) : '';
  return `stopped answering${rel ? ` ${rel} ago` : ''}${at ? ` (${at})` : ''}`;
}

/**
 * The pill that says where the node stands: `{ status, label }` for the kit's
 * `StatusPill` (`status` picks the tone), or null while the node answers. A
 * node in maintenance is down too, in the amber of a planned state; the line
 * or the callout beside the pill says it is maintenance.
 */
export function outagePill(record) {
  const outage = outageOf(record);
  if (!outage) return null;
  if (outage.active !== true) return { status: 'pending', label: 'Node not answering' };
  return { status: inMaintenance(outage) ? 'maintenance' : 'failed', label: 'Node down' };
}

/** The outage in full, for a tooltip: which node, since when, and whether the platform team knows. '' while the node answers. */
export function outageSentence(record, now = Date.now()) {
  const outage = outageOf(record);
  if (!outage) return '';
  const who = subject(nodeOf(record));
  if (outage.active !== true) {
    const at = sinceWhen(outage);
    return `${who} ${at ? `has not answered since ${at}` : 'did not answer the last check'}. ${CONFIRMS}`;
  }
  if (inMaintenance(outage)) return `${who} is in maintenance and ${stopped(outage, now)}.`;
  return `${who} ${stopped(outage, now)}.${outage.team_notified === true ? ` ${ALERTED}` : ''}`;
}

/**
 * What the console says in place of its log while the node is down:
 * `{ title, body }`, or null while the node answers or is still being
 * checked. There is no Reconnect to offer: the socket looks again once a
 * minute by itself, and nothing a member presses brings a node back.
 */
export function outageConsole(record) {
  const reason = outageReason(record);
  if (!reason) return null;
  return { title: 'Console unavailable', body: `${reason}. The console opens again by itself when the node answers.` };
}

/**
 * "Node fra-03 is down": why an action that needs the node is off. '' while
 * the node answers or is still being checked, when nothing is switched off.
 */
export function outageReason(record) {
  const outage = outageOf(record);
  if (!outage || outage.active !== true) return '';
  return `${subject(nodeOf(record))} is ${inMaintenance(outage) ? 'in maintenance' : 'down'}`;
}

/**
 * A fleet row's Status cell: `{ active, pill, note, title }`, or null while
 * the node answers. A confirmed outage puts `pill` ("Node down") where the
 * power state would be, because nobody knows the server's state, with `note`
 * under it: "for 14m", or "in maintenance". The words are short because the
 * widest line sets the column's width, and the fleet table has none to
 * spare; `title` is the sentence in full. While the platform is still
 * checking, the power state stays and `note` is one quiet line.
 */
export function outageRow(record, now = Date.now()) {
  const outage = outageOf(record);
  if (!outage) return null;
  const title = outageSentence(record, now);
  if (outage.active !== true) return { active: false, pill: null, note: 'Node unreachable', title };
  const silent = silentFor(outage, now);
  const note = inMaintenance(outage) ? 'in maintenance' : silent ? `for ${silent}` : 'not answering';
  return { active: true, pill: outagePill(record), note, title };
}

/**
 * The server page's callout: `{ active, tone, title, body, quote }`, or null
 * while the node answers. `body` says since when, whether the platform team
 * has been alerted and what fails; `quote` is the sentence the customer is
 * shown, '' when the API sent none.
 */
export function outageNotice(record, now = Date.now()) {
  const outage = outageOf(record);
  if (!outage) return null;
  const who = subject(nodeOf(record));
  const message = typeof outage.message === 'string' ? outage.message.trim() : '';
  const quote = message ? `The customer is shown: “${message}”` : '';
  if (outage.active !== true) {
    const at = sinceWhen(outage);
    return {
      active: false,
      tone: 'warn',
      title: `${who} is not answering`,
      body: `${at ? `It has not answered since ${at}` : 'It did not answer the last check'}. ${CONFIRMS} Until it answers, power, the console and files can fail.`,
      quote,
    };
  }
  if (inMaintenance(outage)) {
    return {
      active: true,
      tone: 'warn',
      title: `${who} is in maintenance`,
      body: `The platform team is working on it. It ${stopped(outage, now)}. ${FAILS}`,
      quote,
    };
  }
  return {
    active: true,
    tone: 'danger',
    title: `${who} is down`,
    body: `It ${stopped(outage, now)}. ${outage.team_notified === true ? ALERTED : NOT_ALERTED} ${FAILS}`,
    quote,
  };
}

/**
 * The Servers list's callout for the rows on screen: `{ count, tone, title,
 * body }`, or null when no row is on a node whose outage is confirmed. It
 * says the platform team has been alerted only for the nodes the API says
 * so about.
 */
export function fleetOutage(rows, now = Date.now()) {
  const down = (Array.isArray(rows) ? rows : []).filter(outageActive);
  if (!down.length) return null;
  const nodes = new Map();
  for (const row of down) {
    const name = nodeOf(row);
    const node = nodes.get(name) || { name, outage: row.outage, notified: false };
    node.notified = node.notified || row.outage.team_notified === true;
    nodes.set(name, node);
  }
  const list = [...nodes.values()];
  const planned = list.every((node) => inMaintenance(node.outage));
  const count = down.length;
  const title = `${count} ${count === 1 ? 'server' : 'servers'} on this page ${count === 1 ? 'is' : 'are'} on a node that is ${planned ? 'in maintenance' : 'down'}`;
  let what;
  if (list.length === 1) {
    const [node] = list;
    const since = stopped(node.outage, now, { exact: false });
    what = inMaintenance(node.outage) ? `${subject(node.name)} is in maintenance and ${since}.` : `${subject(node.name)} ${since}.`;
  } else {
    const names = list.map((node) => node.name).filter(Boolean);
    what = `${names.length ? `Nodes ${words(names)}` : 'Their nodes'} are not answering.`;
  }
  const unplanned = list.filter((node) => !inMaintenance(node.outage));
  const told = unplanned.filter((node) => node.notified);
  const alert = !told.length ? ''
    : told.length === unplanned.length ? ALERTED
      : `The platform team has been alerted about ${words(told.map((node) => node.name || 'one of them'))}.`;
  return { count, tone: planned ? 'warn' : 'danger', title, body: [what, alert, FAILS].filter(Boolean).join(' ') };
}
