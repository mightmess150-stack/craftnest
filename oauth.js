/**
 * Social sign-in.
 *
 * The provider opens in a popup and posts its result back to this window, so
 * the page the customer was on is still there when they come back, including
 * a half-filled order form. A blocked popup falls back to a full redirect, and
 * the callback route picks the tokens out of the fragment.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { beginSupportSession, getToken, setImpersonated, setTokens } from '../auth.js';
import { currentLanguage, intlTag, translate } from './i18n.js';
import { rememberSignIn } from './tag-items.js';

const html = htm.bind(h);

/**
 * Four, in the order the running site shows them in its 2x2 grid.
 *
 * An earlier pass cut Microsoft on the strength of a checked-out copy of the
 * original's source, which is behind what is deployed. The site has the button.
 */
export const OAUTH_PROVIDERS = [
  { id: 'discord', label: 'Discord' },
  { id: 'github', label: 'GitHub' },
  { id: 'google', label: 'Google' },
  { id: 'microsoft', label: 'Microsoft' },
];

const ERRORS = {
  access_denied: 'Sign-in was cancelled.',
  cancelled: 'Sign-in was cancelled.',
  account_exists_login_required:
    'An account with this email address already exists. Sign in with its password, then connect this provider in Account settings.',
  account_exists_no_password:
    'An account with this email address already exists, but it has no password. Sign in with an emailed code, then connect this provider in Account settings.',
  email_unverified_by_provider:
    'The email address on your account at this provider is not verified, so we cannot use it to sign you in. Verify it with the provider and try again, or sign up with your email address.',
  email_unproven:
    'Connecting a provider needs a confirmed email address, and yours is not confirmed yet. Confirm it in Account settings, then try again.',
  no_email_from_provider: 'That provider did not share an email address. Try another one.',
  account_disabled: 'This account is suspended or closed.',
  provider_already_linked_to_another_account: 'That account is already linked elsewhere.',
  provider_not_configured: 'This sign-in method is not available right now.',
  provider_not_available: 'This sign-in method is not available on this site.',
  legacy_code_expired: 'That sign-in link expired. Sign in again.',
  token_exchange_failed: 'Could not complete sign-in. Please try again.',
  oauth_secret_missing: 'Discord login is not set up on this site yet.',
  user_not_found: 'No account is linked to that login yet. Create one, or try another method.',
  profile_fetch_failed: 'Could not read your profile from the provider.',
  invalid_state: 'Sign-in expired. Please try again.',
  missing_code_or_state: 'Sign-in was incomplete. Please try again.',
  customer_limit_reached: 'New sign-ups are temporarily unavailable.',
  reauth_not_linked: 'That sign-in method is not connected to this account.',
  reauth_provider_mismatch: 'That provider account does not match the one linked here.',
  popup_blocked: 'Allow pop-ups to confirm with a connected account.',
  email_domain_blocked: "We don't accept sign-ups from this email domain. Use a different address.",
  discord_link_limit:
    'This Discord account has moved between accounts too often. You can link it again on {{date}}.',
};

