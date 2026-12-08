/**
 * Moving an account from the old MCServerHost site.
 *
 * The old site links here with a ticket in the fragment (`#ticket=…`), and a
 * sign-in the old site recognised arrives with the ticket already in
 * sessionStorage. The page keeps the ticket out of the address bar, asks the
 * API what redeeming it would do, and redeems it once the terms are accepted.
 * docs/architecture/MCSERVERHOST_MIGRATION.md is the contract.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { clearTokens, isLoggedIn } from '../auth.js';
import { money } from '../lib/format.js';
import { currentLanguage, useT } from '../lib/i18n.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { buildTitle, setDocumentMeta } from '../lib/seo.js';
import { navigate } from '../router.js';
import {
  applyOAuthTokens,
  fetchOAuthProviders,
  forgetMoveTicket,
  providerLabel,
  readMoveTicket,
  rememberMoveTicket,
} from '../lib/oauth.js';
import { MfaNote, pendingFromAuthResponse } from '../components/customer-mfa.js';
import { showToast } from '../components/toast.js';
import { AuthShell, MfaGate, USERNAME_MAX, useUsernameCheck } from './auth-pages.js';

const html = htm.bind(h);
const t = useT('migrate');
const tAuth = useT('auth');

const CASES = ['new', 'placeholder', 'merge_automatic', 'merge_sign_in', 'blocked'];

/** Set when the person leaves for the sign-in page, so the page knows it is the one they come back to. */
const DETOUR_KEY = '_mcsh_move_detour';
/** How long a trip to the sign-in page still counts as the one this visit comes back from. */
const DETOUR_MS = 30 * 60 * 1000;

function markDetour() {
  try {
    sessionStorage.setItem(DETOUR_KEY, String(Date.now()));
  } catch {
    /* the page then reads a return as a first visit */
  }
}

/**
 * Whether the person left for the sign-in page a short while ago. Reading does not clear it:
 * the router can mount this page again on the way out, before the sign-in page shows.
 */
