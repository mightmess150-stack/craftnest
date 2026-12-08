/**
 * Two-factor pieces the staff console shares.
 *
 * `CodeInput` is the six-digit field (a ten-character recovery code fits
 * too). `MfaEnrol` runs setup → scan → confirm and shows the recovery codes
 * exactly once; it works both from My account (a full session) and from the
 * sign-in page (a pending session that only the MFA routes accept, passed in
 * as `bearer`). `RecoveryCodes` is the one-time sheet with copy and download.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { browserName } from '../staff-auth.js';
import { showToast } from '../components/toast.js';
import { Button, Callout, Checkbox, Field, TextInput, describe } from './staff-ui.js';

const html = htm.bind(h);

/** Headers that make a request ride on a pending sign-in token instead of the stored session. */
export function bearerHeaders(bearer) {
  return bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {};
}

/**
 * The code field. Numeric keypad on a phone, the browser's one-time-code
 * autofill (`autocomplete` and the matching `name`, which some password
 * managers read instead), a paste of "123 456" or a recovery code accepted
 * as typed (`codeReady` reads the digits out). A recovery code has letters, so
 * the keyboard's capitals and corrections are off. `spellcheck` and
 * `autocorrect` are boolean properties in the browser: Preact assigns the
 * string "false" or "off" to one and it reads as true, so both take `false`.
 * `autoFocus` moves the caret in on mount: the attribute alone is honored once
 * per document, and the gate changes steps without a load.
 */
export function CodeInput({ id = 'mfa-code', value, onChange, disabled = false, autoFocus = true, label = 'Code from your authenticator', hint = 'Six digits, or a recovery code' }) {
  useEffect(() => {
    if (!autoFocus) return;
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) el.focus({ preventScroll: true });
  }, [autoFocus, id]);
  return html`
    <${Field} label=${label} id=${id} hint=${hint || undefined}>
      <${TextInput}
        id=${id}
        class="mcsh-staff-code-input"
        type="text"
        mono
        inputmode="numeric"
        name="one-time-code"
        autocomplete="one-time-code"
        autocapitalize="off"
        autocorrect=${false}
        autofocus=${autoFocus || undefined}
        maxlength="14"
        placeholder="123 456"
        spellcheck=${false}
        value=${value}
        onChange=${onChange}
        disabled=${disabled}
      />
    <//>
  `;
}

/**
 * What "Remember this browser" says. The brand's own length (`days`, from the
 * password step's answer) is named when it is known; an API that does not
 * say reads plain.
 */
export function rememberLabel(days) {
  const n = Number(days);
  return Number.isFinite(n) && n > 0 ? `Remember this browser for ${n} day${n === 1 ? '' : 's'}` : 'Remember this browser';
}

export function codeReady(code) {
  const cleaned = String(code || '').replace(/[^a-z0-9]/gi, '');
  return cleaned.length === 6 || cleaned.length === 10;
}