/** A date from the API in the customer's language, such as "12 October 2026". */
export function localeDate(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleDateString(intlTag(currentLanguage()), { day: 'numeric', month: 'long', year: 'numeric' });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * A moment from the API as a date and a time in the customer's language and
 * time zone, such as "12 October 2026 at 09:31". The time is rounded up to the
 * minute, so a customer who tries again at the minute shown is not refused.
 */
export function localeDateTime(value) {
  const parsed = value ? new Date(value).getTime() : NaN;
  if (Number.isNaN(parsed)) return '';
  const date = new Date(Math.ceil(parsed / 60000) * 60000);
  try {
    return date.toLocaleString(intlTag(currentLanguage()), { dateStyle: 'long', timeStyle: 'short' });
  } catch {
    return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }
}

/**
 * The customer's sentence for an OAuth failure, in their language when the
 * locale files have it. `details` is the callback's payload: a
 * `discord_link_limit` carries `retry_at`, the moment the link opens again,
 * which the sentence shows to the minute.
 */
export function oauthErrorMessage(code, details = {}) {
  if (!code) return 'Sign-in failed';
  if (code === 'discord_link_limit' && !localeDateTime(details.retry_at)) {
    return translate('auth:oauth.discordLinkLimitLater');
  }
  const vars = { date: localeDateTime(details.retry_at) };
  const key = `auth:oauth.errors.${code}`;
  const translated = translate(key, vars);
  if (translated !== key) return translated;
  const english = ERRORS[code];
  return english ? english.replace('{{date}}', vars.date) : `Sign-in failed (${code})`;
}

/** The sign-in page opened on its emailed-code step. */
export const SIGN_IN_CODE_HREF = '/login?method=code';

/**
 * What a refusal asks the customer to do next, for the codes that have one:
 * the label (a key in the auth namespace) and where the button leads. An
 * account that holds the address is reached by its password, an emailed code
 * or a new sign-up, depending on what it has.
 */
const ERROR_ACTIONS = {
  account_exists_login_required: {
    label: 'auth:oauth.actions.signInPassword',
    english: 'Sign in with your password',
    href: '/login',
  },
  account_exists_no_password: {
    label: 'auth:oauth.actions.emailCode',
    english: 'Email me a sign-in code',
    href: SIGN_IN_CODE_HREF,
  },
  email_unverified_by_provider: {
    label: 'auth:oauth.actions.signUpEmail',
    english: 'Sign up with email',
    href: '/signup',
  },
  email_unproven: {
    label: 'auth:oauth.actions.accountSettings',
    english: 'Open Account settings',
    href: '/account/profile',
  },
};

/** `{ code, label, href }` for an error that has a next step, or null. */
export function oauthErrorAction(code) {
  const action = ERROR_ACTIONS[code];
  return action
    ? { code, label: translate(action.label, { defaultValue: action.english }), href: action.href }
    : null;
}

export function providerLabel(id) {
  return OAUTH_PROVIDERS.find((p) => p.id === id)?.label || id;
}

/** Decorative brand mark. A visible label always goes with it. */
export function providerIcon(id, { size = 18 } = {}) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    'aria-hidden': 'true',
    focusable: 'false',
  };
  switch (id) {
    case 'discord':
      return html`
        <svg ...${common}>
          <path
            fill="#5865F2"
            d="M20.317 4.37a19.8 19.8 0 00-4.885-1.515.074.074 0 00-.079.037c-.21.375-.444.864-.608 1.25a18.3 18.3 0 00-5.487 0 12.6 12.6 0 00-.617-1.25.077.077 0 00-.079-.037A19.7 19.7 0 003.677 4.37a.07.07 0 00-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 00.031.057 19.9 19.9 0 005.993 3.03.078.078 0 00.084-.028c.462-.63.873-1.295 1.226-1.994a.076.076 0 00-.041-.106 13.1 13.1 0 01-1.872-.892.077.077 0 01-.008-.128c.126-.094.252-.192.373-.291a.074.074 0 01.077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 01.078.01c.12.098.247.198.373.291a.077.077 0 01-.006.127 12.3 12.3 0 01-1.873.892.077.077 0 00-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 00.084.028 19.8 19.8 0 006.002-3.03.077.077 0 00.032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 00-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"
          />
        </svg>
      `;
    case 'github':
      return html`
        <svg ...${common}>
          <path
            fill="currentColor"
            d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
          />
        </svg>
      `;
    case 'google':
      return html`
        <svg ...${common}>
          <path fill="#4285F4" d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z" />
          <path fill="#34A853" d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z" />
          <path fill="#FBBC05" d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z" />
          <path fill="#EA4335" d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0 7.565 0 3.515 2.7 1.545 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z" />
        </svg>
      `;
    case 'microsoft':
      return html`
        <svg ...${common}>
          <path fill="#F25022" d="M1 1h10v10H1z" />
          <path fill="#7FBA00" d="M13 1h10v10H13z" />
          <path fill="#00A4EF" d="M1 13h10v10H1z" />
          <path fill="#FFB900" d="M13 13h10v10H13z" />
        </svg>
      `;
    default:
      return null;
  }
}

