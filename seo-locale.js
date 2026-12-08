/**
 * Reads the document-head copy in the visitor's language.
 *
 * `lib/seo.js` keeps its English inline because the server writes the same
 * strings for crawlers and the parity tests run that module on its own. This
 * is the one place the two meet: for any language other than English it
 * resolves `navigation:seo.<key>` and hands it back, or '' so the English
 * stands.
 *
 * It also tells `lib/seo.js` which pages have a copy in each language and where
 * each copy lives, so the head carries the same `hreflang` links and the same
 * canonical the server wrote.
 */
import {
  LOCALIZED_PAGES,
  SUPPORTED_LANGUAGES,
  currentLanguage,
  localizedPath,
  urlLocale,
  useT,
} from './i18n.js';
import { setLocaleSupport, setMetaTranslator } from './seo.js';

const t = useT('navigation');

/** `og:locale` per language. Mirrors `OG_LOCALES` in app/core/seo/locales.py. */
export const OG_LOCALES = {
  en: 'en_US',
  nl: 'nl_NL',
  ru: 'ru_RU',
  es: 'es_ES',
  fr: 'fr_FR',
  de: 'de_DE',
  pl: 'pl_PL',
  pt: 'pt_BR',
  cs: 'cs_CZ',
  hi: 'hi_IN',
  tr: 'tr_TR',
  it: 'it_IT',
  bg: 'bg_BG',
  vi: 'vi_VN',
  id: 'id_ID',
  uk: 'uk_UA',
  ro: 'ro_RO',
  ar: 'ar_AR',
};

/** Bidi isolates keep a quantity in reading order on the page; the head is plain text for a crawler and a share card. */
const ISOLATES = /[\u2066-\u2069]/g;

export function translateMeta(key, vars) {
  if (currentLanguage() === 'en') return '';
  return t(key, { ...(vars || {}), defaultValue: '' }).replace(ISOLATES, '');
}

export function installMetaTranslator() {
  setMetaTranslator(translateMeta);
  setLocaleSupport({
    pages: LOCALIZED_PAGES,
    languages: SUPPORTED_LANGUAGES,
    path: localizedPath,
    current: urlLocale,
    ogLocale: (code) => OG_LOCALES[code] || code,
  });
}
