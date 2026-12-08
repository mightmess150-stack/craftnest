/**
 * World optimization on the Dashboard: unused-chunk cleanup, explained, with
 * a switch on paid plans. Ported from the Minehost overview so both panels
 * offer it; here it takes half a row, beside Server Configuration.
 *
 * Minecraft saves every chunk it generates around a player, so most of a
 * young world is ground nobody spent real time in. The platform deletes
 * chunks whose inhabited time is still only a few seconds while the server
 * is off, and the game regenerates them identically if anyone ever goes
 * there.
 *
 * A customer needs two things from this card. First, what it has done:
 * "reclaimed 1.8 GB" is the difference between a setting and a benefit.
 * Second, an honest account of the trade. Free worlds cannot opt out,
 * because the free storage limit assumes barely-visited chunks do not pile
 * up forever, and saying so with an upgrade link is more useful than hiding
 * the switch. The paid lede ends on "turn this off if you're uploading a
 * custom map"; the forced one leaves that out, since there is nothing there
 * to turn.
 *
 * Anyone whose optimization is on can also run it once a day while the
 * server is stopped, rather than waiting for the overnight sweep.
 *
 * The server payload embeds `world_optimization`; the dedicated endpoint is
 * read only when that block is missing, and after a manual run. Renders
 * nothing when neither has anything to say.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { upgradeHref } from '../lib/upgrade-intent.js';
import { bytes, parseDate, relative } from '../lib/format.js';
import { allows } from '../lib/subusers.js';
import { findEntitlement } from './entitlement-lock.js';
import { Select } from './select.js';
import { Spinner } from './ui.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

const STOPPED = ['stopped', 'offline'];

/** The last real sweep that removed something, from the recent-runs list. */
export function lastRealRun(state) {
  const runs = Array.isArray(state?.runs) ? state.runs : [];
  return runs.find((r) => !r.dry_run && Number(r.bytes_reclaimed || 0) > 0) || null;
}

/**
 * Why the manual run cannot happen right now, or null when it can:
 * 'off' (optimization is off), 'running' (the server is up), 'cooldown'
 * (it ran within the last day). Pure, so the button's state is testable.
 */
export function manualRunBlocker(state, { stopped, now = Date.now() } = {}) {
  if (!state?.enabled) return 'off';
  if (!stopped) return 'running';
  const at = parseDate(state.manual_available_at);
  if (at && at.getTime() > now) return 'cooldown';
  if (state.can_optimize_now === false) return 'cooldown';
  return null;
}

