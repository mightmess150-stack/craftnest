/**
 * The newsletter form in the footer (docs/architecture/MARKETING.md, "Leads and
 * the newsletter").
 *
 * It draws only when the storefront's branding says the organization has the
 * form on, with the consent words the branding carries. A visitor types an
 * address and presses Subscribe. The check (Turnstile) loads when the visitor
 * first focuses the field, and only when the branding asks for it and the
 * brand has keys. The honeypot field named `website` is inert: a person cannot
 * reach it, and a bot that fills every field is ignored by the API.
 *
 * The API answers 202 for every valid address, so the line that replaces the
 * form says only that the visitor is on the list. A refusal shows under the
 * field in one plain sentence. The block keeps the height of the form, so the
 * answer does not move the footer.
 *
 * The file is the same in every storefront except the lines between the two
 * brand markers, which say how that storefront draws a button, where its words
 * come from, which check it uses and where its stylesheet comes from;
 * tests/test_marketing_storefront_ui.py holds the rest equal. Its rules are the
 * `ct-news` rules in each storefront's styles.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { useBranding } from '../lib/branding.js';
import { ADDRESS_MAX, addressOf, readNewsletter, subscribe } from '../lib/newsletter.js';

const html = htm.bind(h);

// <brand>
import { useT } from '../lib/i18n.js';
import { Turnstile } from './turnstile.js';

const BUTTON_CLASS = 'mcsh-btn mcsh-btn-accent';
const INPUT_CLASS = 'mcsh-input';

/** A button in this storefront's kit. */
function Btn({ class: className = '', children, ...rest }) {
  return html`<button class=${`${BUTTON_CLASS} ${className}`.trim()} ...${rest}>${children}</button>`;
}

/** `say(key, values)`: the storefront's own words for `group`, the English below when it has none. */
function useCopy(group, english) {
  const t = useT('common');
  return (key, values = {}) => t(`marketing.${group}.${key}`, { defaultValue: english[key], ...values });
}

const SHEET_WAIT_MS = 8000;
let sheet = null;
let sheetApplied = false;

/**
 * Links css/newsletter.css once, at the versioned path this module was loaded
 * from, and resolves when it applies, fails or takes too long. The form is in
 * every page's footer, so its rules stay out of the page sheets
 * (app/core/page_stylesheets.py) and out of a visit whose storefront has no form.
 */
function loadSheet() {
  if (sheet) return sheet;
  sheet = new Promise((resolve) => {
    let timer = 0;
    const done = () => {
      clearTimeout(timer);
      sheetApplied = true;
      resolve();
    };
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('../../css/newsletter.css', import.meta.url).href;
    link.addEventListener('load', done, { once: true });
    link.addEventListener('error', done, { once: true });
    timer = setTimeout(done, SHEET_WAIT_MS);
    document.head.appendChild(link);
  });
  return sheet;
}

