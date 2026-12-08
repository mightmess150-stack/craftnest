/**
 * My account: the signed-in staff member's own settings, in one place.
 *
 * A list of sections on the left (a tab strip on a phone): Profile, Security,
 * Notifications, Appearance, Saved views and Linked account. Every setting
 * here belongs to the member and nobody else can read or change it, so a
 * read-only member has all of them. The few that need a higher role (the
 * email digest holds money figures) say so beside the control.
 *
 * Security holds the password, the second factor and its recovery codes, the
 * browsers remembered at sign-in (they skip the code until their days run
 * out) and the signed-in sessions. Notifications holds web push for this
 * browser and the kinds of event it is told of, and the email digest.
 * Changing the password ends every other session; the one you are in stays.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { browserName, forgetRememberedDevice, getRememberedDevice } from '../staff-auth.js';
import { showToast } from '../components/toast.js';
import { can, fetchMe, needsRole, roleLabel, useMe } from '../lib/staff-view.js';
import { Icon } from '../lib/icons.js';
import { navigate } from '../router.js';
import { CodeInput, MfaEnrol, RecoveryCodes, codeReady } from '../components/staff-mfa.js';
import { goSequences, openShortcutsHelp } from '../components/staff-shortcuts.js';
import { modKey } from '../components/staff-palette.js';
import { resetWelcome, welcomeDismissed } from '../components/staff-guide.js';
import { openAsYourself } from '../components/staff-ticket-requests.js';
import { PushError, disablePush, enablePush, forgetRememberedDevice as forgetPushDevice, useBrowserPush } from '../lib/staff-push.js';
import {
  Button,
  Callout,
  DataTable,
  Drawer,
  Facts,
  Field,
  HelpTip,
  Kbd,
  Link,
  LoadError,
  Menu,
  Panel,
  RowSub,
  Segmented,
  StaffGate,
  StaffModal,
  StaffPage,
  StaffWait,
  StatusPill,
  Tabs,
  TextInput,
  Toggle,
  ago,
  cx,
  dateOnly,
  describe,
  humanize,
  useDensity,
  useLoad,
  useStaffConfirm,
  useTab,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

/** "Could not change the password · Current password is wrong": the error toast, with the API's reason. */
const fail = (what, err) => showToast(`Could not ${what} · ${describe(err)}`, 'error');

const asList = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The shell's keys: the chords it binds everywhere, then `g` + the letter beside each page this member may open. */
function shortcutsFor(me) {
  return [
    { id: 'search', keys: [modKey(), 'K'], chord: true, label: 'Search pages and records' },
    { id: 'slash', keys: ['/'], label: "Focus the list's search, or open the search" },
    { id: 'help', keys: ['?'], label: 'Every shortcut and the console map' },
    { id: 'esc', keys: ['Esc'], label: 'Close a dialog, drawer or menu' },
    ...goSequences(me).map((s) => ({ id: s.href, keys: ['g', s.key], label: `Go to ${s.label}` })),
  ];
}

/** "Chrome on macOS" out of a user-agent string; the whole string is the tooltip. */
const clientName = (ua) => browserName(ua) || '—';

// --- Security ------------------------------------------------------------------------------------

/**
 * Two-factor: off → enrol (scan, confirm, save the codes); on → codes left,
 * regenerate against a code, turn off with password and code. Turning off is
 * refused by the API while the brand requires a factor of everyone.
 */
