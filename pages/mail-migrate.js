/**
 * A whole cPanel account's mail moved into a Mail Hosting service.
 *
 * `MoveFromCpanelModal` signs in to the account, shows what each old mailbox,
 * forwarder and default address becomes here, starts the move, and then shows
 * the new mailboxes' passwords, which the API returns only this once.
 * `MailMigrations` follows each move on the Mailboxes tab until it is
 * finished. The tab loads this module when it opens, so the public plans page,
 * which shares `mail.js`, never fetches it.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { showToast } from '../components/toast.js';
import { Alert, Field, Modal, Spinner, StatusPill, useConfirm } from '../components/ui.js';
import { OverlayCancel, useOverlay } from '../components/presence.js';
import { dateTime, relative, shortDate } from '../lib/format.js';
import { mailApi, fmtBytes, nextTryTime } from '../lib/mail-api.js';

const html = htm.bind(h);
const t = useT('account');
const tc = useT('common');

/** What discovery says an old mailbox becomes when it can move. */
const MOVABLE = ['new', 'exists'];
const UNDER_WAY = ['queued', 'running'];
const GB = 1024 ** 3;
/** The smallest quota the API gives a new mailbox. */
const MIN_QUOTA = 100 * 1024 ** 2;
/** Each import state's pill colour, as a status word `StatusPill` knows. */
const IMPORT_TONE = { done: 'active', queued: 'starting', running: 'starting', paused: 'pending', failed: 'failed' };
/** The English of `mail.import.status.*`, shown until the locale has loaded. */
const IMPORT_WORDS = { queued: 'Waiting', running: 'Importing', paused: 'Paused', done: 'Done', failed: 'Stopped', cancelled: 'Cancelled' };

const domainOf = (address) => String(address || '').split('@')[1] || '';
const count = (v) => Number(v || 0).toLocaleString();

/*
 * Why an old mailbox, forwarder or default address cannot move as it is, in
 * the reader's language. Each reason is keyed by the state discovery gives,
 * as the import presets' help is keyed by preset; the API's English stands in
 * for a state these do not know yet.
 */
function mailboxNote(row) {
  if (!row.note) return '';
  const key = row.login_suspended && MOVABLE.includes(row.state) ? 'suspended' : row.state === 'exists' ? 'smallQuota' : row.state;
  return t(`mail.migrate.notes.${key}`, { defaultValue: row.note, domain: domainOf(row.address) });
}

function forwarderNote(f) {
  const key = f.state === 'alias' ? (f.note ? 'otherTargets' : '') : f.state;
  return key ? t(`mail.migrate.forwarderNotes.${key}`, { defaultValue: f.note || '', domain: domainOf(f.address) }) : '';
}

function catchAllNote(c) {
  if (c.state === 'domain_not_ready') return t('mail.migrate.catchAllNotes.domain_not_ready', { defaultValue: c.note || '', domain: c.domain });
  if (c.state !== 'unsupported') return c.note || '';
  return String(c.value || '').includes(':blackhole:')
    ? t('mail.migrate.catchAllNotes.blackhole', { defaultValue: c.note || '' })
    : t('mail.migrate.catchAllNotes.oneMailbox', { defaultValue: c.note || '' });
}

function autoresponderNote() {
  return t('mail.migrate.autoresponderNote', { defaultValue: 'Set the automatic reply again in webmail, under Settings, Out of office.' });
}

/** A reason something did not move, read against what discovery said about it when that is still at hand. */
function movedNote(item, found) {
  if (item.kind === 'autoresponder') return autoresponderNote();
  const f = item.kind === 'forwarder' && (found?.forwarders || []).find((x) => x.address === item.address);
  const c = item.kind === 'catch_all' && (found?.catch_all || []).find((x) => `*@${x.domain}` === item.address);
  // One that could become an alias stays behind only because a mailbox it sends to was not made.
  if ((f && f.state === 'alias') || (c && c.state === 'catch_all')) {
    return t('mail.migrate.targetNotMade', { defaultValue: 'A mailbox it sends to was not made here.' });
  }
  if (f && f.note === item.reason) return forwarderNote(f);
  if (c && c.note === item.reason) return catchAllNote(c);
  return item.reason || '';
}

/**
 * Why a mailbox the migration made or found brings no mail, or what to check
 * on it, from what discovery said and what was chosen. A reason that carries
 * the old server's or the engine's own words stays as the API wrote it.
 */
function recordNote(box, row, reset) {
  if (!box.note) return '';
  if (!row || (row.state === 'new' && !box.created)) return box.note;
  if (box.read === 'none' && row.login_suspended) return t('mail.migrate.notes.suspended', { defaultValue: box.note });
  if (box.read === 'none' && !reset) return t('mail.migrate.notes.noPassword', { defaultValue: box.note });
  return box.note === row.note ? mailboxNote(row) : box.note;
}

function kindLabel(kind) {
  return {
    alias: t('mail.migrate.kinds.alias', { defaultValue: 'Alias' }),
    catch_all: t('mail.migrate.kinds.catchAll', { defaultValue: 'Catch-all' }),
    forwarder: t('mail.migrate.kinds.forwarder', { defaultValue: 'Forwarder' }),
    autoresponder: t('mail.migrate.kinds.autoresponder', { defaultValue: 'Automatic reply' }),
  }[kind] || '';
}

/** A size in GB as the reader writes numbers, for a quota field. */
function gbText(bytes) {
  const v = Number(bytes || 0) / GB;
  return v ? Number(v.toFixed(2)).toLocaleString(undefined, { maximumFractionDigits: 2, useGrouping: false }) : '';
}

function parseGb(text) {
  const v = Number(String(text || '').trim().replace(',', '.'));
  return Number.isFinite(v) && v > 0 ? Math.round(v * GB) : 0;
}

