/**
 * The staff gate: sign in, the second factor when the member has one (or
 * must set one up because the brand requires it), forgot and reset.
 *
 * It borrows the console's own shape rather than the customer login's: a rail
 * carrying the brand lockup from the console bar (logo, Staff chip,
 * "MCServerHost") and three lines on what is behind the door, then the form.
 * Under 1024px the rail folds into a strip above the form. The point of the
 * rail is to be recognizable at a glance as not the customer sign-in, which is
 * where members kept ending up.
 *
 * Every step is the same form: one title, one line under it, the fields, a
 * primary button, and the API's own reason in a danger callout when it says
 * no. The first field takes focus on each step by hand, because the
 * `autofocus` attribute is honored once per document and the gate changes
 * steps without a load.
 *
 * Signing in also opens the storefront as the member's own customer account
 * (staff are customers too), so the whole site works for them as for anyone.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import {
  browserName, forgetRememberedDevice, getRememberedDevice, isStaffLoggedIn, setRememberedDevice, setStaffTokens,
} from '../staff-auth.js';
import { setTokens as setCustomerTokens } from '../auth.js';
import { navigate } from '../router.js';
import { showToast } from '../components/toast.js';
import { Icon } from '../lib/icons.js';
import { turnstileSiteKey, useBranding } from '../lib/branding.js';
import { Turnstile } from '../components/turnstile.js';
import { Button, Callout, Checkbox, Field, TextInput, describe, go } from '../components/staff-ui.js';
import { CodeInput, MfaEnrol, RecoveryCodes, bearerHeaders, codeReady, rememberLabel } from '../components/staff-mfa.js';

const html = htm.bind(h);

function safeNext() {
  const next = new URLSearchParams(window.location.search).get('next');
  if (next && next.startsWith('/staff') && !next.startsWith('//')) return next;
  return '/staff';
}

/** Moves the caret into the step's first field on mount, unless the member already put it somewhere. */
function useAutofocus(id) {
  useEffect(() => {
    const el = document.getElementById(id);
    const busy = document.activeElement && document.activeElement !== document.body;
    if (el && !busy) el.focus({ preventScroll: true });
  }, [id]);
}

/**
 * Whether the brand asks for a captcha, and whether the form has one to send.
 * The submit stays disabled until the widget answers, and again after a
 * failed attempt until it answers once more. That way a member cannot send
 * the server a request it would refuse for lack of a token.
 */
function useCaptchaGate(token) {
  const required = Boolean(turnstileSiteKey(useBranding()));
  return { required, satisfied: !required || Boolean(token) };
}

/** Shown under the captcha's place when its script was blocked, since the submit stays closed. */
const captchaFallback = () => html`
  <${Callout} tone="warn" compact>
    The verification check could not load. Allow challenges.cloudflare.com in any content blocker and reload.
  <//>
`;

//: Three lines on what is behind the door, each with an icon the console uses.
const POINTS = [
  { icon: 'search', text: 'Find any customer, order, server, invoice or ticket from one search' },
  { icon: 'inbox', text: 'Answer tickets, decide refunds and unstick orders from one desk' },
  { icon: 'shield', text: 'Anything that moves money or touches a running server asks you to confirm first' },
];

