/**
 * Bedrock crossplay as a row of Advanced Settings' General tab, directly
 * under the server address: once this is on, the address Java players type
 * is the one Bedrock players type too, so the two belong together.
 *
 * One switch installs Geyser and Floodgate, gives Geyser its own NetherNet
 * port and tells the join address to answer Bedrock players; the Software
 * tab carries the same switch as a card. Here the row has the address row's
 * exact shape: while crossplay is on, the Bedrock join address sits in the
 * same boxed, copyable field as the Java address above it with Turn off
 * beside it where Change is, and one quiet line underneath says what is
 * installed, when updates were last checked and which port Geyser holds.
 * The port links to the Networking tab, where it is listed. Off is the one
 * button. The first version of this row spelt all of that out as a table of
 * labels, a note and two paragraphs, and read as a wall of small text
 * beside rows that are each one control; the state rides in the title pill
 * instead.
 *
 * Shown on every Java server whose software context carries the block, a
 * server that cannot run Geyser included: there the row says why (Vanilla
 * cannot load plugins, Forge is not supported) with the switch disabled, rather
 * than vanishing and leaving the customer to search for it. A Bedrock
 * Dedicated Server has no use for it and gets no row. Turning it on or off
 * is `settings.reinstall`, the key the API aliases software mutations onto;
 * everyone else reads the state.
 *
 * Under the quiet line sits the one advanced choice, Geyser builds: releases,
 * or GeyserMC's newest development build (`PUT software/bedrock/channel`) for
 * a Minecraft version no release supports yet. Choosing development builds
 * asks first, since they have had less testing; going back to releases does
 * not.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { dateTime } from '../lib/format.js';
import { go } from '../lib/nav.js';
import { bridgeVersions, normalizeEdition } from '../lib/software.js';
import { reloadSoftwareContext, useSoftwareContext } from '../lib/software-context.js';
import { allows } from '../lib/subusers.js';
import { PanelDialog } from '../components/panel-dialog.js';
import { OverlayCancel } from '../components/presence.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { SettingRow } from './server-settings.js';

const html = htm.bind(h);

/**
 * Whether the General tab has a Bedrock row for this software context: the
 * bridge block is present (the API knows the feature) and the server is not
 * itself a Bedrock Dedicated Server.
 */
export function bedrockRowVisible(context) {
  const bridge = context?.bedrock_bridge;
  if (!bridge || typeof bridge !== 'object') return false;
  const family = String(context.loader_family || '').toLowerCase();
  const edition = normalizeEdition(context.edition || (family === 'bedrock' ? 'bedrock' : 'java'));
  return edition !== 'bedrock';
}

export { bridgeVersions };

/** The Networking tab, where Geyser's port is listed as Bedrock (NetherNet). */
export function networkingHref(uuid) {
  return `/servers/${uuid}?tab=advanced&view=network`;
}