/** Every mailbox that can move starts chosen, a new one with the quota discovery suggests. */
function choicesFor(found, before = {}) {
  const picks = {};
  for (const r of found.mailboxes || []) {
    if (!MOVABLE.includes(r.state)) continue;
    picks[r.address] = before[r.address] || { on: true, quota: r.state === 'new' ? gbText(r.suggested_quota_bytes) : '', password: '' };
  }
  return picks;
}

/** What the choices add up to: the mailboxes chosen, the room they take, and what becomes an alias. */
function reckon(found, picks) {
  const rows = found.mailboxes || [];
  const byAddress = new Map(rows.map((r) => [r.address, r]));
  const chosen = rows.filter((r) => picks[r.address]?.on);
  // An untouched quota field sends nothing, so the API gives the exact size it suggested.
  const quotaOf = (r) => {
    const text = picks[r.address]?.quota ?? '';
    return text === gbText(r.suggested_quota_bytes) ? Number(r.suggested_quota_bytes || 0) : parseGb(text);
  };
  const made = chosen.filter((r) => r.state === 'new');
  const needed = made.reduce((sum, r) => sum + quotaOf(r), 0);
  const room = found.room || {};
  const left = room.mailboxes_left == null ? Infinity : Number(room.mailboxes_left);
  const storageLeft = room.storage_left_bytes == null ? null : Number(room.storage_left_bytes);
  // A destination that is not an old mailbox is a mailbox already here; an old one moves only if chosen.
  const moves = (address) => !byAddress.has(address) || Boolean(picks[address]?.on);
  const links = [
    ...(found.forwarders || []).filter((f) => f.state === 'alias')
      .map((f) => ({ kind: 'alias', from: 'forwarder', address: f.address, targets: f.targets || [], note: forwarderNote(f) })),
    ...(found.catch_all || []).filter((c) => c.state === 'catch_all' && c.target)
      .map((c) => ({ kind: 'catch_all', from: 'catch_all', address: `*@${c.domain}`, targets: [c.target], note: '' })),
  ];
  const leftOut = t('mail.migrate.targetLeftOut', { defaultValue: 'A mailbox it sends to is not in this move.' });
  return {
    rows,
    byAddress,
    chosen,
    made,
    needed,
    left,
    storageLeft,
    quotaOf,
    fits: made.length <= left && (storageLeft == null || needed <= storageLeft),
    badQuota: new Set(made.filter((r) => quotaOf(r) < MIN_QUOTA).map((r) => r.address)),
    blank: chosen.filter((r) => !r.login_suspended && !picks[r.address].password).map((r) => r.address),
    aliases: links.filter((l) => l.targets.every(moves)),
    staying: [
      ...(found.forwarders || []).filter((f) => f.state !== 'alias')
        .map((f) => ({ kind: 'forwarder', address: f.address, targets: f.targets || [], note: forwarderNote(f) })),
      ...(found.catch_all || []).filter((c) => c.state !== 'catch_all')
        .map((c) => ({ kind: 'catch_all', address: `*@${c.domain}`, targets: [], note: catchAllNote(c) })),
      ...links.filter((l) => !l.targets.every(moves)).map((l) => ({ ...l, kind: l.from, note: leftOut })),
      ...(found.autoresponders || []).map((a) => ({ kind: 'autoresponder', address: a, targets: [], note: autoresponderNote() })),
    ],
  };
}

function signInBody(source) {
  const secret = source.via === 'token' ? source.secret.trim() : source.secret;
  return { host: source.host.trim(), username: source.username.trim(), [source.via === 'token' ? 'token' : 'password']: secret };
}

function startBody(source, found, picks, opts) {
  return {
    ...signInBody(source),
    mailboxes: (found.mailboxes || []).filter((r) => picks[r.address]?.on).map((r) => {
      const pick = picks[r.address];
      const item = { address: r.address };
      if (pick.password && !r.login_suspended) item.password = pick.password;
      if (r.state === 'new' && pick.quota !== gbText(r.suggested_quota_bytes)) item.quota_bytes = parseGb(pick.quota);
      return item;
    }),
    reset_passwords: opts.reset,
    forwarders: true,
    catch_all: true,
    trash: opts.trash,
    spam: opts.spam,
  };
}

/** A refusal's sentence for the alert, and the reasons it gives per address for their rows. */
function explain(err) {
  const detail = err?.detail && typeof err.detail === 'object' && !Array.isArray(err.detail) ? err.detail : null;
  const list = Array.isArray(detail?.errors) ? detail.errors : [];
  const rows = {};
  const loose = [];
  for (const e of list) {
    const message = typeof e === 'string' ? e : e?.message;
    if (!message) continue;
    if (e?.address) rows[String(e.address).toLowerCase()] = message;
    else loose.push(message);
  }
  return { message: list.length && typeof detail.message === 'string' ? detail.message : formatApiError(err), loose, rows };
}

function passwordsCsv(keys) {
  const cell = (value) => `"${String(value).replace(/"/g, '""')}"`;
  const lines = [
    [t('mail.migrate.address', { defaultValue: 'Address' }), t('mail.migrate.newPassword', { defaultValue: 'New password' })],
    ...keys.map((k) => [k.address, k.password]),
  ];
  // The byte order mark tells a spreadsheet the file is UTF-8, so a translated header reads right.
  return `\uFEFF${lines.map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`;
}

function saveFile(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    showToast(tc('labels.clipboardBlocked', { defaultValue: 'Your browser blocked the clipboard' }), 'error');
    return false;
  }
}

