/**
 * Two-factor authentication for customer accounts: the pieces the sign-in
 * pages and Profile → Security share.
 *
 * `CodeField` is one input with two modes: the six digits an authenticator
 * shows, or a ten-character recovery code. `MfaChallenge` is the second step
 * of signing in; `MfaEnrol` links an authenticator (scan → confirm) and
 * `RecoveryCodes` is the one-time sheet that follows, which will not let you
 * leave until you have said you saved it. `MfaSteps` names those two steps.
 *
 * A pending sign-in token (`bearer`) rides in the Authorization header of the
 * MFA routes. It is not a session, so it is never stored. Styles are the
 * `mcsh-mfa-*` block in mcserverhost.css; nothing here borrows from the staff console.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { useT } from '../lib/i18n.js';
import { Icon } from '../lib/icons.js';
import { showToast } from './toast.js';

const html = htm.bind(h);
const t = useT('auth');
const tc = useT('common');

export const TOTP_LENGTH = 6;
export const RECOVERY_LENGTH = 10;

/** Headers that make a request ride on a pending sign-in token instead of the stored session. */
export function bearerHeaders(bearer) {
  return bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {};
}

/** From a login / OAuth body: `null`, or `{ mfa_token, step: 'verify' | 'enrol' }`. */
export function pendingFromAuthResponse(data) {
  if (!data?.mfa_token) return null;
  if (data.mfa_setup_required) return { mfa_token: data.mfa_token, step: 'enrol' };
  if (data.mfa_required) return { mfa_token: data.mfa_token, step: 'verify' };
  return null;
}

export function normalizeCode(raw, mode = 'totp') {
  const s = String(raw || '');
  return mode === 'recovery'
    ? s.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, RECOVERY_LENGTH)
    : s.replace(/\D/g, '').slice(0, TOTP_LENGTH);
}

export function formatCode(raw, mode = 'totp') {
  const clean = normalizeCode(raw, mode);
  if (mode === 'recovery') {
    return [clean.slice(0, 4), clean.slice(4, 8), clean.slice(8, 10)].filter(Boolean).join('-');
  }
  return clean.length > 3 ? `${clean.slice(0, 3)} ${clean.slice(3)}` : clean;
}

export function codeReady(raw, mode = 'totp') {
  const n = normalizeCode(raw, mode).length;
  return mode === 'recovery' ? n === RECOVERY_LENGTH : n === TOTP_LENGTH;
}

function cls(...parts) {
  return parts.filter(Boolean).join(' ');
}

/** A translated sentence with markup where its `{{placeholders}}` stand, so each language keeps its own word order. */
function withNodes(text, nodes) {
  return String(text).split(/(\{\{\s*\w+\s*\}\})/).map((part) => {
    const name = part.match(/^\{\{\s*(\w+)\s*\}\}$/)?.[1];
    return name && name in nodes ? nodes[name] : part;
  });
}

/** A callout: what went wrong, or what to know before going on. */
export function MfaNote({ tone = 'info', title, children }) {
  const icon = tone === 'error' ? 'alert-triangle' : tone === 'warn' ? 'alert-triangle' : 'shield';
  return html`
    <div class=${cls('mcsh-mfa-note', `mcsh-mfa-note--${tone}`)} role=${tone === 'error' ? 'alert' : 'status'}>
      <${Icon} name=${icon} size=${16} />
      <div>
        ${title && html`<strong class="mcsh-mfa-note__title">${title}</strong>`}
        <div class="mcsh-mfa-note__body">${children}</div>
      </div>
    </div>
  `;
}

