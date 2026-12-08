/**
 * `/unsubscribe?t=<token>`: the page a marketing email's unsubscribe link opens
 * (docs/architecture/MARKETING.md, "Leads and the newsletter").
 *
 * It needs no sign-in and is kept out of search. Opening it changes nothing,
 * because mail programs and link scanners open links: it reads the token with
 * `GET`, shows the brand and a hint of the address, and only the Unsubscribe
 * button sends the `POST`. A link that is not valid, or has no token, says so
 * and points to the account, where the same choice is a switch. The card keeps
 * one height through every state, so the answer moves nothing.
 *
 * The file is the same in every storefront except the lines between the two
 * brand markers, which say how that storefront frames a page, draws a button
 * and finds its words; tests/test_marketing_storefront_ui.py holds the rest
 * equal. Its rules are the `ct-unsub` part of the marketing region of each
 * storefront's stylesheet.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { buildTitle, setDocumentMeta } from '../lib/seo.js';
import { applyUnsubscribe, readUnsubscribe, unsubscribeToken } from '../lib/newsletter.js';

const html = htm.bind(h);

// <brand>
import { useT } from '../lib/i18n.js';

const BUTTON_CLASS = 'mcsh-btn mcsh-btn-accent';
const LINK_CLASS = 'mcsh-btn mcsh-btn-ghost';
/** Where the same choice is a switch, for a customer who signs in. */
const ACCOUNT_PATH = '/account/profile';

/** A button in this storefront's kit. */
function Btn({ class: className = '', children, ...rest }) {
  return html`<button type="button" class=${`${BUTTON_CLASS} ${className}`.trim()} ...${rest}>${children}</button>`;
}

/** This storefront's frame for a page with no site chrome: its logo above the card. */
function Frame({ children }) {
  return html`
    <main class="mcsh-auth">
      <div class="mcsh-auth__col">
        <a class="mcsh-auth__logo" href="/"><img src="/assets/images/logo-128.webp" alt="MCServerHost" width="40" height="40" /></a>
        ${children}
      </div>
    </main>
  `;
}

/** `say(key, values)`: the storefront's own words for `group`, the English below when it has none. */
function useCopy(group, english) {
  const t = useT('common');
  return (key, values = {}) => t(`marketing.${group}.${key}`, { defaultValue: english[key], ...values });
}
// </brand>

const ENGLISH = {
  title: 'Unsubscribe from marketing email',
  titleDone: 'You are unsubscribed',
  titleInvalid: 'This link is not valid',
  titleFailed: 'We could not check your link',
  metaDescription: 'Stop marketing email from this store.',
  checking: 'Checking your link.',
  ready: 'You are about to stop marketing email from {{brand}} to {{email}}.',
  readyNoBrand: 'You are about to stop marketing email to {{email}}.',
  note: 'We still send emails about your orders, invoices and account.',
  button: 'Unsubscribe',
  buttonBusy: 'Unsubscribing',
  done: 'You will not get marketing email from {{brand}} again.',
  doneNoBrand: 'You will not get marketing email from this store again.',
  home: 'Go to the home page',
  invalid: 'The link may be damaged or may belong to another store. Open the unsubscribe link in a newer email, or sign in and turn off marketing email in your account.',
  account: 'Go to your account',
  failed: 'We could not reach the server. Try again in a moment.',
  busy: 'Too many requests. Try again in a minute.',
  retry: 'Try again',
};

const TITLES = { loading: 'title', ready: 'title', done: 'titleDone', invalid: 'titleInvalid', failed: 'titleFailed' };

export function UnsubscribePage() {
  const say = useCopy('unsubscribe', ENGLISH);
  const [token] = useState(() => unsubscribeToken(location.search));
  const [view, setView] = useState({ state: token ? 'loading' : 'invalid' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  const alive = useRef(true);
  const sending = useRef(false);
  const heading = useRef(null);

  useEffect(() => {
    setDocumentMeta({ title: buildTitle(say('title')), description: say('metaDescription'), robots: 'noindex, nofollow' });
  }, []);

  useEffect(() => {
    alive.current = true;
    if (!token) return undefined;
    setView({ state: 'loading' });
    readUnsubscribe(api, token).then((out) => {
      if (alive.current) setView(out);
    });
    return () => {
      alive.current = false;
    };
  }, [token, attempt]);

  useEffect(() => {
    if ((view.state === 'done' || view.state === 'invalid') && heading.current) heading.current.focus();
  }, [view.state]);

  const send = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem('');
    const out = await applyUnsubscribe(api, token);
    sending.current = false;
    if (!alive.current) return;
    setBusy(false);
    if (out.state === 'failed') setProblem(out.busy ? 'busy' : 'failed');
    else setView({ ...view, state: out.state });
  };

  const state = view.state;
  const brand = view.brand || '';
  const email = view.email || '';

  let lede;
  if (state === 'loading') lede = say('checking');
  else if (state === 'ready') lede = brand ? say('ready', { brand, email }) : say('readyNoBrand', { email });
  else if (state === 'done') lede = brand ? say('done', { brand }) : say('doneNoBrand');
  else if (state === 'invalid') lede = say('invalid');
  else lede = say(view.busy ? 'busy' : 'failed');

  return html`
    <${Frame}>
      <section class="ct-unsub" aria-labelledby="ct-unsub-title" aria-busy=${state === 'loading' || busy ? 'true' : undefined}>
        <h1 class="ct-unsub__title" id="ct-unsub-title" tabindex="-1" ref=${heading}>${say(TITLES[state])}</h1>
        <p class="ct-unsub__lede">${lede}</p>
        ${state === 'ready' || state === 'done' ? html`<p class="ct-unsub__note">${say('note')}</p>` : null}
        <div class="ct-unsub__actions">
          ${state === 'ready' ? html`<${Btn} class="ct-unsub__go" aria-disabled=${busy ? 'true' : undefined} onClick=${send}>${busy ? say('buttonBusy') : say('button')}<//>` : null}
          ${state === 'done' ? html`<a class=${`${LINK_CLASS} ct-unsub__go`} href="/">${say('home')}</a>` : null}
          ${state === 'invalid' ? html`<a class=${`${LINK_CLASS} ct-unsub__go`} href=${ACCOUNT_PATH}>${say('account')}</a>` : null}
          ${state === 'failed' ? html`<${Btn} class="ct-unsub__go" onClick=${() => setAttempt((n) => n + 1)}>${say('retry')}<//>` : null}
        </div>
        <p class="ct-unsub__problem" role="alert">${problem ? say(problem) : ''}</p>
      </section>
    <//>
  `;
}