/** Forwarders, default addresses and the like: each with where it sends mail, and why when it does not move. */
function Items({ title, items }) {
  if (!items.length) return null;
  return html`
    <section class="mcsh-mig-list">
      <h3>${title}</h3>
      <ul class="mcsh-mig-items">
        ${items.map((item, i) => html`
          <li key=${`${item.kind}-${item.address}-${i}`} class="mcsh-mig-item">
            <span class="mcsh-mig-item__line">
              ${kindLabel(item.kind) && html`<span class="mcsh-mig-item__kind">${kindLabel(item.kind)}</span>`}
              <span class="mcsh-mig-item__address">${item.address}</span>
              ${item.targets?.length > 0 && html`
                <${Icon} name="arrow-right" size=${12} class="mcsh-mig-item__arrow" />
                <span class="mcsh-sr-only">${t('mail.migrate.sendsTo', { defaultValue: 'sends to' })}</span>
                <span class="mcsh-mig-item__targets">${item.targets.join(', ')}</span>
              `}
            </span>
            ${item.note && html`<span class="mcsh-mig-item__note">${item.note}</span>`}
          </li>
        `)}
      </ul>
    </section>
  `;
}

/**
 * Move a cPanel account's mail here in three steps: sign in, choose what
 * moves, save the new passwords. Questions inside it are asked in its footer,
 * beside the button that raised them: a `useConfirm` question opened from a
 * `Modal` renders beneath it. Closing waits while a request is out, since the
 * start's answer holds passwords nothing can show again, and asks first while
 * those passwords are on screen unsaved.
 */
