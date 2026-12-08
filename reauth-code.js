/**
 * The emailed code: a way to confirm a destructive action that every account
 * has, and the only one for an account with no password and no provider.
 *
 * `useReauthCode` holds one step-up's code: whether it is the way in use, the
 * challenge the last email opened, the digits typed and why the API refused
 * them. `StepUpFields` draws `ReauthFields` with "Email me a code instead"
 * under it, or the code in its place, in the classes the dialog already uses.
 * The dialog's own confirm button calls `verify()`, which answers with the
 * `reauth_token`, or '' when the code was refused and the reason is on screen.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { ReauthFields } from '../components/reauth-fields.js';
import { Spinner } from '../components/ui.js';
import { useT } from './i18n.js';
import { Icon } from './icons.js';
import { OAUTH_PROVIDERS } from './oauth.js';
import { confirmAccountCode, requestReauthCode } from './reauth.js';

const html = htm.bind(h);
const t = useT('auth');

export const CODE_LENGTH = 6;
let fieldSeq = 0;

/** The same test `ReauthFields` makes before it offers a provider's button. */
function offersProvider(connections) {
  return (connections || []).some((row) => {
    const id = String(row?.provider || '').toLowerCase();
    return OAUTH_PROVIDERS.some((p) => p.id === id);
  });
}

function digits(raw) {
  return String(raw || '').replace(/\D/g, '').slice(0, CODE_LENGTH);
}

function minutes(totalSeconds) {
  return Math.max(1, Math.ceil(totalSeconds / 60));
}

/** `m:ss`, or `h:mm:ss` from an hour up. */
function clock(totalSeconds) {
  const s = Math.max(0, Math.ceil(totalSeconds));
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = String(s % 60).padStart(2, '0');
  return hours ? `${hours}:${String(mins).padStart(2, '0')}:${secs}` : `${mins}:${secs}`;
}

function refusal(out) {
  if (out.reason === 'wrong_code') {
    if (out.attemptsLeft === 0) return t('reauth.codeWrongLast');
    if (out.attemptsLeft != null) return t('reauth.codeWrongLeft', { count: out.attemptsLeft });
    return t('reauth.codeWrong');
  }
  if (out.reason === 'expired') return t('reauth.codeExpired');
  if (out.reason === 'used') return t('reauth.codeUsed');
  if (out.reason === 'rate_limited') return t('reauth.codeTooManyTries', { count: minutes(out.retryAfter) });
  if (out.reason === 'refused' && out.message) return out.message;
  return t('reauth.codeCheckFailed');
}

/** Seconds left until `at`, re-rendering once a second while there are any. */
function useSecondsUntil(at) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!at || at <= Date.now()) return undefined;
    const timer = setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (tick >= at) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [at]);
  return at ? Math.max(0, Math.ceil((at - now) / 1000)) : 0;
}

/**
 * The code half of a step-up. Pass what `loadReauthContext` answered; the
 * code is the way in use when the account offers nothing else, or once the
 * customer asks for it.
 */
export function useReauthCode({ hasPassword = true, connections = [], loading = false } = {}) {
  const only = !loading && hasPassword === false && !offersProvider(connections);
  const [chosen, setChosen] = useState(false);
  const [sent, setSent] = useState(null);
  const [sending, setSending] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [value, setValue] = useState('');
  const [spent, setSpent] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const [focusTick, setFocusTick] = useState(0);
  const inputRef = useRef(null);
  // A code works once, so the token it bought is kept for a retry of the
  // action itself (a dropped connection, a server error) while it is good.
  const granted = useRef(null);
  const active = only || chosen;

  async function send() {
    if (sending) return;
    setSending(true);
    setError('');
    const out = await requestReauthCode();
    setSending(false);
    if (out.ok) {
      granted.current = null;
      setSent(out);
      setResendAt(Date.now() + out.resendAfter * 1000);
      setValue('');
      setSpent(false);
    } else if (out.reason === 'rate_limited') {
      setResendAt(Date.now() + out.retryAfter * 1000);
      setError(t('reauth.codeTooManySent'));
    } else if (out.reason === 'refused' && out.message) {
      setError(out.message);
    } else {
      setError(t('reauth.codeSendFailed'));
    }
    setFocusTick((n) => n + 1);
  }

  async function verify() {
    const kept = granted.current;
    if (kept && kept.code === value && kept.until > Date.now()) return kept.token;
    if (!sent || spent || verifying || value.length !== CODE_LENGTH) return '';
    setVerifying(true);
    setError('');
    const out = await confirmAccountCode(sent.challenge, value);
    setVerifying(false);
    if (out.ok) {
      granted.current = { code: value, token: out.reauthToken, until: Date.now() + (out.expiresIn - 10) * 1000 };
      return out.reauthToken;
    }
    setError(refusal(out));
    if (out.reason === 'expired' || out.reason === 'used' || (out.reason === 'wrong_code' && out.attemptsLeft === 0)) {
      setSpent(true);
    }
    if (out.reason === 'wrong_code') setValue('');
    setFocusTick((n) => n + 1);
    return '';
  }

  return {
    active,
    only,
    sent,
    sending,
    resendAt,
    value,
    spent,
    verifying,
    error,
    focusTick,
    inputRef,
    ready: active && Boolean(sent) && !spent && !sending && !verifying && value.length === CODE_LENGTH,
    send,
    verify,
    onInput(raw) {
      setValue(digits(raw));
      setError('');
    },
    choose() {
      setChosen(true);
      setError('');
      if (!sent || spent) send();
      else setFocusTick((n) => n + 1);
    },
    leave() {
      setChosen(false);
      setError('');
    },
  };
}