export function WorldOptimizationCard({ uuid, server, status = '' }) {
  const tt = useT('server');
  const inline = server?.world_optimization || null;
  const [state, setState] = useState(inline);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (inline) setState(inline);
  }, [inline]);

  useEffect(() => {
    if (!uuid || inline) return undefined;
    let alive = true;
    api.get(`portal/servers/${uuid}/world-optimization`)
      .then((res) => { if (alive && res) setState(res); })
      .catch(() => { /* nothing inline and nothing here: stay hidden */ });
    return () => { alive = false; };
  }, [uuid, inline]);

  if (!state) return null;

  const forced = Boolean(state.forced);
  const enabled = Boolean(state.enabled);
  // Both the switch and the manual run are settings.reinstall on the API; a
  // subuser without it still gets the receipts, the way the danger zone hides
  // its buttons but not the facts.
  const canManage = allows(server, 'settings.reinstall');
  const measuring = Boolean(state.measuring_only);
  const entitlement = findEntitlement(server, 'world_optimization_opt_out');
  const total = Number(state.total_reclaimed_bytes || 0);
  const lastReal = lastRealRun(state);
  // The daemon's word from the page, never `server.status`: that is the
  // provisioned mirror and often still says "running" after Wings went offline.
  const stopped = STOPPED.includes(String(status || '').toLowerCase());
  const blocker = manualRunBlocker(state, { stopped });
  const canRun = canManage && !blocker && !running && !saving;
  const availableAt = parseDate(state.manual_available_at);
  const runHint = blocker === 'off'
    ? tt('worldOptimization.runHintOff')
    : blocker === 'running'
      ? tt('worldOptimization.runHintRunning')
      : blocker === 'cooldown'
        ? (availableAt && availableAt.getTime() > Date.now()
          ? tt('worldOptimization.runHintAvailable', { when: relative(availableAt) })
          : tt('worldOptimization.runHintDaily'))
        : null;

  async function choose(next) {
    setSaving(true);
    try {
      await api.patch(`portal/servers/${uuid}/settings`, { world_optimization_enabled: next });
      setState((prev) => ({ ...prev, enabled: next, chosen: next, can_optimize_now: next }));
      showToast(next ? tt('worldOptimization.turnedOn') : tt('worldOptimization.turnedOff'), 'ok');
    } catch (err) {
      // A free plan cannot switch it off; the 403 carries the sentence to show.
      showToast(formatApiError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function optimizeNow() {
    setRunning(true);
    try {
      const res = await api.post(`portal/servers/${uuid}/world-optimization`, {});
      showToast(
        res?.queued ? tt('worldOptimization.queued') : (res?.message || tt('worldOptimization.alreadyQueued')),
        res?.queued ? 'ok' : 'info',
      );
      const fresh = await api.get(`portal/servers/${uuid}/world-optimization`).catch(() => null);
      if (fresh) {
        setState(fresh);
      } else if (res?.manual_available_at !== undefined) {
        setState((prev) => ({
          ...prev,
          manual_available_at: res.manual_available_at,
          can_optimize_now: !res.manual_available_at
            || (parseDate(res.manual_available_at)?.getTime() ?? 0) <= Date.now(),
        }));
      }
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setRunning(false);
    }
  }

  return html`
    <section class="mcsh-panel mcsh-worldopt">
      <div class="mcsh-panel__head">
        <div>
          <span class="mcsh-panel__title">
            <${Icon} name="leaf" size=${16} />
            ${tt('worldOptimization.title')}
          </span>
          <p class="mcsh-quiet mcsh-xs mcsh-mt-sm">
            ${forced ? tt('worldOptimization.alwaysOn') : tt('worldOptimization.runsWhileOff')}
          </p>
        </div>
        ${canManage && html`
          <button
            type="button"
            class="mcsh-btn mcsh-btn-outline mcsh-btn--sm"
            disabled=${!canRun}
            title=${runHint || undefined}
            onClick=${optimizeNow}
          >
            ${running && html`<${Spinner} size=${14} />`}
            ${running ? tt('worldOptimization.queuing') : tt('worldOptimization.optimizeNow')}
          </button>
        `}
      </div>
      <div class="mcsh-panel__body mcsh-stack">
        <p class="mcsh-muted mcsh-sm mcsh-worldopt__lede">
          ${forced ? tt('worldOptimization.ledeForced') : tt('worldOptimization.lede')}
        </p>

        <div class="mcsh-worldopt__stats">
          <div class="mcsh-stat-card">
            <p class="mcsh-stat-card__label">${tt('worldOptimization.reclaimed')}</p>
            <p class="mcsh-stat-card__value">${bytes(total)}</p>
          </div>
          <div class="mcsh-stat-card">
            <p class="mcsh-stat-card__label">${tt('worldOptimization.lastChecked')}</p>
            <p class="mcsh-stat-card__value">${state.last_run_at ? relative(state.last_run_at) : tt('worldOptimization.never')}</p>
          </div>
          ${lastReal && html`
            <div class="mcsh-stat-card">
              <p class="mcsh-stat-card__label">${tt('worldOptimization.chunksLastTime')}</p>
              <p class="mcsh-stat-card__value">${Number(lastReal.chunks_removed || 0).toLocaleString()}</p>
            </div>
          `}
        </div>

        ${measuring && html`<p class="mcsh-hint">${tt('worldOptimization.measuringOnly')}</p>`}

        ${forced
          ? html`
            <div class="mcsh-worldopt__locked">
              <div>
                <strong>${tt('worldOptimization.includedFree')}</strong>
                <p class="mcsh-muted mcsh-sm mcsh-mt-sm">${entitlement?.detail || tt('worldOptimization.freeExplain')}</p>
              </div>
              <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${upgradeHref(uuid)} onClick=${go(upgradeHref(uuid))}>
                ${tt('worldOptimization.upgradeToTurnOff')}
              </a>
            </div>
          `
          : html`
            <div class="mcsh-field">
              <label class="mcsh-label" for="mcsh-worldopt-enabled">${tt('worldOptimization.removeChunks')}</label>
              <${Select}
                id="mcsh-worldopt-enabled"
                value=${enabled ? 'true' : 'false'}
                disabled=${!canManage || saving || running}
                options=${[
                  { value: 'true', label: tt('worldOptimization.optionYes') },
                  { value: 'false', label: tt('worldOptimization.optionNo') },
                ]}
                onChange=${(next) => choose(next === 'true')}
              />
              <p class="mcsh-hint">${tt('worldOptimization.switchHint')}</p>
            </div>
          `}

        ${canManage && runHint && html`<p class="mcsh-quiet mcsh-xs">${runHint}</p>`}
      </div>
    </section>
  `;
}
