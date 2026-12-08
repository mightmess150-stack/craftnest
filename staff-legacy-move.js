/**
 * "Moved from the old site" on a customer's record: what the move from the
 * brand's previous website brought (the old account, the credit and how it was
 * reached, the saved cards, the sign-in providers), whether the old site has
 * confirmed it, the free servers that moved with it, and the alerts the old
 * site sent afterwards, which staff settle by hand. `move` is the hub's
 * `legacy_move`; the panel renders nothing when it is null, and for a hub
 * answer older than the field.
 *
 * Staff-only, English by decision (see tests/test_mcserverhost_i18n_sync.py).
 * The contract is `mcserverhost_frontend/STAFF_DESIGN.md`.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { can } from '../lib/staff-view.js';
import { showToast } from './toast.js';
import {
  Button, Callout, CopyText, DataTable, EMPTY, Facts, Link, Panel, RowSub, RowTitle, StatusPill,
  ago, customerHref, describe, humanize, money, num, useStaffConfirm, when,
} from './staff-ui.js';

const html = htm.bind(h);

/** How the move met this site: `legacy_move.account`. */
const ACCOUNT = {
  new: 'New account',
  placeholder: 'Claimed placeholder',
  merge_automatic: 'Merged automatically',
  merge_sign_in: 'Merged after sign-in',
};

/** An alert's kind in words, the pill tone it takes, and what it means when the old site sent no note. */
const KINDS = {
  late_money: { label: 'Late money', status: 'pending', about: 'Money reached the old account after the move.' },
  chargeback: { label: 'Chargeback', status: 'chargeback', about: 'The payer disputed a payment made on the old site.' },
  drift: { label: 'Balance changed after the lock', status: 'pending', about: 'The old balances changed after the move locked them.' },
  not_pending: { label: 'Old site already finished', status: 'info', about: 'The old site did not have this account waiting to move.' },
};

const SOURCES = { stripe: 'Stripe', paypal: 'PayPal', paynow: 'PayNow', crypto: 'Crypto', other: 'Other' };
const PROVIDERS = { discord: 'Discord', github: 'GitHub', google: 'Google', microsoft: 'Microsoft' };

/** What a refusal says when its `detail` carries a code and no message. */
const REFUSALS = {
  not_moved: 'This account did not move from the old site.',
  already_acknowledged: 'The old site has already confirmed this move.',
  link_off: 'The link to the old site is off.',
  old_site_unavailable: 'The old site did not confirm the move. Try again in a few minutes.',
  not_pending: 'The old site says this account is not waiting to finish a move. Check it there before you settle anything by hand.',
};

const PANEL_HELP = 'The customer moved this account from the old site. Their balances became wallet credit here, and the old site locked the old account. Once the old site confirms the move, it sets the old balances to zero.';
const ACCOUNT_HELP = 'A placeholder is the profile the forum import made for their old posts. A merge joined the move to the account here with the same email address: automatically when both sites had verified it, otherwise after they signed in here.';
const PROVIDERS_HELP = 'The ones they used on the old site. Their sign-in links moved with the account, so the same Discord, GitHub, Google or Microsoft account signs in here with no password. A provider the brand does not offer yet works once it does.';
const SKIPPED_HELP = 'The move never replaces a link another account holds, and never adds a second link for a provider. The customer can connect that provider again from their account settings. When the holder is named, an empty one is usually a second account the customer made by signing in with that provider before the move.';
const CARDS_HELP = 'We could not read their cards from Stripe when they moved, so none came across. They can add them again here.';
const DRIFT_HELP = 'How far the old balances were from what we credited, as the old site reported when it confirmed. A plus means the old site held more. Nothing here changed because of it, so settle it by hand.';

const TWO_FACTOR_NOTE = 'Used two-factor in the old panel. It did not move; suggest turning it on here.';

/** A move staff ran from the admin console: `Moved by staff in run #7`, or no number for a record that lacks one. */
function staffRun(runId) {
  const n = Number(runId);
  return Number.isInteger(n) && n > 0 ? `Moved by staff in run #${n}` : 'Moved by staff';
}

/** The alerts the table shows before "All". */
const FIRST_ALERTS = 5;

