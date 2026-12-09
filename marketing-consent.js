/**
 * Marketing email consent, the two places a customer gives it
 * (docs/architecture/MARKETING.md, "Consent and who may be mailed").
 *
 * `MarketingCheckbox` is the unticked box on a password sign-up form; the form
 * sends its value as `marketing_consent`. `MarketingSwitch` is the switch in
 * the account: it shows what `GET auth/me` says and saves a change with
 * `PATCH auth/me`. A save that fails leaves the switch where it was. Mail about
 * the customer's own orders and services needs no consent, and the line under
 * the switch says so.
 *
 * The file is the same in every storefront except the lines between the two
 * brand markers, which say where that storefront's words come from and how it
 * draws a checkbox; tests/test_marketing_storefront_ui.py holds the rest equal.
 * Its rules are the `ct-optin` and `ct-switch` parts of the marketing region of
 * each storefront's stylesheet.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { consentOf, saveConsent, sinceDate } from '../lib/newsletter.js';

const html = htm.bind(h);

// <brand>
import { useT } from '../lib/i18n.js';

const CHECK_CLASS = 'mcsh-check';

/** `say(key, values)`: the storefront's own words for `group`, the English below when it has none. */
function useCopy(group, english) {
  const t = useT('common');
  return (key, values = {}) => t(`marketing.${group}.${key}`, { defaultValue: english[key], ...values });
}
// </brand>

const ENGLISH = {
  signup: 'Email me news and offers. I can unsubscribe at any time.',
  switch: 'Email me news and offers',
  covers: 'This covers news and offers by email. Emails about your orders, invoices and account always reach you.',
  on: 'On since {{date}}.',
  off: 'Off since {{date}}.',
  onNow: 'On.',
  offNow: 'Off.',
  never: 'You have not chosen yet.',
  savedOn: 'Saved. You will get news and offers by email.',
  savedOff: 'Saved. You will not get news and offers by email.',
  failed: 'Could not save your choice. Try again.',
};

/** The sign-up form's box. `checked` and `onChange(boolean)` come from the form. */
export function MarketingCheckbox({ checked, onChange, id = 'ct-optin-signup' }) {
  const say = useCopy('consent', ENGLISH);
  return html`
    <label class=${`${CHECK_CLASS} ct-optin`} for=${id}>
      <input id=${id} type="checkbox" name="marketing_consent" checked=${checked} onChange=${(e) => onChange(e.currentTarget.checked)} />
      <span>${say('signup')}</span>
    </label>
  `;
}

/**
 * The account's switch. `me` is what `GET auth/me` answered; `onChange(me)`
 * is called with the customer the API answers a save with. `locked` shows the
 * answer without a way to change it (a support session reads the page).
 */
export function MarketingSwitch({ me, onChange, locked = false }) {
  const say = useCopy('consent', ENGLISH);
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState({ tone: '', text: '' });
  const box = useRef(null);
  const alive = useRef(true);
  const current = saved || consentOf(me);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const flip = async (event) => {
    const wanted = event.currentTarget.checked;
    if (busy) {
      event.currentTarget.checked = current.on;
      return;
    }
    setBusy(true);
    setNote({ tone: '', text: '' });
    try {
      const out = await saveConsent(api, wanted);
      const next = typeof out?.marketing_consent === 'boolean' ? consentOf(out) : { on: wanted, at: new Date() };
      if (!alive.current) return;
      setSaved(next);
      setNote({ tone: 'ok', text: say(next.on ? 'savedOn' : 'savedOff') });
      if (typeof onChange === 'function') onChange(out);
    } catch {
      if (!alive.current) return;
      if (box.current) box.current.checked = current.on;
      setNote({ tone: 'bad', text: say('failed') });
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const since = sinceDate(current.at);
  let state;
  if (!current.at && !current.on) state = say('never');
  else if (since) state = say(current.on ? 'on' : 'off', { date: since });
  else state = say(current.on ? 'onNow' : 'offNow');

  return html`
    <div class="ct-optin-card" aria-busy=${busy ? 'true' : undefined}>
      <label class="ct-switch">
        <input
          ref=${box}
          class="ct-switch__input"
          type="checkbox"
          role="switch"
          name="marketing_consent"
          checked=${current.on}
          disabled=${locked}
          aria-describedby="ct-optin-covers ct-optin-state"
          onChange=${flip}
        />
        <span class="ct-switch__track" aria-hidden="true"></span>
        <span class="ct-switch__label">${say('switch')}</span>
      </label>
      <p class="ct-optin-card__state" id="ct-optin-state">${state}</p>
      <p class="ct-optin-card__covers" id="ct-optin-covers">${say('covers')}</p>
      <p class=${`ct-optin-card__note${note.tone ? ` is-${note.tone}` : ''}`} role=${note.tone === 'bad' ? 'alert' : 'status'}>${note.text}</p>
    </div>
  `;
}