export function MoveFromCpanelModal({ id, onClose, onStarted }) {
  const [step, setStep] = useState('signin');
  const [source, setSource] = useState({ host: '', username: '', via: 'token', secret: '' });
  const [found, setFound] = useState(null);
  const [picks, setPicks] = useState({});
  const [opts, setOpts] = useState({ reset: true, trash: false, spam: false });
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState(null);
  const [rowErrors, setRowErrors] = useState({});
  const [asking, setAsking] = useState('');
  const [result, setResult] = useState(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState({});
  const { leaving, close } = useOverlay(onClose, { busy: Boolean(busy) });
  const hostRef = useRef(null);
  const headRef = useRef(null);
  const problemRef = useRef(null);
  const askRef = useRef(null);
  const primaryRef = useRef(null);
  const allRef = useRef(null);
  const opened = useRef(false);
  const asked = useRef('');

  const plan = found ? reckon(found, picks) : null;
  const movable = plan ? plan.rows.filter((r) => MOVABLE.includes(r.state)) : [];
  const allOn = movable.length > 0 && movable.every((r) => picks[r.address]?.on);
  const someOn = movable.some((r) => picks[r.address]?.on);
  const keys = result?.passwords || [];
  const unsaved = step === 'done' && keys.length > 0 && !saved && !keys.every((k) => copied[k.address]);
  const locked = busy === 'start';

  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      hostRef.current?.focus();
      return;
    }
    headRef.current?.focus();
  }, [step]);
  useEffect(() => { if (problem) problemRef.current?.focus(); }, [problem]);
  useEffect(() => {
    if (asking) askRef.current?.focus();
    else if (asked.current) primaryRef.current?.focus();
    asked.current = asking;
  }, [asking]);
  useEffect(() => { if (allRef.current) allRef.current.indeterminate = someOn && !allOn; });

  const requestClose = () => {
    if (busy) return;
    if (asking === 'reset') {
      setAsking('');
      return;
    }
    if (unsaved) {
      setAsking('leave');
      return;
    }
    close();
  };
  const field = (patch) => setSource((s) => ({ ...s, ...patch }));
  const pick = (address, patch) => setPicks((p) => ({ ...p, [address]: { ...p[address], ...patch } }));
  const pickAll = (on) => setPicks((p) => Object.fromEntries(Object.entries(p).map(([a, v]) => [a, { ...v, on }])));

  const canFind = Boolean(source.host.trim() && source.username.trim() && source.secret.trim()) && !busy;
  const find = async (e) => {
    e?.preventDefault();
    if (!canFind) return;
    setBusy('find');
    setProblem(null);
    try {
      const data = await mailApi.discoverMigration(id, signInBody(source));
      setFound(data);
      setPicks((before) => choicesFor(data, before));
      setRowErrors({});
      setStep('choose');
    } catch (err) {
      setProblem(explain(err));
    } finally {
      setBusy('');
    }
  };

  const canStart = Boolean(plan) && plan.chosen.length > 0 && plan.fits && plan.badQuota.size === 0 && !busy;
  const begin = async () => {
    setAsking('');
    setBusy('start');
    setProblem(null);
    setRowErrors({});
    try {
      const res = await mailApi.startMigration(id, startBody(source, found, picks, opts));
      setResult(res);
      setSource((s) => ({ ...s, secret: '' }));
      setPicks((p) => Object.fromEntries(Object.entries(p).map(([a, v]) => [a, { ...v, password: '' }])));
      setStep('done');
      onStarted?.(res);
    } catch (err) {
      const why = explain(err);
      setRowErrors(why.rows);
      setProblem(why);
    } finally {
      setBusy('');
    }
  };
  const start = () => {
    if (!canStart) return;
    if (opts.reset && plan.blank.length) {
      setAsking('reset');
      return;
    }
    begin();
  };
  const back = () => {
    setAsking('');
    setProblem(null);
    setStep('signin');
  };

  const copyOne = async (k) => {
    if (await copyText(k.password)) setCopied((c) => ({ ...c, [k.address]: true }));
  };
  const copyAll = async () => {
    if (!(await copyText(keys.map((k) => `${k.address}\t${k.password}`).join('\n')))) return;
    setSaved(true);
    showToast(t('mail.migrate.copiedAll', { defaultValue: 'Every address and password is on the clipboard' }));
  };
  const download = () => {
    const who = String(found?.source?.username || 'cpanel').replace(/[^\w.-]+/g, '_');
    saveFile(`cpanel-${who}-passwords.csv`, passwordsCsv(keys));
    setSaved(true);
  };

  const head = (n, title, lede) => html`
    <div class="mcsh-mig-step">
      <p class="mcsh-mig-step__kicker">${t('mail.migrate.step', { defaultValue: 'Step {{step}} of {{steps}}', step: n, steps: 3 })}</p>
      <h2 class="mcsh-mig-step__title" ref=${headRef} tabindex="-1">${title}</h2>
      ${lede && html`<p class="mcsh-mig-step__lede">${lede}</p>`}
    </div>
  `;
  const strays = plan
    ? Object.entries(rowErrors).filter(([a]) => !plan.rows.some((r) => r.address.toLowerCase() === a)).map(([a, m]) => `${a}: ${m}`)
    : [];
  const problemBox = problem && html`
    <div class="mcsh-mig-problem" ref=${problemRef} tabindex="-1" role="alert">
      <${Alert} tone="error">
        <p>${problem.message}</p>
        ${[...problem.loose, ...strays].length > 0 && html`<ul>${[...problem.loose, ...strays].map((m, i) => html`<li key=${i}>${m}</li>`)}</ul>`}
      <//>
    </div>
  `;
  const ask = (title, text, list) => html`
    <div class="mcsh-mig-ask" role="group" aria-labelledby="mcsh-mig-ask-title">
      <p class="mcsh-mig-ask__title" id="mcsh-mig-ask-title">${title}</p>
      <p>${text}</p>
      ${list?.length > 0 && html`<ul tabindex="0">${list.map((a) => html`<li key=${a}>${a}</li>`)}</ul>`}
    </div>
  `;

  let body;
  let footer;
  if (step === 'signin') {
    const token = source.via === 'token';
    const vias = [
      { id: 'token', name: t('mail.migrate.withToken', { defaultValue: 'API token' }), meta: t('mail.migrate.withTokenMeta', { defaultValue: 'Works with two-factor sign-in' }) },
      { id: 'password', name: t('mail.migrate.withPassword', { defaultValue: 'Password' }), meta: t('mail.migrate.withPasswordMeta', { defaultValue: 'For an account without two-factor sign-in' }) },
    ];
    body = html`
      ${head(1, t('mail.migrate.signInTitle', { defaultValue: 'Sign in to cPanel' }), t('mail.migrate.signInLede', { defaultValue: 'Sign in to the cPanel account your mail is on. We read its email accounts and forwarders, and change nothing until you start.' }))}
      ${problemBox}
      <form id="mcsh-mig-signin" class="mcsh-mig-form" onSubmit=${find}>
        <${Field} id="mcsh-mig-host" label=${t('mail.migrate.host', { defaultValue: 'cPanel host' })} hint=${t('mail.migrate.hostHint', { defaultValue: 'The address you open cPanel at, such as example.com:2083, or the server name your host gave you.' })}>
          <input id="mcsh-mig-host" ref=${hostRef} class="mcsh-input" maxlength="300" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck=${false} placeholder="cpanel.example.com" value=${source.host} onInput=${(e) => field({ host: e.target.value })} />
        <//>
        <${Field} id="mcsh-mig-user" label=${t('mail.import.username', { defaultValue: 'Username' })} hint=${t('mail.migrate.usernameHint', { defaultValue: 'Your cPanel username, the one cPanel shows as the current user.' })}>
          <input id="mcsh-mig-user" class="mcsh-input" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck=${false} value=${source.username} onInput=${(e) => field({ username: e.target.value })} />
        <//>
        <fieldset class="mcsh-mig-via">
          <legend class="mcsh-label">${t('mail.migrate.signInWith', { defaultValue: 'Sign in with' })}</legend>
          <div class="mcsh-choice-grid">
            ${vias.map((v) => html`
              <label key=${v.id} class="mcsh-choice">
                <input type="radio" name="mcsh-mig-via" value=${v.id} checked=${source.via === v.id} onChange=${() => field({ via: v.id, secret: '' })} />
                <span class="mcsh-choice__body">
                  <span class="mcsh-choice__name">${v.name}</span>
                  <span class="mcsh-choice__meta">${v.meta}</span>
                </span>
              </label>
            `)}
          </div>
        </fieldset>
        <${Field}
          id="mcsh-mig-secret"
          label=${token ? t('mail.migrate.withToken', { defaultValue: 'API token' }) : t('mail.migrate.passwordLabel', { defaultValue: 'cPanel password' })}
          hint=${token ? t('mail.migrate.tokenHint', { defaultValue: 'Make one in cPanel under Security, Manage API Tokens. We use it for this move only and do not keep it.' }) : t('mail.migrate.passwordHint', { defaultValue: 'We use it for this move only and do not keep it. An account with two-factor sign-in needs an API token.' })}
        >
          <input id="mcsh-mig-secret" class="mcsh-input" type="password" maxlength=${token ? 256 : 512} autocomplete="new-password" value=${source.secret} onInput=${(e) => field({ secret: e.target.value })} />
        <//>
      </form>
    `;
    footer = html`
      <${OverlayCancel} class="mcsh-btn mcsh-btn-ghost" disabled=${Boolean(busy)}>${tc('actions.cancel', { defaultValue: 'Cancel' })}<//>
      <button type="submit" form="mcsh-mig-signin" class="mcsh-btn mcsh-btn-accent" disabled=${!canFind}>
        ${busy === 'find' && html`<${Spinner} size=${14} />`}
        ${t('mail.migrate.find', { defaultValue: 'Find mailboxes' })}
      </button>
    `;
  } else if (step === 'choose') {
    const blocked = (found.domains || []).filter((d) => d.state !== 'ready').map((d) => d.domain);
    const boxRow = (r, i) => {
      const choice = picks[r.address];
      const can = MOVABLE.includes(r.state);
      const on = Boolean(choice?.on);
      const note = mailboxNote(r);
      const refusal = rowErrors[r.address.toLowerCase()];
      // A refusal that repeats discovery's note marks that note, in the reader's language, as the reason.
      const refused = refusal && refusal !== r.note ? refusal : '';
      const noteRefused = Boolean(refusal) && !refused;
      const quotaBad = on && plan.badQuota.has(r.address);
      const [tone, label] = r.state === 'new'
        ? ['accent', t('mail.migrate.badgeNew', { defaultValue: 'New mailbox' })]
        : r.state === 'exists'
          ? ['info', t('mail.migrate.badgeExists', { defaultValue: 'Already here' })]
          : ['danger', t('mail.migrate.badgeCannot', { defaultValue: 'Cannot move' })];
      return html`
        <li key=${r.address} class=${`mcsh-mig-box${can ? '' : ' is-blocked'}${can && !on ? ' is-off' : ''}`}>
          <div class="mcsh-mig-box__who">
            ${can
              ? html`<label class="mcsh-check mcsh-mig-box__pick"><input type="checkbox" checked=${on} disabled=${locked} onChange=${(e) => pick(r.address, { on: e.target.checked })} /><span class="mcsh-mig-box__address">${r.address}</span></label>`
              : html`<span class="mcsh-mig-box__pick"><${Icon} name="ban" size=${16} class="mcsh-mig-box__ban" /><span class="mcsh-mig-box__address">${r.address}</span></span>`}
            <span class="mcsh-mig-box__meta">
              <span class=${`mcsh-pill mcsh-pill--${tone}`}>${label}</span>
              <span>${t('mail.migrate.holds', { defaultValue: 'Holds {{size}}', size: fmtBytes(r.used_bytes) })}</span>
              ${r.state === 'exists' && html`<span>${t('mail.migrate.quotaHere', { defaultValue: 'Quota here {{size}}', size: fmtBytes(r.quota_bytes_here) })}</span>`}
            </span>
          </div>
          ${r.state === 'new' && html`
            <div class="mcsh-mig-box__quota">
              <label class="mcsh-mig-box__label" for=${`mcsh-mig-quota-${i}`}>${t('mail.migrate.quota', { defaultValue: 'Quota (GB)' })}<span class="mcsh-sr-only"> ${r.address}</span></label>
              <input id=${`mcsh-mig-quota-${i}`} class="mcsh-input" inputmode="decimal" maxlength="10" autocomplete="off" value=${choice.quota} disabled=${!on || locked} aria-invalid=${quotaBad ? 'true' : undefined} onInput=${(e) => pick(r.address, { quota: e.target.value })} />
            </div>
          `}
          ${can && !r.login_suspended && html`
            <div class=${`mcsh-mig-box__pw${r.state === 'new' ? '' : ' mcsh-mig-box__pw--wide'}`}>
              <label class="mcsh-mig-box__label" for=${`mcsh-mig-pw-${i}`}>${t('mail.migrate.currentPassword', { defaultValue: 'Current password' })}<span class="mcsh-sr-only"> ${r.address}</span></label>
              <input id=${`mcsh-mig-pw-${i}`} class="mcsh-input" type="password" maxlength="512" autocomplete="new-password" placeholder=${t('mail.migrate.optional', { defaultValue: 'Optional' })} value=${choice.password} disabled=${!on || locked} aria-invalid=${refusal ? 'true' : undefined} onInput=${(e) => pick(r.address, { password: e.target.value })} />
            </div>
          `}
          ${note && html`<p class=${`mcsh-mig-box__note${noteRefused ? ' is-error' : ''}`}>${note}</p>`}
          ${quotaBad && html`<p class="mcsh-mig-box__note is-error">${t('mail.migrate.quotaInvalid', { defaultValue: 'Give a quota of 0.1 GB or more.' })}</p>`}
          ${refused && html`<p class="mcsh-mig-box__note is-error">${refused}</p>`}
        </li>
      `;
    };
    const room = [
      t('mail.migrate.roomBoxes', { defaultValue: 'New mailboxes: {{boxes}}. The plan has room for {{left}} more.', boxes: count(plan.made.length), left: Number.isFinite(plan.left) ? count(plan.left) : '—' }),
      plan.storageLeft != null && plan.made.length > 0
        ? t('mail.migrate.roomStorage', { defaultValue: 'Their quotas: {{needed}}. The plan has {{left}} of storage left.', needed: fmtBytes(plan.needed), left: fmtBytes(plan.storageLeft) })
        : null,
    ].filter(Boolean);
    body = html`
      ${head(2, t('mail.migrate.chooseTitle', { defaultValue: 'Choose what moves' }), t('mail.migrate.chooseLede', { defaultValue: 'Tick the mailboxes to move. We make the new ones here and bring each one\'s mail in from the old server.' }))}
      <p class="mcsh-mig-source">
        <${Icon} name="server" size=${14} />
        <span>${t('mail.import.from', { defaultValue: '{{username}} on {{host}}', username: found.source?.username || source.username.trim(), host: found.source?.host || source.host.trim() })}</span>
      </p>
      ${problemBox}
      ${blocked.length > 0 && html`
        <${Alert} tone="info">
          ${t('mail.migrate.domainsFirst', { defaultValue: 'Some mailboxes can move only once their domain is on this service and proved yours: {{domains}}.', domains: blocked.join(', ') })}
          ${' '}<a href=${`/account/mail/${id}/domains`} onClick=${go(`/account/mail/${id}/domains`)}>${t('mail.migrate.openDomains', { defaultValue: 'Open the Domains tab' })}</a>
        <//>
      `}
      <div class="mcsh-mig-boxes">
        <div class="mcsh-mig-boxes__head">
          ${movable.length > 0
            ? html`<label class="mcsh-check mcsh-mig-box__pick"><input type="checkbox" ref=${allRef} checked=${allOn} disabled=${locked} onChange=${(e) => pickAll(e.target.checked)} /><span>${t('mail.migrate.allMailboxes', { defaultValue: 'Every mailbox that can move' })}</span></label>`
            : html`<span>${t('mail.migrate.mailbox', { defaultValue: 'Mailbox' })}</span>`}
          <span class="mcsh-mig-boxes__col" aria-hidden="true">${t('mail.migrate.quota', { defaultValue: 'Quota (GB)' })}</span>
          <span class="mcsh-mig-boxes__col" aria-hidden="true">${t('mail.migrate.currentPassword', { defaultValue: 'Current password' })}</span>
        </div>
        <ul class="mcsh-mig-boxes__list">${plan.rows.map(boxRow)}</ul>
      </div>
      <p class="mcsh-hint mcsh-mig-hint">${t('mail.migrate.currentPasswordHint', { defaultValue: 'With an old mailbox\'s current password, we read its mail and change nothing on the old server.' })}</p>
      <div class="mcsh-mig-options">
        <label class="mcsh-check">
          <input type="checkbox" checked=${opts.reset} disabled=${locked} onChange=${(e) => setOpts((o) => ({ ...o, reset: e.target.checked }))} />
          <span>
            <span class="mcsh-mig-options__name">${t('mail.migrate.resetPasswords', { defaultValue: 'Set a new password on old mailboxes left blank' })}</span>
            <span class="mcsh-hint">${opts.reset
              ? t('mail.migrate.resetHint', { defaultValue: 'We need it to read their mail. Mail apps signed in to the old server then ask for a password until you set them up here.' })
              : t('mail.migrate.noRead', { defaultValue: 'Mailboxes left blank move without their mail.' })}</span>
          </span>
        </label>
        <label class="mcsh-check">
          <input type="checkbox" checked=${opts.trash} disabled=${locked} onChange=${(e) => setOpts((o) => ({ ...o, trash: e.target.checked }))} />
          <span class="mcsh-mig-options__name">${t('mail.migrate.trash', { defaultValue: 'Also bring Trash' })}</span>
        </label>
        <label class="mcsh-check">
          <input type="checkbox" checked=${opts.spam} disabled=${locked} onChange=${(e) => setOpts((o) => ({ ...o, spam: e.target.checked }))} />
          <span class="mcsh-mig-options__name">${t('mail.migrate.spam', { defaultValue: 'Also bring Spam' })}</span>
        </label>
      </div>
      <${Items} title=${t('mail.migrate.aliasesTitle', { defaultValue: 'Aliases we make' })} items=${plan.aliases} />
      <${Items} title=${t('mail.migrate.notMovingTitle', { defaultValue: 'What does not move' })} items=${plan.staying} />
      <div class=${`mcsh-mig-room${plan.fits ? '' : ' is-full'}`}>${room.map((line) => html`<p key=${line}>${line}</p>`)}</div>
      ${!plan.fits && html`
        <${Alert} tone="warn">
          ${t('mail.migrate.noRoom', { defaultValue: 'The plan does not have room for this move. Leave some mailboxes out, lower their quotas or change the plan.' })}
          ${' '}<a href=${`/account/mail/${id}/plan`} onClick=${go(`/account/mail/${id}/plan`)}>${t('mail.planTab.changePlan', { defaultValue: 'Change plan' })}</a>
        <//>
      `}
      ${plan.chosen.length === 0 && html`<p class="mcsh-hint">${t('mail.migrate.nothingChosen', { defaultValue: 'Choose at least one mailbox to move.' })}</p>`}
    `;
    footer = asking === 'reset'
      ? html`
        ${ask(
          t('mail.migrate.resetConfirmTitle', { defaultValue: 'Set new passwords on the old server?' }),
          t('mail.migrate.resetConfirmBody', { defaultValue: 'We set a new password on these old mailboxes to read their mail. Mail apps signed in to them on the old server then ask for a password.' }),
          plan.blank,
        )}
        <button type="button" class="mcsh-btn mcsh-btn-ghost" ref=${askRef} onClick=${() => setAsking('')}>${tc('actions.cancel', { defaultValue: 'Cancel' })}</button>
        <button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${begin}>${t('mail.migrate.resetConfirm', { defaultValue: 'Set new passwords and start' })}</button>
      `
      : html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${Boolean(busy)} onClick=${back}>${tc('actions.back', { defaultValue: 'Back' })}</button>
        <button type="button" class="mcsh-btn mcsh-btn-accent" ref=${primaryRef} disabled=${!canStart} onClick=${start}>
          ${locked && html`<${Spinner} size=${14} />`}
          ${t('mail.migrate.start', { defaultValue: 'Start the migration' })}
        </button>
      `;
  } else {
    const boxes = result?.mailboxes || [];
    const reading = boxes.some((b) => b.read && b.read !== 'none');
    const toCheck = boxes.filter((b) => b.note).map((b) => ({
      kind: '',
      address: b.address,
      targets: [],
      note: recordNote(b, found?.mailboxes?.find((r) => r.address === b.address), opts.reset),
    }));
    const notMoved = (result?.not_moved || []).map((item) => ({ ...item, targets: [], note: movedNote(item, found) }));
    const startedLede = reading
      ? t('mail.migrate.startedLede', { defaultValue: 'Mail is coming into the mailboxes you chose.' })
      : t('mail.migrate.noMailLede', { defaultValue: 'No mail is coming in. Each mailbox below says why.' });
    body = html`
      ${keys.length
        ? head(3, t('mail.migrate.passwordsTitle', { defaultValue: 'Save the new passwords now' }), t('mail.migrate.passwordsLede', { defaultValue: 'We made these mailboxes with new passwords and show the passwords only this once. Copy them or download them before you close this.' }))
        : head(3, t('mail.migrate.startedTitle', { defaultValue: 'The migration has started' }), startedLede)}
      ${keys.length > 0 && html`
        <div class="mcsh-mig-tools">
          <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" onClick=${copyAll}><${Icon} name="copy" size=${14} />${t('mail.migrate.copyAll', { defaultValue: 'Copy all' })}</button>
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${download}><${Icon} name="download" size=${14} />${t('mail.migrate.downloadCsv', { defaultValue: 'Download CSV' })}</button>
        </div>
        <div class="mcsh-mig-keys">
          <div class="mcsh-mig-keys__head" aria-hidden="true">
            <span>${t('mail.migrate.address', { defaultValue: 'Address' })}</span>
            <span>${t('mail.migrate.newPassword', { defaultValue: 'New password' })}</span>
          </div>
          <ul class="mcsh-mig-keys__list">
            ${keys.map((k, i) => html`
              <li key=${k.address} class="mcsh-mig-key">
                <span class="mcsh-mig-key__address" id=${`mcsh-mig-key-${i}`}>${k.address}</span>
                <code class="mcsh-mig-key__password">${k.password}</code>
                <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" aria-describedby=${`mcsh-mig-key-${i}`} onClick=${() => copyOne(k)}>
                  <${Icon} name=${copied[k.address] ? 'check' : 'copy'} size=${14} />
                  <span>${copied[k.address] ? t('mail.migrate.copied', { defaultValue: 'Copied' }) : tc('actions.copy', { defaultValue: 'Copy' })}</span>
                </button>
              </li>
            `)}
          </ul>
        </div>
      `}
      <${Items} title=${t('mail.migrate.toCheck', { defaultValue: 'Mailboxes to check' })} items=${toCheck} />
      <${Items} title=${t('mail.migrate.notMoved', { defaultValue: 'What did not move' })} items=${notMoved} />
      ${reading && html`
        <p class="mcsh-hint">
          ${t('mail.migrate.followNote', { defaultValue: 'The import goes on with this closed. Follow it under Moving mail in on the Mailboxes tab.' })}
          ${result?.keeps_passwords && html`${' '}${t('mail.migrate.followSync', { defaultValue: 'Once your domain\'s MX records point here, choose Sync again there to bring in the mail that reached the old server in the meantime.' })}`}
        </p>
      `}
    `;
    footer = asking === 'leave'
      ? html`
        ${ask(
          t('mail.migrate.unsavedTitle', { defaultValue: 'Close without saving the passwords?' }),
          t('mail.migrate.unsavedBody', { defaultValue: 'We cannot show them again. You can still reset each mailbox\'s password later.' }),
        )}
        <button type="button" class="mcsh-btn mcsh-btn-ghost" ref=${askRef} onClick=${() => setAsking('')}>${t('mail.migrate.unsavedStay', { defaultValue: 'Go back' })}</button>
        <button type="button" class="mcsh-btn mcsh-btn-danger" onClick=${close}>${t('mail.migrate.unsavedClose', { defaultValue: 'Close without saving' })}</button>
      `
      : html`<button type="button" class="mcsh-btn mcsh-btn-accent" ref=${primaryRef} onClick=${requestClose}>${t('mail.migrate.done', { defaultValue: 'Done' })}</button>`;
  }

  return html`
    <${Modal} title=${t('mail.migrate.title', { defaultValue: 'Move from cPanel' })} onClose=${requestClose} leaving=${leaving} footer=${footer}>
      <div class=${`mcsh-mig${step === 'signin' ? '' : ' mcsh-mig--wide'}`}>${body}</div>
    <//>
  `;
}

/** One old mailbox in a migration: how far its import has got, and the pause or resume it takes. */
function MigrationBox({ box, acting, onSteer }) {
  const job = box.import;
  const status = job?.status || 'none';
  const label = status === 'none'
    ? t('mail.migrate.notImported', { defaultValue: 'Not imported' })
    : t(`mail.import.status.${status}`, { defaultValue: IMPORT_WORDS[status] || status });
  const counts = job
    ? [
      t('mail.import.imported', { defaultValue: '{{count}} imported', count: count(job.imported) }),
      job.duplicates ? t('mail.import.duplicates', { defaultValue: '{{count}} already there', count: count(job.duplicates) }) : null,
      job.failed ? t('mail.migrate.failedCount', { defaultValue: '{{count}} failed', count: count(job.failed) }) : null,
      status === 'running' && job.next_try_at ? t('mail.migrate.goesOnAt', { defaultValue: 'Goes on at {{time}}', time: nextTryTime(job.next_try_at) }) : null,
    ].filter(Boolean).join(' · ')
    : '';
  const stopped = status === 'failed' && job?.error;
  const note = stopped || box.note;
  const steering = Boolean(acting);
  return html`
    <li class="mcsh-prof-session mcsh-mail-mig__box">
      <span class="mcsh-prof-session__main mcsh-list-row__main">
        <span class="mcsh-prof-session__title">
          <span class="mcsh-mail-mig__address">${box.address}</span>
          <${StatusPill} status=${IMPORT_TONE[status] || 'none'} label=${label} />
        </span>
        ${counts && html`<span class="mcsh-prof-session__meta">${counts}</span>`}
        ${note && html`<span class=${`mcsh-mail-mig__note${stopped ? ' is-error' : ''}`}>${note}</span>`}
      </span>
      ${UNDER_WAY.includes(status) && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${steering} onClick=${() => onSteer(box, 'pause')}>${t('mail.import.pause', { defaultValue: 'Pause' })}</button>`}
      ${status === 'paused' && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${steering} onClick=${() => onSteer(box, 'resume')}>${t('mail.import.resume', { defaultValue: 'Resume' })}</button>`}
    </li>
  `;
}

function Migration({ migration: m, acting, onSteer, onSync, onFinish }) {
  // Open while it is under way; a finished one folds away until asked for.
  const [open] = useState(() => m.status === 'active');
  const boxes = m.mailboxes || [];
  const totals = m.totals || {};
  const src = m.source || {};
  const active = m.status === 'active';
  const steering = Boolean(acting);
  return html`
    <details class="mcsh-mail-mig" open=${open}>
      <summary>
        <${Icon} name="chevron-right" size=${16} class="mcsh-mail-mig__chev" />
        <span class="mcsh-mail-mig__title">${t('mail.migrate.from', { defaultValue: 'From cPanel: {{username}} on {{host}}', username: src.username || '—', host: src.host || '—' })}</span>
        <span class="mcsh-mail-mig__meta">${t('mail.migrate.progress', { defaultValue: '{{done}} of {{total}} mailboxes done, {{imported}} messages imported', done: count(totals.done), total: count(boxes.length), imported: count(totals.imported) })}</span>
        <span class="mcsh-mail-mig__meta mcsh-mail-mig__meta--quiet">
          <span title=${dateTime(m.created_at)}>${t('mail.migrate.started', { defaultValue: 'Started {{when}}', when: relative(m.created_at) })}</span>
          ${m.status === 'finished' && html`${' · '}<span title=${dateTime(m.finished_at)}>${t('mail.migrate.finishedOn', { defaultValue: 'Finished {{date}}', date: shortDate(m.finished_at) })}</span>`}
          ${m.status !== 'finished' && m.keeps_passwords && html`${' · '}<span>${t('mail.migrate.keepsUntil', { defaultValue: 'You can sync again until {{date}}.', date: shortDate(m.keep_until) })}</span>`}
        </span>
      </summary>
      <div class="mcsh-mail-mig__body">
        ${active && html`
          <div class="mcsh-mail-mig__actions">
            ${m.keeps_passwords && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${steering} onClick=${() => onSync(m)}><${Icon} name="refresh-cw" size=${14} />${t('mail.migrate.sync', { defaultValue: 'Sync again' })}</button>`}
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${steering} onClick=${() => onFinish(m)}>${t('mail.migrate.finish', { defaultValue: 'Finish…' })}</button>
          </div>
        `}
        <ul class="mcsh-prof-sessions">${boxes.map((b) => html`<${MigrationBox} key=${b.address} box=${b} acting=${acting} onSteer=${onSteer} />`)}</ul>
        <${Items} title=${t('mail.migrate.made', { defaultValue: 'Aliases made' })} items=${(m.made || []).map((x) => ({ ...x, note: '' }))} />
        <${Items} title=${t('mail.migrate.notMoved', { defaultValue: 'What did not move' })} items=${(m.not_moved || []).map((x) => ({ ...x, targets: [], note: movedNote(x, null) }))} />
      </div>
    </details>
  `;
}