export function BedrockRow({ uuid, server, onChanged, onSoftware }) {
  const tt = useT('server');
  const canChange = allows(server, 'settings.reinstall');
  const { data: context } = useSoftwareContext(uuid);
  const [confirm, setConfirm] = useState(false);
  const [buildsConfirm, setBuildsConfirm] = useState(false);
  const [shownChannel, setShownChannel] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const loadContext = () => reloadSoftwareContext(uuid);

  if (!bedrockRowVisible(context)) return null;

  const bridge = context.bedrock_bridge;
  const enabled = Boolean(bridge.enabled);
  const installing = bridge.state === 'installing';
  const failed = bridge.state === 'failed';
  const join = bridge.join || null;
  const versions = bridgeVersions(bridge);
  const joinLine = `${join?.address || tt('crossplay.sameAddress')}${join?.port ? `, ${tt('crossplay.port')} ${join.port}` : ''}`;
  const channel = bridge.geyser_channel === 'development' ? 'development' : 'release';
  // Fabric and NeoForge take the Geyser release made for their Minecraft version, so they have no builds to choose.
  const buildsOffered = !Array.isArray(bridge.geyser_channels) || bridge.geyser_channels.includes('development');

  function closeBuildsConfirm() {
    setBuildsConfirm(false);
    setShownChannel(null);
  }

  async function switchBuilds(next) {
    setBusy(true);
    setError('');
    try {
      await api.put(`portal/servers/${uuid}/software/bedrock/channel`, { channel: next });
      showToast(next === 'development' ? tt('crossplay.buildsToastDevelopment') : tt('crossplay.buildsToastRelease'), 'ok');
      setBuildsConfirm(false);
      const fresh = await loadContext();
      if (fresh) onSoftware?.(fresh);
    } catch (err) {
      const message = formatApiError(err) || tt('crossplay.buildsFailed');
      setError(message);
      showToast(message, 'error');
    } finally {
      setBusy(false);
      setShownChannel(null);
    }
  }

  // Development builds have had less testing, so choosing them asks first.
  function chooseBuilds(next) {
    if (next === channel) return;
    setShownChannel(next);
    if (next === 'development') {
      setBuildsConfirm(true);
      return;
    }
    switchBuilds(next);
  }

  async function apply(next) {
    setBusy(true);
    setError('');
    try {
      await api.post(`portal/servers/${uuid}/software/bedrock`, { enabled: next });
      showToast(next ? tt('crossplay.enabledToast') : tt('crossplay.disabledToast'), 'ok');
      setConfirm(false);
      // How to Join lists Bedrock beside Java only while crossplay is on, and
      // the Networking tab gains or loses Geyser's port: both read this state.
      const fresh = await loadContext();
      if (fresh) onSoftware?.(fresh);
      await onChanged?.();
    } catch (err) {
      const message = formatApiError(err) || tt('crossplay.failed');
      setError(message);
      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function copyAddress() {
    if (!join?.address) return;
    try {
      await navigator.clipboard.writeText(join.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard can be denied */
    }
  }

  const pill = failed
    ? html`<span class="mcsh-pill mcsh-pill--danger">${tt('crossplay.stateFailed')}</span>`
    : installing
      ? html`<span class="mcsh-pill mcsh-pill--info">${tt('crossplay.stateInstalling')}</span>`
      : enabled
        ? html`<span class="mcsh-pill mcsh-pill--accent">${tt('crossplay.stateOn')}</span>`
        : html`<span class="mcsh-pill">${tt('crossplay.stateOff')}</span>`;

  // A server that cannot run Geyser says why in place of the pitch.
  const hint = !bridge.supported && !enabled
    ? bridge.unsupported_reason || tt('crossplay.rowHint')
    : tt('crossplay.rowHint');

  const working = html`<${Icon} name="loader" size=${14} class="mcsh-spin-icon" /> ${tt('crossplay.working')}`;
  const network = networkingHref(uuid);

  return html`
    <${SettingRow} id="bedrock" title=${tt('crossplay.title')} badge=${pill} hint=${hint}>
      <div class="mcsh-adv-bedrock">
        ${enabled && !failed
          ? html`
              <div class="mcsh-set-sub-view">
                <div class="mcsh-set-sub-addr">
                  <span class=${installing ? 'mcsh-quiet' : 'mcsh-set-mono'}>${installing ? tt('crossplay.installing') : joinLine}</span>
                  ${join?.address && !installing && html`
                    <button
                      type="button"
                      class="mcsh-set-icon-btn"
                      title=${copied ? tt('subdomain.copied') : tt('subdomain.copy')}
                      aria-label=${copied ? tt('subdomain.copied') : tt('subdomain.copy')}
                      onClick=${copyAddress}
                    >
                      <${Icon} name=${copied ? 'check' : 'copy'} size=${14} />
                    </button>
                  `}
                </div>
                ${canChange && html`
                  <button
                    type="button"
                    class="mcsh-set-sub-edit"
                    disabled=${busy || installing}
                    onClick=${() => setConfirm(true)}
                  >
                    ${busy || installing ? working : html`<${Icon} name="power" size=${14} /> ${tt('crossplay.turnOff')}`}
                  </button>
                `}
              </div>
              <p class="mcsh-adv-bedrock__meta">
                ${installing ? tt('crossplay.installingTime') : versions || tt('crossplay.installing')}
                ${!installing && bridge.last_checked_at && html` · ${tt('crossplay.checked', { when: dateTime(bridge.last_checked_at) })}`}
                ${join?.bedrock_port && html` · <a
                  class="mcsh-link"
                  href=${network}
                  title=${tt('crossplay.bedrockPortNote')}
                  onClick=${go(network)}
                >${tt('crossplay.portLink', { port: join.bedrock_port })}</a>`}
              </p>
              ${buildsOffered && html`<div class="mcsh-adv-bedrock__builds">
                <label class="mcsh-label" for=${`bedrock-builds-${uuid}`}>${tt('crossplay.buildsLabel')}</label>
                <${Select}
                  id=${`bedrock-builds-${uuid}`}
                  value=${shownChannel || channel}
                  disabled=${!canChange || busy || installing}
                  options=${[
                    { value: 'release', label: tt('crossplay.buildsRelease') },
                    { value: 'development', label: tt('crossplay.buildsDevelopment') },
                  ]}
                  onChange=${chooseBuilds}
                  aria-label=${tt('crossplay.buildsLabel')}
                />
              </div>`}
            `
          : !failed && canChange && html`
              <div class="mcsh-set-sub-view">
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                  disabled=${busy || !bridge.supported}
                  onClick=${() => apply(true)}
                >
                  ${busy ? working : html`<${Icon} name="plus" size=${14} /> ${tt('crossplay.turnOn')}`}
                </button>
              </div>
            `}

        ${failed && html`
          <div class="mcsh-set-cd-err mcsh-adv-bedrock__err">
            <${Icon} name="alert-triangle" size=${16} />
            <div>
              <p><strong>${tt('crossplay.failedTitle')}</strong> ${bridge.last_error || tt('crossplay.failed')}</p>
              ${canChange && html`
                <div class="mcsh-set-sub-view">
                  <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => apply(true)}>
                    ${busy ? working : tt('crossplay.retry')}
                  </button>
                  <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${() => setConfirm(true)}>
                    ${tt('crossplay.turnOff')}
                  </button>
                </div>
              `}
            </div>
          </div>
        `}
        ${!installing && typeof bridge.warning === 'string' && bridge.warning.trim() && html`
          <p class="mcsh-set-cd-status mcsh-set-cd-status--warn" role="status">${bridge.warning}</p>
        `}
        ${error && !failed && html`
          <div class="mcsh-set-cd-err">
            <${Icon} name="alert-triangle" size=${16} />
            <p>${error}</p>
          </div>
        `}
      </div>

      ${confirm && html`
        <${PanelDialog}
          title=${tt('crossplay.confirmTitle')}
          tone="danger"
          busy=${busy}
          mark=${html`<span class="mcsh-pd-mark mcsh-pd-mark--danger"><${Icon} name="alert-triangle" size=${20} /></span>`}
          onClose=${() => !busy && setConfirm(false)}
          footer=${html`
            <${OverlayCancel} class="mcsh-del-cancel" disabled=${busy}>${tt('crossplay.cancel')}<//>
            <button type="button" class="mcsh-del-go" disabled=${busy} onClick=${() => apply(false)}>
              ${busy ? tt('crossplay.working') : tt('crossplay.confirmTurnOff')}
            </button>
          `}
        >
          <p class="mcsh-adv-bedrock__lead">${tt('crossplay.confirmSubtitle')}</p>
          <p class="mcsh-set-hint" style="margin:0">${tt('crossplay.confirmBody')}</p>
        <//>
      `}

      ${buildsConfirm && html`
        <${PanelDialog}
          title=${tt('crossplay.buildsConfirmTitle')}
          busy=${busy}
          mark=${html`<span class="mcsh-pd-mark mcsh-pd-mark--warn"><${Icon} name="alert-triangle" size=${20} /></span>`}
          onClose=${() => !busy && closeBuildsConfirm()}
          footer=${html`
            <${OverlayCancel} class="mcsh-btn mcsh-btn-ghost" disabled=${busy}>${tt('crossplay.cancel')}<//>
            <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy} onClick=${() => switchBuilds('development')}>
              ${busy ? working : tt('crossplay.buildsConfirm')}
            </button>
          `}
        >
          <p class="mcsh-set-hint" style="margin:0">${tt('crossplay.buildsConfirmBody')}</p>
        <//>
      `}
    <//>
  `;
}
