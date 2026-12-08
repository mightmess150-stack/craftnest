/**
 * The step-up prompt. Mounted once in the staff shell; `staff-api.js` opens
 * it through the registry when a route answers `reauth_required`, and the
 * refused request is retried when the member proves themselves.
 *
 * A member with two-factor is asked for a code (the API refuses a password
 * alone once a factor exists); everyone else for their password. It sits on
 * the console's dialog stack, so it lands on top of whatever dialog asked
 * for the action and Escape answers it first.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { registerReauthPrompt } from '../lib/staff-reauth.js';
import { fetchMe, useMe } from '../lib/staff-view.js';
import { Button, Callout, Field, StaffModal, TextInput, describe } from './staff-ui.js';
import { CodeInput, codeReady } from './staff-mfa.js';

const html = htm.bind(h);

export function StaffReauthDialog() {
  const me = useMe();
  const [pending, setPending] = useState(null); // { reason }
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const resolver = useRef(null);

  useEffect(() => registerReauthPrompt((reason) => new Promise((resolve) => {
    resolver.current = resolve;
    setPending({ reason });
    setError('');
  })), []);

  // The field is disabled while the attempt runs, which drops focus; after a
  // refusal the member types again straight away.
  useEffect(() => {
    if (!error || busy) return;
    document.getElementById(me?.mfa_enabled ? 'staff-reauth-code' : 'staff-reauth-pw')?.focus();
  }, [error, busy]);

  const finish = (ok) => {
    const resolve = resolver.current;
    resolver.current = null;
    setPending(null);
    setPassword('');
    setCode('');
    setBusy(false);
    resolve?.(ok);
  };

  if (!pending) return null;

  const useCode = Boolean(me?.mfa_enabled);
  const ready = useCode ? codeReady(code) : password.length > 0;
  const message = (pending.reason && typeof pending.reason === 'object' && pending.reason.message) || 'Confirm it is still you to do this.';

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      await staffApi.post('staff/auth/reauth', useCode ? { code: code.trim() } : { password });
      fetchMe({ force: true });
      finish(true);
    } catch (err) {
      setError(describe(err));
      setBusy(false);
      setCode('');
      setPassword('');
    }
  };

  const confirmLabel = useCode ? 'Confirm with code' : 'Confirm with password';
  // The dialog's footer sits outside its body, so it cannot hold the form's
  // submit button. The hidden one inside the form is what a password manager
  // and the Enter key find; the footer's names the same form.
  const footer = html`
    <${Button} variant="ghost" onClick=${() => finish(false)} disabled=${busy}>Cancel<//>
    <${Button} type="submit" form="staff-reauth" variant="accent" icon="shield" loading=${busy} disabled=${!ready}>${confirmLabel}<//>
  `;

  return html`
    <${StaffModal} title="Confirm it is you" subtitle=${`${message} The confirmation lasts ten minutes.`} icon="shield" size="sm" busy=${busy} footer=${footer} onClose=${() => finish(false)}>
      <form id="staff-reauth" class="mcsh-stack" onSubmit=${submit}>
        ${error && html`<${Callout} tone="danger">${error}<//>`}
        ${useCode
          ? html`<${CodeInput} id="staff-reauth-code" value=${code} onChange=${setCode} disabled=${busy} />`
          : html`
            <${Field} label="Your password" id="staff-reauth-pw">
              <${TextInput} id="staff-reauth-pw" type="password" autocomplete="current-password" autofocus maxlength="128" value=${password} onChange=${setPassword} disabled=${busy} />
            <//>
          `}
        <${Button} type="submit" class="mcsh-sr-only" tabindex="-1" aria-hidden="true" disabled=${!ready || busy}>${confirmLabel}<//>
      </form>
    <//>
  `;
}