/**
 * The service's moves from cPanel, newest first, each with every mailbox's
 * import. It asks again every five seconds while an import is under way, and
 * draws nothing until there is a move to follow.
 */
export function MailMigrations({ id, seq = 0 }) {
  const { confirm, modal } = useConfirm();
  const [items, setItems] = useState(null);
  const [acting, setActing] = useState('');
  const warned = useRef(false);
  const load = useCallback(
    () => mailApi.migrations(id)
      .then((r) => {
        warned.current = false;
        setItems(r?.items || []);
      })
      .catch((err) => {
        if (!warned.current) showToast(formatApiError(err), 'error');
        warned.current = true;
      }),
    [id],
  );
  useEffect(() => { load(); }, [load, seq]);
  const under = (items || []).some((m) => (m.mailboxes || []).some((b) => UNDER_WAY.includes(b.import?.status)));
  useEffect(() => {
    if (!under) return undefined;
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [under, load]);

  const run = async (key, call, done) => {
    setActing(key);
    try {
      await call();
      if (done) showToast(done);
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setActing('');
      load();
    }
  };
  const steer = (box, action) => run(`${box.import.id}/${action}`, () => mailApi.steerImport(id, box.account_id, box.import.id, action));
  const sync = async (m) => {
    const ok = await confirm({
      title: t('mail.migrate.syncTitle', { defaultValue: 'Bring in new mail from the old server?' }),
      body: t('mail.migrate.syncBody', { defaultValue: 'We read each old mailbox again and bring in what reached it since. We skip mail that is already here. Do this once your domain\'s MX records point here.' }),
      confirmLabel: t('mail.migrate.sync', { defaultValue: 'Sync again' }),
      cancelLabel: tc('actions.cancel', { defaultValue: 'Cancel' }),
      icon: 'refresh-cw',
    });
    if (ok) run(`${m.id}/sync`, () => mailApi.syncMigration(id, m.id), t('mail.migrate.synced', { defaultValue: 'The sync has started' }));
  };
  const finish = async (m) => {
    const ok = await confirm({
      title: t('mail.migrate.finishTitle', { defaultValue: 'Finish this migration?' }),
      body: [
        t('mail.migrate.finishBody', { defaultValue: 'We forget the old mailboxes\' passwords now, so you cannot sync this migration again. Imports under way go on to the end.' }),
        m.keep_until ? t('mail.migrate.finishBy', { defaultValue: 'Left alone, the migration finishes on its own on {{date}}.', date: shortDate(m.keep_until) }) : '',
      ].filter(Boolean).join(' '),
      confirmLabel: t('mail.migrate.finishConfirm', { defaultValue: 'Finish' }),
      cancelLabel: tc('actions.cancel', { defaultValue: 'Cancel' }),
    });
    if (ok) run(`${m.id}/finish`, () => mailApi.finishMigration(id, m.id), t('mail.migrate.finishedToast', { defaultValue: 'The migration is finished' }));
  };

  if (!items?.length) return modal;
  return html`
    <section class="mcsh-ips-card mcsh-mail-migs">
      <div class="mcsh-ips-card__head"><${Icon} name="inbox" size=${16} /><strong>${t('mail.migrate.sectionTitle', { defaultValue: 'Moving mail in' })}</strong></div>
      <ul class="mcsh-mail-migs__list">
        ${items.map((m) => html`<li key=${m.id}><${Migration} migration=${m} acting=${acting} onSteer=${steer} onSync=${sync} onFinish=${finish} /></li>`)}
      </ul>
      ${modal}
    </section>
  `;
}
