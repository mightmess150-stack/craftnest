/**
 * Settings › Marketing › Ad spend: the ad accounts Coritan reads, and spend
 * typed in for a channel that has no connection.
 *
 * `GET staff/marketing/ads` answers the five platforms (`platforms`, each with
 * a status), every ad account a sign-in found (`connections`), the last 30
 * days of spend per currency (`summary`) and the lists the forms need
 * (`manual_channels`, `picked_limit`, `read`). Connect posts
 * `{platform}/connect` and sends the window to the platform's own page, which
 * returns to `/staff/settings?tab=marketing` with `ads=connected` or
 * `ads=error` in the address; the section reads that once and clears it. The
 * picker saves the whole list of picked accounts to `{platform}/accounts`.
 * Manual spend is `spend/manual`. An ads route puts `{ error, message }` in
 * `detail`, so a refusal reads through `describe`. Return on ad spend is in
 * Analytics, not here.
 *
 * The model between the "the model" and "end of the model" comments is plain
 * functions that `tests/test_staff_marketing_panels_ui.py` runs in Node.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { SkeletonRows } from './skeleton.js';
import { can } from '../lib/staff-view.js';
import {
  Button, Callout, Checkbox, DataTable, EmptyState, Field, IconButton, LoadError, Menu, Panel, PickField, RowSub, RowTitle, StaffSection, StatusPill,
  TextInput, ago, dateOnly, describe, humanize, money, needsRole, num, useStaffConfirm, when,
} from './staff-ui.js';

const html = htm.bind(h);

const PATH = 'staff/marketing/ads';
const GUIDE = 'https://www.coritan.com/docs/organizations/ad-spend/';
const RETURN_PATH = '/staff/settings?tab=marketing';
const MANUAL_PAGE = 10;

// --- the model: plain functions, run in Node by tests/test_staff_marketing_panels_ui.py ---

export const STATUS_LABELS = {
  connected: 'Connected', reauth: 'Sign in again', failing: 'Failing', pending: 'Pick accounts', not_connected: 'Not connected', not_configured: 'Not set up',
};

export const statusLabel = (status) => STATUS_LABELS[status] || humanize(status);

export const textOf = (value, fallback = '') => (typeof value === 'string' && value.trim() ? value : fallback);

/** The digits after the point a currency has, 2 for USD and 0 for JPY. */
export function minorDigits(code) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: String(code).toUpperCase() }).resolvedOptions().maximumFractionDigits;
  } catch {
    return 2;
  }
}

/** An amount in a currency's smallest unit as the console writes money: 120418 USD is "$1,204.18". */
export function minorMoney(minor, code) {
  const n = Number(minor);
  if (minor == null || minor === '' || !Number.isFinite(n)) return '—';
  return money(n / 10 ** minorDigits(code), code);
}

/** One amount per currency, joined by ` + `, never added across currencies. */
export function spendText(list) {
  const rows = (Array.isArray(list) ? list : []).filter((r) => r && typeof r === 'object' && Number.isFinite(Number(r.cost_minor)));
  return rows.map((r) => minorMoney(r.cost_minor, r.currency)).join(' + ');
}

/**
 * Whole minor units for an amount typed in major units ("1,250.50" with 2 digits is 125050), or null when it is
 * not an amount, has more decimals than the currency or is past what the API takes (10 trillion minor units).
 */
export function toMinor(text, digits) {
  const value = String(text ?? '').trim().replace(/,/g, '');
  const found = /^(\d*)(?:\.(\d*))?$/.exec(value);
  if (!found || (!found[1] && !found[2])) return null;
  const whole = found[1] || '0';
  const fraction = found[2] || '';
  if (fraction.length > digits) return null;
  const minor = Number(`${whole}${fraction.padEnd(digits, '0')}`);
  return Number.isSafeInteger(minor) && minor <= 10 ** 13 ? minor : null;
}

