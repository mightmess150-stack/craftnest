/**
 * Cross-version play as a row of Advanced Settings' General tab, directly
 * under Bedrock crossplay: both rows answer who can join the server.
 *
 * ViaVersion lets players on newer Minecraft versions join and ViaBackwards
 * lets players on older ones join. Unlike crossplay the switch starts on:
 * every plugin server has both unless its owner turns them off, and every
 * start updates them (`POST software/via`). The state rides in the title
 * pill, and one quiet line beside Turn off says what is installed and when
 * updates were last checked. A copy of either plugin the customer added
 * themselves takes the hint's place, since it is why nothing is updated.
 *
 * Shown on every Java server whose software context carries the block. A
 * server that cannot load plugins keeps the row with its reason as the hint
 * and no button, the way the crossplay row above says why; a Bedrock
 * Dedicated Server gets no row. Turning it off is confirmed and is
 * `settings.reinstall`, the key the API aliases software mutations onto;
 * everyone else reads the state.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { dateTime } from '../lib/format.js';
import { normalizeEdition, viaVersions } from '../lib/software.js';
import { reloadSoftwareContext, useSoftwareContext } from '../lib/software-context.js';
import { allows } from '../lib/subusers.js';
import { PanelDialog } from '../components/panel-dialog.js';
import { OverlayCancel } from '../components/presence.js';
import { showToast } from '../components/toast.js';
import { SettingRow } from './server-settings.js';

const html = htm.bind(h);

/**
 * Whether the General tab has a cross-version row for this software context:
 * the block is present (the API knows the feature) and the server is not
 * itself a Bedrock Dedicated Server.
 */
export function viaRowVisible(context) {
  const via = context?.via_plugins;
  if (!via || typeof via !== 'object') return false;
  const family = String(context.loader_family || '').toLowerCase();
  const edition = normalizeEdition(context.edition || (family === 'bedrock' ? 'bedrock' : 'java'));
  return edition !== 'bedrock';
}

export function ViaRow({ uuid, server, onSoftware }) {
  const tt = useT('server');
  const canChange = allows(server, 'settings.reinstall');
  const { data: context } = useSoftwareContext(uuid);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadContext = () => reloadSoftwareContext(uuid);

  if (!viaRowVisible(context)) return null;

  const via = context.via_plugins;
  const supported = Boolean(via.supported);
  const enabled = Boolean(via.enabled) && supported;
  const failed = enabled && via.state === 'failed';
  const installing = enabled && via.state === 'installing';
  const ownCopy = enabled && via.state === 'own_copy';
  const versions = viaVersions(via);

  async function apply(next) {
    setBusy(true);
    setError('');
    try {
      await api.post(`portal/servers/${uuid}/software/via`, { enabled: next });
      showToast(next ? tt('via.enabledToast') : tt('via.disabledToast'), 'ok');
      setConfirm(false);
      const fresh = await loadContext();
      if (fresh) onSoftware?.(fresh);
    } catch (err) {
      const message = formatApiError(err) || tt('via.failed');
      setError(message);
      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const pill = !supported
    ? html`<span class="mcsh-pill">${tt('via.stateUnavailable')}</span>`
    : failed
      ? html`<span class="mcsh-pill mcsh-pill--danger">${tt('via.stateFailed')}</span>`
      : installing
        ? html`<span class="mcsh-pill mcsh-pill--info">${tt('via.stateInstalling')}</span>`
        : ownCopy
          ? html`<span class="mcsh-pill mcsh-pill--warn">${tt('via.stateOwnCopy')}</span>`
          : enabled
            ? html`<span class="mcsh-pill mcsh-pill--accent">${tt('via.stateOn')}</span>`
            : html`<span class="mcsh-pill">${tt('via.stateOff')}</span>`;

  // A server that cannot load plugins says why, and a copy of the customer's
  // own says that it is why nothing is updated.
  const hint = !supported
    ? via.unsupported_reason || tt('via.rowHint')
    : ownCopy
      ? tt('via.ownCopyHint', { files: (via.own_copies || []).join(', ') })
      : tt('via.rowHint');

  const working = html`<${Icon} name="loader" size=${14} class="mcsh-spin-icon" /> ${tt('via.working')}`;

  return html`
    <${SettingRow} id="via" title=${tt('via.title')} badge=${pill} hint=${hint}>
      ${supported && html`
        <div class="mcsh-adv-via">
          ${enabled && !failed
            ? html`
                <div class="mcsh-set-sub-view mcsh-adv-via__on">
                  ${!ownCopy && html`
                    <p class="mcsh-adv-via__meta">
                      ${versions || tt('via.pending')}
                      ${via.last_checked_at && html` · ${tt('via.checked', { when: dateTime(via.last_checked_at) })}`}
                    </p>
                  `}
                  ${canChange && html`
                    <button
                      type="button"
                      class="mcsh-set-sub-edit"
                      disabled=${busy || installing}
                      onClick=${() => setConfirm(true)}
                    >
                      ${busy || installing ? working : html`<${Icon} name="power" size=${14} /> ${tt('via.turnOff')}`}
                    </button>
                  `}
                </div>
              `
            : !failed && canChange && html`
                <div class="mcsh-set-sub-view">
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                    disabled=${busy}
                    onClick=${() => apply(true)}
                  >
                    ${busy ? working : html`<${Icon} name="plus" size=${14} /> ${tt('via.turnOn')}`}
                  </button>
                </div>
              `}

          ${failed && html`
            <div class="mcsh-set-cd-err mcsh-adv-via__err">
              <${Icon} name="alert-triangle" size=${16} />
              <div>
                <p><strong>${tt('via.failedTitle')}</strong> ${via.last_error || tt('via.failed')}</p>
                ${canChange && html`
                  <div class="mcsh-set-sub-view">
                    <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => apply(true)}>
                      ${busy ? working : tt('via.retry')}
                    </button>
                    <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => setConfirm(true)}>
                      ${tt('via.turnOff')}
                    </button>
                  </div>
                `}
              </div>
            </div>
          `}
          ${error && !failed && html`
            <div class="mcsh-set-cd-err">
              <${Icon} name="alert-triangle" size=${16} />
              <p>${error}</p>
            </div>
          `}
        </div>
      `}

      ${confirm && html`
        <${PanelDialog}
          title=${tt('via.confirmTitle')}
          tone="danger"
          busy=${busy}
          mark=${html`<span class="mcsh-pd-mark mcsh-pd-mark--danger"><${Icon} name="alert-triangle" size=${20} /></span>`}
          onClose=${() => !busy && setConfirm(false)}
          footer=${html`
            <${OverlayCancel} class="mcsh-del-cancel" disabled=${busy}>${tt('via.cancel')}<//>
            <button type="button" class="mcsh-del-go" disabled=${busy} onClick=${() => apply(false)}>
              ${busy ? tt('via.working') : tt('via.confirmTurnOff')}
            </button>
          `}
        >
          <p class="mcsh-adv-via__lead">${tt('via.confirmSubtitle')}</p>
          <p class="mcsh-set-hint" style="margin:0">${tt('via.confirmBody')}</p>
        <//>
      `}
    <//>
  `;
}
