/**
 * Cloudflare Turnstile widget.
 *
 * The script is loaded once, on the first page that needs it, rather than in
 * the shell: most visits never reach a form that asks for a token, and this is
 * a third-party script on the critical path if it goes in the head.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { turnstileSiteKey, useBranding } from '../lib/branding.js';

const html = htm.bind(h);

const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let _loader = null;

function loadScript() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!_loader) {
    _loader = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = SRC;
      el.async = true;
      el.defer = true;
      el.onload = () => resolve(window.turnstile);
      el.onerror = () => reject(new Error('Turnstile failed to load'));
      document.head.appendChild(el);
    });
  }
  return _loader;
}

/**
 * The widget, sizing itself from the org's configured key.
 *
 * `siteKey` is optional and falls back to the brand's own. Three call sites
 * omitted it and silently rendered nothing, which cost the pages the captcha's
 * height and cost the forms their token.
 *
 * A token is single-use: siteverify consumes it whether or not the request it
 * rode on succeeded, and the widget then sits in its solved state producing
 * nothing further. A form that failed must therefore ask for a new challenge
 * before it can be submitted again. Bump `resetKey` (a counter, starting at
 * 0) and the widget runs again and calls `onToken` with a fresh token. The
 * staff sign-in used to clear its own copy of the token and leave the widget
 * as it was, so every second attempt went to the server without one.
 *
 * `fallback` is rendered when the script itself could not load (a content
 * blocker, usually), so a form that gates its submit on the token can say why
 * it is still disabled.
 *
 * @param {{
 *   siteKey?: string,
 *   onToken: (token: string|null) => void,
 *   resetKey?: number,
 *   fallback?: import('../vendor/preact.mjs').VNode | null,
 * }} props
 */
export function Turnstile({ siteKey, onToken, resetKey = 0, fallback = null }) {
  const branding = useBranding();
  const key = siteKey || turnstileSiteKey(branding);
  const holder = useRef(null);
  const widget = useRef(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!key || !holder.current) return undefined;
    let cancelled = false;
    setFailed(false);

    loadScript()
      .then((turnstile) => {
        if (cancelled || !turnstile || !holder.current) return;
        widget.current = turnstile.render(holder.current, {
          sitekey: key,
          theme: 'dark',
          callback: (token) => onToken(token),
          'expired-callback': () => onToken(null),
          'error-callback': () => onToken(null),
        });
      })
      .catch(() => {
        if (cancelled) return;
        setFailed(true);
        onToken(null);
      });

    return () => {
      cancelled = true;
      try {
        if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      } catch {
        /* already gone */
      }
      widget.current = null;
    };
  }, [key]);

  useEffect(() => {
    // 0 is the mount; nothing has been spent yet. A widget that has not
    // rendered by the time the counter moves needs no reset either: its first
    // run is still ahead of it.
    if (!resetKey || !widget.current || !window.turnstile) return;
    onToken(null);
    try {
      window.turnstile.reset(widget.current);
    } catch {
      /* the widget is gone; the next render mounts a fresh one */
    }
  }, [resetKey]);

  if (!key) return null;
  // Left, and with room around it. The inline `justify-content:center` this
  // replaces put the widget in the middle of every form it appeared in, out of
  // line with the fields above and the button below. It also gave the widget
  // no margin at all, so on the auth pages it sat flush against the next
  // control.
  return html`
    <${Fragment}>
      <div ref=${holder} class="mcsh-turnstile"></div>
      ${failed && fallback}
    <//>
  `;
}