/** "in about 1 hour", from the seconds a 429 asks for. */
export function waitText(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return 'later';
  if (s < 90) return 'in about a minute';
  const minutes = Math.round(s / 60);
  if (minutes < 60) return `in about ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return `in about ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

export const emptyForm = (currency = 'USD') => ({ channel: '', label: '', currency, amount: '', starts_on: '', ends_on: '' });

const day = (text) => (/^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : NaN);

/** What is wrong with the manual spend form before it is sent, by control. The API checks the same rules and the future limit. */
export function manualProblems(form) {
  const out = {};
  if (!textOf(form.channel)) out.channel = 'Choose a channel.';
  const label = String(form.label || '').split(/\s+/).filter(Boolean).join(' ');
  if (!label) out.label = 'Say what the spend was for.';
  else if (label.length > 120) out.label = 'Use 120 characters or fewer.';
  const currency = String(form.currency || '').trim();
  if (!/^[A-Za-z]{3}$/.test(currency)) out.currency = 'Use a three letter currency code such as USD.';
  const digits = out.currency ? 2 : minorDigits(currency);
  const minor = toMinor(form.amount, digits);
  if (!String(form.amount || '').trim()) out.amount = 'Enter the amount.';
  else if (minor === null) {
    const shape = digits === 0 ? 'a whole number' : `a number with at most ${digits} decimal ${digits === 1 ? 'place' : 'places'}`;
    out.amount = out.currency ? 'Enter the amount as a number.' : `Enter the amount as ${shape}.`;
  }
  else if (minor <= 0) out.amount = 'The amount must be above zero.';
  const from = day(form.starts_on);
  const to = day(form.ends_on);
  if (Number.isNaN(from)) out.starts_on = 'Choose the first day.';
  if (Number.isNaN(to)) out.ends_on = 'Choose the last day.';
  else if (!Number.isNaN(from) && from > to) out.ends_on = 'The last day cannot come before the first day.';
  else if (!Number.isNaN(from) && (to - from) / 86400000 + 1 > 400) out.ends_on = 'One entry covers at most 400 days.';
  return out;
}

/** What the add button posts: the amount in the currency's smallest unit. */
export function manualBody(form) {
  const currency = String(form.currency).trim().toUpperCase();
  return {
    channel: form.channel,
    label: String(form.label).split(/\s+/).filter(Boolean).join(' '),
    currency,
    amount_minor: toMinor(form.amount, minorDigits(currency)),
    starts_on: form.starts_on,
    ends_on: form.ends_on,
  };
}

const MANUAL_FIELDS = { channel: 'channel', channel_connected: 'channel', already_imported: 'channel', label: 'label', currency: 'currency', amount: 'amount', dates: 'ends_on', range: 'ends_on' };

/** The manual spend control an API refusal belongs to, from its `error` word, or null for a refusal about the whole form. */
export function manualFieldOf(err) {
  const word = err?.detail && typeof err.detail === 'object' ? err.detail.error : null;
  return MANUAL_FIELDS[word] || null;
}

/** The refusal's `error` word (`rate_limited`, `reauth`, `not_picked`), or ''. */
export const wordOf = (err) => (err?.detail && typeof err.detail === 'object' && typeof err.detail.error === 'string' ? err.detail.error : '');

/**
 * What the address says after a sign-in: `ads=connected` or `ads=error`, with `platform`, `accounts` and `message`.
 * Null when it says nothing about ads.
 */
export function noticeOf(search) {
  const params = new URLSearchParams(search || '');
  const word = params.get('ads');
  if (word !== 'connected' && word !== 'error') return null;
  const raw = params.get('accounts');
  const accounts = raw === null || raw.trim() === '' ? NaN : Number(raw);
  return { ok: word === 'connected', platform: params.get('platform') || '', accounts: Number.isFinite(accounts) ? accounts : null, message: (params.get('message') || '').slice(0, 200) };
}

/** The address without the words a sign-in added, so a reload does not say it again. */
export function withoutNotice(search) {
  const params = new URLSearchParams(search || '');
  ['ads', 'platform', 'accounts', 'message'].forEach((key) => params.delete(key));
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** The sentence under a platform that needs a person: sign in again, failing, a sign-in ending soon. Empty when it needs nothing. */
export function platformNote(p) {
  if (p.status === 'not_configured') return 'Not set up on this platform yet. Ask Coritan support.';
  const left = p.warning && typeof p.warning === 'object' ? Number(p.warning.days_left) : NaN;
  if (p.status === 'reauth') return 'The sign-in ended. Nothing is read until you sign in again.';
  if (p.status === 'failing') return 'Reading is failing. Sync an account again, or sign in again if it keeps failing.';
  if (p.status === 'pending') return 'Signed in. Pick the accounts to read.';
  if (Number.isFinite(left)) return left <= 0 ? 'The sign-in ends today. Sign in again to keep reading.' : `The sign-in ends in ${left} ${left === 1 ? 'day' : 'days'}. Sign in again to keep reading.`;
  return '';
}

/** The platforms as the table lists them, each with a usable shape. */
export function platformsOf(list) {
  return (Array.isArray(list) ? list : []).filter((p) => p && typeof p.platform === 'string' && p.platform).map((p) => ({
    ...p,
    label: textOf(p.label, humanize(p.platform)),
    status: textOf(p.status, 'not_connected'),
    accounts: Number(p.accounts) || 0,
    picked: Number(p.picked) || 0,
  }));
}

/** The currency to start the manual spend form in: the one with the most spend read, else USD. */
export function defaultCurrency(summary) {
  const totals = (Array.isArray(summary?.totals) ? summary.totals : []).filter((t) => t && /^[A-Za-z]{3}$/.test(String(t.currency)));
  const top = [...totals].sort((a, b) => (Number(b.cost_minor) || 0) - (Number(a.cost_minor) || 0))[0];
  return top ? String(top.currency).toUpperCase() : 'USD';
}

/** The account ids picked in a platform's list of connections. */
export const pickedIds = (connections) => connections.filter((c) => c.picked).map((c) => c.account_id);

// --- end of the model ---

const SIGN_IN_ICONS = { google: 'megaphone', meta: 'users', tiktok: 'smartphone', microsoft: 'monitor', reddit: 'message-circle' };

function cadenceText(read) {
  const wanted = ['every_minutes', 'recent_days', 'nightly_days', 'history_months'];
  if (!read || typeof read !== 'object' || !wanted.every((key) => Number.isFinite(Number(read[key])) && Number(read[key]) > 0)) {
    return 'We read each picked account on a schedule and keep the spend for each day.';
  }
  return `We read each picked account every ${num(read.every_minutes)} minutes (the last ${num(read.recent_days)} days) and once a night (the last ${num(read.nightly_days)} days). A new account also reads ${num(read.history_months)} months of history.`;
}

function accountMeta(conn) {
  const bits = [];
  if (conn.picked) bits.push(conn.last_sync_at ? html`<span key="read" title=${when(conn.last_sync_at)}>Last read ${ago(conn.last_sync_at)}</span>` : html`<span key="read">Not read yet</span>`);
  if (conn.picked) bits.push(html`<span key="history">${conn.backfilled_through ? `History read back to ${dateOnly(conn.backfilled_through)}` : 'History not read yet'}</span>`);
  if (conn.currency) bits.push(html`<span key="cur">${conn.currency}</span>`);
  const spend = spendText(conn.spend_30d);
  if (conn.picked) bits.push(html`<span key="spend">${spend ? `${spend} in 30 days` : 'No spend in 30 days'}</span>`);
  return bits;
}

/** One platform's ad accounts: tick the ones to read, save the whole list, sync or disconnect one. */
function AccountsPanel({ platform, connections, limit, canEdit, busy, onSave, onSync, onRemove, onConnect }) {
  const [picks, setPicks] = useState(() => pickedIds(connections));
  const seen = useRef(connections);
  useEffect(() => {
    if (seen.current === connections) return;
    seen.current = connections;
    setPicks(pickedIds(connections));
  }, [connections]);

  const saved = pickedIds(connections);
  const dirty = picks.length !== saved.length || picks.some((id) => !saved.includes(id));
  const full = picks.length >= limit;
  const reason = canEdit ? '' : needsRole('admin');
  const toggle = (id, on) => setPicks((now) => (on ? [...now, id] : now.filter((x) => x !== id)));
  const submit = (e) => {
    e.preventDefault();
    if (canEdit && dirty && !busy) onSave(platform, picks);
  };

  return html`
    <form class="mcsh-staff-ads__card" noValidate onSubmit=${submit}>
      <${Panel} id=${`ads-${platform.platform}`} icon=${SIGN_IN_ICONS[platform.platform] || 'megaphone'} title=${`${platform.label} accounts`}
        subtitle="Pick the accounts that belong to this brand."
        help="A sign-in to a manager account can list accounts that are not yours. Pick only the ones that belong to this brand."
        action=${html`<${StatusPill} status=${platform.status} label=${statusLabel(platform.status)} size="sm" />`}
        footer=${html`
          <span class=${`mcsh-staff-ads__count${dirty ? ' is-dirty' : ''}`}>${picks.length} of ${limit} accounts picked${dirty ? ' · Unsaved changes' : ''}</span>
          ${dirty && html`<${Button} size="sm" variant="ghost" onClick=${() => setPicks(saved)} disabled=${busy === `save:${platform.platform}`}>Discard<//>`}
          ${dirty && html`<${Button} type="submit" size="sm" variant="accent" icon="save" loading=${busy === `save:${platform.platform}`} disabledReason=${reason}>Save accounts<//>`}
        `}
      >
        ${platformNote(platform) && platform.status !== 'pending' && html`
          <${Callout} tone=${platform.status === 'failing' ? 'danger' : 'warn'} compact
            actions=${platform.status !== 'failing' && html`<${Button} size="sm" variant="outline" icon="link" disabled=${Boolean(busy)} disabledReason=${reason} onClick=${() => onConnect(platform)}>Reconnect<//>`}>
            ${platformNote(platform)}
          <//>
        `}
        <ul class="mcsh-staff-ads__accounts">
          ${connections.map((conn) => {
            const ticked = picks.includes(conn.account_id);
            const meta = accountMeta(conn);
            return html`
              <li key=${conn.id} class="mcsh-staff-ads__account">
                <div class="mcsh-staff-ads__account-main">
                  <${Checkbox} checked=${ticked} disabled=${!canEdit || (full && !ticked)} onChange=${(on) => toggle(conn.account_id, on)}
                    label=${html`<span class="mcsh-staff-ads__account-name">${textOf(conn.account_name, conn.account_id)}</span><span class="mcsh-staff-ads__account-id">${conn.account_id}</span>`} />
                  ${conn.picked && html`<${StatusPill} status=${conn.status} label=${statusLabel(conn.status)} size="sm" />`}
                </div>
                ${meta.length > 0 && html`<div class="mcsh-staff-ads__account-meta">${meta}</div>`}
                ${conn.last_error && html`<p class="mcsh-staff-ads__error">${conn.last_error}</p>`}
                <div class="mcsh-staff-ads__account-actions">
                  ${conn.picked && html`
                    <${Button} size="sm" variant="outline" icon="refresh-cw" loading=${busy === `sync:${conn.id}`}
                      disabled=${Boolean(busy) || conn.status === 'reauth'}
                      disabledReason=${reason || (conn.status === 'reauth' ? 'Sign in again first.' : '')}
                      aria-label=${`Sync ${textOf(conn.account_name, conn.account_id)} now`} onClick=${() => onSync(conn)}>Sync now<//>
                  `}
                  <${Button} size="sm" variant="ghost" icon="trash" disabled=${Boolean(busy)} disabledReason=${reason}
                    aria-label=${`Disconnect ${textOf(conn.account_name, conn.account_id)}`} onClick=${() => onRemove(conn, platform)}>Disconnect…<//>
                </div>
              </li>
            `;
          })}
        </ul>
      <//>
    </form>
  `;
}

/** The manual spend form and the entries it made. */
function ManualPanel({ data, canEdit, list, onAdded, onRemoved, onPage }) {
  const channels = Array.isArray(data.manual_channels) ? data.manual_channels.filter((c) => c && c.channel) : [];
  const [form, setForm] = useState(() => emptyForm(defaultCurrency(data.summary)));
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState('');
  const formRef = useRef(null);
  const { confirm, modal } = useStaffConfirm();
  const reason = canEdit ? '' : needsRole('admin');

  const edit = (key, value) => {
    setForm((now) => ({ ...now, [key]: value }));
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
    setFormError('');
  };
  const focusProblem = () => requestAnimationFrame(() => formRef.current?.querySelector('[aria-invalid="true"]')?.focus());

  const submit = async (e) => {
    e.preventDefault();
    if (!canEdit || busy) return;
    const problems = manualProblems(form);
    setErrors(problems);
    setFormError('');
    if (Object.keys(problems).length) {
      focusProblem();
      return;
    }
    setBusy('add');
    try {
      const entry = await staffApi.post(`${PATH}/spend/manual`, manualBody(form));
      setForm((now) => emptyForm(now.currency));
      showToast(`${textOf(entry?.channel_label, 'Spend')} spend added`, 'success');
      onAdded();
    } catch (err) {
      const field = manualFieldOf(err);
      if (field) {
        setErrors({ [field]: describe(err) });
        focusProblem();
      } else if (err?.status === 422 || err?.status === 409) {
        setFormError(describe(err));
      } else {
        showToast(`Could not add the spend · ${describe(err)}`, 'error');
      }
    } finally {
      setBusy('');
    }
  };

  const remove = async (row) => {
    const amount = minorMoney(row.amount_minor, row.currency);
    const yes = await confirm({
      title: 'Remove this spend entry?',
      body: html`<p>${amount} for ${textOf(row.channel_label, row.channel)}, ${dateOnly(row.starts_on)} to ${dateOnly(row.ends_on)}. Reports stop counting it.</p>`,
      confirmLabel: 'Remove entry',
      danger: true,
      icon: 'trash',
    });
    if (!yes) return;
    setBusy(`remove:${row.id}`);
    try {
      await staffApi.delete(`${PATH}/spend/manual/${row.id}`);
      showToast(`${amount} for ${textOf(row.channel_label, row.channel)} removed`, 'success');
      onRemoved();
    } catch (err) {
      showToast(`Could not remove the spend entry · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const columns = [
    {
      key: 'channel', label: 'Channel',
      render: (row) => html`<${RowTitle}>${textOf(row.channel_label, row.channel)}<//><${RowSub}>${row.label}<//>`,
    },
    { key: 'amount', label: 'Amount', align: 'num', render: (row) => minorMoney(row.amount_minor, row.currency) },
    {
      key: 'days', label: 'Days',
      render: (row) => html`<span>${dateOnly(row.starts_on)} – ${dateOnly(row.ends_on)}</span><${RowSub}>${num(row.days)} ${Number(row.days) === 1 ? 'day' : 'days'}<//>`,
    },
    {
      key: 'status', label: 'In reports',
      render: (row) => (row.ignored
        ? html`<${StatusPill} status="skipped" label="Ignored" size="sm" /><${RowSub} title=${`${textOf(row.channel_label, row.channel)} is connected, so its spend is read from the platform and this entry is left out of reports.`}>${textOf(row.channel_label, row.channel)} is connected<//>`
        : html`<span class="mcsh-quiet">Counted</span>`),
    },
    {
      key: 'actions', label: '', interactive: true, shrink: true, srLabel: 'Remove',
      render: (row) => html`<${IconButton} icon="trash" label=${`Remove spend entry ${row.label}`} disabledReason=${reason} disabled=${Boolean(busy)} loading=${busy === `remove:${row.id}`} onClick=${() => remove(row)} />`,
    },
  ];

  return html`
    <${Panel} id="ads-manual" icon="wallet" title="Manual spend" subtitle="For a channel with no connection. Reports spread each amount evenly over its days." flush>
      <form ref=${formRef} class="mcsh-staff-ads__form" noValidate onSubmit=${submit}>
        <div class="mcsh-staff-ads__form-grid">
          <${PickField} label="Channel" value=${form.channel} error=${errors.channel} placeholder="Choose a channel" disabled=${!canEdit}
            options=${channels.map((c) => ({ value: c.channel, label: textOf(c.label, c.channel) }))} onChange=${(v) => edit('channel', v)} />
          <${Field} label="What it was for" error=${errors.label}>
            <${TextInput} value=${form.label} maxlength=${120} placeholder="Streamer sponsorship, September" disabled=${!canEdit} onChange=${(v) => edit('label', v)} />
          <//>
          <${Field} label="Currency" error=${errors.currency}>
            <${TextInput} mono value=${form.currency} maxlength=${3} placeholder="USD" autocomplete="off" spellcheck=${false} disabled=${!canEdit} onChange=${(v) => edit('currency', v.toUpperCase())} />
          <//>
          <${Field} label="Amount" error=${errors.amount} hint="The whole amount for the days below.">
            <${TextInput} mono inputmode="decimal" value=${form.amount} maxlength=${16} placeholder="1250.00" autocomplete="off" disabled=${!canEdit} onChange=${(v) => edit('amount', v)} />
          <//>
          <${Field} label="First day" error=${errors.starts_on}>
            <${TextInput} type="date" value=${form.starts_on} maxlength=${10} disabled=${!canEdit} onChange=${(v) => edit('starts_on', v)} />
          <//>
          <${Field} label="Last day" error=${errors.ends_on}>
            <${TextInput} type="date" value=${form.ends_on} maxlength=${10} disabled=${!canEdit} onChange=${(v) => edit('ends_on', v)} />
          <//>
        </div>
        ${formError && html`<${Callout} tone="danger" compact>${formError}<//>`}
        <div class="mcsh-staff-ads__form-foot">
          <${Button} type="submit" size="sm" variant="accent" icon="plus" loading=${busy === 'add'} disabledReason=${reason}>Add spend<//>
        </div>
      </form>
      <${DataTable} rows=${list.items} rowKey=${(row) => row.id} columns=${columns} stack=${true} loading=${list.loading}
        emptyIcon="wallet" emptyTitle="No manual spend yet" emptyBody="Add spend for a channel that has no connection, such as X or LinkedIn."
        pagination=${{ offset: list.offset, limit: MANUAL_PAGE, total: list.total, onPageChange: onPage }} />
      ${modal}
    <//>
  `;
}

function PlatformsPanel({ data, platforms, canEdit, busy, onConnect, onDisconnect, onPick }) {
  const reason = canEdit ? '' : needsRole('admin');
  const spend = spendText(data.summary?.totals);
  const columns = [
    {
      key: 'platform', label: 'Platform',
      render: (p) => html`<${RowTitle}>${p.label}<//>${p.sign_in && html`<${RowSub}>Signs in with ${p.sign_in}<//>`}`,
    },
    {
      key: 'status', label: 'Status',
      render: (p) => html`<${StatusPill} status=${p.status} label=${statusLabel(p.status)} size="sm" />${platformNote(p) && html`<${RowSub} class="mcsh-staff-ads__note">${platformNote(p)}<//>`}`,
    },
    { key: 'accounts', label: 'Accounts', render: (p) => (p.accounts ? `${num(p.picked)} of ${num(p.accounts)} read` : '—') },
    { key: 'read', label: 'Last read', render: (p) => (p.last_sync_at ? html`<span title=${when(p.last_sync_at)}>${ago(p.last_sync_at)}</span>` : '—') },
    {
      key: 'actions', label: '', interactive: true, shrink: true, srLabel: 'Actions',
      render: (p) => {
        const connected = p.accounts > 0;
        const off = p.status === 'not_configured';
        const asking = busy === `connect:${p.platform}`;
        const items = [
          p.status === 'pending' && { label: 'Reconnect', icon: 'link', onClick: () => onConnect(p), disabled: Boolean(busy) },
          connected && { label: 'Disconnect…', icon: 'trash', danger: true, onClick: () => onDisconnect(p), disabled: Boolean(busy) },
        ].filter(Boolean);
        const primary = p.status === 'pending'
          ? html`<${Button} size="sm" variant="outline" onClick=${() => onPick(p)}>Pick accounts<//>`
          : html`
            <${Button} size="sm" variant=${p.status === 'reauth' || !connected ? 'accent' : 'ghost'} icon="link" loading=${asking} disabled=${off || Boolean(busy)}
              disabledReason=${off ? 'Not set up on this platform yet. Ask Coritan support.' : reason} onClick=${() => onConnect(p)}>${connected ? 'Reconnect' : 'Connect'}<//>
          `;
        return html`
          <span class="mcsh-staff-ads__row-actions">
            ${primary}
            ${items.length > 0 && html`<${Menu} items=${items} ariaLabel=${`More actions for ${p.label}`} disabled=${Boolean(reason)} />`}
          </span>
        `;
      },
    },
  ];
  return html`
    <${Panel} id="ads-platforms" icon="activity" title="Platforms" subtitle=${spend ? `Spend read in the last 30 days: ${spend}` : 'No spend read in the last 30 days'} flush>
      <${DataTable} rows=${platforms} rowKey=${(p) => p.platform} columns=${columns} stack=${true}
        emptyIcon="megaphone" emptyTitle="No ad platforms" emptyBody="The server did not list any ad platforms." />
    <//>
  `;
}

function Notice({ notice, platforms, onDismiss }) {
  const found = platforms.find((p) => p.platform === notice.platform);
  const name = found ? found.label : (notice.platform ? humanize(notice.platform) : 'The platform');
  if (notice.ok) {
    return html`
      <${Callout} tone="accent" icon="check-circle" title=${name} actions=${html`<${Button} size="sm" variant="ghost" onClick=${onDismiss}>Dismiss<//>`}>
        ${notice.accounts === 0 ? 'Connected, but that sign-in has no ad accounts to read.' : 'Connected. Pick the accounts to read.'}
      <//>
    `;
  }
  return html`
    <${Callout} tone="danger" title=${`${name} did not connect`} actions=${html`<${Button} size="sm" variant="ghost" onClick=${onDismiss}>Dismiss<//>`}>
      ${notice.message || 'The sign-in did not go through. Try again.'}
    <//>
  `;
}

/**
 * The Ad spend section of Settings › Marketing. `me` is the signed-in member;
 * only an admin and above changes anything, and a member whom the API refuses
 * reads the lock sentence.
 */
export function AdsSection({ me }) {
  const [state, setState] = useState({ data: null, error: '', status: 0 });
  const [list, setList] = useState({ items: [], total: 0, offset: 0, loading: true });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(() => {
    if (typeof window === 'undefined') return null;
    const found = noticeOf(window.location.search);
    if (found) window.history.replaceState(window.history.state, '', `${window.location.pathname}${withoutNotice(window.location.search)}${window.location.hash}`);
    return found;
  });
  const root = useRef(null);
  const landed = useRef(false);
  const alive = useRef(true);
  const { confirm, modal } = useStaffConfirm();

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    const reset = (e) => { if (e.persisted) setBusy(''); };
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  const loadOverview = () => staffApi.get(PATH).then((data) => {
    if (alive.current) setState({ data, error: '', status: 0 });
  }).catch((err) => {
    if (alive.current) setState((now) => ({ data: now.data, error: describe(err), status: err?.status || 0 }));
  });
  const loadManual = (offset = list.offset) => staffApi.get(`${PATH}/spend/manual?limit=${MANUAL_PAGE}&offset=${offset}`).then((answer) => {
    if (alive.current) setList({ items: Array.isArray(answer?.items) ? answer.items : [], total: Number(answer?.total) || 0, offset, loading: false });
  }).catch(() => {
    if (alive.current) setList((now) => ({ ...now, loading: false }));
  });

  useEffect(() => {
    setState((now) => ({ ...now, error: '', status: 0 }));
    loadOverview();
    loadManual(0);
  }, [attempt]);

  const data = state.data;
  const platforms = data ? platformsOf(data.platforms) : [];
  const connections = data && Array.isArray(data.connections) ? data.connections.filter((c) => c && c.id != null) : [];
  const canEdit = Boolean(me) && can(me, 'admin');
  const limit = Number(data?.picked_limit) || 50;

  useEffect(() => {
    if (!data || !notice || landed.current) return;
    landed.current = true;
    root.current?.scrollIntoView({ block: 'start' });
  }, [data]);

  const connect = async (p) => {
    setBusy(`connect:${p.platform}`);
    try {
      const answer = await staffApi.post(`${PATH}/${p.platform}/connect`, { return_path: RETURN_PATH });
      const target = typeof answer?.authorization_url === 'string' ? new URL(answer.authorization_url, window.location.href) : null;
      if (target && (target.protocol === 'https:' || target.protocol === 'http:')) {
        window.location.assign(target.href);
        return;
      }
      showToast(`Could not connect ${p.label} · No sign-in address came back`, 'error');
    } catch (err) {
      showToast(`Could not connect ${p.label} · ${describe(err)}`, 'error');
    }
    setBusy('');
  };

  const disconnectAll = async (p) => {
    const mine = connections.filter((c) => c.platform === p.platform);
    const yes = await confirm({
      title: `Disconnect ${p.label}?`,
      body: html`<p>We stop reading ${mine.length === 1 ? textOf(mine[0].account_name, mine[0].account_id) : `its ${mine.length} accounts`} and delete the saved sign-in. Spend already read stays in your reports. Connect again to read it again.</p>`,
      confirmLabel: 'Disconnect',
      danger: true,
      icon: 'trash',
    });
    if (!yes) return;
    setBusy(`disconnect:${p.platform}`);
    let done = 0;
    try {
      for (const conn of mine) {
        await staffApi.delete(`${PATH}/connections/${conn.id}`);
        done += 1;
      }
      showToast(`${p.label} disconnected`, 'success');
    } catch (err) {
      showToast(`Could not disconnect ${p.label}${done ? ` after ${done} of ${mine.length} accounts` : ''} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
      loadOverview();
    }
  };

  const disconnectOne = async (conn, p) => {
    const name = textOf(conn.account_name, conn.account_id);
    const yes = await confirm({
      title: `Disconnect ${name}?`,
      body: html`<p>We stop reading ${name} and delete its saved sign-in. Spend already read stays in your reports. Connect ${p.label} again to read it again.</p>`,
      confirmLabel: 'Disconnect',
      danger: true,
      icon: 'trash',
    });
    if (!yes) return;
    setBusy(`remove:${conn.id}`);
    try {
      await staffApi.delete(`${PATH}/connections/${conn.id}`);
      showToast(`${name} disconnected`, 'success');
    } catch (err) {
      showToast(`Could not disconnect ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
      loadOverview();
    }
  };

  const saveAccounts = async (p, ids) => {
    setBusy(`save:${p.platform}`);
    try {
      const answer = await staffApi.post(`${PATH}/${p.platform}/accounts`, { account_ids: ids });
      const picked = Array.isArray(answer?.picked) ? answer.picked.length : 0;
      const dropped = Array.isArray(answer?.put_back) ? answer.put_back.length : 0;
      const parts = [];
      if (picked) parts.push(`reading ${picked} new ${picked === 1 ? 'account' : 'accounts'}`);
      if (dropped) parts.push(`stopped reading ${dropped} ${dropped === 1 ? 'account' : 'accounts'}`);
      showToast(`${p.label}: ${parts.length ? parts.join(', ') : 'accounts saved'}`, 'success');
      await loadOverview();
    } catch (err) {
      showToast(`Could not save the ${p.label} accounts · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const syncNow = async (conn) => {
    const name = textOf(conn.account_name, conn.account_id);
    setBusy(`sync:${conn.id}`);
    try {
      const answer = await staffApi.post(`${PATH}/connections/${conn.id}/sync`, {});
      showToast(answer?.already_queued ? `${name} is already waiting to be read` : `${name} queued to be read now`, 'success');
      setTimeout(() => { if (alive.current) loadOverview(); }, 4000);
    } catch (err) {
      if (err?.status === 429) showToast(`Could not read ${name} · ${describe(err)} Try again ${waitText(err?.detail?.retry_after_seconds)}.`, 'error');
      else showToast(`Could not read ${name} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const pick = (p) => document.getElementById(`ads-${p.platform}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });

  if (state.status === 403) {
    return html`
      <div class="mcsh-staff-ads" ref=${root}>
        <${StaffSection} icon="wallet" title="Ad spend" />
        <${EmptyState} icon="lock" title="Admins change these" body="Only an admin can read or change ad spend. Ask one of them for what you need." />
      </div>
    `;
  }
  if (state.status === 404) {
    return html`
      <div class="mcsh-staff-ads" ref=${root}>
        <${StaffSection} icon="wallet" title="Ad spend" />
        <${EmptyState} icon="wallet" title="Ad spend is not available on this server" body="The server did not answer with ad spend." />
      </div>
    `;
  }

  const withAccounts = platforms.filter((p) => connections.some((c) => c.platform === p.platform));
  return html`
    <div class="mcsh-staff-ads" ref=${root}>
      <${StaffSection} icon="wallet" title="Ad spend" description=${cadenceText(data?.read)}
        actions=${html`<${Button} size="sm" variant="ghost" icon="trending-up" href="/staff/insights">See return on ad spend<//>`} />
      ${notice && html`<${Notice} notice=${notice} platforms=${platforms} onDismiss=${() => setNotice(null)} />`}
      <${Callout} tone="info" icon="shield-check"
        actions=${html`<${Button} size="sm" variant="ghost" icon="external-link" href=${GUIDE} external>Read the guide<//>`}>
        Coritan only reads spend, clicks, impressions and conversions for each day, and never changes a campaign or a budget. A saved sign-in is encrypted and deleted when you disconnect.
      <//>
      ${data && !canEdit && html`<${Callout} tone="muted" icon="lock" compact>${needsRole('admin')} to change ad spend.<//>`}
      ${state.error && html`<${LoadError} message=${state.error} onRetry=${() => setAttempt((n) => n + 1)} />`}
      ${!data && !state.error && html`
        <div class="mcsh-staff-ads__stack" aria-busy="true">
          <${Panel}><${SkeletonRows} rows=${5} height="2.75rem" panel=${false} /><//>
          <${Panel}><${SkeletonRows} rows=${4} height="2.75rem" panel=${false} /><//>
        </div>
      `}
      ${data && html`
        <div class="mcsh-staff-ads__stack">
          <${PlatformsPanel} data=${data} platforms=${platforms} canEdit=${canEdit} busy=${busy} onConnect=${connect} onDisconnect=${disconnectAll} onPick=${pick} />
          ${withAccounts.map((p) => html`
            <${AccountsPanel} key=${p.platform} platform=${p} connections=${connections.filter((c) => c.platform === p.platform)} limit=${limit} canEdit=${canEdit} busy=${busy}
              onSave=${saveAccounts} onSync=${syncNow} onRemove=${disconnectOne} onConnect=${connect} />
          `)}
          <${ManualPanel} data=${data} canEdit=${canEdit} list=${list} onAdded=${() => loadManual(0)} onRemoved=${() => loadManual(list.offset)} onPage=${(offset) => loadManual(offset)} />
        </div>
      `}
      ${modal}
    </div>
  `;
}