/** The code input: formats as you type and asks for the browser's one-time-code autofill. */
export function CodeField({
  id = 'mfa-code',
  mode = 'totp',
  value,
  onChange,
  disabled = false,
  autoFocus = true,
  label,
  hint,
  error,
}) {
  const recovery = mode === 'recovery';
  const text = label ?? (recovery ? t('mfa.code.recoveryLabel') : t('mfa.code.totpLabel'));
  const help = hint ?? (recovery ? t('mfa.code.recoveryHint') : t('mfa.code.totpHint'));
  return html`
    <div class="mcsh-mfa-field">
      <label class="mcsh-label" for=${id}>${text}</label>
      <input
        id=${id}
        class=${cls('mcsh-input mcsh-mfa-code', recovery && 'mcsh-mfa-code--recovery', error && 'is-error')}
        type="text"
        inputmode=${recovery ? 'text' : 'numeric'}
        autocomplete="one-time-code"
        autocapitalize=${recovery ? 'characters' : 'off'}
        autocorrect="off"
        spellcheck="false"
        autoFocus=${autoFocus}
        maxlength=${recovery ? 12 : 7}
        placeholder=${recovery ? 'XXXX-XXXX-XX' : '000 000'}
        aria-invalid=${error ? 'true' : undefined}
        aria-describedby=${`${id}-hint`}
        value=${formatCode(value, mode)}
        onInput=${(e) => onChange(normalizeCode(e.target.value, mode))}
        disabled=${disabled}
      />
      <p id=${`${id}-hint`} class=${cls('mcsh-mfa-hint', error && 'mcsh-mfa-hint--error')}>${error || help}</p>
    </div>
  `;
}

/** Swap between the authenticator and a recovery code. */
export function ModeToggle({ mode, onChange, disabled = false }) {
  const recovery = mode === 'recovery';
  return html`
    <button type="button" class="mcsh-mfa-toggle" onClick=${() => onChange(recovery ? 'totp' : 'recovery')} disabled=${disabled}>
      <${Icon} name=${recovery ? 'smartphone' : 'key'} size=${14} />
      ${recovery ? t('mfa.toggle.useApp') : t('mfa.toggle.useRecovery')}
    </button>
  `;
}

/** The two steps of turning two-factor on: link the app, save the codes. */
export function MfaSteps({ current = 1 }) {
  const steps = [t('mfa.steps.link'), t('mfa.steps.save')];
  return html`
    <ol class="mcsh-mfa-steps" aria-label=${t('mfa.steps.label')}>
      ${steps.map((label, i) => {
        const n = i + 1;
        const state = n < current ? 'is-done' : n === current ? 'is-current' : '';
        return html`
          <li key=${label} class=${cls('mcsh-mfa-step', state)} aria-current=${n === current ? 'step' : undefined}>
            <span class="mcsh-mfa-step__num" aria-hidden="true">${n < current ? html`<${Icon} name="check" size=${12} />` : n}</span>
            <span>${label}</span>
          </li>
          ${i < steps.length - 1 && html`<li class="mcsh-mfa-step__bar" role="presentation"></li>`}
        `;
      })}
    </ol>
  `;
}

/**
 * Second step of signing in. Submits itself the moment six digits are typed
 * (once per value), and still offers the button for a code pasted or autofilled.
 */
export function MfaChallenge({ pending, onDone, onBack, submitLabel = t('mfa.challenge.submit') }) {
  const [mode, setMode] = useState('totp');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lastTried = useRef('');

  const submit = async (value = code) => {
    if (busy || !codeReady(value, mode)) return;
    lastTried.current = `${mode}:${value}`;
    setBusy(true);
    setError('');
    try {
      const out = await api.post('auth/mfa/verify', { code: value }, bearerHeaders(pending.mfa_token));
      onDone(out);
    } catch (err) {
      setError(formatApiError(err) || t('mfa.wrongCode'));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (mode === 'totp' && codeReady(code, mode) && lastTried.current !== `${mode}:${code}`) submit(code);
  }, [code, mode]);

  const switchMode = (next) => { setMode(next); setCode(''); setError(''); lastTried.current = ''; };

  return html`
    <form class="mcsh-mfa-stack" onSubmit=${(e) => { e.preventDefault(); submit(); }} novalidate>
      <${CodeField} id="login-mfa-code" mode=${mode} value=${code} onChange=${setCode} disabled=${busy} error=${error} />
      <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" disabled=${busy || !codeReady(code, mode)}>
        ${busy ? html`<span class="mcsh-spinner mcsh-spinner--sm"></span>` : submitLabel}
      </button>
      <div class="mcsh-mfa-links">
        <${ModeToggle} mode=${mode} onChange=${switchMode} disabled=${busy} />
        ${onBack && html`
          <button type="button" class="mcsh-mfa-toggle mcsh-mfa-toggle--quiet" onClick=${onBack} disabled=${busy}>
            <${Icon} name="arrow-left" size=${14} />${t('mfa.challenge.otherAccount')}
          </button>
        `}
      </div>
    </form>
  `;
}

