/**
 * The cookie banner and the footer's "Cookie settings" link
 * (docs/architecture/MARKETING.md, "Consent").
 *
 * Where the region asks for a choice, a banner at the bottom of the page
 * offers Accept all, Reject all (the same size and weight) and Choose, which
 * opens a panel with one switch for analytics and one for marketing. Where it
 * does not, a one line notice with Opt out is shown once. The banner is an
 * overlay: it takes no room in the page, so nothing moves when it appears, and
 * it waits for the window to load and the main thread to idle so it is never
 * what the page paints first. Its rules are in css/consent.css, which is
 * fetched only when something is about to be drawn, so a visit that shows no
 * banner never downloads them.
 *
 * The file is the same in every storefront except the lines between the two
 * brand markers, which say how that storefront draws a button and where its
 * words come from; tests/test_consent_tags.py holds the rest equal.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import {
  consentRequired,
  getConsent,
  gpcSignal,
  loadRegion,
  markNoticeSeen,
  noticeSeen,
  onConsentChange,
  onConsentSettings,
  openConsentSettings,
  setConsent,
  takeSettingsRequest,
} from '../lib/consent.js';
import { bannerConfig, isExcludedPath } from '../lib/tags.js';

const html = htm.bind(h);

// <brand>
import { useT } from '../lib/i18n.js';

const BUTTON_CLASS = { solid: 'mcsh-btn mcsh-btn-accent', plain: 'mcsh-btn mcsh-btn-ghost' };

/** A button in this storefront's kit: `solid` for the main choices, `plain` for the rest, `link` for a text link. */
function Btn({ tone = 'solid', class: className = '', children, ...rest }) {
  const classes = tone === 'link' ? `ct-cookie-link ${className}` : `${BUTTON_CLASS[tone]} ${className}`;
  return html`<button type="button" class=${classes.trim()} ...${rest}>${children}</button>`;
}

/** The words, from the storefront's own copy when it has any. */
function useCopy(english) {
  const t = useT('common');
  const words = {};
  for (const key of Object.keys(english)) words[key] = t(`consent.${key}`, { defaultValue: english[key] });
  return words;
}
// </brand>

const ENGLISH = {
  dialog: 'Cookie consent',
  banner: 'We use cookies to measure visits and, with your permission, for advertising. You can accept all, reject all or choose.',
  notice: 'We use cookies to measure visits and, with your permission, for advertising.',
  acceptAll: 'Accept all',
  rejectAll: 'Reject all',
  choose: 'Choose',
  optOut: 'Opt out',
  dismiss: 'Dismiss',
  settings: 'Cookie settings',
  intro: 'Cookies that keep you signed in and keep the site working are always on. You choose the rest.',
  analytics: 'Analytics',
  analyticsText: 'Helps us count visits and see which pages people use.',
  marketing: 'Marketing',
  marketingText: 'Lets us measure our ads and show you ads on other sites.',
  gpc: 'Your browser sent a Global Privacy Control signal, so marketing stays off.',
  save: 'Save choices',
  close: 'Close',
  privacy: 'Privacy policy',
};

const IDLE_TIMEOUT_MS = 1500;
/** The longest the banner waits for its stylesheet before it draws anyway. */
const SHEET_WAIT_MS = 1500;

/** The footer link that last asked for the settings, so closing them puts focus back on it (Safari does not focus a button on click). */
let opener = null;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled])';

let sheet = null;
let sheetApplied = false;

/** Links css/consent.css once, at the versioned path this module was loaded from, and resolves when it applies, fails or takes too long. */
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
    link.href = new URL('../../css/consent.css', import.meta.url).href;
    link.addEventListener('load', done, { once: true });
    link.addEventListener('error', done, { once: true });
    timer = setTimeout(done, SHEET_WAIT_MS);
    document.head.appendChild(link);
  });
  return sheet;
}

