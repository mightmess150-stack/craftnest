/**
 * A notice's text with its web addresses made into links.
 *
 * Staff write a notice as plain text. An address that starts with `https://`
 * or `http://` becomes a link that shows the address without its scheme;
 * anything else stays text, so a notice cannot carry markup. Punctuation at
 * the end of an address belongs to the sentence.
 *
 * The same file is in both storefronts.
 */
const ADDRESS = /https?:\/\/[^\s<>"]+/gi;
const TRAILING = /[.,:;!?'")\]]+$/;

function safeHref(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

/** The text in order, as `{ text }` parts and `{ href, text }` links. */
export function noticeParts(body) {
  const text = String(body || '');
  const parts = [];
  let at = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const tail = (match[0].match(TRAILING) || [''])[0];
    const raw = tail ? match[0].slice(0, -tail.length) : match[0];
    const href = safeHref(raw);
    if (!href) continue;
    if (match.index > at) parts.push({ text: text.slice(at, match.index) });
    parts.push({ href, text: raw.replace(/^https?:\/\//i, '').replace(/\/$/, '') });
    at = match.index + raw.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
