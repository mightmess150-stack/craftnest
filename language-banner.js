/**
 * "This page is also available in <your language>."
 *
 * A stored choice never redirects (DESIGN.md, Languages, rule 2). On a page
 * that has a copy in every language, when the visitor's preferred language is
 * not the page's, this offers the copy and leaves the decision to them.
 *
 * It is drawn over the bottom of the window, after its words have loaded, so it
 * moves nothing. It is never part of the served HTML, and `data-nosnippet`
 * keeps it out of a search result's snippet.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import {
  LOCALIZED_PAGES,
  NATIVE_NAMES,
  SUPPORTED_LANGUAGES,
  currentLanguage,
  loadCopy,
  preferredLanguage,
  rememberLanguage,
  translateIn,
} from '../lib/i18n.js';

const html = htm.bind(h);

const DISMISSED_KEY = 'mcshLanguageBannerDismissed';

/** The languages whose banner this browser has closed. */
export function dismissedLanguages(storage = typeof localStorage === 'undefined' ? null : localStorage) {
  try {
    const list = JSON.parse(storage?.getItem(DISMISSED_KEY) || '[]');
    return Array.isArray(list) ? list.filter((code) => SUPPORTED_LANGUAGES.includes(code)) : [];
  } catch {
    return [];
  }
}

function dismissLanguage(code, storage = typeof localStorage === 'undefined' ? null : localStorage) {
  try {
    storage?.setItem(DISMISSED_KEY, JSON.stringify([...new Set([...dismissedLanguages(storage), code])]));
  } catch {
    /* In private mode the banner stays closed for this page only. */
  }
}

/**
 * The language to offer, or '' for no banner. Only a page that has copies gets
 * one, only when the visitor prefers another language than the page's, and not
 * after they closed that language's banner. A visitor with no preference (a
 * crawler sends no language list) is offered nothing.
 */
export function bannerLanguage({ path, pageLanguage, preferred, dismissed = [] }) {
  const clean = String(path || '/').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  if (!LOCALIZED_PAGES.includes(clean)) return '';
  if (!preferred || !SUPPORTED_LANGUAGES.includes(preferred)) return '';
  if (preferred === pageLanguage) return '';
  if (dismissed.includes(preferred)) return '';
  return preferred;
}

/**
 * `path` is the page on screen without its language prefix and `hrefFor(code)`
 * the address of this page in a language, both from the router.
 */
export function LanguageBanner({ path, hrefFor }) {
  const [, setClosed] = useState(0);
  const [loaded, setLoaded] = useState('');
  const offered = bannerLanguage({
    path,
    pageLanguage: currentLanguage(),
    preferred: preferredLanguage(),
    dismissed: dismissedLanguages(),
  });

  // The words are the offered language's own, which the page has not loaded.
  useEffect(() => {
    if (!offered) {
      setLoaded('');
      return undefined;
    }
    let alive = true;
    loadCopy(offered, 'navigation').then((ok) => {
      if (alive) setLoaded(ok ? offered : '');
    });
    return () => {
      alive = false;
    };
  }, [offered]);

  if (!offered || loaded !== offered) return null;
  const language = NATIVE_NAMES[offered];
  const message = translateIn(offered, 'navigation:languageBanner.message', { language });
  const label = translateIn(offered, 'navigation:languageBanner.switch', { language });
  const dismiss = translateIn(offered, 'navigation:languageBanner.dismiss');
  if (!message || !label || !dismiss) return null;

  return html`
    <aside class="mcsh-lang-banner" data-nosnippet lang=${offered} aria-label=${message}>
      <p class="mcsh-lang-banner__text">${message}</p>
      <a
        class="mcsh-btn mcsh-btn-accent mcsh-lang-banner__link"
        href=${hrefFor(offered)}
        hreflang=${offered}
        lang=${offered}
        onClick=${() => rememberLanguage(offered)}
      >${label}</a>
      <button
        type="button"
        class="mcsh-lang-banner__close"
        aria-label=${dismiss}
        onClick=${() => {
          dismissLanguage(offered);
          setClosed((n) => n + 1);
        }}
      >
        <${Icon} name="x" size=${14} />
      </button>
    </aside>
  `;
}