/** True once the banner's stylesheet applies. It is asked for only when `wanted`, which is when something is about to be drawn. */
function useConsentSheet(wanted) {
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

function afterLoadIdle(fn) {
  let cancelled = false;
  let timer = 0;
  const idle = () => {
    if (cancelled) return;
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => { if (!cancelled) fn(); }, { timeout: IDLE_TIMEOUT_MS });
    else timer = setTimeout(fn, 200);
  };
  if (document.readyState === 'complete') idle();
  else addEventListener('load', idle, { once: true });
  return () => {
    cancelled = true;
    clearTimeout(timer);
    removeEventListener('load', idle);
  };
}

function keepFocusIn(event, root) {
  if (event.key !== 'Tab' || !root) return;
  const items = [...root.querySelectorAll(FOCUSABLE)];
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  } else if (!root.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  }
}

function Option({ id, title, text, checked, disabled, onChange }) {
  return html`
    <label class="ct-consent__option" for=${id}>
      <span class="ct-consent__option-text">
        <span class="ct-consent__option-title">${title}</span>
        <span class="ct-consent__option-desc">${text}</span>
      </span>
      <input id=${id} class="ct-consent__switch" type="checkbox" role="switch" checked=${checked} disabled=${disabled} onChange=${(e) => onChange(e.currentTarget.checked)} />
    </label>
  `;
}

