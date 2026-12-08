/**
 * The stylesheet a route paints with.
 *
 * A public page is served with a sheet of its own, cut from the whole
 * stylesheet by the classes its modules can produce
 * (app/core/page_stylesheets.py); its route names that sheet with `css`.
 * Every other route, and every signed-in or staff screen, paints with the
 * whole sheet. The whole sheet holds every rule in order, so once it is in the
 * document it answers for every route, and no page sheet is added after it.
 */
import { assetPrefix } from './i18n.js';

/** The longest a route waits for a sheet that stalls. */
const STYLESHEET_WAIT_MS = 8000;
const WHOLE = 'css/mcserverhost.css';

function linked(path) {
  for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
    if (new URL(link.href, location.href).pathname === path) return link;
  }
  return null;
}

function applied(link) {
  if (link.sheet) return Promise.resolve();
  return new Promise((resolve) => {
    link.addEventListener('load', resolve, { once: true });
    link.addEventListener('error', resolve, { once: true });
    setTimeout(resolve, STYLESHEET_WAIT_MS);
  });
}

/**
 * Resolves once the sheet `name` applies: `'app'` for the whole sheet, or the
 * name of a page's own sheet.
 */
export function ensureStylesheet(name = 'app') {
  const prefix = assetPrefix();
  const whole = linked(`${prefix}/${WHOLE}`);
  if (whole) return applied(whole);
  const path = name === 'app' ? `${prefix}/${WHOLE}` : `${prefix}/css/pages/${name}.css`;
  const own = linked(path);
  if (own) return applied(own);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = path;
  document.head.appendChild(link);
  return applied(link);
}
