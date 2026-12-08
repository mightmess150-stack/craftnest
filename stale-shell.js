/**
 * Recovery for a page chunk that could not be fetched.
 *
 * Every module URL carries the deploy's digest (`/assets/v/<digest>/js/…`),
 * and the server answers a digest from a previous deploy with 404 so a stale
 * bundle is never served under an immutable URL. The shell open in a tab when
 * a deploy lands *is* that stale bundle: the modules it has already loaded keep
 * working, and the first route it has not visited yet asks for a chunk the
 * server no longer has. For a customer who opened /login a few minutes before
 * signing in, that route is /servers, and what they saw was "Couldn't load
 * this page" with a Retry that did nothing.
 *
 * Nothing inside the document can repair it. A failed module fetch is recorded
 * in the module map for the life of the document, so importing the same
 * specifier again rejects without a request (which is why Retry did nothing),
 * and an in-app link to any other unvisited route fails the same way. The only
 * way forward is the fresh shell, which is what a refresh fetches.
 *
 * So on a chunk failure the shell the server would serve *now* is fetched and
 * its asset prefix compared with this document's. A different prefix means
 * this document is the stale one and it reloads itself, once. The same prefix
 * with a chunk that could not be fetched is the other shape of the same
 * restart. The API was away for a moment (a restart that changed nothing, or a
 * link hovered or clicked while it was down), the browser has filed the
 * failure, and the server is back, so the page reloads itself for that too.
 * What remains is reported: a shell that cannot be read (offline, the origin
 * still down), or a module that fetched and then would not link or run, which
 * no reload would change.
 *
 * Pure: the fetch, the clock, the storage and the reload are injected so the
 * decision can be driven under node.
 */

/** No second automatic reload within this window; a flip-flopping origin must not spin a tab. */
export const RELOAD_COOLDOWN_MS = 30000;
export const RELOAD_STAMP_KEY = 'mcsh.shellReloadedAt';

/** The `data-asset-prefix` a shell declares, without a trailing slash; `null` when it has none. */
export function shellPrefixOf(html) {
  const match = /data-asset-prefix="([^"]*)"/.exec(String(html || ''));
  if (!match) return null;
  return match[1].replace(/\/$/, '');
}

/**
 * Whether an `import()` rejected because the module could not be *fetched*,
 * as opposed to failing to link or throwing while it ran. Only a fetch is
 * worth a reload: a module that does not parse fails the same way every time
 * and is a bug to show, not a page to refresh.
 *
 * Each browser words it differently. Chrome says "Failed to fetch dynamically
 * imported module: <url>", Firefox "error loading dynamically imported
 * module: <url>" and Safari "Importing a module script failed." All three make
 * it a TypeError, which a link error (SyntaxError) never is.
 */
export function isModuleFetchFailure(error) {
  if (!error || typeof error.message !== 'string') return false;
  if (error.name !== 'TypeError') return false;
  return /dynamically imported module|Importing a module script failed|Failed to fetch/i.test(error.message);
}

/**
 * @param {{ ownPrefix: () => string,
 *           fetchShell: () => Promise<string>,
 *           reload: () => void,
 *           storage?: { getItem(k: string): string | null, setItem(k: string, v: string): void } | null,
 *           now?: () => number,
 *           cooldownMs?: number }} options
 */
export function createShellRecovery({
  ownPrefix,
  fetchShell,
  reload,
  storage = null,
  now = () => Date.now(),
  cooldownMs = RELOAD_COOLDOWN_MS,
}) {
  function lastReloadAt() {
    try {
      const raw = storage?.getItem(RELOAD_STAMP_KEY);
      const at = Number(raw);
      return raw != null && Number.isFinite(at) ? at : 0;
    } catch {
      return 0;
    }
  }

  function stampReload() {
    try {
      storage?.setItem(RELOAD_STAMP_KEY, String(now()));
    } catch {
      /* private mode: the cooldown is lost, the reload still happens */
    }
  }

  /**
   * `true` when the server's current shell names a different asset prefix
   * than this document, `false` when it names the same one, `null` when the
   * shell could not be read (offline, origin down, unexpected body).
   */
  async function isStale() {
    let html;
    try {
      html = await fetchShell();
    } catch {
      return null;
    }
    const current = shellPrefixOf(html);
    if (current == null) return null;
    return current !== String(ownPrefix() || '').replace(/\/$/, '');
  }

  /**
   * Decide what a chunk failure means and act on it.
   *
   * Resolves `'reloading'` when the document has been told to reload, because
   * it is stale, or because the server is back and `error` is a fetch that the
   * browser will not retry on its own (the caller keeps its loading state; the
   * page is about to go). `'stale'` is a stale document whose reload was
   * already tried within the cooldown; `'current'` is a shell the server still
   * serves with a failure a reload would not change, or one whose reload the
   * cooldown refused; `'unknown'` means the shell could not be read.
   */
  async function recover(error) {
    const stale = await isStale();
    if (stale === null) return 'unknown';
    if (!stale && !isModuleFetchFailure(error)) return 'current';
    if (now() - lastReloadAt() < cooldownMs) return stale ? 'stale' : 'current';
    stampReload();
    reload();
    return 'reloading';
  }

  return { isStale, recover };
}