/** Mounted once, beside the router. Draws nothing until the page has loaded and there is something to ask. */
export function ConsentBanner() {
  const copy = useCopy(ENGLISH);
  const config = bannerConfig();
  const [, refresh] = useState(0);
  const [shown, setShown] = useState(false);
  const [path, setPath] = useState(() => location.pathname);
  const [panel, setPanel] = useState(false);
  const [noticeOn, setNoticeOn] = useState(false);
  const [draft, setDraft] = useState({ analytics: false, marketing: false });
  const returnTo = useRef(null);
  const giveFocusBack = useRef(false);
  const card = useRef(null);

  useEffect(() => {
    if (!config) return undefined;
    const stop = afterLoadIdle(() => setShown(true));
    if (!getConsent().chosen) loadRegion().then(() => refresh((n) => n + 1));
    const off = onConsentChange(() => refresh((n) => n + 1));
    const moved = () => setPath(location.pathname);
    addEventListener('popstate', moved);
    return () => {
      stop();
      off();
      removeEventListener('popstate', moved);
    };
  }, [Boolean(config)]);

  useEffect(() => {
    if (!config) return undefined;
    const open = () => {
      returnTo.current = opener || document.activeElement;
      opener = null;
      const now = getConsent();
      setDraft({ analytics: now.analytics, marketing: now.marketing });
      setPanel(true);
    };
    if (takeSettingsRequest()) open();
    return onConsentSettings(open);
  }, [Boolean(config)]);

  const consent = getConsent();
  const required = consentRequired();
  const excluded = isExcludedPath(path);
  const eligibleForNotice = shown && required === false && !consent.chosen && !noticeSeen();
  const showBanner = required === true && !consent.chosen;
  const showNotice = noticeOn && !consent.chosen;
  const styled = useConsentSheet(Boolean(config) && shown && !excluded && (showBanner || showNotice || panel));

  useEffect(() => {
    if (eligibleForNotice && !noticeOn) {
      setNoticeOn(true);
      markNoticeSeen();
    }
  }, [eligibleForNotice]);

  const close = () => {
    giveFocusBack.current = true;
    setPanel(false);
  };

  // After the render that lifts `inert` from the banner: an inert element cannot take focus.
  useEffect(() => {
    if (panel || !giveFocusBack.current) return;
    giveFocusBack.current = false;
    const back = returnTo.current;
    returnTo.current = null;
    if (back && back.isConnected && typeof back.focus === 'function') back.focus();
  }, [panel]);

  useEffect(() => {
    if (!panel || !styled) return;
    const first = card.current && card.current.querySelector(FOCUSABLE);
    if (first) first.focus();
  }, [panel, styled]);

  useEffect(() => {
    if (!panel) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      } else {
        keepFocusIn(event, card.current);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [panel]);

  if (!config || !shown || excluded || !styled) return null;

  const gpc = gpcSignal();
  const choose = (analytics, marketing) => {
    setConsent({ analytics, marketing });
    setPanel(false);
    setNoticeOn(false);
    returnTo.current = null;
  };
  const link = html`<a class="ct-consent__link" href=${config.privacyPath}>${copy.privacy}</a>`;

  return html`
    ${showBanner && html`
      <div class="ct-consent ct-consent--banner" role="dialog" aria-label=${copy.dialog} inert=${panel || undefined}>
        <p class="ct-consent__text">${copy.banner} ${link}</p>
        <div class="ct-consent__actions">
          <${Btn} tone="solid" onClick=${() => choose(true, true)}>${copy.acceptAll}<//>
          <${Btn} tone="solid" onClick=${() => choose(false, false)}>${copy.rejectAll}<//>
          <${Btn} tone="plain" onClick=${(e) => {
            returnTo.current = e.currentTarget;
            const now = getConsent();
            setDraft({ analytics: now.analytics, marketing: now.marketing });
            setPanel(true);
          }}>${copy.choose}<//>
        </div>
      </div>
    `}
    ${showNotice && !showBanner && html`
      <div class="ct-consent ct-consent--notice" role="dialog" aria-label=${copy.dialog} inert=${panel || undefined}>
        <p class="ct-consent__text">${copy.notice} ${link}</p>
        <div class="ct-consent__actions">
          <${Btn} tone="solid" onClick=${() => choose(false, false)}>${copy.optOut}<//>
          <${Btn} tone="plain" class="ct-consent__close" aria-label=${copy.dismiss} onClick=${() => setNoticeOn(false)}>×<//>
        </div>
      </div>
    `}
    ${panel && html`
      <div class="ct-consent-backdrop" onClick=${close}></div>
      <div class="ct-consent ct-consent--panel" role="dialog" aria-modal="true" aria-labelledby="ct-consent-title" ref=${card}>
        <div class="ct-consent__head">
          <p class="ct-consent__title" id="ct-consent-title">${copy.settings}</p>
          <${Btn} tone="plain" class="ct-consent__close" aria-label=${copy.close} onClick=${close}>×<//>
        </div>
        <p class="ct-consent__intro">${copy.intro}</p>
        <${Option} id="ct-consent-analytics" title=${copy.analytics} text=${copy.analyticsText} checked=${draft.analytics}
          onChange=${(on) => setDraft({ ...draft, analytics: on })} />
        <${Option} id="ct-consent-marketing" title=${copy.marketing} text=${copy.marketingText} checked=${draft.marketing && !gpc} disabled=${gpc}
          onChange=${(on) => setDraft({ ...draft, marketing: on })} />
        ${gpc && html`<p class="ct-consent__note">${copy.gpc}</p>`}
        <div class="ct-consent__actions">
          <${Btn} tone="solid" onClick=${() => choose(draft.analytics, draft.marketing && !gpc)}>${copy.save}<//>
          <${Btn} tone="plain" onClick=${() => choose(true, true)}>${copy.acceptAll}<//>
          <${Btn} tone="plain" onClick=${() => choose(false, false)}>${copy.rejectAll}<//>
        </div>
        <p class="ct-consent__text">${link}</p>
      </div>
    `}
  `;
}

/** Whether this brand and host have a banner, so a footer knows whether to make room for the link. */
export function hasCookieSettings() {
  return Boolean(bannerConfig());
}

/** The footer's link that reopens the settings. Draws nothing for a brand or host with no banner. */
export function CookieSettingsLink({ class: className = '' }) {
  const copy = useCopy(ENGLISH);
  if (!bannerConfig()) return null;
  const open = (event) => {
    opener = event.currentTarget;
    openConsentSettings();
  };
  return html`<${Btn} tone="link" class=${className} data-ct-consent="settings" onClick=${open}>${copy.settings}<//>`;
}
