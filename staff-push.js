/**
 * Web push for the signed-in member's own browser: whether this browser can
 * take it at all, and the two flows that turn it on and off.
 *
 * `useBrowserPush()` answers `{ support, permission, subscribed, deviceId }`.
 * `support` is `checking` for the first paint, then `yes`, `ios-browser` (an
 * iPhone or iPad tab: Apple only allows push for a site added to the Home
 * Screen) or `no`.
 *
 * `enablePush()` has to be called straight from the click. Safari ignores
 * `Notification.requestPermission()` once an `await` has run before it, so the
 * permission prompt is started first and everything else follows it:
 * `staff/push/config`, the worker at `/staff/push-sw.js` (scope `/staff/`),
 * `pushManager.subscribe`, and `POST staff/push/subscriptions`.
 *
 * The device list (`GET staff/push/subscriptions`) carries no endpoint, so the
 * browser remembers the id the server gave it (`_mcsh_staff_push`) to mark its
 * own row.
 */
import { useCallback, useEffect, useState } from '../vendor/hooks.mjs';
import { staffApi } from '../staff-api.js';

export const WORKER_URL = '/staff/push-sw.js';
export const WORKER_SCOPE = '/staff/';
const DEVICE_KEY = '_mcsh_staff_push';

/** An error with a word the page can branch on: `denied`, `unsupported`, `unavailable`. */
export class PushError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The VAPID public key (base64url) as the bytes `pushManager.subscribe` takes. */
export function urlBase64ToUint8Array(value) {
  const padded = `${String(value || '')}${'='.repeat((4 - (String(value || '').length % 4)) % 4)}`.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

/** Bytes as base64url, the form the API stores a subscription's keys in. */
export function base64Url(buffer) {
  const bytes = new Uint8Array(buffer || []);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const isIos = (nav) => /iPhone|iPad|iPod/.test(nav.userAgent || '') || (nav.platform === 'MacIntel' && Number(nav.maxTouchPoints) > 1);

function standalone(win) {
  try {
    return win.navigator.standalone === true || Boolean(win.matchMedia?.('(display-mode: standalone)').matches);
  } catch {
    return false;
  }
}

/**
 * Whether this browser can take push: `yes`, `ios-browser` or `no`. An iPhone
 * or iPad tab outside the Home Screen is its own case, because the fix is a
 * step the member takes, not a browser they change.
 */
export function detectPush(win = typeof window === 'undefined' ? null : window) {
  if (!win) return 'no';
  const nav = win.navigator || {};
  if (isIos(nav) && !standalone(win)) return 'ios-browser';
  const ok = 'Notification' in win && 'serviceWorker' in nav && 'PushManager' in win;
  return ok ? 'yes' : 'no';
}

/** `default`, `granted` or `denied`; `default` where the browser has no notifications. */
export const notificationPermission = () => (typeof Notification === 'undefined' ? 'default' : Notification.permission);

export function rememberedDevice() {
  try {
    const id = Number(localStorage.getItem(DEVICE_KEY));
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

function rememberDevice(id) {
  try {
    if (id == null) localStorage.removeItem(DEVICE_KEY);
    else localStorage.setItem(DEVICE_KEY, String(id));
  } catch { /* private mode: the row loses its marker */ }
}

/** Ask for the permission with either shape the browsers have (a promise, or a callback). */
function askPermission() {
  return new Promise((resolve, reject) => {
    try {
      const out = Notification.requestPermission(resolve);
      if (out && typeof out.then === 'function') out.then(resolve, reject);
    } catch (err) {
      reject(err);
    }
  });
}

async function currentSubscription() {
  if (!('serviceWorker' in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration(WORKER_SCOPE);
  return registration ? registration.pushManager.getSubscription() : null;
}

/** Keys as the API takes them, from the browser's own subscription. */
function subscriptionBody(subscription) {
  const json = typeof subscription.toJSON === 'function' ? subscription.toJSON() : {};
  const p256dh = json.keys?.p256dh || base64Url(subscription.getKey?.('p256dh'));
  const auth = json.keys?.auth || base64Url(subscription.getKey?.('auth'));
  return { endpoint: json.endpoint || subscription.endpoint, p256dh, auth, user_agent: String(navigator.userAgent || '').slice(0, 500) };
}

/**
 * Turn push on for this browser. Call it from the click handler with no
 * `await` before it. Resolves to the device the server saved; rejects with a
 * `PushError`: `denied` (the member said no, or the browser blocks it),
 * `unsupported` (this brand cannot send push), `unavailable` (the browser
 * cannot subscribe).
 */
export function enablePush() {
  if (detectPush() !== 'yes') return Promise.reject(new PushError('unavailable', 'This browser cannot receive notifications'));
  const asked = Notification.permission === 'default' ? askPermission() : Promise.resolve(Notification.permission);
  return (async () => {
    const permission = await asked;
    if (permission !== 'granted') throw new PushError('denied', 'Notifications are blocked for this site in the browser');
    const config = await staffApi.get('staff/push/config');
    if (!config || !config.supported || !config.public_key) throw new PushError('unsupported', 'This brand cannot send notifications yet');
    let registration;
    try {
      registration = await navigator.serviceWorker.register(WORKER_URL, { scope: WORKER_SCOPE });
      await navigator.serviceWorker.ready;
    } catch (err) {
      throw new PushError('unavailable', `The browser could not start the notification worker (${err?.message || 'unknown error'})`);
    }
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      try {
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(config.public_key) });
      } catch (err) {
        throw new PushError(err?.name === 'NotAllowedError' ? 'denied' : 'unavailable', err?.message || 'The browser could not subscribe');
      }
    }
    const device = await staffApi.post('staff/push/subscriptions', subscriptionBody(subscription));
    rememberDevice(device?.id);
    return device;
  })();
}

/**
 * Turn push off for this browser: delete its device on the server, then
 * unsubscribe. A browser that lost its remembered id asks the server for it
 * again (saving the same endpoint answers the same device) before deleting.
 */
export async function disablePush() {
  const subscription = await currentSubscription();
  let id = rememberedDevice();
  if (subscription && id == null) {
    const device = await staffApi.post('staff/push/subscriptions', subscriptionBody(subscription));
    id = device?.id ?? null;
  }
  if (id != null) {
    try {
      await staffApi.delete(`staff/push/subscriptions/${encodeURIComponent(id)}`);
    } catch (err) {
      if (err?.status !== 404) throw err;
    }
  }
  if (subscription) await subscription.unsubscribe().catch(() => false);
  rememberDevice(null);
}

/** Forget the remembered id of a device the member removed from another browser's list. */
export function forgetRememberedDevice(id) {
  if (rememberedDevice() === Number(id)) rememberDevice(null);
}

/**
 * What this browser knows about push: `{ support, permission, subscribed, deviceId, refresh }`.
 * `subscribed` is the browser's own answer (it holds a subscription for this
 * console), read after mount and again whenever `refresh()` is called.
 */
export function useBrowserPush() {
  const [state, setState] = useState({ support: 'checking', permission: 'default', subscribed: false, deviceId: null });
  const refresh = useCallback(async () => {
    const support = detectPush();
    let subscribed = false;
    if (support === 'yes') {
      try { subscribed = Boolean(await currentSubscription()); } catch { subscribed = false; }
    }
    setState({ support, permission: notificationPermission(), subscribed, deviceId: rememberedDevice() });
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  return { ...state, refresh };
}
