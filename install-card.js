/**
 * Where a server's install is, on the dashboard, while it is not running yet.
 *
 * The server payload carries `install`: the platform's own account of the
 * attempt in progress, the step it is on, a retry due, a version it had to
 * substitute, and whether it is over the budget customers are promised. This
 * renders nothing on a server that installed fine. While the row is
 * `installing` it polls the server every five seconds so the customer sees
 * each step land; a row the platform gave up on shows the reason and offers
 * the reinstall.
 *
 * The previous surface said "2-3 minutes" and nothing else; a server that
 * had been on it for two days looked identical to one on it for two seconds.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { Spinner } from './ui.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

const POLL_MS = 5000;
/** After this long the card stops promising "a couple of minutes". */
const SLOW_AFTER_SECONDS = 120;

export function installPhase(server) {
  const status = String(server?.status || '').toLowerCase();
  if (status === 'installing') return 'installing';
  if (status === 'install_failed') return 'failed';
  return null;
}

function fmtElapsed(seconds, tt) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 60) return tt('installCard.seconds', { count: Math.floor(n) });
  return tt('installCard.minutes', { count: Math.floor(n / 60) });
}

export function InstallCard({ uuid, server: initial, onServerChange = null }) {
  const tt = useT('server');
  const [server, setServer] = useState(initial);
  const [reinstalling, setReinstalling] = useState(false);

  useEffect(() => { setServer(initial); }, [initial?.status, initial?.install?.attempt, initial?.install?.last_step]);

  const phase = installPhase(server);
  useEffect(() => {
    if (phase !== 'installing' || !uuid) return undefined;
    let alive = true;
    const id = setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      try {
        const next = await api.get(`portal/servers/${uuid}`);
        if (!alive || !next) return;
        setServer((prev) => {
          // The page owns the server object; tell it only when the status
          // moved (installing -> running), so it refreshes once, not every tick.
          if (String(prev?.status || '') !== String(next.status || '') && typeof onServerChange === 'function') {
            onServerChange();
          }
          return next;
        });
      } catch { /* the page's own refresh carries it */ }
    }, POLL_MS);
    return () => { alive = false; clearInterval(id); };
  }, [phase, uuid]);

  if (!phase) return null;
  const install = server?.install || {};

  async function reinstall() {
    setReinstalling(true);
    try {
      await api.post(`portal/servers/${uuid}/reinstall`, {});
      showToast(tt('installCard.reinstallStarted'), 'ok');
      const next = await api.get(`portal/servers/${uuid}`).catch(() => null);
      if (next) setServer(next);
    } catch (err) {
      showToast(formatApiError(err) || tt('installCard.reinstallFailed'), 'error');
    } finally {
      setReinstalling(false);
    }
  }

  if (phase === 'failed') {
    const attempts = Number(install.attempt || 0);
    return html`
      <section class="mcsh-seed is-failed" role="alert">
        <span class="mcsh-seed__mark"><${Icon} name="alert-triangle" size=${18} /></span>
        <div class="mcsh-seed__body">
          <p class="mcsh-seed__title">${tt('installCard.failedTitle')}</p>
          <p class="mcsh-seed__text">
            ${attempts > 1 && html`${tt('installCard.triedTimes', { count: attempts })} `}
            ${server?.last_error || tt('installCard.failedBody')}
          </p>
          <div class="mcsh-seed__actions">
            <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${reinstalling} onClick=${reinstall}>
              ${reinstalling ? html`<${Spinner} size=${14} />` : html`<${Icon} name="rotate-cw" size=${13} />`}
              ${tt('installCard.reinstall')}
            </button>
          </div>
        </div>
      </section>
    `;
  }

  const attempt = Number(install.attempt || 0);
  const maxAttempts = Number(install.max_attempts || 3);
  const elapsed = Number(install.elapsed_seconds);
  const slow = Boolean(install.slow) || (Number.isFinite(elapsed) && elapsed >= SLOW_AFTER_SECONDS);
  const retrying = attempt > 1 || Boolean(install.next_retry_at);
  // The node is not answering the panel at all: a reboot or a daemon restart,
  // which takes minutes. The ladder waits it out; say so instead of "slow".
  const unreachable = Boolean(install.node_unreachable);
  const title = unreachable
    ? tt('installCard.unreachableTitle')
    : slow
      ? tt('installCard.slowTitle')
      : retrying ? tt('installCard.retryingTitle') : tt('installCard.title');
  const body = unreachable
    ? tt('installCard.unreachableBody')
    : slow
      ? tt('installCard.slowBody')
      : retrying ? tt('installCard.retryingBody') : tt('installCard.body');
  const meta = [];
  if (install.last_step) meta.push(install.last_step);
  if (attempt > 1) meta.push(tt('installCard.attempt', { attempt, max: maxAttempts }));
  if (Number.isFinite(elapsed) && elapsed >= 30) meta.push(tt('installCard.elapsed', { elapsed: fmtElapsed(elapsed, tt) }));

  return html`
    <section class="mcsh-seed" role="status" aria-live="polite">
      <span class="mcsh-seed__mark"><${Spinner} size=${16} /></span>
      <div class="mcsh-seed__body">
        <p class="mcsh-seed__title">${title}</p>
        <p class="mcsh-seed__text">${body}</p>
        ${meta.length ? html`<p class="mcsh-seed__text mcsh-quiet mcsh-xs">${meta.join(' · ')}</p>` : null}
        ${install.fallback && html`
          <p class="mcsh-seed__text mcsh-quiet mcsh-xs">${tt('installCard.fallback', { fallback: install.fallback })}</p>
        `}
      </div>
    </section>
  `;
}