/** The manual key for an app that cannot scan, grouped in fours with a copy button. */
function ManualKey({ setup }) {
  const [open, setOpen] = useState(false);
  const grouped = (setup.secret || '').replace(/(.{4})/g, '$1 ').trim();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(setup.secret);
      showToast(t('mfa.manual.copied'));
    } catch {
      showToast(t('mfa.manual.copyFailed'), 'error');
    }
  };
  return html`
    <div class="mcsh-mfa-manual">
      <button type="button" class="mcsh-mfa-toggle" onClick=${() => setOpen(!open)} aria-expanded=${open}>
        <${Icon} name=${open ? 'eye-off' : 'key'} size=${14} />
        ${open ? t('mfa.manual.hide') : t('mfa.manual.show')}
      </button>
      ${open && html`
        <div class="mcsh-mfa-secret">
          <code>${grouped}</code>
          <button type="button" class="mcsh-mfa-secret__copy" onClick=${copy} aria-label=${t('mfa.manual.copy')}><${Icon} name="copy" size=${14} /></button>
        </div>
        <p class="mcsh-mfa-hint">
          ${withNodes(t('mfa.manual.hint'), {
            account: html`<strong>${setup.account}</strong>`,
            issuer: html`<strong>${setup.issuer}</strong>`,
          })}
        </p>
      `}
    </div>
  `;
}

/**
 * Link an authenticator: fetch a fresh secret, show the QR code, confirm with
 * the first code the app produces. `onEnabled(out)` gets the API's answer:
 * the recovery codes, plus `tokens` when this ran on a pending sign-in.
 */
