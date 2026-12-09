/**
 * One-shot safe-mode start (`--safeMode`) for a server a datapack has broken.
 *
 * Armed for exactly one start: the daemon reporting the process up consumes
 * the flag, and the start after that is a normal one. The card shows which of
 * the three states the server is in and offers the next sensible action.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

const RUNNING = new Set(['running', 'online', 'starting']);

export function SafeModeCard({ uuid, safeMode, status = '', onPower, onChanged }) {
  const tt = useT('server');
  const [busy, setBusy] = useState(false);
  const safe = safeMode || null;

  if (!safe || (!safe.supported && !safe.armed && !safe.active)) return null;

  const isRunning = RUNNING.has(String(status || '').toLowerCase());

  async function setMode(enabled) {
    return api.post(`portal/servers/${uuid}/software/safe-mode`, { enabled, start: false });
  }

  async function startInSafeMode() {
    setBusy(true);
    try {
      // Arm, then start through the panel's own power handler so the free-tier
      // wake path and its confirmations still apply.
      await setMode(true);
      if (onPower) await onPower(isRunning ? 'restart' : 'start');
      else showToast(tt('safeMode.armed'), 'ok');
      await onChanged?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('safeMode.failed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      await setMode(false);
      showToast(tt('safeMode.turnedOff'), 'ok');
      await onChanged?.();
    } catch (err) {
      showToast(formatApiError(err) || tt('safeMode.failed'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function power(signal) {
    setBusy(true);
    try {
      if (onPower) await onPower(signal);
      await onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  if (safe.active) {
    return html`
      <section class="mcsh-safe mcsh-safe--active" aria-live="polite">
        <span class="mcsh-safe-mark"><${Icon} name="shield" size=${18} /></span>
        <div class="mcsh-safe-body">
          <strong>${tt('safeMode.activeTitle')}</strong>
          <p>${tt('safeMode.activeDesc')}</p>
        </div>
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy} onClick=${() => power('restart')}>
          ${busy ? tt('addons.working') : tt('safeMode.restartNormally')}
        </button>
      </section>
    `;
  }

  if (safe.armed) {
    return html`
      <section class="mcsh-safe mcsh-safe--armed" aria-live="polite">
        <span class="mcsh-safe-mark"><${Icon} name="shield" size=${18} /></span>
        <div class="mcsh-safe-body">
          <strong>${tt('safeMode.armedTitle')}</strong>
          <p>${tt('safeMode.armedDesc', { flag: safe.flag || '--safeMode' })}</p>
        </div>
        <span class="mcsh-safe-actions">
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${turnOff}>
            ${tt('safeMode.turnOff')}
          </button>
          <button
            type="button"
            class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
            disabled=${busy || !onPower}
            onClick=${() => power(isRunning ? 'restart' : 'start')}
          >
            ${busy ? tt('addons.working') : isRunning ? tt('safeMode.restartNow') : tt('safeMode.startNow')}
          </button>
        </span>
      </section>
    `;
  }

  return html`
    <section class="mcsh-safe">
      <span class="mcsh-safe-mark"><${Icon} name="shield" size=${18} /></span>
      <div class="mcsh-safe-body">
        <strong>${tt('safeMode.title')}</strong>
        <p>${tt('safeMode.desc')}</p>
        ${!safe.supported && safe.unsupported_reason && html`<p class="mcsh-safe-reason">${safe.unsupported_reason}</p>`}
      </div>
      <button
        type="button"
        class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
        disabled=${busy || !safe.supported}
        onClick=${startInSafeMode}
      >
        ${busy ? tt('safeMode.starting') : isRunning ? tt('safeMode.restart') : tt('safeMode.start')}
      </button>
    </section>
  `;
}
