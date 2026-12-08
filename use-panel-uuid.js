/**
 * Billing ids (`/servers/35`) are not portal UUIDs. Resolve them and replace
 * the URL before any `portal/servers/:uuid` call.
 */
import { useEffect, useState } from '../vendor/hooks.mjs';
import { navigate } from '../router.js';
import { isServerUuid, resolveServerUuid, rewriteServerPath } from './server-ref.js';

export function usePanelUuid(id) {
  const uuid = isServerUuid(id) ? String(id) : '';
  const [error, setError] = useState(null);

  useEffect(() => {
    setError(null);
    if (uuid || !id) return undefined;
    let alive = true;
    resolveServerUuid(id)
      .then((resolved) => {
        if (alive) navigate(rewriteServerPath(resolved), { replace: true });
      })
      .catch((err) => {
        if (alive) setError(err);
      });
    return () => {
      alive = false;
    };
  }, [id, uuid]);

  return { uuid, error };
}