export async function fetchOAuthProviders() {
  try {
    const data = await api.get('auth/oauth/providers', { public: true });
    const list = Array.isArray(data?.providers) ? data.providers : [];
    return list.filter((id) => OAUTH_PROVIDERS.some((p) => p.id === id));
  } catch {
    return [];
  }
}

/** Swap a relayed sign-in code for what the sign-in route would have answered. */
export function exchangeLegacySignInCode(code) {
  return api.post('legacy-migration/exchange', { code });
}

const MOVE_TICKET_KEY = '_mcsh_move_ticket';

/**
 * The ticket that moves an account from the old site, kept for this tab only
 * so a detour through the sign-in page comes back to it. `false` when the
 * browser refuses storage and the caller has to carry the ticket itself.
 */
export function rememberMoveTicket(ticket) {
  try {
    sessionStorage.setItem(MOVE_TICKET_KEY, String(ticket));
    return true;
  } catch {
    return false;
  }
}

export function readMoveTicket() {
  try {
    return sessionStorage.getItem(MOVE_TICKET_KEY) || '';
  } catch {
    return '';
  }
}

export function forgetMoveTicket() {
  try {
    sessionStorage.removeItem(MOVE_TICKET_KEY);
  } catch {
    /* nothing was stored */
  }
}

export function fetchOAuthConnections() {
  return api.get('auth/oauth/connections');
}

export function disconnectOAuthProvider(provider) {
  return api.delete(`auth/oauth/connections/${provider}`);
}

export function setOAuthPassword(password) {
  return api.post('auth/oauth/set-password', { password });
}

async function authorizeUrl(provider, { intent } = {}) {
  // A bearer on this request means "link to the signed-in account" rather than
  // "sign in", which is the same endpoint doing both jobs. `intent=reauth` is
  // step-up for a destructive action: still authenticated, but not a new link.
  // Same-origin GETs often omit Origin; the callback still has to land on this
  // host or the popup closes and the login page never hears about it.
  const params = new URLSearchParams();
  if (intent) params.set('intent', intent);
  try {
    if (window.location?.origin) params.set('return_origin', window.location.origin);
  } catch {
    /* non-browser */
  }
  const qs = params.toString();
  const path = `auth/oauth/${provider}/authorize${qs ? `?${qs}` : ''}`;
  const data = await api.get(path);
  if (!data?.authorization_url) throw new Error('Could not start social sign-in');
  return data.authorization_url;
}

function openPopup(url) {
  const w = 520;
  const h = 680;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
  return window.open(url, 'mcsh_oauth', `popup=yes,width=${w},height=${h},left=${left},top=${top},noopener=no`);
}

/** Resolves `{ type: 'success'|'linked'|'error'|'redirect', ... }`. */
export async function startOAuth(provider, { next = '/servers', intent, allowRedirect = true } = {}) {
  const url = await authorizeUrl(provider, { intent });

  return new Promise((resolve) => {
    const popup = openPopup(url);
    if (!popup) {
      if (!allowRedirect) {
        resolve({ type: 'error', error: 'popup_blocked' });
        return;
      }
      try {
        sessionStorage.setItem('_mcsh_oauth_next', next);
      } catch {
        /* the callback falls back to /servers */
      }
      // A redirect loses the provider by the time the callback page reads the sign in.
      if (!getToken() && intent !== 'reauth') rememberSignIn({ method: provider });
      window.location.href = url;
      resolve({ type: 'redirect' });
      return;
    }

    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      clearInterval(poll);
      try {
        popup.close();
      } catch {
        /* already closed */
      }
      resolve(payload);
    };

    const onMessage = (event) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || data.source !== 'oauth_callback') return;
      finish(data.payload || { type: 'error', error: 'unknown' });
    };

    window.addEventListener('message', onMessage);
    const poll = setInterval(() => {
      if (popup.closed) finish({ type: 'error', error: 'cancelled' });
    }, 400);
  });
}

const LINK_RETURN_KEY = '_mcsh_oauth_link_return';

/**
 * Link a provider to the signed-in account from any page, and come back to
 * `returnTo`. The popup leaves the page as it was; when the browser blocks
 * the popup, the callback reads the path back from this tab's storage.
 */