export function RecoveryCodes({ codes, onDone, doneLabel = 'Continue' }) {
  const text = (codes || []).join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Recovery codes copied');
    } catch {
      showToast('The browser blocked the clipboard; select the codes and copy them', 'error');
    }
  };
  const download = () => {
    const blob = new Blob([`${text}\n`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'staff-recovery-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return html`
    <div class="mcsh-stack">
      <${Callout} tone="warn" title="Shown once">
        Each code signs you in one time if you lose your authenticator. Keep them somewhere that is not this computer.
      <//>
      <ol class="mcsh-staff-recovery">
        ${(codes || []).map((c) => html`<li key=${c}><code>${c}</code></li>`)}
      </ol>
      <div class="mcsh-staff-inline">
        <${Button} size="sm" icon="copy" onClick=${copy}>Copy codes<//>
        <${Button} size="sm" icon="download" onClick=${download}>Download codes<//>
        ${onDone && html`<${Button} size="sm" variant="accent" icon="check" onClick=${onDone}>${doneLabel}<//>`}
      </div>
    </div>
  `;
}

/**
 * setup → scan → confirm. `onEnabled({ recovery_codes, tokens, trusted_device })`
 * fires once the factor is on; the caller shows the codes and, on the sign-in
 * page, stores the tokens and the remembered browser.
 *
 * A member who enrols at sign-in can also remember the browser, as the code
 * step does. The sign-in page opts in with `remember` (the box's state, as a
 * boolean) and `onRememberChange`; `rememberDays` is the brand's length when
 * the password step said it. Ticked, the confirm sends `remember_device` and
 * the browser's name for the member's list. From My account `remember` is
 * left out and nothing is offered.
 */
export function MfaEnrol({ bearer = null, onEnabled, onCancel, compact = false, remember, onRememberChange, rememberDays = null }) {
  const [setup, setSetup] = useState(null);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [showSecret, setShowSecret] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    staffApi.post('staff/auth/mfa/setup', undefined, bearerHeaders(bearer))
      .then((data) => { if (!cancelled) setSetup(data); })
      .catch((err) => { if (!cancelled) setError(describe(err)); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [bearer]);

  const confirm = async (e) => {
    e.preventDefault();
    if (!codeReady(code)) return;
    setBusy(true);
    setError('');
    try {
      const body = { code: code.trim() };
      if (remember === true) {
        body.remember_device = true;
        body.device_label = browserName() || undefined;
      }
      const out = await staffApi.post('staff/auth/mfa/enable', body, bearerHeaders(bearer));
      onEnabled?.(out);
    } catch (err) {
      setError(describe(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <form class="mcsh-stack" onSubmit=${confirm}>
      ${error && html`<${Callout} tone="danger">${error}<//>`}
      ${!compact && html`<p class="mcsh-quiet">Scan the code with an authenticator app (1Password, Google Authenticator, Authy, Aegis…), then type the six digits it shows.</p>`}
      <div class="mcsh-staff-mfa-scan">
        ${setup
          ? html`<div class="mcsh-staff-mfa-qr" aria-label="QR code for your authenticator" dangerouslySetInnerHTML=${{ __html: setup.qr_svg || '' }}></div>`
          : html`<div class="mcsh-staff-mfa-qr mcsh-staff-mfa-qr--empty" aria-busy="true"></div>`}
        <div class="mcsh-stack mcsh-staff-mfa-scan__side">
          ${setup && html`
            <div class="mcsh-quiet mcsh-xs">
              <div>Account: <strong>${setup.account}</strong></div>
              <div>Issuer: <strong>${setup.issuer}</strong></div>
            </div>
            <div class="mcsh-staff-inline">
              <${Button} size="sm" variant="quiet" icon=${showSecret ? 'eye-off' : 'eye'} aria-expanded=${showSecret ? 'true' : 'false'} onClick=${() => setShowSecret(!showSecret)}>
                ${showSecret ? 'Hide the setup key' : 'Show the setup key'}
              <//>
            </div>
            ${showSecret && html`<code class="mcsh-staff-code mcsh-staff-mfa-secret">${(setup.secret || '').replace(/(.{4})/g, '$1 ').trim()}</code>`}
          `}
          <${CodeInput} id="mfa-enrol-code" value=${code} onChange=${setCode} disabled=${busy || !setup} autoFocus=${false} label="Six digits from the app" hint="" />
          ${typeof remember === 'boolean' && html`
            <${Checkbox} id="mfa-enrol-remember" label=${rememberLabel(rememberDays)} description="The password is still asked every time. Forget it any time from My account." checked=${remember} onChange=${onRememberChange} disabled=${busy} />
          `}
          <div class="mcsh-staff-inline">
            <${Button} type="submit" size="sm" variant="accent" icon="shield" loading=${busy} disabled=${!setup || !codeReady(code)}>Turn on two-factor<//>
            ${onCancel && html`<${Button} size="sm" variant="ghost" onClick=${onCancel} disabled=${busy}>Cancel<//>`}
          </div>
        </div>
      </div>
    </form>
  `;
}
