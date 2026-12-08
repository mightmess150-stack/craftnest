/**
 * Profile settings: the live `/account/profile` page.
 *
 * Edit-in-place personal info, account facts, password, connected social
 * accounts and the danger zone. Email is read-only: Coritan cannot change it
 * from this endpoint. Language is the storefront bundle, not an API field.
 * Delete re-asks for the password, or a connected OAuth provider, because
 * `POST portal/account/close` requires that step-up.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { clearTokens } from '../auth.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import {
  NATIVE_NAMES,
  rememberLanguage,
  currentLanguage,
  useT,
} from '../lib/i18n.js';
import { currencyName, dateTime, regionName, relative, shortDate } from '../lib/format.js';
import { describeDevice, deviceIcon, deviceLabel } from '../lib/device.js';
import { Spinner } from '../components/ui.js';
import { useResource } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import { ME } from '../lib/account-data.js';
import { showToast } from '../components/toast.js';
import { LanguagePicker } from '../components/language-switcher.js';
import { CurrencyField } from '../components/currency-field.js';
import { persistPreferredCurrency, useDisplayCurrency } from '../lib/display-currency.js';
import { MarketingSwitch } from '../components/marketing-consent.js';
import { confirmAccountOAuth, reauthErrorMessage } from '../lib/reauth.js';
import { StepUpFields, useReauthCode } from '../lib/reauth-code.js';
import {
  CodeField,
  MfaEnrol,
  MfaNote,
  MfaStatusPill,
  ModeToggle,
  RecoveryCodes,
  codeReady,
} from '../components/customer-mfa.js';
import {
  OAUTH_PROVIDERS,
  disconnectOAuthProvider,
  fetchOAuthConnections,
  fetchOAuthProviders,
  oauthErrorMessage,
  providerIcon,
  providerLabel,
  setOAuthPassword,
  startOAuth,
} from '../lib/oauth.js';
import {
  asList,
  connectionFor,
  displayUsername,
  firstName,
  hasPassword,
  isAdmin,
  isVerified,
  lastName,
} from '../lib/profile.js';

const html = htm.bind(h);

/** What the profile reads, each under a key of its own (`lib/panel-resource.js`). */
const MFA = { key: 'account:mfa', load: () => api.get('auth/mfa') };
const SESSIONS = {
  key: 'account:sessions',
  load: () => api.get('auth/sessions').then((data) => (Array.isArray(data?.sessions) ? data.sessions : [])),
};
const CONNECTIONS = { key: 'account:oauth', load: () => fetchOAuthConnections().then(asList) };
const PROVIDERS = { key: 'account:oauth-providers', load: () => fetchOAuthProviders() };

/** A read that has answered, one way or the other. */
const known = (read) => read.data != null || Boolean(read.error);

/** A failed read answers with its own sentence; the page treats it as empty. */
const READ = { words: () => 'failed' };

/** The longest the page holds its first paint for every card to have an answer. */
const GATE_MS = 2500;

/** Matches what the API will accept. */
const MIN_PASSWORD = 6;

function Field({ label, children }) {
  return html`
    <div class="mcsh-prof-field">
      <span class="mcsh-prof-label">${label}</span>
      ${children}
    </div>
  `;
}

function Section({ icon, title, danger, action, children }) {
  return html`
    <section class=${danger ? 'mcsh-prof-card mcsh-prof-card--danger' : 'mcsh-prof-card'}>
      <div class=${danger ? 'mcsh-prof-card-head mcsh-prof-card-head--danger' : 'mcsh-prof-card-head'}>
        <div class="mcsh-prof-card-title">
          <span class=${danger ? 'mcsh-prof-mark mcsh-prof-mark--danger' : 'mcsh-prof-mark'}>
            <${Icon} name=${icon} size=${16} />
          </span>
          <h2>${title}</h2>
        </div>
        ${action}
      </div>
      <div class="mcsh-prof-card-body">${children}</div>
    </section>
  `;
}

function Notice({ tone, children }) {
  const ok = tone === 'ok';
  const cls = ok ? 'mcsh-prof-note mcsh-prof-note--ok' : 'mcsh-prof-note mcsh-prof-note--err';
  return html`<div class=${cls} role=${ok ? 'status' : 'alert'}><p>${children}</p></div>`;
}

