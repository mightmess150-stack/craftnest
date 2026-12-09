/**
 * A server ordered from a snapshot, while (and just after) it is restored.
 *
 * The server payload carries `snapshot_seed`: the restore it is waiting on,
 * running, done with, or failed. Null on every other server, so this renders
 * nothing there. Pending and restoring poll the seed endpoint until they
 * settle, because the server payload itself refreshes every 20s and the
 * customer is watching this one line.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { dismissSeed, seedDismissed, seedIsRecent, seedOf, seedPhase } from '../lib/backups.js';
import { Spinner } from './ui.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

const POLL_MS = 6000;

export function SeedCard({ uuid, server }) {
  const tt = useT('server');
  const initial = seedOf(server);
  const [seed, setSeed] = useState(initial);
  const [retrying, setRetrying] = useState(false);
  // Closed by the customer, on this browser. Re-read when the attempt or its
  // outcome changes, since the memory is keyed by both.
  const [dismissed, setDismissed] = useState(() => seedDismissed(initial));

  useEffect(() => { setSeed(seedOf(server)); }, [server?.snapshot_seed?.uuid, server?.snapshot_seed?.status]);
  useEffect(() => { setDismissed(seedDismissed(seed)); }, [seed?.uuid, seed?.status]);

  const phase = seedPhase(seed);
  useEffect(() => {
    if (phase !== 'working' || !uuid) return undefined;
    let alive = true;
    const id = setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      try {
        const next = await api.get(`portal/servers/${uuid}/snapshots/seed`);
        if (alive && next) setSeed(next);
      } catch { /* the next server refresh carries it */ }
    }, POLL_MS);
    return () => { alive = false; clearInterval(id); };
  }, [phase, uuid]);

  if (!seed) return null;
  // A settled seed is worth a line for a while, not forever: a finished one
  // for the half hour after it lands, and either outcome until it is closed.
  if (phase === 'completed' && !seedIsRecent(seed)) return null;
  if ((phase === 'completed' || phase === 'failed') && dismissed) return null;

  function dismiss() {
    dismissSeed(seed);
    setDismissed(true);
  }

  async function retry() {
    setRetrying(true);
    try {
      const next = await api.post(`portal/servers/${uuid}/snapshots/seed/retry`, {});
      if (next) setSeed(next);
      showToast(tt('seed.retryStarted'), 'ok');
    } catch (err) {
      showToast(formatApiError(err) || tt('seed.retryFailed'), 'error');
    } finally {
      setRetrying(false);
    }
  }

  const name = seed.snapshot_name || tt('seed.aSnapshot');
  const software = seed.snapshot_software_label && seed.snapshot_software_label !== 'Unknown software'
    ? seed.snapshot_software_label
    : '';
  const tabHref = `/servers/${uuid}?tab=snapshots&scope=account`;

  if (phase === 'failed') {
    return html`
      <section class="mcsh-seed is-failed" role="alert">
        <span class="mcsh-seed__mark"><${Icon} name="alert-triangle" size=${18} /></span>
        <div class="mcsh-seed__body">
          <p class="mcsh-seed__title">${tt('seed.failedTitle', { name })}</p>
          <p class="mcsh-seed__text">${seed.error || tt('seed.failedBody')}</p>
          <div class="mcsh-seed__actions">
            <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${retrying} onClick=${retry}>
              ${retrying ? html`<${Spinner} size=${14} />` : html`<${Icon} name="rotate-cw" size=${13} />`}
              ${tt('seed.retry')}
            </button>
            <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${tabHref} onClick=${go(tabHref)}>
              ${tt('seed.restoreManually')}
            </a>
          </div>
        </div>
        <button type="button" class="mcsh-seed__dismiss" aria-label=${tt('seed.dismiss')} title=${tt('seed.dismiss')} onClick=${dismiss}>
          <${Icon} name="x" size=${16} />
        </button>
      </section>
    `;
  }

  if (phase === 'completed') {
    return html`
      <section class="mcsh-seed is-completed" role="status">
        <span class="mcsh-seed__mark"><${Icon} name="check" size=${18} /></span>
        <div class="mcsh-seed__body">
          <p class="mcsh-seed__title">${tt('seed.doneTitle', { name })}</p>
          <p class="mcsh-seed__text">${tt('seed.doneBody')}</p>
        </div>
        <button type="button" class="mcsh-seed__dismiss" aria-label=${tt('seed.dismiss')} title=${tt('seed.dismiss')} onClick=${dismiss}>
          <${Icon} name="x" size=${16} />
        </button>
      </section>
    `;
  }

  const pending = String(seed.status || '').toLowerCase() === 'pending';
  return html`
    <section class="mcsh-seed" role="status" aria-live="polite">
      <span class="mcsh-seed__mark"><${Spinner} size=${16} /></span>
      <div class="mcsh-seed__body">
        <p class="mcsh-seed__title">
          ${pending ? tt('seed.pendingTitle', { name }) : tt('seed.restoringTitle', { name })}
        </p>
        <p class="mcsh-seed__text">
          ${pending ? tt('seed.pendingBody') : tt('seed.restoringBody')}
          ${software && html` ${tt('seed.software', { software })}`}
        </p>
      </div>
    </section>
  `;
}