function cameBackFromSignIn() {
  try {
    const at = Number(sessionStorage.getItem(DETOUR_KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < DETOUR_MS;
  } catch {
    return false;
  }
}

function clearDetour() {
  try {
    sessionStorage.removeItem(DETOUR_KEY);
  } catch {
    /* nothing was stored */
  }
}

/** The ticket from the fragment, kept for a sign-in detour and taken out of the address bar. */
function takeTicket() {
  const fromLink = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('ticket') || '';
  if (!fromLink) return readMoveTicket();
  rememberMoveTicket(fromLink);
  try {
    history.replaceState(history.state, '', window.location.pathname + window.location.search);
  } catch {
    /* the ticket stays in view, and still works */
  }
  return fromLink;
}

function codeOf(err) {
  const detail = err?.detail;
  return detail && typeof detail === 'object' && typeof detail.code === 'string' ? detail.code : '';
}

/** The API's own sentence for a refusal, when it sent one. */
function messageOf(err) {
  const said = err?.detail?.message;
  return typeof said === 'string' ? said.trim() : '';
}

/** Only this site's paths and https links become the terms links. */
function safeLink(url, fallback) {
  const value = typeof url === 'string' ? url.trim() : '';
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  return /^https:\/\//i.test(value) ? value : fallback;
}

function listOf(words) {
  try {
    return new Intl.ListFormat(currentLanguage(), { style: 'long', type: 'conjunction' }).format(words);
  } catch {
    return words.join(', ');
  }
}

/** A translated sentence with nodes where its `{{placeholders}}` stand, so each language keeps its word order. */
function withNodes(text, nodes) {
  return String(text).split(/(\{\{\s*\w+\s*\}\})/).map((part) => {
    const name = part.match(/^\{\{\s*(\w+)\s*\}\}$/)?.[1];
    return name && name in nodes ? nodes[name] : part;
  });
}

/**
 * One thing that keeps the old account from moving. `detail` is a word for
 * machines (`free`, `active`, `no_password`): it picks a sentence and is never shown.
 */
function blockingLine(item) {
  const name = typeof item?.name === 'string' ? item.name.trim() : '';
  switch (item?.kind) {
    case 'server':
      return name ? t('blocking.serverNamed', { name }) : t('blocking.server');
    case 'subscription':
      return name ? t('blocking.subscriptionNamed', { name }) : t('blocking.subscription');
    case 'negative_balance':
      return t('blocking.negativeBalance');
    case 'disabled':
      if (item.detail === 'no_password') return t('blocking.noPassword');
      if (item.detail === 'conflict') return t('blocking.conflict');
      return t('blocking.disabled');
    case 'already_moved':
      return t('blocking.alreadyMoved');
    default:
      return name || t('blocking.other');
  }
}

/**
 * What to say about a refused move and where focus goes. The API's sentence
 * wins; these are for an answer that carries none.
 */
function problemFrom(err) {
  const code = codeOf(err);
  const said = messageOf(err);
  const detail = err?.detail && typeof err.detail === 'object' ? err.detail : {};
  switch (code) {
    case 'invalid_ticket':
      return { expired: true };
    case 'terms_required':
      return { field: 'terms', text: said || t('errors.termsRequired') };
    case 'sign_in_required':
      return { text: said || t('errors.signInRequired'), action: 'switch' };
    case 'handle_unavailable': {
      const suggestion = typeof detail.suggestion === 'string' ? detail.suggestion.trim() : '';
      const reason = (typeof detail.reason === 'string' && detail.reason.trim()) || said || t('errors.handleUnavailable');
      return {
        field: 'handle',
        text: suggestion ? `${reason} ${t('errors.suggestion', { suggestion })}` : reason,
        suggestion,
      };
    }
    case 'not_eligible':
      return {
        text: said || t('errors.notEligible'),
        blocking: Array.isArray(detail.blocking) ? detail.blocking : [],
        then: t('errors.notEligibleThen'),
        action: 'support',
      };
    case 'already_moved':
      return { moved: true };
    case 'email_blocked':
      return { text: said || t('errors.emailBlocked'), action: 'support' };
    case 'limit_reached':
      return { text: said || t('errors.limitReached'), action: 'support' };
    case 'old_site_unavailable':
      return { text: said || t('errors.oldSiteUnavailable') };
    case 'rate_unavailable':
      return { text: said || t('errors.rateUnavailable') };
    default:
      if (err?.status === 404) return { text: t('errors.closed') };
      if (err?.status === 401) return { text: t('errors.signInRequired'), action: 'switch' };
      return { text: said || t('errors.generic') };
  }
}

function doneMessage(done) {
  const handle = String(done?.handle || '').trim();
  const parts = [
    done?.merged
      ? (handle ? t('done.merged', { handle }) : t('done.mergedPlain'))
      : (handle ? t('done.moved', { handle }) : t('done.movedPlain')),
  ];
  const credited = Number(done?.credited_usd);
  if (credited > 0) parts.push(t('done.credited', { amount: money(credited, 'USD') }));
  const cards = Number(done?.cards) || 0;
  if (cards > 0) parts.push(t('done.cards', { count: cards }));
  return parts.join(' ');
}

/** Signing in to the account a merge needs; a session for any other account goes first. */
async function signInFirst() {
  markDetour();
  if (isLoggedIn()) {
    try {
      await api.post('auth/logout');
    } catch {
      /* the tokens go either way */
    }
    clearTokens();
  }
  navigate('/login?next=/migrate');
}

/** The page for a ticket that leads nowhere: missing, expired, refused or not answered. */
function Notice({ title, body, children }) {
  const titleRef = useRef(null);
  // A new state replaces the page, so a keyboard or screen reader user starts at its heading.
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, []);
  return html`
    <${AuthShell} back=${t('back')} wide>
      <div class="mcsh-move">
        <h1 class="mcsh-auth__title" ref=${titleRef} tabindex="-1" style="outline:none">${title}</h1>
        <p class="mcsh-auth__sub">${body}</p>
        ${children}
      </div>
    <//>
  `;
}

/** The way on from a page that needs no move: sign in, or the account when a session is open. */
function SignInOrAccount() {
  const signedIn = isLoggedIn();
  const to = signedIn ? '/account' : '/login';
  return html`
    <a class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" href=${to} onClick=${go(to)}>
      ${signedIn ? t('actions.account') : t('actions.signIn')}
    </a>
  `;
}

function SupportButton({ primary = false }) {
  return html`
    <a
      class=${primary ? 'mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg' : 'mcsh-btn mcsh-btn-ghost mcsh-btn--block mcsh-btn--lg mcsh-mt-sm'}
      href="/support"
      onClick=${go('/support')}
    >
      ${t('actions.support')}
    </a>
  `;
}

function OldAccount({ info }) {
  return html`
    <dl class="mcsh-move__who">
      <dt>${t('who.username')}</dt>
      <dd>${info.username}</dd>
      <dt>${t('who.email')}</dt>
      <dd>${info.email}</dd>
    </dl>
  `;
}

function WhatMoves({ merge }) {
  const moves = [!merge && t('moves.account'), t('moves.balance'), t('moves.cards'), t('moves.forum')].filter(Boolean);
  const stays = [t('stays.servers'), t('stays.shared'), t('stays.mfa'), t('stays.invoices')];
  return html`
    <div class="mcsh-move__lists">
      <section class="mcsh-move__yes" aria-labelledby="move-yes">
        <h2 id="move-yes">${t('moves.title')}</h2>
        <ul>
          ${moves.map((line) => html`<li key=${line}><${Icon} name="check" size=${16} /><span>${line}</span></li>`)}
        </ul>
      </section>
      <section aria-labelledby="move-no">
        <h2 id="move-no">${t('stays.title')}</h2>
        <ul>
          ${stays.map((line) => html`<li key=${line}><${Icon} name="x" size=${16} /><span>${line}</span></li>`)}
        </ul>
      </section>
    </div>
  `;
}

/**
 * The sign-in connections of the old account. They move with it, so the ones
 * this site offers work here; a provider the site does not offer yet is named
 * apart. `offered` is what the sign-in page offers, or null until it answers
 * (an empty answer is treated the same, so a failed read never says "not yet").
 */
function ProvidersNote({ providers, merge, offered }) {
  const ids = (Array.isArray(providers) ? providers : []).filter((id) => typeof id === 'string' && id);
  if (!ids.length) return null;
  const known = Array.isArray(offered) && offered.length > 0;
  const here = known ? ids.filter((id) => offered.includes(id)) : ids;
  const later = known ? ids.filter((id) => !offered.includes(id)) : [];
  const named = (list) => listOf(list.map(providerLabel));
  const lines = [
    here.length > 0 && t(merge ? 'providers.carriesMerge' : 'providers.carries', { providers: named(here) }),
    later.length > 0 && t('providers.later', { providers: named(later) }),
    merge ? t('providers.passwordMerge') : t('providers.password'),
  ].filter(Boolean);
  return html`
    <${MfaNote} title=${t('providers.title', { providers: named(ids) })}>
      ${lines.join(' ')}
    <//>
  `;
}

export function MigratePage() {
  const [ticket] = useState(takeTicket);
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState(() => (ticket ? { phase: 'loading' } : { phase: 'none' }));
  const [handle, setHandle] = useState('');
  const [agreed, setAgreed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [pending, setPending] = useState(null);
  const [recovery, setRecovery] = useState(null);
  const [offered, setOffered] = useState(null);
  const [cameBack] = useState(cameBackFromSignIn);
  const moved = useRef(null);
  const handleRef = useRef(null);
  const termsRef = useRef(null);
  const problemRef = useRef(null);

  const info = view.phase === 'ready' ? view.info : null;
  const wantsHandle = info?.account === 'new' || info?.account === 'placeholder';
  const proposed = info?.handle || {};
  const wanted = handle.trim();
  // The ticket's own answer stands for the name it proposed: a placeholder
  // still holds that name here, so the public check would call it taken.
  const isProposed = wantsHandle && Boolean(proposed.value)
    && wanted.toLowerCase() === String(proposed.value).toLowerCase();
  const live = useUsernameCheck(tAuth, wantsHandle && !isProposed ? wanted : '');
  let verdict = live;
  if (isProposed) {
    verdict = proposed.available
      ? { state: 'available', message: tAuth('signup.usernameAvailable', { username: wanted }) }
      : { state: 'taken', message: proposed.reason || t('handle.taken') };
  }

  useEffect(() => {
    setDocumentMeta({ title: buildTitle(t('title')), description: t('description'), robots: 'noindex, nofollow' });
  }, []);

  useEffect(() => {
    if (!ticket) return undefined;
    let alive = true;
    setView({ phase: 'loading' });
    const me = isLoggedIn() ? api.get('auth/me').catch(() => null) : Promise.resolve(null);
    Promise.all([api.post('legacy-migration/ticket', { ticket }), me])
      .then(([answer, account]) => {
        if (!alive) return;
        if (!answer || !CASES.includes(answer.account)) {
          setView({ phase: 'failed' });
          return;
        }
        setHandle(answer.handle?.value || '');
        setView({ phase: 'ready', info: answer, email: String(account?.email || '') });
      })
      .catch((err) => {
        if (!alive) return;
        if (codeOf(err) === 'invalid_ticket' || err?.status === 400) {
          forgetMoveTicket();
          setView({ phase: 'expired' });
          return;
        }
        if (codeOf(err) === 'already_moved') {
          forgetMoveTicket();
          setView({ phase: 'moved' });
          return;
        }
        setView({ phase: err?.status === 404 ? 'closed' : 'failed' });
      });
    return () => {
      alive = false;
    };
  }, [ticket, attempt]);

  // Which of the old sign-in connections this site offers, so the note names the ones that wait.
  const oldProviders = info?.providers;
  useEffect(() => {
    if (!Array.isArray(oldProviders) || oldProviders.length === 0) return undefined;
    let alive = true;
    fetchOAuthProviders().then((list) => {
      if (alive) setOffered(list);
    });
    return () => {
      alive = false;
    };
  }, [oldProviders]);

  useEffect(() => {
    if (!problem) return;
    const target = problem.field === 'handle' ? handleRef.current
      : problem.field === 'terms' ? termsRef.current
        : problemRef.current;
    target?.focus();
  }, [problem]);

  function finish(done, tokens, extra) {
    forgetMoveTicket();
    clearDetour();
    if (tokens?.access_token) applyOAuthTokens(tokens);
    // A repeat of a finished move answers without a session, and so does a person who
    // leaves the second-factor step. The account is moved either way: the page says so
    // and holds the way to sign in, which a toast on the next page would not.
    if (!isLoggedIn()) {
      setPending(null);
      setRecovery(null);
      setView({ phase: 'moved' });
      return;
    }
    const parts = [doneMessage(done)];
    if (extra) parts.push(extra);
    showToast(parts.join(' '), 'success');
    navigate('/account', { replace: true });
  }

  async function submit(e) {
    e.preventDefault();
    if (busy || !info) return;
    if (wantsHandle) {
      if (!wanted) {
        setProblem({ field: 'handle', hint: t('errors.handleRequired') });
        return;
      }
      if (verdict.state === 'invalid' || verdict.state === 'taken') {
        setProblem({ field: 'handle' });
        return;
      }
    }
    if (!agreed) {
      setProblem({ field: 'terms', text: t('errors.termsRequired') });
      return;
    }
    setProblem(null);
    setBusy(true);
    try {
      const body = { ticket, accept_terms: true };
      if (wantsHandle) body.handle = wanted;
      const done = await api.post('legacy-migration/redeem', body);
      moved.current = done;
      const step = pendingFromAuthResponse(done?.session);
      if (step) {
        setPending(step);
        return;
      }
      finish(done, done?.session);
    } catch (err) {
      const next = problemFrom(err);
      if (next.expired) {
        forgetMoveTicket();
        setView({ phase: 'expired' });
        return;
      }
      if (next.moved) {
        forgetMoveTicket();
        setView({ phase: 'moved' });
        return;
      }
      if (next.suggestion) setHandle(next.suggestion);
      setProblem(next);
    } finally {
      setBusy(false);
    }
  }

  if (pending || recovery) {
    return html`
      <${MfaGate}
        pending=${pending}
        recovery=${recovery}
        onRecovery=${setRecovery}
        onFinish=${(tokens, extra) => finish(moved.current, tokens, extra)}
        onBack=${() => finish(moved.current, null)}
        back=${t('back')}
      />
    `;
  }

  if (view.phase === 'none') {
    return html`<${Notice} title=${t('none.title')} body=${t('none.body')}><${SignInOrAccount} /><//>`;
  }
  if (view.phase === 'expired') {
    return html`<${Notice} title=${t('expired.title')} body=${t('expired.body')}><${SignInOrAccount} /><//>`;
  }
  if (view.phase === 'closed') {
    return html`
      <${Notice} title=${t('closed.title')} body=${t('closed.body')}>
        <${SignInOrAccount} />
        <${SupportButton} />
      <//>
    `;
  }
  if (view.phase === 'moved') {
    const signedInNow = isLoggedIn();
    return html`
      <${Notice} title=${t('moved.title')} body=${signedInNow ? t('moved.bodySignedIn') : t('moved.body')}>
        <${SignInOrAccount} />
        ${!signedInNow && html`
          <p class="mcsh-center mcsh-mt-md">
            <a class="mcsh-link mcsh-sm" href="/forgot-password" onClick=${go('/forgot-password')}>${t('actions.forgot')}</a>
          </p>
          <p class="mcsh-center mcsh-muted mcsh-sm mcsh-mt-sm">${t('moved.linksNote')}</p>
        `}
      <//>
    `;
  }
  if (view.phase === 'failed') {
    return html`
      <${Notice} title=${t('failed.title')} body=${t('failed.body')}>
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" onClick=${() => setAttempt((n) => n + 1)}>
          ${t('actions.retry')}
        </button>
        <${SupportButton} />
      <//>
    `;
  }
  if (!info) {
    return html`
      <${AuthShell} back=${t('back')} wide>
        <div class="mcsh-move">
          <h1 class="mcsh-auth__title">${t('title')}</h1>
          <div class="mcsh-move__loading" role="status">
            <span class="mcsh-spinner" aria-hidden="true"></span>
            <span>${t('checking')}</span>
          </div>
        </div>
      <//>
    `;
  }
  if (info.account === 'blocked') {
    return html`
      <${Notice} title=${t('blocked.title')} body=${t('blocked.body')}>
        <${OldAccount} info=${info} />
        <${SupportButton} primary />
      <//>
    `;
  }

  const signedIn = isLoggedIn();
  const merge = info.account === 'merge_automatic' || info.account === 'merge_sign_in';
  const otherEmail = signedIn && Boolean(view.email) && Boolean(info.email)
    && view.email.toLowerCase() !== String(info.email).toLowerCase();
  const mustSignIn = info.account === 'merge_sign_in' && (!signedIn || otherEmail);
  const switching = signedIn && (wantsHandle || (info.account === 'merge_automatic' && otherEmail));
  const email = info.email;
  let mergeText = '';
  let mergeHow = '';
  if (info.account === 'merge_automatic') mergeText = t('merge.automatic', { email });
  else if (info.account === 'merge_sign_in') {
    if (!signedIn) mergeText = t('merge.signIn', { email });
    else mergeText = otherEmail ? t('merge.otherAccount', { email }) : t('merge.signedIn', { email });
    if (mustSignIn) mergeHow = t('merge.signInHow');
  }
  // Back from the sign-in page and still not signed in: the old site's password opens
  // the move again instead of the account, so say which sign-in the page wants.
  const stillSignedOut = mustSignIn && !signedIn && cameBack;

  const handleBad = problem?.field === 'handle' || verdict.state === 'invalid' || verdict.state === 'taken'
    || (!wanted && Boolean(proposed.reason));
  const hintText = (problem?.field === 'handle' && problem.hint) || verdict.message
    || (!wanted && proposed.reason) || tAuth('signup.usernameHint');
  const hintTone = handleBad ? 'is-bad' : verdict.state === 'available' ? 'is-ok' : '';
  const termsLink = safeLink(info.terms_url, '/tos');
  const privacyLink = safeLink(info.privacy_url, '/privacy');
  const action = problem?.action;

  return html`
    <${AuthShell} back=${t('back')} wide>
      <div class="mcsh-move">
        <h1 class="mcsh-auth__title">${t('title')}</h1>
        <p class="mcsh-auth__sub">${t('intro')}</p>
        <${OldAccount} info=${info} />
        ${merge && html`
          <${MfaNote} title=${t('merge.title')}>
            <p>${mergeText}</p>
            ${mergeHow && html`<p class="mcsh-mt-sm">${mergeHow}</p>`}
          <//>
        `}
        <${WhatMoves} merge=${merge} />
        <${ProvidersNote} providers=${info.providers} merge=${merge} offered=${offered} />
        ${switching && html`<${MfaNote} tone="warn">${t('signedInOther')}<//>`}
        ${stillSignedOut && html`<${MfaNote} tone="warn">${t('merge.stillSignedOut', { email })}<//>`}
        ${mustSignIn
          ? html`
              <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" onClick=${signInFirst}>
                ${otherEmail ? t('actions.switchAccount') : t('merge.signInButton')}<${Icon} name="arrow-right" size=${18} />
              </button>
            `
          : html`
              <form onSubmit=${submit} novalidate>
                ${wantsHandle && html`
                  <div class="mcsh-field">
                    <label class="mcsh-field__label" for="move-handle">${t('handle.label')}</label>
                    <input
                      id="move-handle"
                      ref=${handleRef}
                      class="mcsh-input"
                      type="text"
                      autocomplete="username"
                      autocapitalize="off"
                      spellcheck="false"
                      maxlength=${USERNAME_MAX}
                      aria-invalid=${handleBad ? 'true' : 'false'}
                      aria-describedby="move-handle-hint"
                      value=${handle}
                      onInput=${(e) => {
                        setHandle(e.target.value);
                        if (problem) setProblem(null);
                      }}
                    />
                    <span id="move-handle-hint" class=${hintTone ? `mcsh-field__hint ${hintTone}` : 'mcsh-field__hint'}>${hintText}</span>
                  </div>
                `}
                <label class="mcsh-check">
                  <input
                    ref=${termsRef}
                    type="checkbox"
                    checked=${agreed}
                    aria-describedby=${problem?.field === 'terms' ? 'move-problem' : undefined}
                    onChange=${(e) => {
                      setAgreed(e.target.checked);
                      if (problem?.field === 'terms') setProblem(null);
                    }}
                  />
                  <span>
                    ${withNodes(t('terms.agree'), {
                      terms: html`<a class="mcsh-link" href=${termsLink} target="_blank" rel="noopener">${t('terms.terms')}</a>`,
                      privacy: html`<a class="mcsh-link" href=${privacyLink} target="_blank" rel="noopener">${t('terms.privacy')}</a>`,
                    })}
                  </span>
                </label>
                ${problem?.text && html`
                  <div id="move-problem" ref=${problemRef} class="mcsh-alert mcsh-alert--error mcsh-move__problem" role="alert" tabindex="-1">
                    <${Icon} name="alert-triangle" size=${16} />
                    <div>
                      <p>${problem.text}</p>
                      ${problem.blocking?.length > 0 && html`
                        <ul>${problem.blocking.map((item, i) => html`<li key=${i}>${blockingLine(item)}</li>`)}</ul>
                      `}
                      ${problem.then && html`<p class="mcsh-mt-sm">${problem.then}</p>`}
                      ${action === 'switch' && html`
                        <p><button type="button" class="mcsh-link mcsh-linkbtn" onClick=${signInFirst}>
                          ${signedIn ? t('actions.switchAccount') : t('actions.signIn')}
                        </button></p>
                      `}
                      ${action === 'support' && html`
                        <p><a class="mcsh-link" href="/support" onClick=${go('/support')}>${t('actions.support')}</a></p>
                      `}
                    </div>
                  </div>
                `}
                <button
                  type="submit"
                  class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg"
                  disabled=${busy}
                  aria-busy=${busy ? 'true' : undefined}
                >
                  ${busy && html`<span class="mcsh-spinner mcsh-spinner--sm" aria-hidden="true"></span>`}
                  ${t('submit')}
                  ${!busy && html`<${Icon} name="arrow-right" size=${18} />`}
                </button>
              </form>
            `}
      </div>
    <//>
  `;
}
