/**
 * Step-up verification before a destructive action.
 *
 * Password accounts re-submit email + password against org login. Social
 * accounts (and anyone with a provider linked) confirm through that provider
 * instead. `intent=reauth` binds the callback to this customer, so nobody can
 * swap in a different Discord/Google identity in the middle of a delete. Any
 * account can also ask for a code by email (`requestReauthCode`), which
 * `confirmAccountCode` trades for the same `reauth_token` the provider gives.
 */
import { api, formatApiError } from '../api.js';
import { setTokens } from '../auth.js';
import {
  applyOAuthTokens,
  fetchOAuthConnections,
  startOAuth,
} from './oauth.js';

function asList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.connections)) return data.connections;
  return [];
}

function accountHasPassword(user) {
  return user?.has_password !== false;
}

export async function loadReauthContext() {
  const [me, connections] = await Promise.all([
    api.get('auth/me').catch(() => null),
    fetchOAuthConnections().catch(() => []),
  ]);
  return {
    me,
    email: String(me?.email || '').trim(),
    hasPassword: accountHasPassword(me),
    connections: asList(connections).filter((row) => row && row.provider),
  };
}

export async function confirmAccountPassword(password, email) {
  const address = String(email || '').trim();
  if (!address) {
    const me = await api.get('auth/me').catch(() => null);
    const resolved = String(me?.email || '').trim();
    if (!resolved) return { ok: false, reason: 'identity' };
    return confirmAccountPassword(password, resolved);
  }
  try {
    const res = await api.post('auth/login', { email: address, password });
    if (res?.access_token) setTokens(res.access_token, res.refresh_token);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'password' };
  }
}

export async function confirmAccountOAuth(provider) {
  try {
    const result = await startOAuth(provider, { intent: 'reauth', allowRedirect: false });
    if (result?.type === 'redirect') return { ok: false, reason: 'popup_blocked' };
    if (result?.type === 'error') {
      const code = result.error || '';
      if (code === 'cancelled' || code === 'access_denied') {
        return { ok: false, reason: 'cancelled' };
      }
      if (code === 'popup_blocked') return { ok: false, reason: 'popup_blocked' };
      return { ok: false, reason: 'oauth', error: code };
    }
    if (result?.access_token) applyOAuthTokens(result);
    if (!result?.reauth_token && !result?.access_token) {
      return { ok: false, reason: 'oauth' };
    }
    return { ok: true, reauthToken: result.reauth_token || '' };
  } catch {
    return { ok: false, reason: 'oauth' };
  }
}

function seconds(value, fallback) {
  const n = value == null || value === '' ? NaN : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Email the signed-in customer a code. `challenge` names that code when it
 * comes back, and `resendAfter` is how long the API refuses another one.
 */
export async function requestReauthCode() {
  try {
    const res = await api.post('auth/reauth/code', {});
    if (!res?.challenge) return { ok: false, reason: 'code' };
    return {
      ok: true,
      challenge: String(res.challenge),
      emailHint: String(res.email_hint || ''),
      expiresIn: seconds(res.expires_in, 600),
      resendAfter: seconds(res.resend_after, 60),
    };
  } catch (err) {
    if (err?.status === 429) return { ok: false, reason: 'rate_limited', retryAfter: seconds(err.retryAfter, 60) };
    if (err?.status === 403 || err?.status === 503) return { ok: false, reason: 'refused', message: formatApiError(err) };
    return { ok: false, reason: 'code' };
  }
}

/**
 * Trade the emailed code for a `reauth_token`, good for `expiresIn` seconds.
 * A refusal names why:
 * `wrong_code` (with `attemptsLeft` when the API counts them), `expired`,
 * `used`, `rate_limited` (with `retryAfter` in seconds) or `refused` (with the
 * API's own `message`, as for a support session that may not confirm for the
 * customer).
 */
export async function confirmAccountCode(challenge, code) {
  try {
    const res = await api.post('auth/reauth/code/verify', { challenge, code: String(code || '') });
    if (!res?.reauth_token) return { ok: false, reason: 'code' };
    return { ok: true, reauthToken: String(res.reauth_token), expiresIn: seconds(res.expires_in, 300) };
  } catch (err) {
    if (err?.status === 429) return { ok: false, reason: 'rate_limited', retryAfter: seconds(err.retryAfter, 60) };
    if (err?.status === 403) return { ok: false, reason: 'refused', message: formatApiError(err) };
    const detail = err?.detail && typeof err.detail === 'object' ? err.detail : {};
    if (detail.error === 'wrong_code' || detail.error === 'expired' || detail.error === 'used') {
      const left = Number(detail.attempts_left);
      return {
        ok: false,
        reason: detail.error,
        attemptsLeft: detail.attempts_left != null && Number.isFinite(left) ? Math.max(0, left) : null,
      };
    }
    return { ok: false, reason: 'code' };
  }
}

export function reauthErrorMessage(reason, t) {
  if (reason === 'cancelled') return t('reauth.cancelled');
  if (reason === 'popup_blocked' || reason === 'redirect') return t('reauth.popupBlocked');
  if (reason === 'identity') return t('reauth.failed');
  return t('reauth.failed');
}