function CodeEntry({ code, busy, inputClass, onOther }) {
  const [id] = useState(() => `mcsh-reauth-code-${(fieldSeq += 1)}`);
  const first = useRef(null);
  const resend = useRef(null);
  const wait = useSecondsUntil(code.resendAt);

  useEffect(() => {
    if (!code.focusTick) return;
    const targets = [code.spent && resend.current, code.inputRef.current, first.current];
    targets.find((el) => el && !el.disabled)?.focus();
  }, [code.focusTick]);

  const sendLabel = code.sending
    ? t('reauth.codeSending')
    : wait > 0
      ? t('reauth.emailCodeIn', { time: clock(wait) })
      : t('reauth.emailCode');
  const resendLabel = code.sending
    ? t('reauth.codeSending')
    : wait > 0
      ? t('reauth.codeResendIn', { time: clock(wait) })
      : t('reauth.codeResend');
  const note = code.sent
    ? code.sent.emailHint
      ? t('reauth.codeSentTo', { email: code.sent.emailHint })
      : t('reauth.codeSent')
    : t('reauth.emailCodeLede');

  return html`
    <div class="mcsh-mfa-note" role="status">
      <${Icon} name="mail" size=${16} />
      <div id=${`${id}-sent`}>${note}</div>
    </div>
    ${code.sent
      ? html`
        <div class="mcsh-mfa-field">
          <label class="mcsh-reauth-field">
            <span>${t('reauth.codeLabel')}</span>
            <input
              id=${id}
              ref=${code.inputRef}
              class=${inputClass}
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              maxlength="12"
              placeholder="000000"
              value=${code.value}
              disabled=${busy || code.verifying}
              aria-invalid=${code.error ? 'true' : undefined}
              aria-describedby=${`${id}-sent ${id}-hint`}
              onInput=${(e) => {
                const next = digits(e.target.value);
                if (e.target.value !== next) e.target.value = next;
                code.onInput(next);
              }}
            />
          </label>
          <p id=${`${id}-hint`} class=${code.error ? 'mcsh-mfa-hint mcsh-mfa-hint--error' : 'mcsh-mfa-hint'} aria-live="polite">
            ${code.error || t('reauth.codeHint', { count: minutes(code.sent.expiresIn) })}
          </p>
        </div>
      `
      : html`
        <div class="mcsh-reauth-oauth">
          <button
            type="button"
            ref=${first}
            class="mcsh-oauth__btn"
            disabled=${busy || code.sending || wait > 0}
            onClick=${code.send}
          >
            ${code.sending ? html`<${Spinner} size=${16} />` : html`<${Icon} name="send" size=${18} />`}
            <span>${sendLabel}</span>
          </button>
        </div>
        ${code.error && html`<p class="mcsh-reauth-err" role="alert">${code.error}</p>`}
      `}
    ${(code.sent || onOther)
      && html`
        <div class="mcsh-mfa-links">
          ${code.sent
            && html`
              <button
                type="button"
                ref=${resend}
                class="mcsh-mfa-toggle"
                disabled=${busy || code.sending || wait > 0}
                onClick=${code.send}
              >
                <${Icon} name="refresh-cw" size=${14} />${resendLabel}
              </button>
            `}
          ${onOther
            && html`
              <button
                type="button"
                class="mcsh-mfa-toggle mcsh-mfa-toggle--quiet"
                disabled=${busy || code.verifying}
                onClick=${onOther}
              >
                <${Icon} name="arrow-left" size=${14} />${t('reauth.codeOtherWay')}
              </button>
            `}
        </div>
      `}
  `;
}

/**
 * `ReauthFields` with the emailed code beside it. Takes the same props, plus
 * the `code` that `useReauthCode` returned.
 */
export function StepUpFields({ code, busy = false, loading = false, inputClass = 'mcsh-del-input', ...fields }) {
  const box = useRef(null);
  const returning = useRef(false);

  useEffect(() => {
    if (code.active || !returning.current) return;
    returning.current = false;
    box.current?.querySelector('input:not([disabled]), button:not([disabled])')?.focus();
  }, [code.active]);

  if (loading) return html`<${ReauthFields} loading=${true} />`;

  return html`
    <div class="mcsh-reauth" ref=${box}>
      ${code.active
        ? html`
          <${CodeEntry}
            code=${code}
            busy=${busy}
            inputClass=${inputClass}
            onOther=${code.only
              ? null
              : () => {
                returning.current = true;
                code.leave();
              }}
          />
        `
        : html`
          <${ReauthFields} ...${fields} busy=${busy} inputClass=${inputClass} />
          <div class="mcsh-mfa-links">
            <button type="button" class="mcsh-mfa-toggle" disabled=${busy} onClick=${code.choose}>
              <${Icon} name="mail" size=${14} />${t('reauth.emailCodeInstead')}
            </button>
          </div>
        `}
    </div>
  `;
}