/** A decimal string as the old site held it, trimmed and grouped: "0.500000000" is "0.5". Null for zero and for anything that is not a number. */
function coins(value) {
  if (value == null || typeof value === 'boolean' || typeof value === 'object') return null;
  const text = String(value).trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) {
    const n = Number(text);
    if (!text || !Number.isFinite(n) || n === 0) return null;
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: 9 }).format(n);
  }
  const whole = m[2].replace(/^0+(?=\d)/, '');
  const frac = (m[3] || '').replace(/0+$/, '');
  if (!/[1-9]/.test(whole + frac)) return null;
  return `${m[1]}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac ? `.${frac}` : ''}`;
}

/** "A", "A and B", "A, B and C". */
function joinWords(words) {
  if (words.length < 2) return words[0] || '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The credit's working, one line per balance the old account held, and the currencies it came from. */
function creditParts(breakdown) {
  const b = breakdown && typeof breakdown === 'object' ? breakdown : {};
  const lines = [];
  const from = [];
  if (coins(b.usd)) {
    lines.push(`${money(b.usd)} from the USD balance`);
    from.push('USD');
  }
  for (const code of ['USDC', 'USDT']) {
    const held = coins(b[code.toLowerCase()]);
    if (!held) continue;
    lines.push(`${held} ${code} at face value: ${money(b[code.toLowerCase()])}`);
    from.push(code);
  }
  const sol = coins(b.sol);
  if (sol) {
    lines.push(coins(b.sol_rate) ? `${sol} SOL at ${money(b.sol_rate)}: ${money(b.sol_usd)}` : `${sol} SOL: ${money(b.sol_usd)}`);
    from.push('SOL');
  }
  return { lines, from };
}

/** The drift's non-zero parts, signed: "+$1.50 · -0.1 SOL". */
function driftText(drift) {
  const parts = [];
  const cents = Number(drift.usd_cents);
  if (drift.usd_cents != null && drift.usd_cents !== '' && Number.isFinite(cents) && cents !== 0) {
    parts.push(`${cents > 0 ? '+' : ''}${money(cents / 100)}`);
  }
  for (const code of ['USDC', 'USDT', 'SOL']) {
    const held = coins(drift[code.toLowerCase()]);
    if (held) parts.push(`${held.startsWith('-') ? '' : '+'}${held} ${code}`);
  }
  return parts.length ? parts.join(' · ') : 'No difference';
}

function providersValue(list) {
  const names = [...new Set((Array.isArray(list) ? list : [])
    .filter((p) => typeof p === 'string' && p.trim())
    .map((p) => PROVIDERS[p.trim().toLowerCase()] || humanize(p)))];
  return names.length ? joinWords(names) : html`<span class="mcsh-quiet">None</span>`;
}

/** What a link we did not move was left alone for, as a sentence about `name`. */
const SKIPPED_WORDS = {
  linked_elsewhere: (name) => `Another account here already uses this ${name} account.`,
  provider_already_connected: (name) => `This account already had a ${name} link.`,
  account_not_active: () => 'This account was closed or suspended, so no links were moved.',
};

/**
 * Who holds a `linked_elsewhere` link, with a link to that customer. `held_by_empty_account` is the
 * record's reading when the move ran: true means no payments, credit or servers and no move record,
 * so a provider sign-in probably made a second account for this person. Null when the record names
 * nobody, as on records from before the move did, and for any other reason.
 */
function holderNote(item) {
  const id = item.held_by_customer_id;
  if (item.reason !== 'linked_elsewhere' || !Number.isInteger(id) || id <= 0) return null;
  const about = item.held_by_empty_account === true
    ? ', which looked empty when the move ran: probably a second account made by signing in with this provider.'
    : item.held_by_empty_account === false ? ', which has activity of its own.' : '.';
  return html`<div class="mcsh-quiet">Held by <${Link} href=${customerHref(id)} class="mcsh-staff-link">customer #${id}<//>${about}</div>`;
}

/** One line per link the move left alone, from `connections_skipped`; null when there are none or the field is missing. */
function skippedValue(list) {
  const lines = (Array.isArray(list) ? list : [])
    .filter((item) => item && typeof item === 'object' && typeof item.reason === 'string')
    .map((item) => {
      const key = typeof item.provider === 'string' ? item.provider.trim().toLowerCase() : '';
      const name = PROVIDERS[key] || humanize(item.provider) || 'sign-in';
      const words = SKIPPED_WORDS[item.reason];
      return html`${words ? words(name) : `${name}: ${humanize(item.reason)}.`}${holderNote(item)}`;
    });
  return lines.length ? html`${lines.map((line, i) => html`<div key=${i}>${line}</div>`)}` : null;
}

function cardsValue(move) {
  const error = typeof move.cards_error === 'string' ? move.cards_error.trim() : '';
  const n = Number(move.cards);
  const count = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (count) return `${num(count)} moved`;
  if (error) return html`<span class="mcsh-staff-late">Could not read them from Stripe</span><${RowSub} title=${error}>${error}<//>`;
  return html`<span class="mcsh-quiet">None</span>`;
}

function alertAmount(alert) {
  const n = Number(alert.amount_cents);
  if (alert.amount_cents == null || alert.amount_cents === '' || !Number.isFinite(n)) return EMPTY;
  return money(n / 100, typeof alert.currency === 'string' && alert.currency.trim() ? alert.currency.trim() : 'USD');
}

function kindOf(alert) {
  return KINDS[alert.kind] || { label: humanize(alert.kind) || 'Alert', status: 'unknown', about: '' };
}

function sourceOf(alert) {
  return SOURCES[alert.source] || humanize(alert.source);
}

/** `when`, or null so `Facts` shows its quiet dash. */
function whenOrNull(value) {
  const text = when(value);
  return text === EMPTY ? null : text;
}

const ALERT_COLUMNS = [
  {
    key: 'kind',
    label: 'Alert',
    render: (a) => html`
      <${StatusPill} status=${kindOf(a).status} label=${kindOf(a).label} size="sm" />
      ${sourceOf(a) && html`<${RowSub}>${sourceOf(a)}<//>`}
    `,
  },
  {
    key: 'details',
    label: 'Details',
    fill: true,
    render: (a) => {
      const note = typeof a.note === 'string' ? a.note.trim() : '';
      const reference = typeof a.reference === 'string' ? a.reference.trim() : '';
      return html`
        ${note
          ? html`<span title=${note}>${note}</span>`
          : html`<span class="mcsh-quiet" title=${kindOf(a).about || undefined}>${kindOf(a).about || EMPTY}</span>`}
        ${reference && html`<${RowSub} mono=${true}><${CopyText} value=${reference} mono=${false} label="Copy reference" /><//>`}
      `;
    },
  },
  { key: 'amount', label: 'Amount', align: 'num', shrink: true, render: (a) => alertAmount(a) },
  { key: 'created_at', label: 'Reported', shrink: true, render: (a) => html`<span title=${when(a.created_at)}>${ago(a.created_at)}</span>` },
];

/** A moved server's status in words, and the kit status its pill takes the tone from. */
const SERVER_STATUS = {
  waiting: { label: 'Waiting', tone: 'waiting' },
  working: { label: 'Moving', tone: 'in_progress' },
  done: { label: 'Moved', tone: 'done' },
  failed: { label: 'Failed', tone: 'failed' },
  released: { label: 'Given back', tone: 'released' },
  cancelled: { label: 'Canceled', tone: 'cancelled' },
};

/** Where a moving server is: `phase`. */
const SERVER_PHASE = {
  creating: 'Creating the server',
  archiving: 'Packing on the old site',
  importing: 'Copying files',
  restoring: 'Restoring',
  verifying: 'Checking',
  backups: 'Copying backups',
  finishing: 'Finishing',
};

/** Why a server failed or was skipped: `reason`. */
const SERVER_REASON = {
  no_capacity: 'No node had room',
  create_failed: 'The server could not be created',
  archive_failed: 'The old site could not pack the server',
  download_failed: 'The copy from the old site failed',
  import_failed: 'The snapshot could not be stored',
  no_snapshot_storage: 'No snapshot storage in that location',
  restore_failed: 'The restore failed',
  verify_failed: 'The world was not found after the restore',
  complete_failed: 'The old site did not confirm the move',
  old_site_unavailable: 'The old site did not answer',
  not_moving: 'The old site no longer has it marked as moving',
  not_found: 'The old site no longer has the server',
  released_by_staff: 'Given back to the old site by staff',
};

const SERVERS_HELP = 'Free servers that moved with the account, newest move first. A moved server stays stopped until the customer starts it, and it has a snapshot named Moved from the old site that holds the server as it was.';

/** The hub's `legacy_move.servers`, as the rows the table shows; empty for a hub older than the field. */
function serverRows(list) {
  return (Array.isArray(list) ? list : []).filter((s) => s && typeof s === 'object');
}

function plural(n, one, many) {
  return `${num(n)} ${n === 1 ? one : many}`;
}

/** What the server is doing or why it stopped, under its status. */
function serverNote(server) {
  if (server.status === 'working') return SERVER_PHASE[server.phase] || humanize(server.phase) || '';
  if (server.reason) return SERVER_REASON[server.reason] || humanize(server.reason);
  return '';
}

function backupsValue(server) {
  const imported = Math.max(0, Math.floor(Number(server.backups_imported) || 0));
  const failed = Math.max(0, Math.floor(Number(server.backups_failed) || 0));
  return html`
    ${imported > 0 && html`<${RowSub}>${imported === 1 ? '1 old backup became a snapshot' : `${num(imported)} old backups became snapshots`}<//>`}
    ${failed > 0 && html`<${RowSub}>${plural(failed, 'old backup', 'old backups')} could not be copied<//>`}
  `;
}

const SERVER_COLUMNS = [
  {
    key: 'name',
    label: 'Server',
    fill: true,
    render: (s) => html`
      <${RowTitle} href=${s.new_server_uuid ? `/staff/servers/${s.new_server_uuid}` : undefined}>${s.name || EMPTY}<//>
      ${s.join_address && html`<${RowSub} mono=${true}><${CopyText} value=${s.join_address} label="Copy address" /><//>`}
      ${backupsValue(s)}
    `,
  },
  {
    key: 'status',
    label: 'Status',
    shrink: true,
    render: (s) => {
      const status = SERVER_STATUS[s.status] || { label: humanize(s.status) || EMPTY, tone: s.status };
      const note = serverNote(s);
      return html`
        <${StatusPill} status=${status.tone} label=${status.label} size="sm" />
        ${note && html`<${RowSub}>${note}<//>`}
      `;
    },
  },
  { key: 'finished_at', label: 'Finished', shrink: true, render: (s) => (s.finished_at ? html`<span title=${when(s.finished_at)}>${ago(s.finished_at)}</span>` : EMPTY) },
];

/**
 * The panel, plus the alerts under it when there are any. `me` decides the
 * retry (billing and above, as the route requires); `onChanged` reloads the
 * record after a retry, which may have added an alert whatever it answered.
 */
export function LegacyMovePanel({ customerId, customerName, move, me, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [allAlerts, setAllAlerts] = useState(false);
  const { confirm, modal } = useStaffConfirm();
  if (!move || typeof move !== 'object' || Array.isArray(move)) return null;

  const who = customerName || `customer #${customerId}`;
  const canRetry = can(me, 'billing');
  const servers = serverRows(move.servers);
  const alerts = (Array.isArray(move.alerts) ? move.alerts : []).filter((a) => a && typeof a === 'object');
  const shown = allAlerts ? alerts : alerts.slice(0, FIRST_ALERTS);
  const credit = creditParts(move.breakdown);
  const drift = move.drift && typeof move.drift === 'object' ? move.drift : null;
  const skipped = skippedValue(move.connections_skipped);
  const oldName = typeof move.old_username === 'string' && move.old_username.trim() ? move.old_username.trim() : null;
  const oldId = move.old_user_id == null || move.old_user_id === '' ? null : String(move.old_user_id);

  const retry = async () => {
    const ok = await confirm({
      title: `Ask the old site again to confirm the move for ${who}?`,
      body: html`<p>We send the old site what this move credited. When it confirms, it sets the old balances to zero and marks the old account as moved. The wallet here does not change.</p>`,
      confirmLabel: 'Retry confirmation',
      icon: 'refresh-cw',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const out = await staffApi.post(`staff/customers/${customerId}/legacy-move/complete`);
      if (out?.drift) showToast(`The old site confirmed the move for ${who} and reported a balance difference`, 'info');
      else showToast(`The old site confirmed the move for ${who}`);
    } catch (err) {
      const detail = err?.detail && typeof err.detail === 'object' ? err.detail : null;
      if (detail?.code === 'already_acknowledged') showToast(`The old site had already confirmed the move for ${who}`, 'info');
      else showToast(`Could not confirm the move for ${who} · ${detail && !detail.message && REFUSALS[detail.code] ? REFUSALS[detail.code] : describe(err)}`, 'error');
    } finally {
      setBusy(false);
      onChanged?.();
    }
  };

  const facts = [
    { label: 'Old username', value: oldName || html`<span class="mcsh-quiet">Removed when the account closed</span>`, copy: Boolean(oldName) },
    { label: 'Old user ID', value: oldId, mono: true, copy: Boolean(oldId) },
    { label: 'Moved', value: whenOrNull(move.moved_at) },
    { label: 'How it moved', value: ACCOUNT[move.account] || humanize(move.account) || null, help: ACCOUNT_HELP },
    move.mode === 'staff' && { label: 'Moved by', value: staffRun(move.run_id) },
    move.panel_two_factor === true && { label: 'Old panel security', value: TWO_FACTOR_NOTE },
    {
      label: 'Credited',
      value: html`<strong>${money(move.credited_usd, 'USD')}</strong>${credit.from.length ? html` <span class="mcsh-quiet mcsh-xs">· from ${joinWords(credit.from)}</span>` : ''}`,
      help: credit.lines.length ? html`We converted each balance when they moved and rounded the total to the cent:${credit.lines.map((line) => html`<br />${line}`)}` : undefined,
    },
    { label: 'Saved cards', value: cardsValue(move), help: move.cards_error && !(Number(move.cards) > 0) ? CARDS_HELP : undefined },
    { label: 'Sign-in providers', value: providersValue(move.providers), help: PROVIDERS_HELP },
    skipped && { label: 'Sign-in links left alone', value: skipped, help: SKIPPED_HELP },
    {
      label: 'Old site confirmed',
      value: move.acknowledged
        ? whenOrNull(move.acknowledged_at) || 'Yes'
        : html`<span class="mcsh-warn-text">Not yet</span>`,
    },
    drift && { label: 'Balance difference', value: driftText(drift), help: DRIFT_HELP },
  ];

  return html`
    <div class="mcsh-stack">
      <${Panel} icon="arrow-right-left" title="Moved from the old site" subtitle="What the old account brought with it" help=${PANEL_HELP}>
        ${!move.acknowledged && html`
          <${Callout} tone="warn" compact title="The old site has not confirmed this move"
            actions=${canRetry && html`<${Button} size="sm" icon="refresh-cw" loading=${busy} disabled=${busy} onClick=${retry}>Retry confirmation…<//>`}>
            Until it does, the old account stays locked there and keeps its balance.${canRetry ? '' : ' Staff with billing access can ask it again.'}
          <//>
        `}
        <${Facts} cols=${2} items=${facts} />
      <//>
      ${servers.length > 0 && html`
        <${Panel} icon="server" title="Servers moved from the old site" subtitle="Free servers that came with the account" help=${SERVERS_HELP} flush=${true}>
          <${DataTable} columns=${SERVER_COLUMNS} rows=${servers} rowKey=${(s, i) => `${s.new_server_uuid ?? s.name ?? 'server'}-${i}`} stack=${true} compact=${true} />
        <//>
      `}
      ${alerts.length > 0 && html`
        <${Panel} icon="alert-triangle" title="Alerts from the old site" flush=${true}
          subtitle="We did not credit or deduct anything for these. Settle each one by hand."
          action=${alerts.length > FIRST_ALERTS && html`
            <${Button} size="sm" variant="quiet" iconRight=${allAlerts ? 'chevron-up' : 'chevron-down'} onClick=${() => setAllAlerts((v) => !v)}>${allAlerts ? 'Show fewer' : `All ${alerts.length}`}<//>
          `}>
          <${DataTable} columns=${ALERT_COLUMNS} rows=${shown} rowKey=${(a, i) => `${a.id ?? 'alert'}-${i}`} stack=${true} compact=${true} />
        <//>
      `}
      ${modal}
    </div>
  `;
}