export function MfaEnrol({ bearer = null, onEnabled, onCancel, showSteps = true, confirmLabel = t('mfa.enrol.confirm') }) {
  const [setup, setSetup] = useState(null);
  const [setupError, setSetupError] = useState('');
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setSetup(null);
    setSetupError('');
    api.post('auth/mfa/setup', undefined, bearerHeaders(bearer))
      .then((data) => { if (!cancelled) setSetup(data); })
      .catch((err) => { if (!cancelled) setSetupError(formatApiError(err) || t('mfa.enrol.setupFailed')); });
    return () => { cancelled = true; };
  }, [bearer, attempt]);

  const confirm = async (e) => {
    e.preventDefault();
    if (!codeReady(code) || !setup) return;
    setBusy(true);
    setError('');
    try {
      const out = await api.post('auth/mfa/enable', { code }, bearerHeaders(bearer));
      onEnabled?.(out);
    } catch (err) {
      setError(formatApiError(err) || t('mfa.wrongCode'));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <form class="mcsh-mfa-stack" onSubmit=${confirm} novalidate>
      ${showSteps && html`<${MfaSteps} current=${1} />`}
      ${setupError && html`
        <${MfaNote} tone="error">
          ${setupError}${' '}
          <button type="button" class="mcsh-link mcsh-linkbtn" onClick=${() => setAttempt((n) => n + 1)}>${tc('actions.tryAgain')}</button>
        <//>
      `}
      <div class="mcsh-mfa-scan">
        <div class=${cls('mcsh-mfa-qr', !setup && 'is-empty')} role="img" aria-label=${setup ? t('mfa.enrol.qrLabel') : t('mfa.enrol.qrLoading')} dangerouslySetInnerHTML=${setup ? { __html: setup.qr_svg || '' } : undefined}></div>
        <div class="mcsh-mfa-stack mcsh-mfa-scan__side">
          <ol class="mcsh-mfa-howto">
            <li>${t('mfa.enrol.howtoInstall')}</li>
            <li>${withNodes(t('mfa.enrol.howtoScan'), { issuer: html`<strong>${setup?.issuer || t('mfa.enrol.thisAccount')}</strong>` })}</li>
            <li>${t('mfa.enrol.howtoConfirm')}</li>
          </ol>
          ${setup && html`<${ManualKey} setup=${setup} />`}
        </div>
      </div>
      <div class="mcsh-mfa-confirm">
        <${CodeField}
          id="mfa-enrol-code"
          value=${code}
          onChange=${setCode}
          disabled=${busy || !setup}
          autoFocus=${false}
          label=${t('mfa.enrol.codeLabel')}
          hint=${t('mfa.enrol.codeHint')}
          error=${error}
        />
        <div class="mcsh-mfa-actions">
          <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${busy || !setup || !codeReady(code)}>
            ${busy ? html`<span class="mcsh-spinner mcsh-spinner--sm"></span>` : html`<${Icon} name="shield-check" size=${15} />${confirmLabel}`}
          </button>
          ${onCancel && html`<button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onCancel} disabled=${busy}>${tc('actions.cancel')}</button>`}
        </div>
      </div>
    </form>
  `;
}

/**
 * The ten recovery codes, shown once. `onDone` is only reachable after the
 * checkbox: an unsaved sheet that is gone is an account that is locked the
 * day the phone is.
 */
export function RecoveryCodes({
  codes,
  onDone,
  doneLabel = t('mfa.codes.done'),
  filename = 'mcserverhost-recovery-codes.txt',
  showSteps = false,
  intro,
}) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const list = codes || [];
  const text = list.join('\n');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      showToast(t('mfa.codes.copiedToast'));
      setTimeout(() => setCopied(false), 2500);
    } catch {
      showToast(t('mfa.codes.copyFailed'), 'error');
    }
  };
  const download = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const body = `${t('mfa.codes.fileHeading', { date: stamp })}\n${t('mfa.codes.fileNote')}\n\n${text}\n`;
    const url = URL.createObjectURL(new Blob([body], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return html`
    <div class="mcsh-mfa-stack">
      ${showSteps && html`<${MfaSteps} current=${2} />`}
      <${MfaNote} tone="warn" title=${t('mfa.codes.saveNow')}>
        ${intro || t('mfa.codes.intro')}
      <//>
      <ol class="mcsh-mfa-codes">
        ${list.map((c) => html`<li key=${c}><code>${c}</code></li>`)}
      </ol>
      <div class="mcsh-mfa-actions mcsh-mfa-actions--tight">
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${copy}><${Icon} name=${copied ? 'check' : 'copy'} size=${13} />${copied ? t('mfa.codes.copied') : tc('actions.copy')}</button>
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${download}><${Icon} name="download" size=${13} />${t('mfa.codes.download')}</button>
      </div>
      ${onDone && html`
        <div class="mcsh-mfa-done">
          <label class="mcsh-mfa-check">
            <input type="checkbox" checked=${saved} onChange=${(e) => setSaved(e.target.checked)} />
            <span>${t('mfa.codes.savedCheck')}</span>
          </label>
          <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${!saved} onClick=${onDone}>${doneLabel}<${Icon} name="arrow-right" size=${15} /></button>
        </div>
      `}
    </div>
  `;
}

/** A pill that says whether the factor is on. */
export function MfaStatusPill({ on }) {
  return html`
    <span class=${cls('mcsh-mfa-status', on ? 'mcsh-mfa-status--on' : 'mcsh-mfa-status--off')}>
      <${Icon} name=${on ? 'shield-check' : 'shield'} size=${13} />${on ? t('mfa.status.on') : t('mfa.status.off')}
    </span>
  `;
}