function TwoFactorPanel({ status, onChanged }) {
  const [mode, setMode] = useState('idle'); // idle | enrol | codes | regen | disable
  const [codes, setCodes] = useState(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const data = status.data;
  const on = Boolean(data?.enabled);
  const required = Boolean(data?.org_requires_mfa);

  const finishEnrol = (out) => {
    setCodes(out.recovery_codes || []);
    setMode('codes');
    onChanged();
  };

  const regenerate = async (e) => {
    e.preventDefault();
    if (!codeReady(code)) return;
    setBusy(true);
    try {
      const out = await staffApi.post('staff/auth/mfa/recovery-codes', { code: code.trim() });
      setCodes(out.recovery_codes || []);
      setCode('');
      setMode('codes');
      showToast('New recovery codes made; the old ones no longer work');
      onChanged();
    } catch (err) {
      fail('make new recovery codes', err);
    } finally {
      setBusy(false);
    }
  };

  const disable = async (e) => {
    e.preventDefault();
    if (!codeReady(code) || !password) return;
    setBusy(true);
    try {
      await staffApi.post('staff/auth/mfa/disable', { password, code: code.trim() });
      setCode('');
      setPassword('');
      setMode('idle');
      showToast('Two-factor is off; you sign in with your password alone');
      onChanged();
    } catch (err) {
      fail('turn off two-factor', err);
    } finally {
      setBusy(false);
    }
  };

  let body;
  if (status.loading && !data) {
    body = html`<div class="mcsh-skel mcsh-staff-stat__skel" aria-hidden="true"></div>`;
  } else if (mode === 'codes') {
    body = html`<${RecoveryCodes} codes=${codes || []} onDone=${() => { setCodes(null); setMode('idle'); }} />`;
  } else if (mode === 'enrol') {
    body = html`<${MfaEnrol} onEnabled=${finishEnrol} onCancel=${() => setMode('idle')} />`;
  } else if (mode === 'regen') {
    body = html`
      <form class="mcsh-stack" onSubmit=${regenerate}>
        <p class="mcsh-quiet mcsh-sm">Your current recovery codes stop working the moment new ones are made.</p>
        <${CodeInput} id="mfa-regen-code" value=${code} onChange=${setCode} disabled=${busy} />
        <div class="mcsh-staff-inline">
          <${Button} type="submit" variant="accent" size="sm" icon="refresh-cw" disabled=${!codeReady(code)} loading=${busy}>Make new codes<//>
          <${Button} size="sm" onClick=${() => { setMode('idle'); setCode(''); }} disabled=${busy}>Cancel<//>
        </div>
      </form>
    `;
  } else if (mode === 'disable') {
    body = html`
      <form class="mcsh-stack" onSubmit=${disable}>
        <${Callout} tone="warn" compact>Signing in goes back to a password alone. The step-up on money and server actions asks for your password instead of a code.<//>
        <${Field} label="Your password" id="mfa-off-pw">
          <${TextInput} type="password" autocomplete="current-password" maxlength="128" value=${password} onChange=${setPassword} disabled=${busy} />
        <//>
        <${CodeInput} id="mfa-off-code" value=${code} onChange=${setCode} disabled=${busy} autoFocus=${false} />
        <div class="mcsh-staff-inline">
          <${Button} type="submit" variant="danger" size="sm" icon="unlock" disabled=${!codeReady(code) || !password} loading=${busy}>Turn off two-factor<//>
          <${Button} size="sm" onClick=${() => { setMode('idle'); setCode(''); setPassword(''); }} disabled=${busy}>Cancel<//>
        </div>
      </form>
    `;
  } else if (on) {
    const left = Number(data.recovery_codes_left) || 0;
    body = html`
      <div class="mcsh-stack">
        <${Facts} cols=${2} items=${[
          { label: 'Status', value: html`<${StatusPill} status="active" label="On" />` },
          { label: 'Since', value: when(data.enabled_at) },
          { label: 'Recovery codes left', value: html`<strong class=${left <= 2 ? 'mcsh-staff-count--warn' : ''}>${left}</strong> of 10`, help: 'Each recovery code signs you in once when your phone is not to hand. Make new ones when you are down to a few.' },
          { label: 'Brand policy', value: required ? 'Required of every staff member' : 'Optional' },
        ]} />
        <div class="mcsh-staff-inline">
          <${Button} size="sm" icon="refresh-cw" onClick=${() => setMode('regen')}>New recovery codes…<//>
          <${Button} size="sm" icon="unlock" class="mcsh-staff-danger" onClick=${() => setMode('disable')} disabled=${required} title=${required ? 'This brand requires two-factor of everyone' : undefined}>Turn off…<//>
        </div>
      </div>
    `;
  } else {
    body = html`
      <div class="mcsh-stack">
        <p class="mcsh-quiet mcsh-sm">A code from your phone as well as your password. Money, support sessions and actions that end a server ask for a fresh code too.${required ? ' This brand requires it of every staff member.' : ''}</p>
        <div class="mcsh-staff-inline">
          <${Button} variant="accent" size="sm" icon="smartphone" onClick=${() => setMode('enrol')}>Set up two-factor…<//>
        </div>
      </div>
    `;
  }

  return html`
    <${Panel} icon="shield" title="Two-factor" subtitle=${on ? 'Your authenticator app is your second factor' : 'Not set up yet'} tone=${!on && required ? 'warn' : ''}>
      ${status.error && html`<${LoadError} message=${status.error} onRetry=${status.reload} />`}
      ${body}
    <//>
  `;
}

/**
 * The browsers remembered at sign-in: each skips the code until its days run
 * out, the brand's policy shortens it, or the member forgets it. This
 * browser's own row says so, matched by the id the sign-in kept. The list is
 * empty when remembering is off for the brand, and the copy says which.
 */
function RememberedPanel({ me, mfaOn, confirm }) {
  const list = useLoad(() => staffApi.get('staff/auth/trusted-devices'), []);
  const fallback = useLoad(() => (list.data && list.data.remember_device_days == null ? staffApi.get('staff/team/policy') : Promise.resolve(null)), [list.data]);
  const [busy, setBusy] = useState('');
  const rows = asList(list.data?.devices);
  const days = Number(list.data?.remember_device_days ?? fallback.data?.remember_device_days);
  const known = Number.isFinite(days);
  const mine = getRememberedDevice(me?.email)?.id;

  const forgetOne = async (row) => {
    const name = row.label || clientName(row.user_agent);
    const ok = await confirm({
      title: `Forget ${name}?`,
      body: html`<p>${row.id === mine ? 'This browser asks for a code' : 'That browser asks for a code'} the next time it signs in. Its signed-in session stays.</p>`,
      confirmLabel: 'Forget browser',
      danger: true,
      icon: 'unlock',
    });
    if (!ok) return;
    setBusy(`d-${row.id}`);
    try {
      await staffApi.delete(`staff/auth/trusted-devices/${encodeURIComponent(row.id)}`);
      if (row.id === mine) forgetRememberedDevice(me?.email);
      showToast(`Forgot ${name}`);
      list.reload();
    } catch (err) {
      fail(`forget ${name}`, err);
    } finally {
      setBusy('');
    }
  };

  const forgetAll = async () => {
    const ok = await confirm({
      title: 'Forget every remembered browser?',
      body: html`<p>${plural(rows.length, 'browser')} will ask for a code at the next sign-in, this one included. Your signed-in sessions stay.</p>`,
      confirmLabel: 'Forget all',
      danger: true,
      icon: 'unlock',
    });
    if (!ok) return;
    setBusy('all');
    try {
      const out = await staffApi.post('staff/auth/trusted-devices/forget-all');
      forgetRememberedDevice(me?.email);
      showToast(`Forgot ${plural(out?.forgotten ?? rows.length, 'browser')}`);
      list.reload();
    } catch (err) {
      fail('forget the remembered browsers', err);
    } finally {
      setBusy('');
    }
  };

  const emptyBody = !known
    ? 'Tick Remember this browser when you sign in with a code and it skips the code next time.'
    : days > 0
      ? `Tick Remember this browser when you sign in with a code and this browser skips the code for ${plural(days, 'day')}.`
      : 'This brand does not remember browsers, so every sign-in asks for a code. An admin can change that on the Team page.';

  return html`
    <${Panel} icon="smartphone" title="Remembered browsers"
      subtitle=${known && days > 0 ? `Each one skips the code for ${plural(days, 'day')}, then asks again` : known ? 'Remembering is off for this brand' : 'Browsers that skip the code at sign-in'}
      help="A remembered browser still needs your password. A sign-in that skips the code does not count as a recent code, so money and server actions still ask for one."
      flush=${true}
      action=${rows.length > 1 && html`<${Button} size="sm" icon="unlock" disabled=${Boolean(busy)} loading=${busy === 'all'} onClick=${forgetAll}>Forget all…<//>`}
    >
      ${list.error && html`<${LoadError} message=${list.error} onRetry=${list.reload} />`}
      ${!mfaOn && html`<${Callout} tone="info" icon="smartphone" compact>Remembering a browser stands in for the code, so it needs two-factor. Set it up above first.<//>`}
      <${DataTable}
        compact
        stack=${true}
        loading=${list.loading}
        rows=${rows}
        rowKey=${(r) => r.id}
        emptyIcon="smartphone"
        emptyTitle="No remembered browsers"
        emptyBody=${emptyBody}
        columns=${[
          { key: 'label', label: 'Browser', fill: true, render: (r) => html`
            <span class="mcsh-staff-cell">
              <span>${r.label || clientName(r.user_agent)}${r.id === mine ? html` <${StatusPill} status="active" label="This browser" size="sm" dot=${false} title="Signing in here skips the code" />` : ''}</span>
              <${RowSub} title=${r.user_agent || ''}>${r.ip_address || '—'}<//>
            </span>` },
          { key: 'created', label: 'Remembered', class: 'mcsh-staff-nowrap', hideBelow: 'md', render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
          { key: 'used', label: 'Last used', class: 'mcsh-staff-nowrap', render: (r) => (r.last_used_at ? html`<span title=${when(r.last_used_at)}>${ago(r.last_used_at)}</span>` : html`<span class="mcsh-quiet">Never</span>`) },
          { key: 'expires', label: 'Expires', class: 'mcsh-staff-nowrap', hideBelow: 'lg', render: (r) => html`<span title=${when(r.expires_at)}>${dateOnly(r.expires_at)}</span>` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (r) => html`<${Button} size="sm" icon="unlock" disabled=${Boolean(busy)} loading=${busy === `d-${r.id}`} onClick=${() => forgetOne(r)}>Forget…<//>` },
        ]}
      />
    <//>
  `;
}

function PasswordPanel() {
  const [pw, setPw] = useState({ current: '', next: '', again: '' });
  const [busy, setBusy] = useState(false);

  const changePassword = async (e) => {
    e.preventDefault();
    if (pw.next.length < 8 || pw.next !== pw.again) return;
    setBusy(true);
    try {
      const out = await staffApi.post('staff/auth/change-password', { current_password: pw.current, new_password: pw.next });
      setPw({ current: '', next: '', again: '' });
      showToast(out?.sessions_ended ? `Password changed · ${out.sessions_ended} other session${out.sessions_ended === 1 ? '' : 's'} ended` : 'Password changed');
    } catch (err) {
      fail('change the password', err);
    } finally {
      setBusy(false);
    }
  };

  const pwReady = pw.current && pw.next.length >= 8 && pw.next === pw.again && pw.next !== pw.current;
  const pwAgainError = pw.again && pw.again !== pw.next ? 'Does not match the new password' : '';
  const pwNextError = pw.next && pw.current && pw.next === pw.current ? 'Choose one you have not used here' : '';

  return html`
    <${Panel} icon="lock" title="Password" subtitle="Changing it signs out every other session you have"
      footer=${html`<${Button} type="submit" form="me-password" variant="accent" size="sm" icon="lock" disabled=${!pwReady} loading=${busy}>Change password<//>`}
    >
      <form id="me-password" class="mcsh-stack" onSubmit=${changePassword}>
        <${Field} label="Current password" id="me-pw-current">
          <${TextInput} type="password" autocomplete="current-password" maxlength="128" value=${pw.current} onChange=${(v) => setPw({ ...pw, current: v })} disabled=${busy} />
        <//>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${Field} label="New password" id="me-pw-next" hint="At least 8 characters" error=${pwNextError}>
            <${TextInput} type="password" autocomplete="new-password" maxlength="128" value=${pw.next} onChange=${(v) => setPw({ ...pw, next: v })} disabled=${busy} />
          <//>
          <${Field} label="New password again" id="me-pw-again" error=${pwAgainError}>
            <${TextInput} type="password" autocomplete="new-password" maxlength="128" value=${pw.again} onChange=${(v) => setPw({ ...pw, again: v })} disabled=${busy} />
          <//>
        </div>
      </form>
    <//>
  `;
}

function SessionsPanel({ sessions, confirm }) {
  const [busy, setBusy] = useState('');
  const rows = Array.isArray(sessions.data) ? sessions.data : [];

  const endSession = async (row) => {
    const where = `${clientName(row.user_agent)}${row.ip_address ? ` at ${row.ip_address}` : ''}`;
    const ok = await confirm({ title: `Sign out ${where}?`, body: html`<p>That browser is signed out the next time it asks the console for anything. Your session here stays.</p>`, confirmLabel: 'Sign out session', danger: true, icon: 'log-out' });
    if (!ok) return;
    setBusy(`s-${row.id}`);
    try {
      await staffApi.delete(`staff/auth/sessions/${row.id}`);
      showToast(`Signed out ${where}`);
      sessions.reload();
    } catch (err) {
      fail(`sign out ${where}`, err);
    } finally {
      setBusy('');
    }
  };

  const endOthers = async () => {
    const ok = await confirm({ title: 'Sign out everywhere else?', body: html`<p>This signs you out on every other browser and device. You stay signed in here.</p>`, confirmLabel: 'Sign out others', danger: true, icon: 'log-out' });
    if (!ok) return;
    setBusy('others');
    try {
      const out = await staffApi.post('staff/auth/sessions/revoke-others');
      showToast(`Signed out of ${out?.revoked ?? 0} other session${out?.revoked === 1 ? '' : 's'}`);
      sessions.reload();
    } catch (err) {
      fail('sign out the other sessions', err);
    } finally {
      setBusy('');
    }
  };

  return html`
    <${Panel} icon="log-in" title="Sessions" subtitle=${rows.length ? `${rows.length} signed-in session${rows.length === 1 ? '' : 's'}` : 'Where you are signed in'} flush=${true}
      action=${rows.length > 1 && html`<${Button} size="sm" icon="log-out" disabled=${Boolean(busy)} onClick=${endOthers}>Sign out everywhere else…<//>`}
    >
      ${sessions.error && html`<${LoadError} message=${sessions.error} onRetry=${sessions.reload} />`}
      <${DataTable}
        stack=${true}
        loading=${sessions.loading}
        rows=${rows}
        emptyIcon="log-in"
        emptyTitle="No sessions"
        emptyBody="Signing in from a browser lists it here."
        columns=${[
          { key: 'created_at', label: 'Signed in', class: 'mcsh-staff-nowrap', render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>${r.is_current ? html` <${StatusPill} status="active" label="This browser" size="sm" dot=${false} />` : ''}` },
          { key: 'ua', label: 'Client', fill: true, render: (r) => html`<span class="mcsh-staff-cell"><span>${clientName(r.user_agent)}</span><${RowSub} title=${r.user_agent || ''}>${r.user_agent || '—'}<//></span>` },
          { key: 'ip', label: 'From', hideBelow: 'md', render: (r) => html`<${RowSub} mono>${r.ip_address || '—'}<//>` },
          { key: 'expires', label: 'Expires', hideBelow: 'lg', class: 'mcsh-staff-nowrap', render: (r) => html`<span title=${when(r.expires_at)}>${ago(r.expires_at)}</span>` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (r) => (r.is_current ? '' : html`<${Button} size="sm" icon="log-out" disabled=${Boolean(busy)} loading=${busy === `s-${r.id}`} onClick=${() => endSession(r)}>Sign out…<//>`) },
        ]}
      />
    <//>
  `;
}

function SecuritySection({ me }) {
  const sessions = useLoad(() => staffApi.get('staff/auth/sessions'), []);
  const mfa = useLoad(() => staffApi.get('staff/auth/mfa'), []);
  // The same read as `RememberedPanel`'s (identical loaders share one answer), so its table is drawn with the rest.
  const remembered = useLoad(() => staffApi.get('staff/auth/trusted-devices'), []);
  const { confirm, modal } = useStaffConfirm();
  return html`
    <div class="mcsh-stack">
      <${StaffGate} ready=${!sessions.loading && !mfa.loading && !remembered.loading} wait=${html`<${StaffWait} rows=${5} height="3.5rem" toolbar=${false} />`}>
        <${PasswordPanel} />
        <${TwoFactorPanel} status=${mfa} onChanged=${() => { mfa.reload(); fetchMe({ force: true }); }} />
        <${RememberedPanel} me=${me} mfaOn=${Boolean(mfa.data?.enabled) || mfa.loading} confirm=${confirm} />
        <${SessionsPanel} sessions=${sessions} confirm=${confirm} />
      <//>
      ${modal}
    </div>
  `;
}

// --- Profile --------------------------------------------------------------------------------------

function ProfileSection({ me }) {
  const [name, setName] = useState(null);
  const [busy, setBusy] = useState(false);
  const shownName = name ?? me?.name ?? '';
  const nameDirty = name != null && shownName.trim() !== (me?.name || '');

  const saveName = async (e) => {
    e.preventDefault();
    if (!shownName.trim() || !nameDirty) return;
    setBusy(true);
    try {
      await staffApi.patch('staff/auth/me', { name: shownName.trim() });
      await fetchMe({ force: true });
      setName(null);
      showToast(`You appear as ${shownName.trim()} now`);
    } catch (err) {
      fail('save your name', err);
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${Panel} icon="user" title="Profile" subtitle="How you appear on tickets and notes"
      footer=${nameDirty && html`
        <${Button} size="sm" onClick=${() => setName(null)} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="me-name" variant="accent" size="sm" icon="save" disabled=${!shownName.trim()} loading=${busy}>Save name<//>
      `}
    >
      <form id="me-name" class="mcsh-stack" onSubmit=${saveName}>
        <${Field} label="Name" id="me-name-field" hint="Customers see it on ticket replies">
          <${TextInput} value=${shownName} maxlength="200" onChange=${setName} disabled=${busy || !me} />
        <//>
      </form>
      <${Facts} cols=${2} items=${me ? [
        { label: 'Email', value: me.email, copy: true },
        { label: 'Role', value: html`<${StatusPill} status=${me.role} label=${roleLabel(me.role)} />` },
        { label: 'Joined', value: dateOnly(me.joined_at) },
        { label: 'Last sign-in', value: me.last_staff_login_at ? when(me.last_staff_login_at) : 'This is your first' },
      ] : []} />
    <//>
  `;
}

// --- Notifications --------------------------------------------------------------------------------

const IOS_STEPS = 'Tap Share, choose Add to Home Screen, open the console from the Home Screen, sign in and come back.';

/** What this browser's push switch can say about itself when it cannot be turned on. */
function pushNote({ support, permission, subscribed }, config) {
  if (support === 'ios-browser') return { tone: 'info', icon: 'smartphone', text: IOS_STEPS };
  if (support === 'no') return { tone: 'muted', icon: 'bell-off', text: 'This browser cannot receive notifications. Chrome, Edge, Firefox and Safari 16 or later can.' };
  if (config && config.supported === false) return { tone: 'muted', icon: 'bell-off', text: 'This brand cannot send notifications yet.' };
  if (permission === 'denied' && !subscribed) return { tone: 'warn', icon: 'bell-off', text: 'Notifications are blocked for this site in the browser. Allow them in the site settings, then come back and turn them on.' };
  return null;
}

function PushPanel() {
  const browser = useBrowserPush();
  const config = useLoad(() => staffApi.get('staff/push/config'), []);
  const devices = useLoad(() => staffApi.get('staff/push/subscriptions'), []);
  const prefs = useLoad(() => staffApi.get('staff/push/preferences'), []);
  // Seeded from the cache, so the switches are drawn in the first frame and not one frame after the answer.
  const [kinds, setKinds] = useState(() => (prefs.data ? asList(prefs.data.kinds) : null));
  const [busy, setBusy] = useState('');
  const healed = useRef(false);
  const rows = asList(devices.data);
  const here = browser.deviceId;
  const listed = here != null && rows.some((d) => d.id === here);

  useEffect(() => {
    if (prefs.data) setKinds(asList(prefs.data.kinds));
  }, [prefs.data]);

  // A browser that holds a subscription the server no longer lists (it was removed from another browser): save it again, once, without a prompt.
  useEffect(() => {
    if (healed.current || !devices.data || !browser.subscribed || browser.permission !== 'granted' || listed) return;
    healed.current = true;
    enablePush().then(() => { browser.refresh(); devices.reload(); }).catch(() => {});
  }, [devices.data, browser.subscribed, browser.permission, listed]);

  const note = pushNote(browser, config.data);
  const usable = browser.support === 'yes' && !(config.data && config.data.supported === false) && !(browser.permission === 'denied' && !browser.subscribed);
  const on = browser.subscribed;

  const finish = async () => {
    setBusy('');
    await browser.refresh();
    devices.reload();
  };

  // Called straight from the click: Safari only shows the permission prompt before any await has run.
  const turnOn = () => {
    setBusy('this');
    enablePush().then(() => {
      showToast('Notifications are on for this browser');
    }).catch((err) => {
      if (err instanceof PushError && err.code === 'denied') showToast('Notifications are blocked · allow them for this site in the browser, then try again', 'error');
      else fail('turn on notifications', err);
    }).finally(finish);
  };

  const turnOff = () => {
    setBusy('this');
    disablePush().then(() => {
      showToast('Notifications are off for this browser');
    }).catch((err) => fail('turn off notifications', err)).finally(finish);
  };

  const setKind = async (kind, value) => {
    const before = kinds;
    setKinds((list) => list.map((k) => (k.kind === kind.kind ? { ...k, enabled: value } : k)));
    try {
      const out = await staffApi.put('staff/push/preferences', { kinds: { [kind.kind]: value } });
      if (out && Array.isArray(out.kinds)) setKinds(asList(out.kinds));
    } catch (err) {
      setKinds(before);
      fail(`change ${kind.label || kind.kind} notifications`, err);
    }
  };

  const sendTest = async () => {
    setBusy('test');
    try {
      const out = await staffApi.post('staff/push/test');
      showToast(`Test sent to ${out?.sent ?? 0} of ${plural(out?.devices ?? rows.length, 'device')}`);
      devices.reload();
    } catch (err) {
      fail('send a test notification', err);
    } finally {
      setBusy('');
    }
  };

  const removeDevice = async (row) => {
    setBusy(`d-${row.id}`);
    try {
      if (row.id === here) await disablePush();
      else await staffApi.delete(`staff/push/subscriptions/${encodeURIComponent(row.id)}`);
      forgetPushDevice(row.id);
      showToast(`Removed ${row.label || 'the device'}`);
    } catch (err) {
      fail(`remove ${row.label || 'the device'}`, err);
    } finally {
      await finish();
    }
  };

  return html`
    <${Panel} icon="bell" title="Push notifications" subtitle="News about the work reaches you with the console closed"
      help="Push tells you about new tickets, replies, refund requests and the like on a device you choose. The bell holds fired alerts only."
    >
      <div class="mcsh-staff-settings__row">
        ${browser.support === 'checking'
          ? html`<div class="mcsh-skel mcsh-staff-stat__skel" aria-hidden="true"></div>`
          : html`
            <${Toggle}
              label="Notifications on this browser"
              description=${on ? (listed || here == null ? 'This browser is listed below.' : 'Saving this browser again.') : 'Asks the browser for permission, then saves this browser as a device.'}
              checked=${on}
              disabled=${(!usable && !on) || Boolean(busy)}
              onChange=${(next) => (next ? turnOn() : turnOff())}
            />`}
      </div>
      ${note && html`<${Callout} tone=${note.tone} icon=${note.icon} compact>${note.text}<//>`}

      <div class="mcsh-staff-settings__group">
        <h3 class="mcsh-staff-settings__heading">What you are told about</h3>
        ${prefs.error && html`<${LoadError} message=${prefs.error} onRetry=${prefs.reload} />`}
        ${!kinds && prefs.loading ? html`<div class="mcsh-skel mcsh-staff-settings__skel" aria-hidden="true"></div>` : html`
          <div class="mcsh-staff-settings__kinds">
            ${(kinds || []).map((k) => html`
              <${Toggle} key=${k.kind} label=${k.label || humanize(k.kind)} description=${k.allowed === false ? (k.reason || 'Your role cannot read this') : undefined}
                checked=${k.allowed !== false && Boolean(k.enabled)} disabled=${k.allowed === false} onChange=${(v) => setKind(k, v)} />
            `)}
          </div>`}
      </div>

      <div class="mcsh-staff-settings__group">
        <div class="mcsh-staff-settings__headrow">
          <h3 class="mcsh-staff-settings__heading">Your devices</h3>
          <${Button} size="sm" icon="send" loading=${busy === 'test'} disabled=${rows.length === 0 || Boolean(busy)} onClick=${sendTest}>Send a test<//>
        </div>
        ${devices.error && html`<${LoadError} message=${devices.error} onRetry=${devices.reload} />`}
        <${DataTable}
          compact
          stack=${true}
          loading=${devices.loading}
          rows=${rows}
          rowKey=${(r) => r.id}
          emptyIcon="smartphone"
          emptyTitle="No devices yet"
          emptyBody="Turn on notifications on this browser, and on your phone, to get them there."
          columns=${[
            { key: 'label', label: 'Device', fill: true, render: (r) => html`<span>${r.label || 'Unknown device'}${r.id === here ? html` <${StatusPill} status="active" label="This browser" size="sm" dot=${false} />` : ''}</span>` },
            { key: 'added', label: 'Added', class: 'mcsh-staff-nowrap', hideBelow: 'md', render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
            { key: 'sent', label: 'Last notified', class: 'mcsh-staff-nowrap', render: (r) => (r.last_sent_at ? html`<span title=${when(r.last_sent_at)}>${ago(r.last_sent_at)}</span>` : html`<span class="mcsh-quiet">Never</span>`) },
            { key: 'actions', label: '', interactive: true, shrink: true, render: (r) => html`<${Button} size="sm" icon="trash" disabled=${Boolean(busy)} loading=${busy === `d-${r.id}`} onClick=${() => removeDevice(r)}>Remove<//>` },
          ]}
        />
      </div>
    <//>
  `;
}

const DIGEST_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
];

/** The digest the member would get, as the server renders it, in a sandboxed frame: a link cannot carry the bearer token. */
function DigestPreview({ kind: first, onClose }) {
  const [kind, setKind] = useState(first);
  const page = useLoad(() => staffApi.get(`staff/digest/preview?kind=${encodeURIComponent(kind)}`), [kind]);
  return html`
    <${Drawer} title="Digest preview" subtitle="As it would arrive, for the last period that ended" icon="mail" size="lg" onClose=${onClose}>
      <div class="mcsh-stack">
        <${Segmented} ariaLabel="Which digest" value=${kind} onChange=${setKind} options=${[{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }]} />
        ${page.error && html`<${LoadError} message=${page.error} onRetry=${page.reload} />`}
        ${page.loading && !page.data
          ? html`<div class="mcsh-skel mcsh-staff-digest__frame" aria-hidden="true"></div>`
          : typeof page.data === 'string' && html`<iframe class="mcsh-staff-digest__frame" title="Digest preview" sandbox="" srcdoc=${page.data}></iframe>`}
      </div>
    <//>
  `;
}

function DigestPanel() {
  const digest = useLoad(() => staffApi.get('staff/digest'), []);
  const [kind, setKind] = useState(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState('');
  const data = digest.data;
  const allowed = data ? data.can_receive !== false : true;
  const shown = kind ?? data?.kind ?? 'off';
  const reason = needsRole('billing');
  const sendsAt = data ? `${data.send_time || '07:00'}${data.timezone ? ` ${data.timezone}` : ''}` : '';

  const choose = async (next) => {
    if (next === shown || busy) return;
    setKind(next);
    setBusy(true);
    try {
      const out = await staffApi.put('staff/digest', { kind: next });
      setKind(out?.kind || next);
      showToast(next === 'off' ? 'Email digest turned off' : `Email digest set to ${next}`);
    } catch (err) {
      setKind(null);
      fail('change the email digest', err);
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${Panel} icon="mail" title="Email digest" subtitle="The week or the day in one email, with the alerts that fired"
      help="A digest holds payments, refunds, new customers, orders, tickets and what needs attention, each against the period before. It goes to billing, admin and owner because it holds money figures."
      action=${html`<${Button} size="sm" icon="eye" disabledReason=${allowed ? undefined : reason} disabled=${!data} onClick=${() => setPreview(shown === 'weekly' ? 'weekly' : 'daily')}>Preview…<//>`}
    >
      ${digest.error && html`<${LoadError} message=${digest.error} onRetry=${digest.reload} />`}
      <div class="mcsh-staff-settings__row">
        <${Segmented}
          ariaLabel="Email digest"
          value=${shown}
          onChange=${choose}
          options=${DIGEST_OPTIONS.map((o) => ({ ...o, disabled: busy || (!allowed && o.value !== 'off'), title: !allowed && o.value !== 'off' ? reason : undefined, label: o.value === 'weekly' ? 'Weekly (Mondays)' : o.label }))}
        />
        ${!allowed && html`<span class="mcsh-staff-settings__why"><${HelpTip} text=${data?.reason || reason} label="Why the digest is off" /> ${reason}</span>`}
      </div>
      <p class="mcsh-quiet mcsh-sm">${data ? `Sent at ${sendsAt}. A weekly digest comes on Mondays and covers the week before.` : 'Sent at 07:00 in the brand time zone.'}</p>
      ${preview && html`<${DigestPreview} kind=${preview} onClose=${() => setPreview('')} />`}
    <//>
  `;
}

function NotificationsSection() {
  // The same reads as the two panels' (identical loaders share one answer), so both are drawn with their rows.
  const config = useLoad(() => staffApi.get('staff/push/config'), []);
  const devices = useLoad(() => staffApi.get('staff/push/subscriptions'), []);
  const prefs = useLoad(() => staffApi.get('staff/push/preferences'), []);
  const digest = useLoad(() => staffApi.get('staff/digest'), []);
  return html`
    <div class="mcsh-stack">
      <${StaffGate} ready=${!config.loading && !devices.loading && !prefs.loading && !digest.loading} wait=${html`<${StaffWait} rows=${6} height="3.5rem" toolbar=${false} />`}>
        <${PushPanel} />
        <${DigestPanel} />
      <//>
    </div>
  `;
}

// --- Appearance -----------------------------------------------------------------------------------

function ShortcutsPanel({ me }) {
  const cap = (s) => (s.chord
    ? html`<${Kbd} keys=${s.keys} />`
    : html`<span class="mcsh-staff-kbd-group">${s.keys.map((k) => html`<${Kbd} key=${k}>${k}<//>`)}</span>`);
  // The welcome card hides for good on this browser; this is the one way back.
  const [hidden, setHidden] = useState(welcomeDismissed);
  const restore = () => {
    resetWelcome();
    setHidden(false);
    showToast('The welcome card is back on Home');
    navigate('/staff');
  };
  return html`
    <${Panel} icon="keyboard" title="Shortcuts" subtitle="They do not fire while you type in a field" flush=${true}
      action=${html`<${Button} size="sm" icon="keyboard" onClick=${() => openShortcutsHelp()}>All shortcuts<//>`}
      footer=${hidden && html`<${Button} size="sm" variant="quiet" icon="compass" onClick=${restore}>Show the welcome card again<//>`}
    >
      <${DataTable}
        compact
        rows=${shortcutsFor(me)}
        columns=${[
          { key: 'keys', label: 'Press', shrink: true, class: 'mcsh-staff-nowrap', render: cap },
          { key: 'label', label: 'To', render: (s) => html`<span class="mcsh-sm">${s.label}</span>` },
        ]}
      />
    <//>
  `;
}

function AppearanceSection({ me }) {
  const [density, setDensity] = useDensity();
  return html`
    <div class="mcsh-stack">
      <${Panel} icon="palette" title="Density" subtitle="How much room the rows of a table take">
        <${Segmented}
          ariaLabel="Density"
          value=${density}
          onChange=${setDensity}
          options=${[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]}
        />
        <p class="mcsh-quiet mcsh-sm">Compact trims the padding of every table row, so more of a list fits on the screen. It applies on this browser only.</p>
      <//>
      <${ShortcutsPanel} me=${me} />
    </div>
  `;
}

// --- Saved views ----------------------------------------------------------------------------------

/** Where each list's saved views open: the page and how its entity reads on screen. */
const VIEW_PAGES = {
  customers: { label: 'Customers', path: '/staff/customers' },
  servers: { label: 'Servers', path: '/staff/servers' },
  orders: { label: 'Orders', path: '/staff/orders' },
  invoices: { label: 'Invoices', path: '/staff/invoices' },
  inbox: { label: 'Inbox', path: '/staff/inbox' },
  refunds: { label: 'Refunds', path: '/staff/refunds' },
  coupons: { label: 'Coupons', path: '/staff/coupons' },
  activity: { label: 'Activity', path: '/staff/activity' },
  report: { label: 'Analytics report', path: '/staff/insights' },
};

function viewHref(view) {
  const page = VIEW_PAGES[view.entity];
  if (!page) return null;
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(view.query && typeof view.query === 'object' ? view.query : {})) {
    if (v != null && v !== '') query.set(k, String(v));
  }
  const text = query.toString();
  return text ? `${page.path}?${text}` : page.path;
}

function RenameViewDialog({ view, onClose, onSaved }) {
  const [name, setName] = useState(view.name || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const clean = name.trim();
  const save = async (e) => {
    e?.preventDefault();
    if (!clean || clean === view.name) return;
    setBusy(true);
    setError('');
    try {
      await staffApi.patch(`staff/views/${encodeURIComponent(view.id)}`, { name: clean });
      showToast(`View renamed to “${clean}”`);
      onSaved();
    } catch (err) {
      setError(describe(err));
      setBusy(false);
    }
  };
  return html`
    <${StaffModal} title="Rename view" subtitle=${`${VIEW_PAGES[view.entity]?.label || humanize(view.entity)} · ${view.name}`} icon="pencil" size="sm" busy=${busy} onClose=${onClose}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="rename-view" variant="accent" icon="save" loading=${busy} disabled=${!clean || clean === view.name}>Rename view<//>
      `}
    >
      <form id="rename-view" class="mcsh-stack" onSubmit=${save}>
        ${error && html`<${Callout} tone="danger" compact>${error}<//>`}
        <${Field} label="Name" id="rename-view-name" hint="It must differ from your other views of this list.">
          <${TextInput} maxlength="80" value=${name} onChange=${setName} disabled=${busy} data-autofocus="true" autocomplete="off" />
        <//>
      </form>
    <//>
  `;
}

function ViewsSection() {
  const views = useLoad(() => staffApi.get('staff/views'), []);
  const { confirm, modal } = useStaffConfirm();
  const [busy, setBusy] = useState(0);
  const [renaming, setRenaming] = useState(null);
  const rows = asList(views.data?.views).filter((v) => v.mine !== false);

  const pin = async (view) => {
    setBusy(view.id);
    try {
      await staffApi.patch(`staff/views/${encodeURIComponent(view.id)}`, { pinned: !view.pinned });
      showToast(`${view.name} ${view.pinned ? 'unpinned' : 'pinned'}`);
      await views.reload();
    } catch (err) {
      fail(`${view.pinned ? 'unpin' : 'pin'} ${view.name}`, err);
    } finally {
      setBusy(0);
    }
  };

  const remove = async (view) => {
    const ok = await confirm({
      title: `Delete ${view.name}?`,
      body: html`<p>${view.shared ? 'The team loses it too. ' : ''}The list it filters is untouched.</p>`,
      confirmLabel: 'Delete view',
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    setBusy(view.id);
    try {
      await staffApi.delete(`staff/views/${encodeURIComponent(view.id)}`);
      showToast(`${view.name} deleted`);
      await views.reload();
    } catch (err) {
      fail(`delete ${view.name}`, err);
    } finally {
      setBusy(0);
    }
  };

  return html`
    <${Panel} icon="layers" title="Saved views" subtitle=${rows.length ? `${plural(rows.length, 'view')} you saved` : 'Filters you saved on a list'} flush=${true}
      help="Save a view from the Views menu on a list such as Customers or Servers. Views the team shared with you are in that menu, and only the person who saved a view can change it."
    >
      ${views.error && html`<${LoadError} message=${views.error} onRetry=${views.reload} />`}
      <${DataTable}
        stack=${true}
        loading=${views.loading}
        rows=${rows}
        rowKey=${(v) => v.id}
        emptyIcon="layers"
        emptyTitle="No saved views yet"
        emptyBody="Open a list, set its filters and choose Save this view in the Views menu."
        columns=${[
          { key: 'name', label: 'View', fill: true, render: (v) => html`
            <span class="mcsh-staff-cell">
              <span class="mcsh-staff-row-title" title=${v.name}>${v.name}</span>
              <${RowSub}>${VIEW_PAGES[v.entity]?.label || humanize(v.entity)}<//>
            </span>` },
          { key: 'who', label: 'Shared', render: (v) => html`<${StatusPill} status=${v.shared ? 'team' : 'private'} label=${v.shared ? 'With the team' : 'Only you'} size="sm" dot=${false} />` },
          { key: 'pinned', label: 'Pinned', hideBelow: 'md', render: (v) => (v.pinned ? html`<${StatusPill} status="active" label="Pinned" size="sm" dot=${false} />` : html`<span class="mcsh-quiet">—</span>`) },
          { key: 'updated', label: 'Changed', class: 'mcsh-staff-nowrap', hideBelow: 'lg', render: (v) => html`<span title=${when(v.updated_at)}>${ago(v.updated_at)}</span>` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (v) => html`
            <span class="mcsh-staff-inline mcsh-staff-settings__actions">
              ${viewHref(v) && html`<${Button} size="sm" icon="external-link" href=${viewHref(v)}>Open<//>`}
              <${Menu} ariaLabel=${`Actions for ${v.name}`} disabled=${busy === v.id} items=${[
                { label: 'Rename…', icon: 'pencil', onClick: () => setRenaming(v) },
                { label: v.pinned ? 'Unpin' : 'Pin', icon: 'pin', onClick: () => pin(v) },
                { separator: true },
                { label: 'Delete…', icon: 'trash', danger: true, onClick: () => remove(v) },
              ]} />
            </span>` },
        ]}
      />
    <//>
    ${renaming && html`<${RenameViewDialog} view=${renaming} onClose=${() => setRenaming(null)} onSaved=${() => { setRenaming(null); views.reload(); }} />`}
    ${modal}
  `;
}

// --- Linked account ------------------------------------------------------------------------------

/**
 * The servers this member's storefront account is a subuser on: lent by a
 * ticket, or shared by a customer some other way. Leaving one ends the
 * access at once, and a ticket that lent it says so in its thread.
 */
function ServerAccessPanel({ confirm }) {
  const access = useLoad(() => staffApi.get('staff/me/server-access'), []);
  const [busy, setBusy] = useState('');
  const rows = Array.isArray(access.data?.servers) ? access.data.servers : [];

  const leave = async (row) => {
    const name = row.name || 'this server';
    const ok = await confirm({
      title: `Leave ${name}?`,
      body: html`<p>Your storefront account stops being a subuser on it at once${row.via_ticket ? `, and ticket #${row.via_ticket.conversation_number} shows the access as given back` : ''}. Only the owner can add you again.</p>`,
      confirmLabel: 'Leave server',
      danger: true,
      icon: 'log-out',
    });
    if (!ok) return;
    setBusy(row.server_uuid);
    try {
      await staffApi.post(`staff/me/server-access/${encodeURIComponent(row.server_uuid)}/leave`);
      showToast(`You left ${name}`);
      access.reload();
    } catch (err) {
      fail(`leave ${name}`, err);
    } finally {
      setBusy('');
    }
  };

  return html`
    <${Panel} icon="server" title="Servers I can access" flush=${true}
      subtitle=${rows.length ? `A subuser on ${rows.length} customer server${rows.length === 1 ? '' : 's'}` : 'Customer servers your storefront account can open'}
    >
      ${access.error && html`<${LoadError} message=${access.error} onRetry=${access.reload} />`}
      <${DataTable}
        compact
        loading=${access.loading}
        rows=${rows}
        rowKey=${(r) => r.subuser_id}
        emptyIcon="server"
        emptyTitle="No servers"
        emptyBody="A customer who gives you access from a ticket adds the server here until the ticket closes."
        columns=${[
          { key: 'name', label: 'Server', fill: true, render: (r) => html`
            <span class="mcsh-staff-cell">
              <span>${r.name || r.server_uuid.slice(0, 8)}</span>
              <${RowSub}>${r.owner_email || 'Owner unknown'}<//>
              <${RowSub}>${r.via_ticket
                ? html`<${Link} href=${`/staff/inbox/${r.via_ticket.conversation_id}`} class="mcsh-staff-link">Ticket #${r.via_ticket.conversation_number}<//>${r.via_ticket.created_subuser ? ' · until it closes' : ' · kept after it closes'}`
                : html`Shared by the owner <span title=${when(r.since)}>${ago(r.since)}</span>`}<//>
            </span>
          ` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (r) => html`
            <span class="mcsh-staff-inline">
              <${Button} size="sm" icon="external-link" title=${`${(r.permissions || []).length} permissions, as your own account`} onClick=${() => openAsYourself(`/servers/${r.server_uuid}`)}>Open<//>
              <${Button} size="sm" icon="log-out" disabled=${Boolean(busy)} loading=${busy === r.server_uuid} onClick=${() => leave(r)}>Leave…<//>
            </span>
          ` },
        ]}
      />
    <//>
  `;
}

function LinkedSection({ me }) {
  const { confirm, modal } = useStaffConfirm();
  const link = me?.customer_link;
  return html`
    <div class="mcsh-stack">
      <${Panel} icon="shopping-bag" title="Your customer account" subtitle="Staff are customers too">
        <p class="mcsh-quiet mcsh-sm">
          ${link?.mode === 'none'
            ? 'You are console-only on this brand: signing in here opens no storefront account. An admin can attach or create one for you from the Team page.'
            : link?.mode === 'linked' && !me?.customer_id
              ? 'The customer account you were attached to no longer exists. An admin can attach another or create one from the Team page.'
              : html`Signing in here also signs you in to the storefront as yourself, so you can order, run servers and open tickets like anyone else. ${me?.customer_id ? html`Your account is <${Link} href=${`/staff/customers/${me.customer_id}`} class="mcsh-staff-link">customer #${me.customer_id}<//>${link?.mode === 'linked' && link?.customer?.email && link.customer.email !== me.email ? html` (<span class="mcsh-staff-code">${link.customer.email}</span>)` : ''}.` : 'It is created the first time you sign in.'}`}
        </p>
        <div class="mcsh-staff-inline">
          <${Button} variant="accent" size="sm" icon="external-link" href="/" external>Open the storefront<//>
          ${me?.customer_id && html`<${Button} size="sm" icon="user" href=${`/staff/customers/${me.customer_id}`}>See yourself as a customer<//>`}
        </div>
      <//>
      ${me?.customer_id && can(me, 'tier1') && html`<${ServerAccessPanel} confirm=${confirm} />`}
      ${modal}
    </div>
  `;
}

// --- the page ------------------------------------------------------------------------------------

const SECTIONS = [
  { key: 'profile', label: 'Profile', icon: 'user' },
  { key: 'security', label: 'Security', icon: 'shield' },
  { key: 'notifications', label: 'Notifications', icon: 'bell' },
  { key: 'appearance', label: 'Appearance', icon: 'palette' },
  { key: 'views', label: 'Saved views', icon: 'layers' },
  { key: 'linked', label: 'Linked account', icon: 'shopping-bag' },
];

export function StaffMePage() {
  // useMe() misses a `me` that lands between its first render and its effect
  // (the shell's request resolving first); fetchMe() joins that same request.
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const [section, setSection] = useTab(SECTIONS, 'profile');

  let body;
  if (section === 'security') body = html`<${SecuritySection} me=${me} />`;
  else if (section === 'notifications') body = html`<${NotificationsSection} />`;
  else if (section === 'appearance') body = html`<${AppearanceSection} me=${me} />`;
  else if (section === 'views') body = html`<${ViewsSection} />`;
  else if (section === 'linked') body = html`<${LinkedSection} me=${me} />`;
  else body = html`<${ProfileSection} me=${me} />`;

  return html`
    <${StaffPage} icon="user" title="My account" subtitle=${me?.email || ''} badge=${me && html`<${StatusPill} status=${me.role} label=${roleLabel(me.role)} />`}>
      <div class="mcsh-staff-settings">
        <nav class="mcsh-staff-settings__nav" aria-label="Account sections">
          <ul>
            ${SECTIONS.map((s) => html`
              <li key=${s.key}>
                <a class=${cx('mcsh-staff-settings__link', section === s.key && 'is-on')} href=${s.key === 'profile' ? '/staff/me' : `/staff/me?tab=${s.key}`}
                  aria-current=${section === s.key ? 'page' : undefined} onClick=${(e) => { e.preventDefault(); setSection(s.key); }}>
                  <${Icon} name=${s.icon} size=${16} />
                  <span>${s.label}</span>
                </a>
              </li>
            `)}
          </ul>
        </nav>
        <div class="mcsh-staff-settings__tabs">
          <${Tabs} tabs=${SECTIONS} value=${section} onChange=${setSection} ariaLabel="Account sections" />
        </div>
        <div class="mcsh-staff-settings__body">${body}</div>
      </div>
    <//>
  `;
}
