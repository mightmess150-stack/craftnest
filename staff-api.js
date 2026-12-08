/**
 * HTTP client for org staff APIs. Always sends the staff token.
 */
import {
  getStaffToken,
  getStaffRefreshToken,
  setStaffTokens,
  clearStaffTokens,
} from './staff-auth.js';
import { ORG_SLUG, ApiError, formatApiDetail } from './api.js';
import { isReauthRequired, requestReauth } from './lib/staff-reauth.js';

const BASE = `/api/v1/orgs/${ORG_SLUG}`;

let refreshInFlight = null;

/**
 * Trade the refresh token for a new pair. The API revokes a refresh token on
 * first use, so every caller that finds its access token expired must share one
 * call: a second POST of the same token is refused, and the refusal would sign
 * the member out. Resolves 'ok', 'denied' (the API no longer accepts the
 * session) or 'unreachable' (network or server trouble; the session may be fine).
 */
function refreshStaffToken() {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refresh = getStaffRefreshToken();
    if (!refresh) return 'denied';
    try {
      const res = await fetch(`${BASE}/staff/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
        body: JSON.stringify({ refresh_token: refresh }),
        cache: 'no-store',
      });
      if (res.status === 401 || res.status === 403) return 'denied';
      if (!res.ok) return 'unreachable';
      const data = await res.json();
      setStaffTokens(data.access_token, data.refresh_token);
      return 'ok';
    } catch {
      return 'unreachable';
    }
  })().finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}

async function request(path, options = {}) {
  const url = path.startsWith('/') ? path : `${BASE}/${path}`;
  const headers = { ...(options.headers || {}) };
  headers['Cache-Control'] = 'no-cache';
  // A caller may hand in its own bearer. The sign-in page does, for the
  // pending token that only the second-factor routes accept. That token is
  // never stored, so it must not be swapped for (or refreshed into) the
  // stored session.
  const explicitAuth = Boolean(headers.Authorization);
  const token = explicitAuth ? null : getStaffToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (!(options.body instanceof FormData) && options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res = await fetch(url, { ...options, headers, cache: 'no-store' });

  if (res.status === 401 && token) {
    // Another request may have renewed the session while this one was in
    // flight: its answer is stale, so ask again with the current token.
    const current = getStaffToken();
    const renewed = current && current !== token ? 'ok' : await refreshStaffToken();
    if (renewed === 'ok') {
      headers.Authorization = `Bearer ${getStaffToken()}`;
      res = await fetch(url, { ...options, headers, cache: 'no-store' });
    } else if (renewed === 'unreachable') {
      throw new ApiError(503, 'The session could not be renewed. Check your connection and try again.');
    } else {
      clearStaffTokens();
      // Only the console itself is sent to sign in again. A staff member
      // reading the storefront as a customer keeps reading; the way back to
      // the console simply disappears until they sign in there.
      const here = window.location.pathname;
      if (here.startsWith('/staff') && !here.startsWith('/staff/login')) {
        window.location.href = '/staff/login?next=' + encodeURIComponent(here);
      }
      throw new ApiError(401, 'Session expired');
    }
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Request failed' }));
    const detail = err.detail || err.message || 'Request failed';
    // A step-up refusal: ask the member to prove themselves, then run the
    // very same request once more. `_reauthed` stops a second round trip
    // from asking again if the server still says no.
    if (isReauthRequired(res.status, detail) && token && !options._reauthed) {
      const ok = await requestReauth(detail);
      if (ok) return request(path, { ...options, _reauthed: true });
    }
    // `code` rides with the error: a 503 `node_unreachable` is a node that is
    // down, which the pages show as it is and never retry by timer.
    throw Object.assign(new ApiError(res.status, detail, { code: err.code }), { field: err.field });
  }
  if (res.status === 204) return null;
  // The error-page preview answers with an HTML document; everything else is JSON.
  const type = res.headers.get('Content-Type') || '';
  if (!type.includes('json')) return res.text();
  return res.json();
}

export { formatApiDetail, ApiError };

function encode(body) {
  if (body == null) return undefined;
  // A FormData upload sets its own multipart boundary; JSON is everything else.
  return body instanceof FormData ? body : JSON.stringify(body);
}

export const staffApi = Object.assign(request, {
  get(path, opts = {}) { return request(path, { method: 'GET', ...opts }); },
  post(path, body, opts = {}) {
    return request(path, { method: 'POST', body: encode(body), ...opts });
  },
  put(path, body, opts = {}) {
    return request(path, { method: 'PUT', body: encode(body), ...opts });
  },
  patch(path, body, opts = {}) {
    return request(path, { method: 'PATCH', body: encode(body), ...opts });
  },
  delete(path, opts = {}) { return request(path, { method: 'DELETE', ...opts }); },
});