/** `wide` gives the enrol and recovery-code steps the QR grid's room. */
function StaffGate({ title, lede, children, foot, wide = false }) {
  return html`
    <div class="mcsh-staff-gate">
      <aside class="mcsh-staff-gate__rail">
        <a class="mcsh-staff-brand mcsh-staff-gate__brand" href="/" onClick=${go('/')}>
          <img src="/assets/images/logo-128.webp" alt="" width="28" height="28" />
          <span class="mcsh-staff-mark">Staff</span>
          <span class="mcsh-staff-gate__brand-name">MCServerHost</span>
        </a>
        <div class="mcsh-staff-gate__intro">
          <ul class="mcsh-staff-gate__points">
            ${POINTS.map((point) => html`
              <li key=${point.icon}>
                <span class="mcsh-staff-gate__point-icon"><${Icon} name=${point.icon} size=${14} /></span>
                <span>${point.text}</span>
              </li>
            `)}
          </ul>
        </div>
        <a class="mcsh-staff-gate__back" href="/" onClick=${go('/')}>
          <${Icon} name="arrow-left" size=${16} />
          <span class="mcsh-staff-hide-sm">Back to MCServerHost</span>
          <span class="mcsh-staff-gate__back-short">Back</span>
        </a>
      </aside>
      <main class="mcsh-staff-gate__panel">
        <div class=${wide ? 'mcsh-staff-gate__form mcsh-staff-gate__form--wide' : 'mcsh-staff-gate__form'}>
          <h1 class="mcsh-staff-gate__title">${title}</h1>
          ${lede && html`<p class="mcsh-staff-gate__lede">${lede}</p>`}
          ${children}
          ${foot && html`<p class="mcsh-staff-gate__foot">${foot}</p>`}
        </div>
      </main>
    </div>
  `;
}

/**
 * Second step of signing in: the code from the authenticator, or a recovery
 * code in the same field. `pending` is the short-lived token `login` handed
 * back; it rides in the Authorization header and is never stored. When the
 * brand remembers browsers (`days` is not 0) a box under the code asks for
 * this one to be remembered: the next sign-in here then needs the password
 * alone, until the days run out or the member forgets the browser.
 */