export async function linkOAuthProvider(provider, { returnTo } = {}) {
  const back = safeNextPath(returnTo) || '/account/profile';
  try {
    sessionStorage.setItem(LINK_RETURN_KEY, back);
  } catch {
    /* the callback falls back to the account page */
  }
  let result;
  try {
    result = await startOAuth(provider, { next: back });
  } finally {
    if (result?.type !== 'redirect') takeLinkReturnPath();
  }
  return result;
}

/** Where a redirected link goes back to, read once. Empty when none was asked for. */
export function takeLinkReturnPath() {
  try {
    const value = sessionStorage.getItem(LINK_RETURN_KEY) || '';
    sessionStorage.removeItem(LINK_RETURN_KEY);
    return safeNextPath(value);
  } catch {
    return '';
  }
}

export function applyOAuthTokens(payload) {
  if (!payload?.access_token) throw new Error('Missing access token');
  if (payload.impersonated) {
    beginSupportSession(payload.access_token, payload.refresh_token || null, {
      mode: payload.mode === 'full' ? 'full' : payload.elevated ? 'elevated' : '',
      customerId: payload.customer || null,
      origin: payload.from || '',
    });
    return;
  }
  setTokens(payload.access_token, payload.refresh_token || null, { newSession: true });
  setImpersonated(false);
}

function safeNextPath(value) {
  if (!value || typeof value !== 'string') return '';
  return value.startsWith('/') && !value.startsWith('//') ? value : '';
}

/** Read the tokens the callback route was handed in the URL fragment. */
export function parseOAuthCallbackHash() {
  const raw = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const params = new URLSearchParams(raw);
  // Keep secrets out of the address bar and out of the back button.
  try {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  } catch {
    /* ignore */
  }

  if (params.get('error')) {
    const payload = { type: 'error', error: params.get('error') };
    // A refused Discord move says when the account may be linked again.
    const retryAt = params.get('retry_at') || new URLSearchParams(window.location.search).get('retry_at');
    if (retryAt) payload.retry_at = retryAt;
    return payload;
  }
  // A sign-in the previous platform relayed; the code is swapped for the session.
  if (params.get('legacy_code')) return { type: 'legacy', code: params.get('legacy_code') };
  if (params.get('linked') === 'true') {
    return { type: 'linked', provider: params.get('provider') || '' };
  }
  if (params.get('mfa_token')) {
    // A pending second-factor session. Do not store it as a full login.
    return {
      type: 'mfa',
      mfa_token: params.get('mfa_token'),
      expires_in: params.get('expires_in'),
      mfa_required: params.get('mfa_required') === 'true',
      mfa_setup_required: params.get('mfa_setup_required') === 'true',
      new_account: params.get('new_account') === 'true',
    };
  }
  if (params.get('access_token')) {
    return {
      type: 'success',
      access_token: params.get('access_token'),
      refresh_token: params.get('refresh_token'),
      new_account: params.get('new_account') === 'true',
      reauth: params.get('reauth') === 'true',
      reauth_token: params.get('reauth_token') || '',
      // An admin landing in a read-only support session arrives the same way a
      // social login does, and must not be greeted as the customer.
      impersonated: params.get('impersonated') === '1',
      // A staff session that may also change the customer's servers.
      elevated: params.get('elevated') === '1',
      // How far the staff session may go: 'servers' or 'full'; absent when read-only.
      mode: ['servers', 'full'].includes(params.get('mode')) ? params.get('mode') : '',
      // Where the staff console asked to land, e.g. a server's Files tab.
      next: safeNextPath(params.get('next')),
      // Whose account, so ending the session can return to their page.
      customer: /^\d+$/.test(params.get('customer') || '') ? Number(params.get('customer')) : null,
      // Which console opened it: the staff console, the coritan.com dashboard or the admin console.
      from: ['staff', 'dashboard', 'admin'].includes(params.get('from')) ? params.get('from') : '',
    };
  }
  return { type: 'error', error: 'missing_code_or_state' };
}

export function postOAuthResultToOpener(payload) {
  if (window.opener && !window.opener.closed) {
    window.opener.postMessage({ source: 'oauth_callback', payload }, window.location.origin);
    return true;
  }
  return false;
}

export function isLinkContext() {
  return Boolean(getToken());
}