/** A refusal in the API's own words, or ours when it sent none, a code or a bare object. */
function sentenceOf(err, fallback) {
  const said = formatApiError(err);
  return !said || said === 'Request failed' || /^[[{]/.test(said) ? fallback : said;
}

/** The 403 that says the address is not confirmed yet: `detail.error` is `email_unproven`. */
function isUnproven(err) {
  return err?.status === 403 && (err?.detail?.error === 'email_unproven' || err?.code === 'email_unproven');
}

function joinNames(ids) {
  const names = ids.map(providerLabel);
  try {
    return new Intl.ListFormat(currentLanguage(), { style: 'long', type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}

/** The rule `POST auth/oauth/set-password` holds a first password to. */
function meetsFirstPasswordRule(value) {
  return value.length >= 8
    && value.length <= 128
    && /[a-z]/.test(value)
    && /[A-Z]/.test(value)
    && /\d/.test(value)
    && /[^a-zA-Z0-9]/.test(value);
}

/**
 * The address has to be confirmed before a password can be added or a sign-in
 * account connected. The one button sends the confirmation link; `state` is the
 * page's single record of that send, so every place that asks reads the same answer.
 */
function ConfirmEmail({ t, email, reason, state, onSend, mayDropLinks, compact = false }) {
  return html`
    <div class="mcsh-mfa-stack">
      <${MfaNote} tone="warn" title=${t('profile_page.confirm.title')}>
        <p>${t(reason === 'password' ? 'profile_page.confirm.forPassword' : 'profile_page.confirm.forConnect', { email })}</p>
        ${mayDropLinks && !compact && html`<p class="mcsh-mt-sm">${t('profile_page.confirm.linksMayGo')}</p>`}
      <//>
      ${state.sent && html`<${Notice} tone="ok">${t('profile_page.verificationSent', { email })}<//>`}
      ${state.error && html`<${Notice} tone="err">${state.error}<//>`}
      <div class="mcsh-mfa-actions mcsh-mfa-actions--tight">
        <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${state.busy} aria-busy=${state.busy ? 'true' : undefined} onClick=${onSend}>
          ${state.busy ? t('profile_page.confirm.sending') : t('profile_page.resendCode')}
        </button>
      </div>
      ${!compact && html`
        <p class="mcsh-muted mcsh-sm">
          ${t('profile_page.confirm.noAccess')}${' '}
          <a class="mcsh-link" href="/support" onClick=${go('/support')}>${t('profile_page.contactSupport')}</a>
        </p>
      `}
    </div>
  `;
}

/** The first password of an account that signs in another way: a button, then a form with labels. */
function AddPassword({ t, onSaved, onUnproven }) {
  const [open, setOpen] = useState(false);
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const firstRef = useRef(null);
  const openerRef = useRef(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open) firstRef.current?.focus();
    else if (wasOpen.current) openerRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  function close() {
    setOpen(false);
    setNext('');
    setAgain('');
    setError('');
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    if (!meetsFirstPasswordRule(next)) {
      setError(t('profile_page.addPassword.rule'));
      firstRef.current?.focus();
      return;
    }
    if (next !== again) {
      setError(t('profile_page.passwordsDoNotMatch'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await setOAuthPassword(next);
      showToast(t('profile_page.passwordSetSuccessfully'));
      onSaved();
    } catch (err) {
      if (isUnproven(err)) {
        onUnproven();
        return;
      }
      setError(sentenceOf(err, t('profile_page.failedToSetPassword')));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return html`
      <div class="mcsh-mfa-actions mcsh-mfa-actions--tight">
        <button ref=${openerRef} type="button" class="mcsh-btn mcsh-btn-accent" onClick=${() => setOpen(true)}>
          ${t('profile_page.addPassword.open')}
        </button>
      </div>
    `;
  }
  return html`
    <form class="mcsh-mfa-stack mcsh-mfa-form" onSubmit=${submit} novalidate>
      <div class="mcsh-mfa-field">
        <label class="mcsh-label" for="add-password-new">${t('profile_page.newPassword')}</label>
        <input
          id="add-password-new"
          ref=${firstRef}
          class="mcsh-prof-input"
          type="password"
          maxlength="128"
          autocomplete="new-password"
          aria-describedby="add-password-rule"
          value=${next}
          onInput=${(e) => setNext(e.target.value)}
          disabled=${busy}
        />
      </div>
      <div class="mcsh-mfa-field">
        <label class="mcsh-label" for="add-password-again">${t('profile_page.confirmPassword')}</label>
        <input
          id="add-password-again"
          class="mcsh-prof-input"
          type="password"
          maxlength="128"
          autocomplete="new-password"
          value=${again}
          onInput=${(e) => setAgain(e.target.value)}
          disabled=${busy}
        />
      </div>
      <p id="add-password-rule" class="mcsh-mfa-lede">${t('profile_page.addPassword.rule')}</p>
      ${error && html`<p class="mcsh-prof-inline-err" role="alert">${error}</p>`}
      <div class="mcsh-mfa-actions mcsh-mfa-actions--tight">
        <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${busy} aria-busy=${busy ? 'true' : undefined}>
          ${busy ? t('profile_page.setting') : t('profile_page.setPassword')}
        </button>
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${close}>${t('profile_page.cancel')}</button>
      </div>
    </form>
  `;
}

/**
 * The password card of an account with none, such as one moved from the old
 * site that signs in with a provider. It says how the account signs in, then
 * offers the password when the address is confirmed and the confirmation first
 * when it is not.
 */
function NoPassword({ t, email, providers, unproven, confirm, onSend, onSaved, onUnproven }) {
  return html`
    <div class="mcsh-mfa-stack">
      <${MfaNote} title=${t('profile_page.noPasswordSet')}>
        ${providers.length > 0
          ? t('profile_page.noPassword.withProviders', { providers: joinNames(providers) })
          : t('profile_page.noPassword.plain')}
      <//>
      ${unproven
        ? html`<${ConfirmEmail} t=${t} email=${email} reason="password" state=${confirm} onSend=${onSend} mayDropLinks=${providers.length > 0} />`
        : html`<${AddPassword} t=${t} onSaved=${onSaved} onUnproven=${onUnproven} />`}
    </div>
  `;
}

/**
 * Two-factor authentication: off → link an app, then save the codes; on →
 * what is set up and how many codes are left, new codes against a current
 * code, off with the password (when the account has one) and a code. The API
 * refuses turning it off while the brand requires a factor of every customer.
 */
function TwoFactorSection({ me }) {
  const ta = useT('auth');
  const tc = useT('common');
  const passworded = hasPassword(me);
  const statusRead = useResource(MFA.key, MFA.load, {
    words: (err) => formatApiError(err) || ta('mfa.profile.loadFailed'),
  });
  const status = statusRead.data;
  const loadError = status ? '' : statusRead.error;
  const [mode, setMode] = useState('idle'); // idle | enrol | codes | regen | disable
  const [codes, setCodes] = useState(null);
  const [codeMode, setCodeMode] = useState('totp');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const reload = () => statusRead.reload();

  const on = Boolean(status?.enabled);
  const required = Boolean(status?.org_requires_mfa);
  const codesLeft = Number(status?.recovery_codes_left ?? 0);
  const lowOnCodes = on && codesLeft <= 2;

  const leave = () => {
    setMode('idle');
    setCode('');
    setCodeMode('totp');
    setPassword('');
    setFormError('');
  };

  const finishEnrol = (out) => {
    setCodes(out.recovery_codes || []);
    setMode('codes');
    reload();
  };

  const regenerate = async (e) => {
    e.preventDefault();
    if (!codeReady(code, codeMode)) return;
    setBusy(true);
    setFormError('');
    try {
      const out = await api.post('auth/mfa/recovery-codes', { code });
      setCodes(out.recovery_codes || []);
      setCode('');
      setMode('codes');
      reload();
    } catch (err) {
      setFormError(formatApiError(err) || ta('mfa.wrongCode'));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  const disable = async (e) => {
    e.preventDefault();
    if (!codeReady(code, codeMode) || (passworded && !password)) return;
    setBusy(true);
    setFormError('');
    try {
      await api.post('auth/mfa/disable', passworded ? { password, code } : { code });
      leave();
      showToast(ta('mfa.profile.turnedOff'));
      reload();
    } catch (err) {
      setFormError(formatApiError(err) || ta('mfa.profile.disableFailed'));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  const toggle = html`<${ModeToggle} mode=${codeMode} onChange=${(m) => { setCodeMode(m); setCode(''); setFormError(''); }} disabled=${busy} />`;

  let body;
  if (loadError && !status) {
    body = html`
      <${MfaNote} tone="error">
        ${loadError}${' '}
        <button type="button" class="mcsh-link mcsh-linkbtn" onClick=${reload}>${tc('actions.tryAgain')}</button>
      <//>
    `;
  } else if (mode === 'codes') {
    body = html`<${RecoveryCodes} codes=${codes || []} showSteps=${true} onDone=${() => { setCodes(null); leave(); }} />`;
  } else if (mode === 'enrol') {
    body = html`<${MfaEnrol} onEnabled=${finishEnrol} onCancel=${leave} />`;
  } else if (mode === 'regen') {
    body = html`
      <form class="mcsh-mfa-stack mcsh-mfa-form" onSubmit=${regenerate} novalidate>
        <div>
          <h3 class="mcsh-mfa-subtitle">${ta('mfa.profile.newCodes')}</h3>
          <p class="mcsh-mfa-lede">${ta('mfa.profile.regenLede', { count: codesLeft })}</p>
        </div>
        <${CodeField} id="mfa-regen-code" mode=${codeMode} value=${code} onChange=${setCode} disabled=${busy} error=${formError} />
        ${toggle}
        <div class="mcsh-mfa-actions mcsh-mfa-actions--tight">
          <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${busy || !codeReady(code, codeMode)}><${Icon} name="refresh-cw" size=${14} />${busy ? ta('mfa.profile.regenBusy') : ta('mfa.profile.regenSubmit')}</button>
          <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${leave} disabled=${busy}>${tc('actions.cancel')}</button>
        </div>
      </form>
    `;
  } else if (mode === 'disable') {
    body = html`
      <form class="mcsh-mfa-stack mcsh-mfa-form" onSubmit=${disable} novalidate>
        <${MfaNote} tone="warn" title=${ta('mfa.profile.disableTitle')}>
          ${passworded ? ta('mfa.profile.disableBodyPassword') : ta('mfa.profile.disableBodySocial')}
        <//>
        ${passworded && html`
          <div class="mcsh-mfa-field">
            <label class="mcsh-label" for="mfa-off-pw">${ta('mfa.profile.passwordLabel')}</label>
            <input id="mfa-off-pw" class="mcsh-input" type="password" autocomplete="current-password" maxlength="256" value=${password} onInput=${(e) => setPassword(e.target.value)} disabled=${busy} />
          </div>
        `}
        <${CodeField} id="mfa-off-code" mode=${codeMode} value=${code} onChange=${setCode} disabled=${busy} autoFocus=${!passworded} error=${formError} />
        ${toggle}
        <div class="mcsh-mfa-actions mcsh-mfa-actions--tight">
          <button type="submit" class="mcsh-btn mcsh-btn-danger" disabled=${busy || !codeReady(code, codeMode) || (passworded && !password)}><${Icon} name="unlock" size=${14} />${busy ? ta('mfa.profile.disableBusy') : ta('mfa.profile.disableSubmit')}</button>
          <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${leave} disabled=${busy}>${tc('actions.cancel')}</button>
        </div>
      </form>
    `;
  } else if (on) {
    body = html`
      <div class="mcsh-mfa-stack">
        <dl class="mcsh-mfa-facts">
          <div class="mcsh-mfa-fact"><dt>${ta('mfa.profile.method')}</dt><dd>${ta('mfa.profile.methodApp')}</dd></div>
          <div class="mcsh-mfa-fact"><dt>${ta('mfa.profile.enabledAt')}</dt><dd>${status.enabled_at ? shortDate(status.enabled_at) : '—'}</dd></div>
          <div class=${lowOnCodes ? 'mcsh-mfa-fact mcsh-mfa-fact--warn' : 'mcsh-mfa-fact'}><dt>${ta('mfa.profile.recoveryCodes')}</dt><dd>${ta('mfa.profile.codesLeft', { count: codesLeft })}</dd></div>
        </dl>
        ${lowOnCodes && html`
          <${MfaNote} tone="warn">
            ${codesLeft === 0 ? ta('mfa.profile.codesNone') : ta('mfa.profile.codesFew', { count: codesLeft })} ${ta('mfa.profile.codesMakeNew')}
          <//>
        `}
        ${required && html`<p class="mcsh-mfa-lede">${ta('mfa.profile.required')}</p>`}
        <div class="mcsh-mfa-actions mcsh-mfa-actions--tight">
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => { leave(); setMode('regen'); }}><${Icon} name="refresh-cw" size=${13} />${ta('mfa.profile.newCodes')}</button>
          ${!required && html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => { leave(); setMode('disable'); }}><${Icon} name="unlock" size=${13} />${ta('mfa.profile.turnOff')}</button>`}
        </div>
      </div>
    `;
  } else {
    body = html`
      <div class="mcsh-mfa-stack">
        <div class="mcsh-mfa-pitch">
          <div class="mcsh-mfa-pitch__art" aria-hidden="true"><${Icon} name="smartphone" size=${22} /></div>
          <p>
            <strong>${ta('mfa.profile.pitchTitle')}</strong>
            ${passworded ? ta('mfa.profile.pitchBodyPassword') : ta('mfa.profile.pitchBodySocial')}${required ? ` ${ta('mfa.profile.pitchRequired')}` : ''}
          </p>
        </div>
        <div class="mcsh-mfa-actions mcsh-mfa-actions--tight">
          <button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${() => { leave(); setMode('enrol'); }}><${Icon} name="shield-check" size=${15} />${ta('mfa.profile.setUp')}</button>
        </div>
      </div>
    `;
  }

  return html`
    <${Section} icon="shield" title=${ta('mfa.title')} action=${status && mode === 'idle' ? html`<${MfaStatusPill} on=${on} />` : null}>
      ${body}
    <//>
  `;
}

/** Where this account is signed in, with the one action worth having after a
 * shared or stolen laptop. The API labels a support session rather than
 * hiding it, and this shows that label. */
function SessionsSection({ t }) {
  const read = useResource(SESSIONS.key, SESSIONS.load, {
    words: (err) => formatApiError(err) || t('profile_page.sessionsLoadFailed'),
  });
  const rows = read.data;
  const error = rows ? '' : read.error;
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const load = () => read.reload();

  async function signOutOthers() {
    setBusy(true);
    try {
      const out = await api.post('auth/sessions/revoke-others', {});
      showToast(t('profile_page.sessionsEnded', { count: Number(out?.revoked || 0) }));
      setConfirming(false);
      await load();
    } catch (err) {
      showToast(formatApiError(err) || t('profile_page.sessionsLoadFailed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const list = rows || [];
  const others = list.filter((s) => !s.current).length;
  const kindNames = {
    computer: t('profile_page.deviceComputer'),
    phone: t('profile_page.devicePhone'),
    tablet: t('profile_page.deviceTablet'),
    unknown: t('profile_page.unknownDevice'),
  };
  return html`
    <${Section}
      icon="log-in"
      title=${t('profile_page.sessions')}
      action=${others > 0 && !confirming
        ? html`
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => setConfirming(true)}>
            <${Icon} name="log-out" size=${13} />
            ${t('profile_page.signOutOthers')}
          </button>
        `
        : null}
    >
      <p class="mcsh-muted mcsh-sm">${t('profile_page.sessionsSubtitle')}</p>
      ${error && html`<${Notice} tone="err">${error}<//>`}
      ${confirming
        && html`
          <div class="mcsh-prof-warn">
            <p class="mcsh-prof-warn-title">${t('profile_page.signOutOthersConfirm')}</p>
            <div class="mcsh-prof-nopass-actions">
              <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${() => setConfirming(false)}>
                ${t('profile_page.cancel')}
              </button>
              <button type="button" class="mcsh-btn mcsh-btn-danger" disabled=${busy} onClick=${signOutOthers}>
                ${busy ? html`<${Spinner} size=${14} />` : t('profile_page.signOutOthers')}
              </button>
            </div>
          </div>
        `}
      ${rows === null && !error
        ? html`<div class="mcsh-skel mcsh-prof-loading"></div>`
        : list.length === 0
          ? html`<p class="mcsh-muted mcsh-sm">${t('profile_page.noSessions')}</p>`
          : html`
            <ul class="mcsh-prof-sessions">
              ${list.map((s) => {
                // "Computer · Linux · Chrome", not the User-Agent it came from;
                // the raw string stays one hover away for anyone who wants it.
                const device = describeDevice(s.user_agent);
                const country = regionName(s.country_code, currentLanguage());
                return html`
                <li key=${s.id} class=${s.current ? 'mcsh-prof-session is-current' : 'mcsh-prof-session'}>
                  <span class="mcsh-prof-session__mark"><${Icon} name=${s.support_session ? 'life-buoy' : deviceIcon(device)} size=${16} /></span>
                  <span class="mcsh-prof-session__main">
                    <span class="mcsh-prof-session__title" title=${s.user_agent || undefined}>
                      ${s.support_session ? t('profile_page.supportSession') : deviceLabel(device, kindNames)}
                      ${s.current && html`<span class="mcsh-prof-type mcsh-prof-type--user">${t('profile_page.thisDevice')}</span>`}
                    </span>
                    <span class="mcsh-prof-session__meta">
                      ${t('profile_page.signedIn')} <span title=${dateTime(s.created_at)}>${relative(s.created_at)}</span>
                      ${s.ip_address ? html` · ${t('profile_page.fromAddress')} ${country ? html`<span class="mcsh-prof-session__place">${country}</span> · ` : ''}<code class="mcsh-prof-mono mcsh-prof-mono--sm">${s.ip_address}</code>` : ''}
                    </span>
                  </span>
                </li>
                `;
              })}
            </ul>
          `}
    <//>
  `;
}

/** The page's words and its two columns at the size they will have, drawn once the wait has lasted 300 ms. */
function ProfileSkeleton({ t }) {
  return html`
    <div class="mcsh-prof" key="wait" aria-busy="true">
      <div class="mcsh-wrap mcsh-acct-wrap">
        <a class="mcsh-acct-back" href="/account" onClick=${go('/account')}>
          <${Icon} name="chevron-left" size=${16} />
          <span>${t('profile_page.backToAccount')}</span>
        </a>
        <p class="mcsh-prof-kicker">${t('profile_page.title')}</p>
        <h1 class="mcsh-prof-title">${t('profile_page.subtitle')}</h1>
        <div class="mcsh-prof-body">
          <div class="mcsh-prof-layout">
            <div class="mcsh-prof-main">
              ${['16rem', '15rem', '14rem', '17rem', '14rem', '18rem'].map((h, i) => html`<div class="mcsh-skel mcsh-prof-card--wait" style=${`height:${h}`} key=${i}></div>`)}
            </div>
            <aside class="mcsh-prof-aside">
              ${['14rem', '10rem', '16rem'].map((h, i) => html`<div class="mcsh-skel mcsh-prof-card--wait" style=${`height:${h}`} key=${i}></div>`)}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function ProfilePage() {
  const t = useT('account');
  const ta = useT('auth');
  const tc = useT('common');
  const tn = useT('navigation');
  const display = useDisplayCurrency();
  const meRead = useResource(ME.key, ME.load, READ);
  const connectionsRead = useResource(CONNECTIONS.key, CONNECTIONS.load, READ);
  const providersRead = useResource(PROVIDERS.key, PROVIDERS.load, READ);
  const mfaRead = useResource(MFA.key, MFA.load, READ);
  const sessionsRead = useResource(SESSIONS.key, SESSIONS.load, READ);
  const me = meRead.data ?? (meRead.error ? {} : null);
  const setMe = meRead.setData;
  const connections = connectionsRead.data ?? (connectionsRead.error ? [] : null);
  const setConnections = connectionsRead.setData;
  const offered = providersRead.data ?? (providersRead.error ? [] : null);
  // The page draws once, with every card's answer in it. A first visit shows the
  // placeholder page (after 300 ms) and swaps to the real one in one step; a
  // page seen before draws at once from the cache.
  const settled = [meRead, connectionsRead, providersRead, mfaRead, sessionsRead].every(known);
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    if (settled) return undefined;
    const timer = setTimeout(() => setGaveUp(true), GATE_MS);
    return () => clearTimeout(timer);
  }, [settled]);
  const waiting = !settled && !gaveUp;
  // Edit, a password form, a note: what a press reveals slides into place.
  useGlide();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ first_name: '', last_name: '', language: 'en', currency: '' });
  const [handle, setHandle] = useState('');
  const [handleState, setHandleState] = useState({ ok: null, message: '' });
  const [handleBusy, setHandleBusy] = useState(false);
  const [handleError, setHandleError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [passwords, setPasswords] = useState({ current: '', next: '', confirm: '' });
  const [passBusy, setPassBusy] = useState(false);
  const [passError, setPassError] = useState('');
  const [passOk, setPassOk] = useState('');
  const [oauthError, setOauthError] = useState('');
  const [oauthBusy, setOauthBusy] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const [closePassword, setClosePassword] = useState('');
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState('');
  const closeCode = useReauthCode({
    hasPassword: hasPassword(me),
    connections: asList(connections),
    loading: !me || connections == null,
  });
  // The one record of asking for the confirmation email, read by every place that offers it.
  const [confirm, setConfirm] = useState({ busy: false, sent: false, error: '' });
  // A refusal said the address is not confirmed, whatever the profile read last said.
  const [needsProof, setNeedsProof] = useState(false);

  // The form starts from the customer as first read; later answers do not
  // overwrite what is being typed.
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !meRead.data) return;
    seeded.current = true;
    const user = meRead.data;
    setForm({
      first_name: firstName(user),
      last_name: lastName(user),
      language: currentLanguage(),
      currency: '',
    });
    setHandle(user?.chat_handle || '');
  }, [meRead.data]);

  // The link opens in another tab, so read the profile again when this one is looked at.
  useEffect(() => {
    if (!confirm.sent) return undefined;
    const again = () => {
      if (document.visibilityState === 'visible') meRead.reload();
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  }, [confirm.sent]);

  // Once the profile says the address is confirmed, a refusal from before no longer stands.
  useEffect(() => {
    if (needsProof && isVerified(me)) setNeedsProof(false);
  }, [me]);

  useEffect(() => {
    const wanted = handle.trim();
    if (!wanted || wanted === (me?.chat_handle || '')) {
      setHandleState({ ok: null, message: '' });
      return undefined;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const res = await api.get(
          `storefront/community/handle-available?handle=${encodeURIComponent(wanted)}`,
        );
        if (!alive) return;
        setHandleState({
          ok: !!res.available,
          message: res.available ? t('profile_page.handleAvailable', { handle: wanted }) : res.reason || t('profile_page.handleNotAvailable'),
        });
      } catch {
        if (alive) setHandleState({ ok: null, message: '' });
      }
    }, 350);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [handle, me]);

  async function saveHandle() {
    const wanted = handle.trim();
    if (!wanted || wanted === (me?.chat_handle || '')) return;
    setHandleBusy(true);
    setHandleError('');
    try {
      let updated;
      try {
        updated = await api.patch('auth/me', { chat_handle: wanted });
      } catch (err) {
        if (err?.status && err.status !== 404) throw err;
        updated = await api.patch('portal/profile', { chat_handle: wanted });
      }
      setMe((prev) => ({ ...(prev || {}), ...(updated || {}), chat_handle: updated?.chat_handle ?? wanted }));
      setHandleState({ ok: null, message: '' });
    } catch (err) {
      setHandleError(sentenceOf(err, t('profile_page.couldNotSaveDisplayName')));
    } finally {
      setHandleBusy(false);
    }
  }

  async function saveProfile() {
    setSaving(true);
    setSaveError('');
    try {
      const patch = {};
      if (form.first_name !== firstName(me)) patch.first_name = form.first_name.trim() || undefined;
      if (form.last_name !== lastName(me)) patch.last_name = form.last_name.trim() || undefined;
      if (Object.keys(patch).length) {
        const updated = await api.patch('portal/profile', patch);
        setMe((prev) => ({ ...(prev || {}), ...(updated || {}), ...patch }));
      }
      if (form.currency && form.currency !== display.code) {
        try {
          await persistPreferredCurrency(form.currency);
        } catch (err) {
          setForm((f) => ({ ...f, currency: '' }));
          setSaveError(sentenceOf(err, tn('currency.updateFailed')));
          return;
        }
      }
      if (form.language && form.language !== currentLanguage()) {
        rememberLanguage(form.language);
        window.location.reload();
        return;
      }
      setEditing(false);
    } catch (err) {
      setSaveError(sentenceOf(err, t('profile_page.failedUpdateProfile')));
    } finally {
      setSaving(false);
    }
  }

  function cancelEdit() {
    setEditing(false);
    setSaveError('');
    setForm({
      first_name: firstName(me),
      last_name: lastName(me),
      language: currentLanguage(),
      currency: '',
    });
  }

  // The same rule `changePassword` enforces, read while typing so the form
  // can say what is wrong before it is submitted.
  const passTyped = Boolean(passwords.current || passwords.next || passwords.confirm);
  const passHint = !passTyped
    ? ''
    : !passwords.current
      ? t('profile_page.passwordRequired')
      : passwords.next.length > 0 && passwords.next.length < MIN_PASSWORD
        ? t('profile_page.passwordMinLength')
        : passwords.confirm.length > 0 && passwords.next !== passwords.confirm
          ? t('profile_page.passwordMismatch')
          : '';
  const passReady = Boolean(
    passwords.current
    && passwords.next.length >= MIN_PASSWORD
    && passwords.next === passwords.confirm,
  );

  async function changePassword() {
    setPassError('');
    setPassOk('');
    if (!passwords.current || !passwords.next) {
      setPassError(t('profile_page.passwordRequired'));
      return;
    }
    if (passwords.next.length < MIN_PASSWORD) {
      setPassError(t('profile_page.passwordMinLength'));
      return;
    }
    if (passwords.next !== passwords.confirm) {
      setPassError(t('profile_page.passwordMismatch'));
      return;
    }
    setPassBusy(true);
    try {
      await api.patch('portal/profile', {
        current_password: passwords.current,
        password: passwords.next,
      });
      setPasswords({ current: '', next: '', confirm: '' });
      setPassOk(t('profile_page.passwordChanged'));
    } catch (err) {
      setPassError(sentenceOf(err, t('profile_page.failedChangePassword')));
    } finally {
      setPassBusy(false);
    }
  }

  async function sendConfirmation() {
    if (confirm.busy) return;
    setConfirm({ busy: true, sent: false, error: '' });
    try {
      const out = await api.post('auth/resend-verification');
      if (out?.sent === false && out?.reason === 'already_verified') {
        setNeedsProof(false);
        setMe((prev) => ({ ...(prev || {}), email_verified: true }));
        meRead.reload();
        setConfirm({ busy: false, sent: false, error: '' });
        showToast(t('profile_page.confirm.already'));
        return;
      }
      if (out?.sent === false) {
        setConfirm({ busy: false, sent: false, error: t('profile_page.confirm.unavailable') });
        return;
      }
      setConfirm({ busy: false, sent: true, error: '' });
    } catch (err) {
      setConfirm({
        busy: false,
        sent: false,
        error: err?.status === 429 ? t('profile_page.confirm.wait') : sentenceOf(err, t('profile_page.failedResend')),
      });
    }
  }

  async function connectProvider(id) {
    setOauthBusy(`connect:${id}`);
    setOauthError('');
    try {
      const result = await startOAuth(id);
      if (result.type === 'linked') {
        const data = await fetchOAuthConnections();
        setConnections(asList(data));
      } else if (result.type === 'error' && result.error === 'email_unproven') {
        setNeedsProof(true);
      } else if (result.type === 'error' && result.error !== 'cancelled') {
        // A code with no sentence of its own comes back wrapped around the code, which no one should read.
        const said = result.error ? oauthErrorMessage(result.error, result) : '';
        setOauthError(said && !said.includes(result.error) ? said : t('profile_page.failedToConnectProvider'));
      }
    } catch (err) {
      if (isUnproven(err)) setNeedsProof(true);
      else setOauthError(sentenceOf(err, t('profile_page.failedToConnectProvider')));
    } finally {
      setOauthBusy('');
    }
  }

  async function disconnectProvider(id) {
    if ((connections || []).length <= 1 && !hasPassword(me)) {
      setOauthError(t('profile_page.cannotDisconnectLastProvider'));
      return;
    }
    setOauthBusy(`disconnect:${id}`);
    setOauthError('');
    try {
      await disconnectOAuthProvider(id);
      setConnections((prev) => (prev || []).filter((row) => row.provider !== id));
    } catch (err) {
      setOauthError(sentenceOf(err, t('profile_page.failedToDisconnectProvider')));
    } finally {
      setOauthBusy('');
    }
  }

  async function closeAccount(extra = {}) {
    setCloseBusy(true);
    setCloseError('');
    try {
      const body = {};
      if (extra.reauthToken) body.reauth_token = extra.reauthToken;
      else if (hasPassword(me) && closePassword) body.password = closePassword;
      await api.post('portal/account/close', body);
      clearTokens();
      window.location.href = '/login?deleted=true';
    } catch (err) {
      setCloseError(sentenceOf(err, t('profile_page.failedDeleteAccount')));
      setCloseBusy(false);
    }
  }

  async function closeWithProvider(provider) {
    setCloseError('');
    const check = await confirmAccountOAuth(provider);
    if (!check.ok) {
      setCloseError(reauthErrorMessage(check.reason, ta));
      return;
    }
    await closeAccount({ reauthToken: check.reauthToken });
  }

  async function closeWithCode() {
    setCloseError('');
    const reauthToken = await closeCode.verify();
    if (reauthToken) await closeAccount({ reauthToken });
  }

  if (waiting || !me) return html`<${ProfileSkeleton} t=${t} />`;

  const username = displayUsername(me) || t('profile_page.notAvailable');
  const verified = isVerified(me) && !needsProof;
  const passworded = hasPassword(me);
  const admin = isAdmin(me);
  const linkedIds = asList(connections).map((row) => row?.provider).filter(Boolean);

  return html`
    <div class="mcsh-prof" key="page">
      <div class="mcsh-wrap mcsh-acct-wrap">
        <a class="mcsh-acct-back" href="/account" onClick=${go('/account')}>
          <${Icon} name="chevron-left" size=${16} />
          <span>${t('profile_page.backToAccount')}</span>
        </a>
        <p class="mcsh-prof-kicker">${t('profile_page.title')}</p>
        <h1 class="mcsh-prof-title">${t('profile_page.subtitle')}</h1>

        <div class="mcsh-prof-body">
        ${/* Two columns, like the hub. One 896px column left 192px dead
             on each side of a 1280px frame, and made the page 2625px
             tall: a settings page you scroll rather than scan. */ ''}
        <div class="mcsh-prof-layout">
          <div class="mcsh-prof-main">
          <${Section}
            icon="user"
            title=${t('profile_page.personalInfo')}
            action=${!editing
              && html`
                <button type="button" class="mcsh-prof-edit" onClick=${() => setEditing(true)}>
                  ${t('profile_page.editProfile')}
                </button>
              `}
          >
            <div class="mcsh-prof-grid mcsh-prof-grid--2">
              <${Field} label=${t('profile_page.username')}>
                <p class="mcsh-prof-value">${username}</p>
              <//>
              <${Field} label=${t('profile_page.email')}>
                <div class="mcsh-prof-email">
                  <p class="mcsh-prof-value">${me.email || t('profile_page.notAvailable')}</p>
                  <span class=${verified ? 'mcsh-prof-badge mcsh-prof-badge--ok' : 'mcsh-prof-badge mcsh-prof-badge--warn'}>
                    ${verified ? t('profile_page.verified') : t('profile_page.notVerified')}
                  </span>
                </div>
                ${!verified
                  && html`
                    <button
                      type="button"
                      class="mcsh-prof-resend"
                      disabled=${confirm.busy}
                      onClick=${sendConfirmation}
                    >
                      ${confirm.busy ? t('profile_page.confirm.sending') : t('profile_page.resendCode')}
                    </button>
                    ${confirm.sent && html`<p class="mcsh-prof-inline-ok" role="status">${t('profile_page.verificationSent', { email: me.email })}</p>`}
                    ${confirm.error && html`<p class="mcsh-prof-inline-err" role="alert">${confirm.error}</p>`}
                  `}
              <//>
              <${Field} label=${t('profile_page.firstName')} hint=${t('profile_page.nameOnInvoices')}>
                ${editing
                  ? html`
                      <input
                        class="mcsh-prof-input"
                        type="text"
                        maxlength="100"
                        aria-label=${t('profile_page.firstName')}
                        placeholder=${t('profile_page.firstNamePlaceholder')}
                        value=${form.first_name}
                        onInput=${(e) => setForm((f) => ({ ...f, first_name: e.target.value }))}
                      />
                    `
                  : html`<p class="mcsh-prof-value">${firstName(me) || t('profile_page.notAvailable')}</p>`}
              <//>
              <${Field} label=${t('profile_page.lastName')}>
                ${editing
                  ? html`
                      <input
                        class="mcsh-prof-input"
                        type="text"
                        maxlength="100"
                        aria-label=${t('profile_page.lastName')}
                        placeholder=${t('profile_page.lastNamePlaceholder')}
                        value=${form.last_name}
                        onInput=${(e) => setForm((f) => ({ ...f, last_name: e.target.value }))}
                      />
                    `
                  : html`<p class="mcsh-prof-value">${lastName(me) || t('profile_page.notAvailable')}</p>`}
              <//>
            </div>
            <div class="mcsh-prof-grid mcsh-prof-grid--2">
              <${Field} label=${t('profile_page.language')}>
                ${editing
                  ? html`
                      <${LanguagePicker}
                        value=${form.language}
                        onChange=${(language) => setForm((f) => ({ ...f, language }))}
                      />
                    `
                  : html`<p class="mcsh-prof-value">${NATIVE_NAMES[currentLanguage()] || currentLanguage()}</p>`}
              <//>
              <${Field} label=${tn('currency.label')}>
                ${editing
                  ? html`
                      <${CurrencyField}
                        id="profile-currency"
                        value=${form.currency || display.code}
                        onChange=${(currency) => setForm((f) => ({ ...f, currency }))}
                      />
                    `
                  : html`<p class="mcsh-prof-value">${currencyName(display.code)} (${display.code})</p>`}
                ${editing && html`<p class="mcsh-sm mcsh-muted" style="margin:0.4rem 0 0">${tn('currency.note')}</p>`}
              <//>
            </div>
            ${saveError && html`<${Notice} tone="err">${saveError}<//>`}
            ${editing
              && html`
                <div class="mcsh-prof-edit-actions">
                  <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${saving} onClick=${cancelEdit}>
                    ${t('profile_page.cancel')}
                  </button>
                  <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-prof-save" disabled=${saving} onClick=${saveProfile}>
                    ${saving ? t('profile_page.saving') : t('profile_page.saveChanges')}
                  </button>
                </div>
              `}
          <//>
          <${Section} icon="users" title=${t('profile_page.publicIdentity')}>
            <p class="mcsh-muted mcsh-sm" style="margin:0 0 1rem">
              ${t('profile_page.displayNameExplainer')}
            </p>
            <${Field} label=${t('profile_page.displayName')}>
              <input
                class="mcsh-prof-input"
                type="text"
                maxlength="20"
                aria-label=${t('profile_page.displayName')}
                autocomplete="off"
                spellcheck="false"
                value=${handle}
                disabled=${Number(me.chat_handle_locked_for) > 0 || handleBusy}
                aria-invalid=${handleState.ok === false ? 'true' : 'false'}
                onInput=${(e) => setHandle(e.target.value)}
              />
              <p class=${`mcsh-sm ${handleState.ok === false ? 'mcsh-warn-text' : 'mcsh-muted'}`} style="margin:0.4rem 0 0">
                ${Number(me.chat_handle_locked_for) > 0
                  ? t('profile_page.canChangeAgainIn', { count: Math.max(1, Math.round(Number(me.chat_handle_locked_for) / 86400)) })
                  : handleState.message || t('profile_page.displayNameHint')}
              </p>
            <//>
            ${handleError && html`<${Notice} tone="err">${handleError}<//>`}
            <div class="mcsh-prof-edit-actions" style="margin-top:1rem">
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent"
                disabled=${handleBusy || handle.trim() === (me.chat_handle || '')}
                onClick=${saveHandle}
              >
                ${handleBusy ? t('profile_page.saving') : t('profile_page.saveChanges')}
              </button>
            </div>
          <//>
          <${Section} icon="mail" title=${tc('marketing.consent.title')}>
            <${MarketingSwitch} me=${me} onChange=${(updated) => setMe((prev) => ({ ...(prev || {}), ...(updated || {}) }))} />
          <//>
          <${Section} icon="shield" title=${t('profile_page.security')}>
            ${passworded ? html`
            <div class="mcsh-prof-grid mcsh-prof-grid--3">
              <${Field} label=${t('profile_page.currentPassword')}>
                <input
                  class="mcsh-prof-input"
                  type="password"
                  maxlength="4096"
                  autocomplete="current-password"
                  aria-label=${t('profile_page.currentPassword')}
                  placeholder=${t('profile_page.currentPasswordPlaceholder')}
                  value=${passwords.current}
                  onInput=${(e) => setPasswords((p) => ({ ...p, current: e.target.value }))}
                />
              <//>
              <${Field} label=${t('profile_page.newPassword')}>
                <input
                  class="mcsh-prof-input"
                  type="password"
                  maxlength="128"
                  autocomplete="new-password"
                  aria-label=${t('profile_page.newPassword')}
                  placeholder=${t('profile_page.newPasswordPlaceholder')}
                  value=${passwords.next}
                  onInput=${(e) => setPasswords((p) => ({ ...p, next: e.target.value }))}
                />
              <//>
              <${Field} label=${t('profile_page.confirmPassword')}>
                <input
                  class="mcsh-prof-input"
                  type="password"
                  maxlength="128"
                  autocomplete="new-password"
                  aria-label=${t('profile_page.confirmPassword')}
                  placeholder=${t('profile_page.confirmPasswordPlaceholder')}
                  value=${passwords.confirm}
                  onInput=${(e) => setPasswords((p) => ({ ...p, confirm: e.target.value }))}
                />
              <//>
            </div>
            ${/* Said "passwords do not match" only after you had filled three
                 fields and pressed the button. It says so as you type now, and
                 the button does not offer a submit that cannot succeed. */ ''}
            ${!passError && passHint && html`<p class="mcsh-prof-hint">${passHint}</p>`}
            ${passError && html`<${Notice} tone="err">${passError}<//>`}
            ${passOk && html`<${Notice} tone="ok">${passOk}<//>`}
            <button
              type="button"
              class="mcsh-btn mcsh-btn-accent"
              disabled=${passBusy || !passReady}
              onClick=${changePassword}
            >
              ${passBusy ? t('profile_page.updatingPassword') : t('profile_page.updatePassword')}
            </button>
            ` : html`
              <${NoPassword}
                t=${t}
                email=${me.email}
                providers=${linkedIds}
                unproven=${!verified}
                confirm=${confirm}
                onSend=${sendConfirmation}
                onSaved=${() => setMe((prev) => ({ ...(prev || {}), has_password: true }))}
                onUnproven=${() => setNeedsProof(true)}
              />
            `}
          <//>
          <${TwoFactorSection} me=${me} />
          <${Section} icon="link" title=${t('profile_page.connectedAccounts')}>
            ${!verified && html`
              <${ConfirmEmail} t=${t} email=${me.email} reason="connect" state=${confirm} onSend=${sendConfirmation} mayDropLinks=${linkedIds.length > 0} compact=${!passworded} />
            `}
            ${oauthError && html`<${Notice} tone="err">${oauthError}<//>`}
            ${connections === null || offered === null
              ? html`<div class="mcsh-skel mcsh-prof-oauth-boot"></div>`
              : html`
                  <div class="mcsh-prof-oauth">
                    ${OAUTH_PROVIDERS.filter(
                      // What the site offers, plus anything already connected so it can be removed.
                      (provider) => offered.includes(provider.id) || connectionFor(connections, provider.id),
                    ).map((provider) => {
                      const linked = connectionFor(connections, provider.id);
                      const connecting = oauthBusy === `connect:${provider.id}`;
                      const disconnecting = oauthBusy === `disconnect:${provider.id}`;
                      return html`
                        <div class="mcsh-prof-oauth-row" key=${provider.id}>
                          <div class="mcsh-prof-oauth-id">
                            <span class="mcsh-prof-oauth-icon">${providerIcon(provider.id, { size: 20 })}</span>
                            <div>
                              <p class="mcsh-prof-oauth-name">${provider.label}</p>
                              <p class=${linked ? 'mcsh-prof-oauth-sub' : 'mcsh-prof-oauth-sub mcsh-prof-oauth-sub--off'}>
                                ${linked
                                  ? linked.provider_username || linked.provider_email
                                  : t('profile_page.notConnected')}
                              </p>
                            </div>
                          </div>
                          ${linked
                            ? html`
                                <button
                                  type="button"
                                  class="mcsh-prof-oauth-off"
                                  disabled=${disconnecting}
                                  onClick=${() => disconnectProvider(provider.id)}
                                >
                                  ${disconnecting
                                    ? html`<${Icon} name="loader" size=${12} class="mcsh-spin-icon" />`
                                    : html`<${Icon} name="x" size=${12} />`}
                                  ${t('profile_page.disconnect')}
                                </button>
                              `
                            : html`
                                <button
                                  type="button"
                                  class="mcsh-prof-oauth-on"
                                  disabled=${connecting || !verified}
                                  onClick=${() => connectProvider(provider.id)}
                                >
                                  ${connecting
                                    ? html`<${Icon} name="loader" size=${12} class="mcsh-spin-icon" />`
                                    : html`<${Icon} name="link" size=${12} />`}
                                  ${t('profile_page.connect')}
                                </button>
                              `}
                        </div>
                      `;
                    })}
                  </div>
                `}
          <//>

          <${SessionsSection} t=${t} />
          </div>

          <aside class="mcsh-prof-aside">
          <${Section} icon="info" title=${t('profile_page.accountInfo')}>
            <div class="mcsh-prof-facts">
              <div>
                <p class="mcsh-prof-label">${t('profile_page.userId')}</p>
                <p class="mcsh-prof-mono">#${me.id ?? t('profile_page.notAvailable')}</p>
              </div>
              ${me.uuid
                && html`
                  <div class="mcsh-prof-fact-wide">
                    <p class="mcsh-prof-label">${t('profile_page.uuid')}</p>
                    <p class="mcsh-prof-mono mcsh-prof-mono--sm">${me.uuid}</p>
                  </div>
                `}
              <div>
                <p class="mcsh-prof-label">${t('profile_page.memberSince')}</p>
                <p class="mcsh-prof-value">${me.created_at ? shortDate(me.created_at) : t('profile_page.notAvailable')}</p>
              </div>
              <div>
                <p class="mcsh-prof-label">${t('profile_page.accountType')}</p>
                <span class=${admin ? 'mcsh-prof-type mcsh-prof-type--admin' : 'mcsh-prof-type mcsh-prof-type--user'}>
                  ${admin ? t('profile_page.administrator') : t('profile_page.user')}
                </span>
              </div>
            </div>
          <//>

            <section class="mcsh-prof-card mcsh-prof-help">
              <div class="mcsh-prof-card-head">
                <div class="mcsh-prof-card-title">
                  <span class="mcsh-prof-mark"><${Icon} name="life-buoy" size=${16} /></span>
                  <h2>${t('profile_page.needHelp', { defaultValue: 'Account help' })}</h2>
                </div>
              </div>
              <div class="mcsh-prof-card-body">
                <p class="mcsh-muted mcsh-sm">
                  ${t('profile_page.needHelpBody', {
                    defaultValue: 'Staff can change an email you cannot access, or recover an account you are locked out of.',
                  })}
                </p>
                <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-mt-sm" href="/support" onClick=${go('/support')}>
                  ${t('profile_page.contactSupport', { defaultValue: 'Contact support' })}
                </a>
              </div>
            </section>
          </aside>
        </div>

        ${/* Full width and last: the one section here you cannot undo. */ ''}
          <${Section} icon="trash" title=${t('profile_page.dangerZone')} danger>
            <h3 class="mcsh-prof-danger-title">${t('profile_page.deleteAccount')}</h3>
            <p class="mcsh-prof-danger-copy">${t('profile_page.deleteAccountDesc')}</p>
            ${closeError && html`<${Notice} tone="err">${closeError}<//>`}
            ${confirmClose
              ? html`
                  <div class="mcsh-prof-delete-confirm">
                    <div class="mcsh-prof-warn">
                      <p class="mcsh-prof-warn-title">${t('profile_page.deleteConfirmTitle')}</p>
                      <p>${t('profile_page.deleteConfirmDesc')}</p>
                    </div>
                    <${StepUpFields}
                      code=${closeCode}
                      hasPassword=${passworded}
                      connections=${asList(connections)}
                      password=${closePassword}
                      busy=${closeBusy}
                      loading=${connections == null}
                      inputClass="mcsh-prof-input"
                      passwordLabel=${t('profile_page.currentPassword')}
                      passwordPlaceholder=${t('profile_page.currentPasswordPlaceholder')}
                      onPassword=${setClosePassword}
                      onOauth=${closeWithProvider}
                    />
                    <div class="mcsh-prof-edit-actions">
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-ghost"
                        disabled=${closeBusy}
                        onClick=${() => {
                          setConfirmClose(false);
                          setCloseError('');
                        }}
                      >
                        ${t('profile_page.cancel')}
                      </button>
                      <button
                        type="button"
                        class="mcsh-btn mcsh-prof-delete-go"
                        disabled=${closeBusy || (closeCode.active ? !closeCode.ready : !passworded || !closePassword)}
                        onClick=${closeCode.active ? closeWithCode : closeAccount}
                      >
                        ${closeBusy ? t('profile_page.deleting') : t('profile_page.yesDeleteAccount')}
                      </button>
                    </div>
                  </div>
                `
              : html`
                  <button type="button" class="mcsh-prof-delete" onClick=${() => setConfirmClose(true)}>
                    ${t('profile_page.deleteMyAccount')}
                  </button>
                `}
          <//>
        </div>
      </div>
    </div>
  `;
}