function MfaChallenge({ pending, onDone, onBack }) {
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const offered = pending.rememberDays == null || Number(pending.rememberDays) > 0;

  const submit = async (e) => {
    e.preventDefault();
    if (!codeReady(code)) return;
    setBusy(true);
    setError('');
    try {
      const body = { code: code.trim() };
      if (offered && remember) {
        body.remember_device = true;
        body.device_label = browserName() || undefined;
      }
      const out = await staffApi.post('staff/auth/mfa/verify', body, bearerHeaders(pending.mfa_token));
      onDone(out, { remember: offered && remember });
    } catch (err) {
      setError(describe(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <form onSubmit=${submit}>
      ${error && html`<${Callout} tone="danger">${error}<//>`}
      <${CodeInput} id="staff-mfa-code" value=${code} onChange=${setCode} disabled=${busy} hint="Six digits from the app" />
      ${offered && html`
        <div class="mcsh-staff-gate__remember">
          <${Checkbox} id="staff-remember" label=${rememberLabel(pending.rememberDays)} description="The password is still asked every time. Forget it any time from My account." checked=${remember} onChange=${setRemember} disabled=${busy} />
        </div>
      `}
      <${Button} type="submit" variant="accent" size="lg" block loading=${busy} disabled=${busy || !codeReady(code)}>Continue<//>
      <p class="mcsh-staff-gate__foot">
        Without the authenticator, a ten-character recovery code goes in the same field
        <span class="mcsh-staff-gate__dot" aria-hidden="true">·</span>
        <a class="mcsh-link" href="/staff/login" onClick=${(e) => { e.preventDefault(); onBack(); }}>Start over</a>
      </p>
    </form>
  `;
}

export function StaffLoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [turnstile, setTurnstile] = useState('');
  // Bumped after every failed attempt: the token that went with it is spent
  // on the server, so the widget must run again before the next try.
  const [captchaRun, setCaptchaRun] = useState(0);
  const gate = useCaptchaGate(turnstile);
  // `null` until the password step answers; then the pending token plus
  // which second step it needs: `verify` (has a factor) or `enrol` (must
  // set one up because the brand requires it).
  const [pending, setPending] = useState(null);
  const [recovery, setRecovery] = useState(null);
  // The remember box on the enrolment step, as the code step has its own.
  const [rememberEnrol, setRememberEnrol] = useState(false);
  useAutofocus('staff-email');

  if (isStaffLoggedIn() && !loading && !recovery) {
    navigate(safeNext());
  }

  const finish = (data, message = 'Signed in to staff', { remember = true } = {}) => {
    setStaffTokens(data.access_token, data.refresh_token);
    // Staff are customers too: the same sign-in opens the storefront as the
    // member's own account, so the whole site works for them as for anyone.
    const own = data.customer_session;
    if (own?.access_token) setCustomerTokens(own.access_token, own.refresh_token || null, { newSession: true });
    const stored = getRememberedDevice(email);
    const device = data.trusted_device;
    if (device?.token) {
      setRememberedDevice(email, { id: device.id, token: device.token });
    } else if (device?.id != null && stored) {
      setRememberedDevice(email, { id: device.id, token: stored.token });
    } else if (!remember && stored) {
      // The box was left empty: this browser stops standing in for the code, here and on the server.
      forgetRememberedDevice(email);
      if (stored.id != null) staffApi.delete(`staff/auth/trusted-devices/${encodeURIComponent(stored.id)}`).catch(() => {});
    }
    showToast(message);
    navigate(safeNext());
  };

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await staffApi.post('staff/auth/login', {
        email,
        password,
        turnstile_token: turnstile || undefined,
        trusted_device_token: getRememberedDevice(email)?.token || undefined,
      });
      // The API refused the remembered browser (forgotten, expired, or the brand stopped remembering).
      if (data.trusted_device_rejected) forgetRememberedDevice(email);
      if (data.mfa_required) {
        setPending({ mfa_token: data.mfa_token, step: 'verify', rememberDays: data.remember_device_days ?? null });
        return;
      }
      if (data.mfa_setup_required) {
        setPending({ mfa_token: data.mfa_token, step: 'enrol', rememberDays: data.remember_device_days ?? null });
        return;
      }
      finish(data, data.trusted_device ? 'Signed in to staff · remembered browser' : 'Signed in to staff');
    } catch (err) {
      setError(describe(err));
      setTurnstile('');
      setCaptchaRun((n) => n + 1);
    } finally {
      setLoading(false);
    }
  }

  const reset = () => { setPending(null); setPassword(''); setError(''); };

  if (recovery) {
    return html`
      <${StaffGate} title="Save your recovery codes" lede="Two-factor is on. Each code signs you in once if you lose the authenticator." wide>
        <${RecoveryCodes} codes=${recovery.codes} onDone=${() => finish(recovery.tokens, 'Two-factor is on · signed in to staff')} doneLabel="Continue to the console" />
      <//>
    `;
  }

  if (pending?.step === 'verify') {
    return html`
      <${StaffGate} title="Enter your code" lede=${`The code your authenticator shows for ${email}.`}>
        <${MfaChallenge} pending=${pending} onDone=${(out, choice) => finish(out, out?.how === 'recovery' ? `Signed in with a recovery code · ${out.recovery_codes_left ?? 0} left` : 'Signed in to staff', choice)} onBack=${reset} />
      <//>
    `;
  }

  if (pending?.step === 'enrol') {
    return html`
      <${StaffGate} title="Set up two-factor" lede="This brand requires a second factor for staff. Scan the code with an authenticator app, then type the six digits it shows." wide>
        <${MfaEnrol}
          bearer=${pending.mfa_token}
          compact=${true}
          remember=${pending.rememberDays == null || Number(pending.rememberDays) > 0 ? rememberEnrol : undefined}
          onRememberChange=${setRememberEnrol}
          rememberDays=${pending.rememberDays}
          onEnabled=${(out) => setRecovery({ codes: out.recovery_codes || [], tokens: { ...out.tokens, trusted_device: out.trusted_device } })}
          onCancel=${reset}
        />
      <//>
    `;
  }

  return html`
    <${StaffGate}
      title="Staff sign-in"
      lede="Sign in with the email on your staff invite."
      foot=${html`
        <a class="mcsh-link" href="/login" onClick=${go('/login')}>Customer sign-in</a>
        <span class="mcsh-staff-gate__dot" aria-hidden="true">·</span>
        <a class="mcsh-link" href="/staff/forgot-password" onClick=${go('/staff/forgot-password')}>Forgot password</a>
      `}
    >
      <form onSubmit=${onSubmit}>
        ${error && html`<${Callout} tone="danger">${error}<//>`}
        <${Field} label="Email" id="staff-email">
          <${TextInput} id="staff-email" type="email" required autofocus autocomplete="username" maxlength="255" value=${email} onChange=${setEmail} />
        <//>
        <${Field} label="Password" id="staff-password">
          <${TextInput} id="staff-password" type="password" required autocomplete="current-password" maxlength="128" value=${password} onChange=${setPassword} />
        <//>
        <${Turnstile} onToken=${setTurnstile} resetKey=${captchaRun} fallback=${captchaFallback()} />
        <${Button} type="submit" variant="accent" size="lg" block loading=${loading} disabled=${loading || !gate.satisfied}>Sign in<//>
      </form>
    <//>
  `;
}

export function StaffForgotPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [turnstile, setTurnstile] = useState('');
  const [captchaRun, setCaptchaRun] = useState(0);
  const gate = useCaptchaGate(turnstile);
  useAutofocus('staff-forgot-email');

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await staffApi.post('staff/auth/forgot-password', {
        email,
        turnstile_token: turnstile || undefined,
      });
      setSent(true);
    } catch (err) {
      setError(describe(err));
      setTurnstile('');
      setCaptchaRun((n) => n + 1);
    } finally {
      setLoading(false);
    }
  }

  return html`
    <${StaffGate}
      title="Reset your password"
      lede=${sent
        ? 'If that email belongs to staff on this brand, a set-password link is on its way.'
        : 'Type the email you sign in with; if it belongs to staff on this brand, a set-password link follows.'}
      foot=${html`
        <a class="mcsh-link" href="/staff/login" onClick=${go('/staff/login')}>Back to staff sign-in</a>
      `}
    >
      ${sent ? html`
        <div class="mcsh-staff-gate__sent" role="status">
          <span class="mcsh-staff-gate__sent-icon"><${Icon} name="mail-check" size=${18} /></span>
          <div>
            <strong>Check ${email}</strong>
            <p>The link works once and expires; if it has, ask for another from this page.</p>
          </div>
        </div>
      ` : html`
        <form onSubmit=${onSubmit}>
          ${error && html`<${Callout} tone="danger">${error}<//>`}
          <${Field} label="Email" id="staff-forgot-email">
            <${TextInput} id="staff-forgot-email" type="email" required autofocus autocomplete="email" maxlength="255" value=${email} onChange=${setEmail} />
          <//>
          <${Turnstile} onToken=${setTurnstile} resetKey=${captchaRun} fallback=${captchaFallback()} />
          <${Button} type="submit" variant="accent" size="lg" block loading=${loading} disabled=${loading || !gate.satisfied}>Send link<//>
        </form>
      `}
    <//>
  `;
}

export function StaffResetPage() {
  const token = new URLSearchParams(window.location.search).get('token') || '';
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  useAutofocus('staff-new-password');

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await staffApi.post('staff/auth/reset-password', { token, password });
      showToast('Password saved · sign in with it');
      navigate('/staff/login');
    } catch (err) {
      setError(describe(err));
    } finally {
      setLoading(false);
    }
  }

  return html`
    <${StaffGate}
      title="Set a new password"
      lede="Choose a password for the console, then sign in with it."
      foot=${html`
        <a class="mcsh-link" href="/staff/login" onClick=${go('/staff/login')}>Back to staff sign-in</a>
      `}
    >
      <form onSubmit=${onSubmit}>
        ${error && html`<${Callout} tone="danger">${error}<//>`}
        ${!token && html`<${Callout} tone="danger">This link is missing its token. Open the link from your email, or ask for a new one.<//>`}
        <${Field} label="New password" id="staff-new-password" hint="At least 8 characters">
          <${TextInput} id="staff-new-password" type="password" required autofocus autocomplete="new-password" minlength="8" maxlength="128" value=${password} onChange=${setPassword} disabled=${!token} />
        <//>
        <${Button} type="submit" variant="accent" size="lg" block loading=${loading} disabled=${loading || !token}>Save password<//>
      </form>
    <//>
  `;
}