/** True once the form's stylesheet applies. It is asked for only when `wanted`, which is when the branding says the form is on. */
function useSheet(wanted) {
  const [ready, setReady] = useState(sheetApplied);
  useEffect(() => {
    if (!wanted || ready) return undefined;
    let alive = true;
    loadSheet().then(() => {
      if (alive) setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [wanted, ready]);
  return ready;
}

/** The storefront's check. `round` goes up after each refusal, so the next try has a fresh token. */
function Check({ siteKey, round, onToken }) {
  return html`<${Turnstile} siteKey=${siteKey} resetKey=${round} onToken=${onToken} />`;
}
// </brand>

const ENGLISH = {
  title: 'Get news and offers',
  label: 'Email address',
  placeholder: 'you@example.com',
  subscribe: 'Subscribe',
  subscribing: 'Subscribing',
  done: 'You are on the list.',
  invalid: 'Enter a valid email address.',
  undeliverable: 'That address cannot receive email. Check it and try again.',
  check: 'Finish the check below, then press Subscribe.',
  turnstile: 'We could not confirm that you are a person. Try again.',
  busy: 'Too many sign-ups right now. Try again later.',
  offline: 'We could not reach the server. Check your connection and try again.',
  closed: 'Sign-ups are closed right now.',
  failed: 'Something went wrong. Try again.',
};

const FIELD_PROBLEMS = new Set(['invalid', 'undeliverable']);

function Form({ slice }) {
  const say = useCopy('newsletter', ENGLISH);
  const [email, setEmail] = useState('');
  const [trap, setTrap] = useState('');
  const [phase, setPhase] = useState('ask');
  const [problem, setProblem] = useState('');
  const [armed, setArmed] = useState(false);
  const [token, setToken] = useState('');
  const [round, setRound] = useState(0);
  const sending = useRef(false);
  const alive = useRef(true);
  const field = useRef(null);
  const done = useRef(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (phase === 'done' && done.current) done.current.focus();
  }, [phase]);

  const send = async (event) => {
    event.preventDefault();
    if (sending.current) return;
    if (!addressOf(email)) {
      setProblem('invalid');
      if (field.current) field.current.focus();
      return;
    }
    if (slice.siteKey && !token) {
      setArmed(true);
      setProblem('check');
      return;
    }
    sending.current = true;
    setPhase('busy');
    setProblem('');
    const out = await subscribe(api, { email, consentText: slice.consentText, token, website: trap });
    sending.current = false;
    if (!alive.current) return;
    if (out.ok) {
      setPhase('done');
      return;
    }
    setPhase('ask');
    setProblem(out.kind);
    if (slice.siteKey) {
      setToken('');
      setRound((n) => n + 1);
    }
    if (FIELD_PROBLEMS.has(out.kind) && field.current) field.current.focus();
  };

  const busy = phase === 'busy';
  const bad = FIELD_PROBLEMS.has(problem);

  return html`
    <section class="ct-news" aria-labelledby="ct-news-title">
      <p class="ct-news__title" id="ct-news-title">${say('title')}</p>
      <div class="ct-news__body">
        ${phase === 'done'
          ? html`<p class="ct-news__done" role="status" tabindex="-1" ref=${done}>${say('done')}</p>`
          : html`
            <form class="ct-news__form" novalidate aria-labelledby="ct-news-title" aria-busy=${busy ? 'true' : undefined} onSubmit=${send}>
              <label class="ct-news__sr" for="ct-news-email">${say('label')}</label>
              <div class="ct-news__row">
                <input
                  id="ct-news-email"
                  ref=${field}
                  class=${`${INPUT_CLASS} ct-news__input`}
                  type="email"
                  name="email"
                  value=${email}
                  maxlength=${ADDRESS_MAX}
                  placeholder=${say('placeholder')}
                  autocomplete="email"
                  inputmode="email"
                  enterkeyhint="send"
                  aria-invalid=${bad ? 'true' : undefined}
                  aria-describedby=${`ct-news-consent${problem ? ' ct-news-problem' : ''}`}
                  readonly=${busy}
                  onFocus=${() => {
                    if (slice.siteKey) setArmed(true);
                  }}
                  onInput=${(e) => {
                    setEmail(e.currentTarget.value);
                    if (problem === 'invalid' || problem === 'undeliverable') setProblem('');
                  }}
                />
                <${Btn} class="ct-news__send" type="submit" aria-disabled=${busy ? 'true' : undefined}>${busy ? say('subscribing') : say('subscribe')}<//>
              </div>
              <p class="ct-news__consent" id="ct-news-consent">${slice.consentText}</p>
              <input class="ct-news__trap" type="text" name="website" value=${trap} maxlength="200" tabindex="-1" autocomplete="off" inert onInput=${(e) => setTrap(e.currentTarget.value)} />
              ${slice.siteKey && armed && html`<${Check} siteKey=${slice.siteKey} round=${round} onToken=${(value) => setToken(value || '')} />`}
              <p class="ct-news__problem" id="ct-news-problem" role="alert">${problem ? say(problem) : ''}</p>
            </form>
          `}
      </div>
    </section>
  `;
}

/** Nothing until the branding says the form is on and its rules apply, then the form. */
export function NewsletterForm() {
  const slice = readNewsletter(useBranding());
  const ready = useSheet(slice.enabled);
  if (!slice.enabled || !ready) return null;
  return html`<${Form} slice=${slice} />`;
}
