/**
 * Where an upgrade prompt for an existing server goes.
 *
 * A server's plan is changed on its own dashboard, on the Server Plan slider,
 * with a prorated quote. Every lock, limit and sleep notice that offers an
 * upgrade sends the customer there with `?upgrade=1`. The dashboard reads the
 * flag once (`consumeUpgradeIntent`), takes it off the address so a reload does
 * not repeat the jump, then scrolls to the plan panel and moves the slider to
 * the next paid step. Nothing is ordered until the customer presses the button
 * and confirms the quote.
 *
 * No network and no router import, so a test can run this module on its own.
 */

const FLAG = 'upgrade';

/** The plans page, for a visitor who has no server to upgrade. */
export const PLANS_HREF = '/products';

/**
 * The dashboard address of a server, carrying the upgrade flag. Takes the
 * server's UUID or a server object. With nothing to point at, the plans page.
 */
export function upgradeHref(serverRef) {
  const ref = serverRef && typeof serverRef === 'object' ? serverRef.uuid : serverRef;
  const id = String(ref ?? '').trim();
  return id ? `/servers/${encodeURIComponent(id)}?${FLAG}=1` : PLANS_HREF;
}

/** The query a link that asks to change plan forwards to a server's dashboard. */
export function upgradeSuffix() {
  return `?${FLAG}=1`;
}

/** Whether the address asks for the upgrade jump. Reads only. */
export function hasUpgradeIntent() {
  if (typeof location === 'undefined') return false;
  return new URLSearchParams(location.search || '').get(FLAG) === '1';
}

/**
 * Reads the flag and takes it off the address without a new history entry,
 * keeping the rest of the query and the fragment. True the one time it was set.
 */
export function consumeUpgradeIntent() {
  if (!hasUpgradeIntent()) return false;
  try {
    const params = new URLSearchParams(location.search || '');
    params.delete(FLAG);
    const query = params.toString();
    history.replaceState(
      history.state,
      '',
      `${location.pathname}${query ? `?${query}` : ''}${location.hash || ''}`,
    );
  } catch {
    /* a sandboxed frame: the flag stays, and the jump has already been taken */
  }
  return true;
}
