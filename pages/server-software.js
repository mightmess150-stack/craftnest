/**
 * Server Software tab: edition switch plus the Java catalog / Bedrock update.
 *
 * Picking software opens the install panel inline, in place of the catalog
 * grid, rather than in a dialog. Versions, files, runtime and the destructive
 * confirmation each get a section with room instead of sharing a 14rem scroll
 * box. Which panel is open is URL state (`?install=<key>`, plus `&reset=1`
 * from the dashboard's Danger Zone), so Back closes it and a refresh keeps it.
 *
 * Changes go through Coritan `software/catalog` + `software/change` (and
 * `reinstall` for Bedrock update), never a hardcoded panel egg id or a local
 * version stamp file.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { closeTo, navigate, useLocationHref } from '../router.js';
import {
  confirmAccountOAuth,
  confirmAccountPassword,
  loadReauthContext,
  reauthErrorMessage,
} from '../lib/reauth.js';
import { StepUpFields, useReauthCode } from '../lib/reauth-code.js';
import {
  OverlayCancel,
  OverlayClose,
  leavingClass,
  prefersReducedMotion,
  useOverlay,
} from '../components/presence.js';
import { Portal } from '../components/portal.js';
import { PlayerSlots, UdpWindowWarning } from '../components/bedrock-dedicated.js';
import { useLastData } from '../lib/content-data.js';
import { useGlide } from '../lib/panel-glide.js';
import { useResource } from '../lib/panel-resource.js';
import { reloadSoftwareContext, staleSoftwareContext, useSoftwareContext } from '../lib/software-context.js';
import { allows } from '../lib/subusers.js';
import {
  BEDROCK_OVERWRITE_DIRS,
  EDITION_ICONS,
  bridgeVersions,
  VERSION_PREVIEW,
  currentCatalogItem,
  extraVariableDefaults,
  filterCatalogItems,
  filterVersions,
  groupCatalogItems,
  groupHeading,
  javaItems,
  joinEditions,
  latestVersionId,
  matchesConfirmName,
  missingVariableNames,
  normalizeEdition,
  pickEditionItem,
  preferredVersionId,
  presentCatalog,
  presentContext,
  presentVersions,
  previewVersions,
  buildsPickable,
  presentBuilds,
  runtimeBelowRequirement,
  serverConfirmName,
  softwareTabHref,
  viaVersions,
} from '../lib/software.js';
import { Select } from '../components/select.js';
import { JobProgress } from '../components/job-progress.js';
import { isJobTerminal, listActiveSoftwareJobs, rememberSoftwareJob } from '../lib/software-jobs.js';
import { showToast } from '../components/toast.js';
import { AddonInline, ManagementBanner } from '../components/addon-inline.js';
import { KIND_BACKUPS } from '../lib/server-addons.js';

const html = htm.bind(h);

const NO_ROWS = [];

function sectionTitle(tt, groupKey, groups) {
  if (groupKey === 'recommended') return tt('welcomeInstall.categories.recommended');
  if (groupKey === 'established') return tt('welcomeInstall.categories.established');
  if (groupKey === 'experimental') return tt('welcomeInstall.categories.experimental');
  if (groupKey === 'limbos') return tt('welcomeInstall.categories.limbos');
  if (groupKey === 'other' || groupKey === 'miscellaneous') {
    return tt('welcomeInstall.categories.miscellaneous');
  }
  const heading = groupHeading(groupKey, groups);
  return heading.kind === 'text' ? heading.text : groupKey;
}

function scrollBehavior() {
  return prefersReducedMotion() ? 'auto' : 'smooth';
}

function SoftIcon({ src, alt, color, fallback = 'pickaxe', size = 32 }) {
  if (src) {
    return html`<img src=${src} alt=${alt || ''} />`;
  }
  return html`
    <span class="mcsh-sw-fallback" style=${color ? `color:${color}` : ''}>
      <${Icon} name=${fallback} size=${size} />
    </span>
  `;
}

/** Dialog chrome for the two confirmations that stay dialogs: edition switch and Bedrock update. */
function SwModal({ title, subtitle, mark, wide, busy, onClose, children, footer }) {
  const { leaving, close } = useOverlay(onClose, { busy });
  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-sw-modal-scrim', leaving)}
      onClick=${(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        class=${wide ? 'mcsh-sw-modal mcsh-sw-modal--wide' : 'mcsh-sw-modal'}
        role="dialog"
        aria-modal="true"
        aria-label=${title}
      >
        <div class="mcsh-sw-modal-head">
          ${mark}
          <div>
            <h2 class="mcsh-sw-modal-title">${title}</h2>
            ${subtitle && html`<p class="mcsh-sw-modal-sub">${subtitle}</p>`}
          </div>
          <button
            type="button"
            class="mcsh-sw-modal-close"
            onClick=${close}
            disabled=${busy}
            aria-label=${title}
          >
            <${Icon} name="x" size=${18} />
          </button>
        </div>
        <div class="mcsh-sw-modal-body">${children}</div>
        ${footer && html`<div class="mcsh-sw-modal-foot">${footer}</div>`}
      </div>
    </div>
    <//>
    <//>
  `;
}

function TypeCard({ loading, currentEdition, selectedEdition, onSelect, dirty, toJava, onApply, onContinue }) {
  const tt = useT('server');
  if (loading) {
    return html`<div class="mcsh-skel mcsh-sw-type-skel" aria-hidden="true"></div>`;
  }

  const editions = [
    { id: 'java', label: tt('serverType.javaEdition'), icon: EDITION_ICONS.java },
    { id: 'bedrock', label: tt('serverType.bedrockEdition'), icon: EDITION_ICONS.bedrock },
  ];

  return html`
    <div class="mcsh-sw-type">
      <div class="mcsh-sw-type-copy">
        <h3>${tt('serverType.title')}</h3>
        <p>${tt('serverType.subtitle')}</p>
      </div>
      <div class="mcsh-sw-editions">
        ${editions.map((row) => {
          const on = selectedEdition === row.id;
          const current = currentEdition === row.id;
          return html`
            <button
              type="button"
              key=${row.id}
              class=${on ? 'mcsh-sw-edition mcsh-sw-edition--on' : 'mcsh-sw-edition'}
              aria-pressed=${on}
              onClick=${() => onSelect(row.id)}
            >
              <span class="mcsh-sw-edition-icon">
                <img src=${row.icon} alt=${row.label} />
              </span>
              <span class="mcsh-sw-edition-copy">
                <span class="mcsh-sw-edition-name">${row.label}</span>
                ${current && html`<span class="mcsh-sw-now">${tt('serverType.current')}</span>`}
              </span>
              ${on && html`<span class="mcsh-sw-tick"><${Icon} name="check" size=${16} /></span>`}
            </button>
          `;
        })}
      </div>
      ${dirty
        && html`
          <div class="mcsh-sw-type-warn">
            <div>
              <${Icon} name="alert-triangle" size=${16} />
              <p>${tt('serverType.warningBody')}</p>
            </div>
            ${toJava
              ? html`
                <button type="button" class="mcsh-sw-apply" onClick=${onContinue}>
                  ${tt('serverType.continue')}
                  <${Icon} name="arrow-down" size=${16} />
                </button>
              `
              : html`
                <button type="button" class="mcsh-sw-apply" onClick=${onApply}>
                  ${tt('serverType.applyChanges')}
                  <${Icon} name="arrow-right" size=${16} />
                </button>
              `}
          </div>
        `}
    </div>
  `;
}

/**
 * Java → Bedrock has nothing to pick (Bedrock installs latest), so the wipe
 * is confirmed here, by typing the server name as every other wipe is.
 * Bedrock → Java confirms in the install panel instead, where the customer
 * types the name after choosing a version. A dialog with only a button let a
 * server be emptied on a click that was meant for something else.
 */
function TypeConfirm({
  uuid, owner = true, error, busy, serverName, confirmName, onConfirmName, extraVars, onVar, required, onClose, onConfirm,
}) {
  const tt = useT('server');
  const nameOk = matchesConfirmName(confirmName, serverName);
  return html`
    <${SwModal}
      title=${tt('serverType.confirmTitle')}
      mark=${html`
        <span class="mcsh-sw-modal-mark mcsh-sw-modal-mark--danger">
          <${Icon} name="alert-triangle" size=${20} />
        </span>
      `}
      busy=${busy}
      onClose=${onClose}
      footer=${html`
        <${OverlayCancel} class="mcsh-sw-ghost" disabled=${busy}>
          ${tt('serverType.cancel')}
        <//>
        <button type="button" class="mcsh-sw-danger" disabled=${busy || !nameOk} onClick=${onConfirm}>
          ${busy
            ? html`<${Icon} name="loader" size=${16} class="mcsh-sw-spin" />${tt('serverType.applying')}`
            : html`${tt('serverType.confirmApply')}<${Icon} name="arrow-right" size=${16} />`}
        </button>
      `}
    >
      <p class="mcsh-sw-modal-lead">${tt('serverType.confirmBody')}</p>
      <${AddonInline} uuid=${uuid} kind=${KIND_BACKUPS} form="row" compact=${true} owner=${owner} />
      ${required.map(
        (entry) => html`
          <label class="mcsh-sw-var" key=${entry.name}>
            <span>${entry.name}</span>
            <input
              class="mcsh-sw-confirm-input"
              maxlength="2000"
              value=${extraVars[entry.name] || ''}
              onInput=${(e) => onVar(entry.name, e.target.value)}
            />
          </label>
        `,
      )}
      <label class="mcsh-sw-var mcsh-sw-confirm">
        <span>${tt('serverSoftware.typeNameToConfirm')}</span>
        <input
          class="mcsh-sw-confirm-input"
          maxlength="191"
          value=${confirmName}
          placeholder=${serverName}
          autocomplete="off"
          disabled=${busy}
          onInput=${(e) => onConfirmName(e.target.value)}
        />
      </label>
      ${error
        && html`
          <div class="mcsh-sw-modal-err">
            <${Icon} name="alert-triangle" size=${16} />
            <p>${error}</p>
          </div>
        `}
    <//>
  `;
}

function CatalogCard({ item, current, onSelect }) {
  const tt = useT('server');
  const count = item.version_count;
  return html`
    <button
      type="button"
      class=${current ? 'mcsh-sw-card mcsh-sw-card--current' : 'mcsh-sw-card'}
      onClick=${() => onSelect(item)}
    >
      ${current
        && html`
          <span class="mcsh-sw-card-now">
            <${Icon} name="check" size=${12} />
            <span>${tt('versionTab.current')}</span>
          </span>
        `}
      <span class="mcsh-sw-card-row">
        <span
          class="mcsh-sw-card-icon"
          style=${item.color ? `background:${item.color}22` : ''}
        >
          <${SoftIcon} src=${item.icon_url} alt=${item.name} color=${item.color} size=${20} />
        </span>
        <span class="mcsh-sw-card-body">
          <span class="mcsh-sw-card-name">
            ${item.name}
            ${item.experimental && html`<span class="mcsh-sw-exp">${tt('welcomeInstall.expBadge')}</span>`}
            ${item.deprecated && html`<span class="mcsh-sw-dep">DEP</span>`}
          </span>
          <span class="mcsh-sw-card-desc">${item.description}</span>
          <span class="mcsh-sw-card-meta">
            ${count > 0
              && html`
                <span class="mcsh-sw-pill">${count} ${count === 1 ? 'version' : 'versions'}</span>
              `}
            ${(item.categories || []).map(
              (tag) => html`<span class="mcsh-sw-pill" key=${tag}>${tag}</span>`,
            )}
          </span>
        </span>
      </span>
    </button>
  `;
}

/** What the server runs today, with the one-click path to a newer version of it. */
function InstalledBanner({ current, context, onChange }) {
  const tt = useT('server');
  const name = current?.name || context?.specialization_name || context?.mcjars_type || '';
  if (!name) return null;
  const version = context?.game_version || 'latest';
  return html`
    <div class="mcsh-sw-banner">
      <span class="mcsh-sw-banner-icon">
        <${SoftIcon}
          src=${current?.icon_url || EDITION_ICONS.java}
          alt=${name}
          color=${current?.color}
          size=${28}
        />
      </span>
      <div class="mcsh-sw-banner-copy">
        <div>
          <h3>${name}</h3>
          <span class="mcsh-sw-now">${tt('versionTab.installed')}</span>
        </div>
        <p>
          <${Icon} name="pickaxe" size=${14} />
          ${version}
          ${context?.loader_build
            && html`<span class="mcsh-sw-banner-java"><${Icon} name="layers" size=${14} /> ${tt('installModal.loaderBuildLabel', { build: context.loader_build })}</span>`}
          ${context?.runtime_java
            && html`<span class="mcsh-sw-banner-java"><${Icon} name="coffee" size=${14} /> ${tt('installModal.runtimeLabel', { java: context.runtime_java })}</span>`}
        </p>
      </div>
      ${onChange
        && html`
          <button type="button" class="mcsh-sw-ghost mcsh-sw-banner-cta" onClick=${onChange}>
            ${tt('installModal.changeVersion')}
            <${Icon} name="arrow-right" size=${14} />
          </button>
        `}
    </div>
  `;
}

/** Why the catalog is showing when it normally would not: a reset, or an edition switch. */
function IntentBanner({ tone, icon, title, body, onCancel }) {
  const tt = useT('server');
  return html`
    <div class=${`mcsh-sw-intent mcsh-sw-intent--${tone}`} role="status">
      <span class="mcsh-sw-intent-mark"><${Icon} name=${icon} size=${18} /></span>
      <div class="mcsh-sw-intent-copy">
        <h3>${title}</h3>
        <p>${body}</p>
      </div>
      <button type="button" class="mcsh-sw-ghost" onClick=${onCancel}>${tt('installModal.cancel')}</button>
    </div>
  `;
}

/** The banner and the grid of cards, drawn in their own sizes while the catalog is read. */
function CatalogSkeleton() {
  return html`
    <div class="mcsh-sw-catalog" aria-hidden="true">
      <div class="mcsh-skel mcsh-sw-search-skel"></div>
      <div class="mcsh-sw-grid">
        ${Array.from({ length: 12 }, (_, i) => html`<div key=${i} class="mcsh-skel mcsh-sw-card-skel"></div>`)}
      </div>
    </div>
  `;
}

function JavaCatalog({ items, groups, loading, error, currentKey, onReload, onPick }) {
  const tt = useT('server');
  const [query, setQuery] = useState('');
  const java = useMemo(() => javaItems(items), [items]);
  const visible = useMemo(() => filterCatalogItems(java, query), [java, query]);
  const sections = useMemo(() => groupCatalogItems(visible), [visible]);

  if (loading && !java.length) {
    return html`<${CatalogSkeleton} />`;
  }

  if (error && !java.length) {
    return html`
      <div class="mcsh-sw-err">
        <${Icon} name="pickaxe" size=${48} />
        <p>${error}</p>
        <button type="button" class="mcsh-sw-retry" onClick=${onReload}>
          <${Icon} name="refresh-cw" size=${16} />
          ${tt('versionTab.retry')}
        </button>
      </div>
    `;
  }

  return html`
    <div class="mcsh-sw-catalog">
      <div class="mcsh-sw-search">
        <label class="mcsh-sw-search-field">
          <${Icon} name="search" size=${16} class="mcsh-sw-search-icon" />
          <input
            class="mcsh-sw-search-input"
            type="search"
            maxlength="200"
            value=${query}
            placeholder=${tt('versionTab.searchSoftware')}
            onInput=${(e) => setQuery(e.target.value)}
          />
        </label>
        <button
          type="button"
          class="mcsh-sw-refresh"
          onClick=${onReload}
          disabled=${loading}
          title=${tt('versionTab.retry')}
        >
          <${Icon} name="refresh-cw" size=${16} class=${loading ? 'mcsh-sw-spin' : ''} />
        </button>
      </div>

      ${sections.map((section) => html`
          <section class="mcsh-sw-group" key=${section.key}>
            <h4 class="mcsh-sw-group-title">${sectionTitle(tt, section.key, groups)}</h4>
            <div class="mcsh-sw-grid">
              ${section.items.map(
                (item) => html`
                  <${CatalogCard}
                    key=${item.key}
                    item=${item}
                    current=${currentKey === item.key}
                    onSelect=${onPick}
                  />
                `,
              )}
            </div>
          </section>
        `)}

      ${visible.length === 0
        && html`
          <div class="mcsh-sw-empty">
            <${Icon} name="search" size=${40} />
            <p>${tt('versionTab.noSoftwareFound')}</p>
          </div>
        `}
    </div>
  `;
}

function BedrockUpdate({ uuid, targetKey, onQueued }) {
  const tt = useT('server');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function apply() {
    setBusy(true);
    setError('');
    try {
      // Keep-mode software change re-runs the Bedrock install script without
      // truncating the volume. Wings /reinstall would wipe worlds.
      const queued = await api.post(`portal/servers/${uuid}/software/change`, {
        target_key: targetKey || 'minecraft-bedrock',
        version: 'latest',
        mode: 'keep',
      });
      rememberSoftwareJob(uuid, queued);
      setConfirm(false);
      onQueued?.();
    } catch (err) {
      setError(formatApiError(err) || tt('bedrockUpdate.updateFailed'));
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="mcsh-sw-br">
      <div>
        <h3 class="mcsh-sw-br-title">${tt('bedrockUpdate.title')}</h3>
        <p class="mcsh-sw-br-copy">${tt('bedrockUpdate.subtitle')}</p>
        <h3 class="mcsh-sw-br-title">${tt('bedrockUpdate.howItWorks')}</h3>
        <p class="mcsh-sw-br-copy">${tt('bedrockUpdate.description')}</p>
      </div>
      <div class="mcsh-sw-note mcsh-sw-note--warn">
        <${Icon} name="alert-triangle" size=${20} />
        <div>
          <h4>${tt('bedrockUpdate.overwriteWarningTitle')}</h4>
          <p>${tt('bedrockUpdate.overwriteWarningBody')}</p>
          <div class="mcsh-sw-dirs">
            ${BEDROCK_OVERWRITE_DIRS.map(
              (name) => html`
                <div class="mcsh-sw-dir" key=${name}>
                  <${Icon} name="folder" size=${16} />
                  <code>${name}</code>
                </div>
              `,
            )}
          </div>
        </div>
      </div>
      <div class="mcsh-sw-note mcsh-sw-note--info">
        <${Icon} name="info" size=${20} />
        <div>
          <h4>${tt('bedrockUpdate.backupRecommendationTitle')}</h4>
          <p>${tt('bedrockUpdate.backupRecommendationBody')}</p>
        </div>
      </div>
      ${error && html`<div class="mcsh-sw-note mcsh-sw-note--err"><p>${error}</p></div>`}
      <button type="button" class="mcsh-sw-update" onClick=${() => setConfirm(true)}>
        <${Icon} name="refresh-cw" size=${16} />
        ${tt('bedrockUpdate.updateButton')}
      </button>
      ${confirm
        && html`
          <${SwModal}
            title=${tt('bedrockUpdate.confirmTitle')}
            subtitle=${tt('bedrockUpdate.confirmSubtitle')}
            mark=${html`
              <span class="mcsh-sw-modal-mark mcsh-sw-modal-mark--warn">
                <${Icon} name="alert-triangle" size=${20} />
              </span>
            `}
            busy=${busy}
            onClose=${() => !busy && setConfirm(false)}
            footer=${html`
              <button
                type="button"
                class="mcsh-sw-ghost mcsh-sw-ghost--grow"
                disabled=${busy}
                onClick=${() => setConfirm(false)}
              >
                ${tt('bedrockUpdate.cancel')}
              </button>
              <button type="button" class="mcsh-sw-apply mcsh-sw-apply--grow" disabled=${busy} onClick=${apply}>
                ${busy
                  ? html`<${Icon} name="refresh-cw" size=${16} class="mcsh-sw-spin" />${tt('bedrockUpdate.updating')}`
                  : html`<${Icon} name="refresh-cw" size=${16} />${tt('bedrockUpdate.confirmUpdate')}`}
              </button>
            `}
          >
            <p class="mcsh-sw-modal-lead">${tt('bedrockUpdate.confirmBody')}</p>
            <div class="mcsh-sw-dirs mcsh-sw-dirs--plain">
              ${BEDROCK_OVERWRITE_DIRS.map(
                (name) => html`
                  <div class="mcsh-sw-dir" key=${name}>
                    <${Icon} name="folder" size=${14} />
                    <code>${name}</code>
                  </div>
                `,
              )}
            </div>
          <//>
        `}
    </div>
  `;
}

/**
 * A Bedrock Dedicated Server's own card: its player slots, the API's warning
 * about them, and an Update button when Mojang has published a newer version.
 * The update is the keep-mode software change, aimed at the server's current
 * software with the newer version named, so worlds and settings stay.
 */
function BedrockDedicatedCard({ uuid, context, targetKey, canChange, onQueued }) {
  const tt = useT('server');
  const update = context?.bedrock_update || null;
  const windowInfo = context?.bedrock_udp_window || null;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const available = canChange && update?.available === true && Boolean(update.latest);
  const hasSlots = Number(windowInfo?.size) > 0;
  const hasWarning = Boolean(windowInfo?.warning);
  if (!available && !hasSlots && !hasWarning) return null;

  async function apply() {
    setBusy(true);
    setError('');
    try {
      const queued = await api.post(`portal/servers/${uuid}/software/change`, {
        target_key: targetKey || 'minecraft-bedrock',
        version: update.latest,
        mode: 'keep',
      });
      rememberSoftwareJob(uuid, queued);
      setConfirm(false);
      onQueued?.();
    } catch (err) {
      setError(formatApiError(err) || tt('bedrockUpdate.updateFailed'));
    } finally {
      setBusy(false);
    }
  }

  const replaced = ['replaceProgram', 'replaceFiles'];
  const kept = ['keepWorlds', 'keepProperties', 'keepAllowList', 'keepPermissions', 'keepPacks'];

  return html`
    <div class="mcsh-sw-br">
      ${available && html`
        <div class="mcsh-sw-note mcsh-sw-note--info" role="status">
          <${Icon} name="refresh-cw" size=${20} />
          <div>
            <p>
              ${update.installed
                ? tt('bedrockDedicated.updateNotice', { latest: update.latest, installed: update.installed })
                : tt('bedrockDedicated.updateNoticeUnknown', { latest: update.latest })}
            </p>
            <button type="button" class="mcsh-sw-update" onClick=${() => setConfirm(true)}>
              <${Icon} name="refresh-cw" size=${16} />
              ${tt('bedrockDedicated.updateButton')}
            </button>
          </div>
        </div>
      `}
      ${error && html`<div class="mcsh-sw-note mcsh-sw-note--err"><p>${error}</p></div>`}
      <${PlayerSlots} windowInfo=${windowInfo} />
      <${UdpWindowWarning} windowInfo=${windowInfo} />
      ${confirm && available
        && html`
          <${SwModal}
            title=${tt('bedrockDedicated.dialogTitle')}
            subtitle=${tt('bedrockDedicated.dialogSubtitle', { latest: update.latest })}
            mark=${html`
              <span class="mcsh-sw-modal-mark mcsh-sw-modal-mark--warn">
                <${Icon} name="refresh-cw" size=${20} />
              </span>
            `}
            busy=${busy}
            onClose=${() => !busy && setConfirm(false)}
            footer=${html`
              <button
                type="button"
                class="mcsh-sw-ghost mcsh-sw-ghost--grow"
                disabled=${busy}
                onClick=${() => setConfirm(false)}
              >
                ${tt('bedrockUpdate.cancel')}
              </button>
              <button type="button" class="mcsh-sw-apply mcsh-sw-apply--grow" disabled=${busy} onClick=${apply}>
                ${busy
                  ? html`<${Icon} name="refresh-cw" size=${16} class="mcsh-sw-spin" />${tt('bedrockUpdate.updating')}`
                  : html`<${Icon} name="refresh-cw" size=${16} />${tt('bedrockDedicated.confirmUpdate')}`}
              </button>
            `}
          >
            <h4 class="mcsh-sw-br-title">${tt('bedrockDedicated.replaceTitle')}</h4>
            <div class="mcsh-sw-dirs mcsh-sw-dirs--plain">
              ${replaced.map((name) => html`
                <div class="mcsh-sw-dir" key=${name}>
                  <${Icon} name="refresh-cw" size=${14} />
                  <span>${tt(`bedrockDedicated.${name}`)}</span>
                </div>
              `)}
            </div>
            <h4 class="mcsh-sw-br-title">${tt('bedrockDedicated.keepTitle')}</h4>
            <div class="mcsh-sw-dirs mcsh-sw-dirs--plain">
              ${kept.map((name) => html`
                <div class="mcsh-sw-dir" key=${name}>
                  <${Icon} name="check" size=${14} />
                  <span>${tt(`bedrockDedicated.${name}`)}</span>
                </div>
              `)}
            </div>
            <p class="mcsh-sw-modal-lead">${tt('bedrockDedicated.restartNote')}</p>
          <//>
        `}
    </div>
  `;
}

/**
 * Bedrock crossplay for a Java server: one switch that installs Geyser and
 * Floodgate, gives Geyser its own NetherNet port and tells the join address to
 * answer Bedrock players. Turning it off removes both plugins and their settings,
 * so that direction is confirmed.
 */
function CrossplayCard({ uuid, context, onChanged }) {
  const tt = useT('server');
  const bridge = context?.bedrock_bridge || null;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Nothing to offer on a server that cannot run plugins at all.
  if (!bridge || (!bridge.supported && !bridge.enabled)) return null;

  const enabled = Boolean(bridge.enabled);
  const installing = bridge.state === 'installing';
  const failed = bridge.state === 'failed';
  const join = bridge.join || null;
  const versions = bridgeVersions(bridge);

  async function apply(next) {
    setBusy(true);
    setError('');
    try {
      await api.post(`portal/servers/${uuid}/software/bedrock`, { enabled: next });
      showToast(next ? tt('crossplay.enabledToast') : tt('crossplay.disabledToast'), 'success');
      setConfirm(false);
      await onChanged?.();
    } catch (err) {
      const message = formatApiError(err) || tt('crossplay.failed');
      setError(message);
      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="mcsh-sw-br mcsh-sw-crossplay">
      <div class="mcsh-sw-crossplay-head">
        <div>
          <h3 class="mcsh-sw-br-title">${tt('crossplay.title')}</h3>
          <p class="mcsh-sw-br-copy">${tt('crossplay.subtitle')}</p>
        </div>
        <button
          type="button"
          class=${enabled ? 'mcsh-sw-ghost' : 'mcsh-sw-apply'}
          disabled=${busy || installing || (!enabled && !bridge.supported)}
          onClick=${() => (enabled ? setConfirm(true) : apply(true))}
        >
          ${busy || installing
            ? html`<${Icon} name="loader" size=${16} class="mcsh-sw-spin" />${tt('crossplay.working')}`
            : enabled
              ? tt('crossplay.turnOff')
              : html`<${Icon} name="plus" size=${16} />${tt('crossplay.turnOn')}`}
        </button>
      </div>

      ${!bridge.supported && bridge.unsupported_reason && html`
        <div class="mcsh-sw-note mcsh-sw-note--warn">
          <${Icon} name="alert-triangle" size=${20} />
          <div><p>${bridge.unsupported_reason}</p></div>
        </div>
      `}
      ${!installing && typeof bridge.warning === 'string' && bridge.warning.trim() && html`
        <div class="mcsh-sw-note mcsh-sw-note--warn" role="status">
          <${Icon} name="alert-triangle" size=${20} />
          <div><p>${bridge.warning}</p></div>
        </div>
      `}
      ${failed && bridge.last_error && html`
        <div class="mcsh-sw-note mcsh-sw-note--err">
          <${Icon} name="alert-triangle" size=${20} />
          <div>
            <h4>${tt('crossplay.failedTitle')}</h4>
            <p>${bridge.last_error}</p>
            <button type="button" class="mcsh-sw-ghost" disabled=${busy} onClick=${() => apply(true)}>
              ${tt('crossplay.retry')}
            </button>
          </div>
        </div>
      `}
      ${error && html`<div class="mcsh-sw-note mcsh-sw-note--err"><p>${error}</p></div>`}

      ${enabled && !failed && html`
        <div class="mcsh-sw-note mcsh-sw-note--info">
          <${Icon} name="info" size=${20} />
          <div>
            <h4>${tt('crossplay.joinTitle')}</h4>
            ${installing
              ? html`<p>${tt('crossplay.installing')}</p><p class="mcsh-quiet">${tt('crossplay.installingTime')}</p>`
              : html`
                <p>
                  ${tt('crossplay.joinBody')}
                  <code class="mcsh-sw-crossplay-addr">${join?.address || tt('crossplay.sameAddress')}${join?.port ? `, ${tt('crossplay.port')} ${join.port}` : ''}</code>
                </p>
                ${join?.direct && html`<p>${tt('crossplay.directBody')} <code class="mcsh-sw-crossplay-addr">${join.direct}</code></p>`}
              `}
            ${(!installing || join?.bedrock_port) && html`
              <p class="mcsh-sw-crossplay-meta">
                ${!installing && (versions || tt('crossplay.installing'))}
                ${join?.bedrock_port ? `${installing ? '' : ' · '}${tt('crossplay.geyserPort', { port: join.bedrock_port })}` : ''}
              </p>
            `}
            <p>${tt('crossplay.autoUpdate')}</p>
          </div>
        </div>
      `}

      ${confirm
        && html`
          <${SwModal}
            title=${tt('crossplay.confirmTitle')}
            subtitle=${tt('crossplay.confirmSubtitle')}
            mark=${html`
              <span class="mcsh-sw-modal-mark mcsh-sw-modal-mark--warn">
                <${Icon} name="alert-triangle" size=${20} />
              </span>
            `}
            busy=${busy}
            onClose=${() => !busy && setConfirm(false)}
            footer=${html`
              <button
                type="button"
                class="mcsh-sw-ghost mcsh-sw-ghost--grow"
                disabled=${busy}
                onClick=${() => setConfirm(false)}
              >
                ${tt('crossplay.cancel')}
              </button>
              <button type="button" class="mcsh-sw-apply mcsh-sw-apply--grow" disabled=${busy} onClick=${() => apply(false)}>
                ${busy
                  ? html`<${Icon} name="loader" size=${16} class="mcsh-sw-spin" />${tt('crossplay.working')}`
                  : tt('crossplay.confirmTurnOff')}
              </button>
            `}
          >
            <p class="mcsh-sw-modal-lead">${tt('crossplay.confirmBody')}</p>
          <//>
        `}
    </div>
  `;
}

/**
 * Cross-version play for a Java server: ViaVersion and ViaBackwards, on for
 * every plugin server unless its owner turns them off, and updated at every
 * start. Turning it off takes both plugins out of the server, so that
 * direction is confirmed, as crossplay's is.
 */
function ViaCard({ uuid, context, onChanged }) {
  const tt = useT('server');
  const via = context?.via_plugins || null;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Nothing to offer on a server that cannot load plugins at all.
  if (!via || !via.supported) return null;

  const enabled = Boolean(via.enabled);
  const installing = via.state === 'installing';
  const failed = enabled && via.state === 'failed';
  const ownCopy = enabled && via.state === 'own_copy';
  const versions = viaVersions(via);

  async function apply(next) {
    setBusy(true);
    setError('');
    try {
      await api.post(`portal/servers/${uuid}/software/via`, { enabled: next });
      showToast(next ? tt('via.enabledToast') : tt('via.disabledToast'), 'success');
      setConfirm(false);
      await onChanged?.();
    } catch (err) {
      const message = formatApiError(err) || tt('via.failed');
      setError(message);
      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="mcsh-sw-br mcsh-sw-via">
      <div class="mcsh-sw-crossplay-head">
        <div>
          <h3 class="mcsh-sw-br-title">${tt('via.title')}</h3>
          <p class="mcsh-sw-br-copy">${tt('via.subtitle')}</p>
        </div>
        <button
          type="button"
          class=${enabled ? 'mcsh-sw-ghost' : 'mcsh-sw-apply'}
          disabled=${busy || installing}
          onClick=${() => (enabled ? setConfirm(true) : apply(true))}
        >
          ${busy || installing
            ? html`<${Icon} name="loader" size=${16} class="mcsh-sw-spin" />${tt('via.working')}`
            : enabled
              ? tt('via.turnOff')
              : html`<${Icon} name="plus" size=${16} />${tt('via.turnOn')}`}
        </button>
      </div>

      ${failed && html`
        <div class="mcsh-sw-note mcsh-sw-note--err">
          <${Icon} name="alert-triangle" size=${20} />
          <div>
            <h4>${tt('via.failedTitle')}</h4>
            <p>${via.last_error || tt('via.failed')}</p>
            <button type="button" class="mcsh-sw-ghost" disabled=${busy} onClick=${() => apply(true)}>
              ${tt('via.retry')}
            </button>
          </div>
        </div>
      `}
      ${ownCopy && html`
        <div class="mcsh-sw-note mcsh-sw-note--warn">
          <${Icon} name="alert-triangle" size=${20} />
          <div><p>${tt('via.ownCopyHint', { files: (via.own_copies || []).join(', ') })}</p></div>
        </div>
      `}
      ${error && html`<div class="mcsh-sw-note mcsh-sw-note--err"><p>${error}</p></div>`}

      ${enabled && !failed && !ownCopy && html`
        <div class="mcsh-sw-note mcsh-sw-note--info">
          <${Icon} name="info" size=${20} />
          <div>
            <p class="mcsh-sw-crossplay-meta">${versions || tt('via.pending')}</p>
            <p>${tt('via.autoUpdate')}</p>
          </div>
        </div>
      `}

      ${confirm
        && html`
          <${SwModal}
            title=${tt('via.confirmTitle')}
            subtitle=${tt('via.confirmSubtitle')}
            mark=${html`
              <span class="mcsh-sw-modal-mark mcsh-sw-modal-mark--warn">
                <${Icon} name="alert-triangle" size=${20} />
              </span>
            `}
            busy=${busy}
            onClose=${() => !busy && setConfirm(false)}
            footer=${html`
              <button
                type="button"
                class="mcsh-sw-ghost mcsh-sw-ghost--grow"
                disabled=${busy}
                onClick=${() => setConfirm(false)}
              >
                ${tt('via.cancel')}
              </button>
              <button type="button" class="mcsh-sw-apply mcsh-sw-apply--grow" disabled=${busy} onClick=${() => apply(false)}>
                ${busy
                  ? html`<${Icon} name="loader" size=${16} class="mcsh-sw-spin" />${tt('via.working')}`
                  : tt('via.confirmTurnOff')}
              </button>
            `}
          >
            <p class="mcsh-sw-modal-lead">${tt('via.confirmBody')}</p>
          <//>
        `}
    </div>
  `;
}

function Section({ title, sub, aside, tone, children }) {
  return html`
    <section class=${tone ? `mcsh-sw-sec mcsh-sw-sec--${tone}` : 'mcsh-sw-sec'}>
      <div class="mcsh-sw-sec-head">
        <div class="mcsh-sw-sec-copy">
          <h3>${title}</h3>
          ${sub && html`<p>${sub}</p>`}
        </div>
        ${aside && html`<div class="mcsh-sw-sec-aside">${aside}</div>`}
      </div>
      ${children}
    </section>
  `;
}

function VersionTile({ row, on, current, latest, recommended, onSelect }) {
  const tt = useT('server');
  let cls = 'mcsh-sw-ver';
  if (on) cls += ' mcsh-sw-ver--on';
  if (!row.supported) cls += ' mcsh-sw-ver--unsupported';
  return html`
    <button type="button" class=${cls} aria-pressed=${on} onClick=${onSelect}>
      <span class="mcsh-sw-ver-main">
        <strong>${row.name || row.version_id}</strong>
        ${row.required_java
          && html`<span class="mcsh-sw-ver-java">${tt('installModal.runtimeLabel', { java: row.required_java })}</span>`}
      </span>
      <span class="mcsh-sw-ver-tags">
        ${current && html`<span class="mcsh-sw-now">${tt('versionTab.current')}</span>`}
        ${latest && html`<span class="mcsh-sw-tag">${tt('installModal.latest')}</span>`}
        ${recommended && !latest && html`<span class="mcsh-sw-tag">${tt('installModal.recommended')}</span>`}
        ${!row.supported && html`<span class="mcsh-sw-dep">${tt('installModal.unsupported')}</span>`}
      </span>
      ${on && html`<span class="mcsh-sw-ver-tick"><${Icon} name="check" size=${14} /></span>`}
    </button>
  `;
}

/**
 * The inline installer for one piece of software. Mounted with `key=item.key`
 * so switching software through the strip starts from a clean form.
 */
export function InstallPanel({
  uuid,
  server,
  item,
  items = [],
  currentKey,
  currentVersion,
  forcedWipe = false,
  resetMode = false,
  wipeReason = '',
  onPickItem,
  onBack,
  onCancel,
  onQueued,
}) {
  const tt = useT('server');
  const ta = useT('auth');
  const root = useRef(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [picked, setSelected] = useState('');
  const [showAll, setShowAll] = useState(false);
  // Off by default: the catalog hides end-of-life and snapshot builds. On,
  // the same route answers with them flagged. That is how to get the Velocity
  // build a modpack still names, or a snapshot to test against.
  const [showUnsupported, setShowUnsupported] = useState(false);
  // The plain list is what the plugin and mod pages read for their version
  // pickers, so they share its key; the list with the unsupported builds in is
  // its own. Turning the flag on keeps the list on screen until the new one lands.
  const versionsRes = useResource(
    `${uuid}:software:versions:${item.key}${showUnsupported ? ':all' : ''}`,
    () => api.get(`portal/servers/${uuid}/software/catalog/${encodeURIComponent(item.key)}/versions`, {
      query: { limit: 200, ...(showUnsupported ? { include_unsupported: 'true' } : {}) },
    }),
    { words: (err) => formatApiError(err) || tt('versionTab.failedToLoadVersionInfo') },
  );
  const presented = useMemo(() => (versionsRes.data ? presentVersions(versionsRes.data) : null), [versionsRes.data]);
  const payload = useLastData(presented);
  const versions = payload?.versions || NO_ROWS;
  const runtimes = payload?.runtimes || NO_ROWS;
  const defaultRuntime = payload?.defaults?.runtime_template_slug || '';
  const recommendedVersion = String(payload?.defaults?.software_version || '');
  const loading = !payload && !versionsRes.error;
  const loadError = payload ? '' : versionsRes.error;
  // The customer's pick while it is still one of the versions; otherwise what
  // the catalog recommends, known in the same render the list is.
  const selected = picked && versions.some((row) => row.version_id === picked)
    ? picked
    : (payload ? preferredVersionId({ ...payload, current_version: currentVersion }) : '');
  // The Java runtime to install on. Empty means "whatever this version
  // recommends", which is what nearly everyone wants; the Advanced section is
  // for the plugin that needs Java 25 on software that ships for 21.
  const [runtime, setRuntime] = useState('');
  const [advanced, setAdvanced] = useState(false);
  // Publisher builds of the selected version: Fabric/Forge loader versions.
  // Fetched only once Advanced is open, and only for software where a build
  // means something to a customer; '' is the newest build.
  const [builds, setBuilds] = useState({ version: '', loading: false, items: [] });
  const [build, setBuild] = useState('');
  const pickable = buildsPickable(item);
  const [mode, setMode] = useState(forcedWipe ? 'wipe' : 'keep');
  const [confirmName, setConfirmName] = useState('');
  const [extraVars, setExtraVars] = useState(extraVariableDefaults(item));
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState('');
  const [reauth, setReauth] = useState({ loading: true, hasPassword: true, connections: [], email: '' });
  const code = useReauthCode(reauth);
  const stepUpReady = !reauth.loading && (code.active ? code.ready : reauth.hasPassword && password.trim().length > 0);
  const serverName = serverConfirmName(server);
  const isCurrent = item.key === currentKey;

  // The card that opened this may have been the last one in the grid, with
  // the grid's top (where the panel now stands) scrolled well out of view.
  // The card is also gone from under the keyboard, so focus moves to the
  // title; on a narrow screen the strip scrolls its pressed chip into view.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    if (top < 80 || top > window.innerHeight * 0.5) {
      el.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    }
    el.querySelector('.mcsh-sw-panel-title')?.focus({ preventScroll: true });
    const chip = el.querySelector('.mcsh-sw-chip--on');
    const strip = chip?.parentElement;
    if (chip && strip && strip.scrollWidth > strip.clientWidth) {
      // Centre the chip by how far it sits from the middle of the strip, which holds when the strip scrolls from the right.
      const at = chip.getBoundingClientRect();
      const box = strip.getBoundingClientRect();
      strip.scrollLeft += at.left + at.width / 2 - (box.left + box.width / 2);
    }
  }, []);

  useEffect(() => {
    setRuntime('');
  }, [presented]);

  useEffect(() => {
    setBuild('');
    if (!advanced || !pickable || !selected) return undefined;
    let alive = true;
    setBuilds({ version: selected, loading: true, items: [] });
    api
      .get(`portal/servers/${uuid}/software/catalog/${encodeURIComponent(item.key)}/versions/${encodeURIComponent(selected)}/builds`)
      .then((data) => {
        if (!alive) return;
        setBuilds({ version: selected, loading: false, items: presentBuilds(data).builds });
      })
      .catch(() => {
        if (alive) setBuilds({ version: selected, loading: false, items: [] });
      });
    return () => {
      alive = false;
    };
  }, [uuid, item.key, selected, advanced, pickable]);

  useEffect(() => {
    if (!resetMode) return undefined;
    let alive = true;
    loadReauthContext().then((data) => {
      if (alive) setReauth({ loading: false, ...data });
    });
    return () => {
      alive = false;
    };
  }, [resetMode]);

  const visible = filterVersions(versions, query);
  const foldable = !query && visible.length > VERSION_PREVIEW + 4;
  const preview = previewVersions(visible, {
    pinned: [selected, currentVersion],
    all: !foldable || showAll,
  });
  const latestId = latestVersionId(versions);
  const chosen = versions.find((row) => row.version_id === selected) || null;
  const recommendedRuntime = chosen?.recommended_runtime_slug || defaultRuntime || '';
  // A pick made for one version is kept across versions only while a runtime
  // of that name still exists; otherwise fall back to the recommendation.
  const effectiveRuntime = runtime && runtimes.some((r) => r.slug === runtime)
    ? runtime
    : recommendedRuntime;
  const runtimeName = runtimes.find((r) => r.slug === effectiveRuntime)?.name || '';
  const runtimeTooOld = runtimeBelowRequirement(effectiveRuntime, chosen);
  const runtimeOptions = runtimes.map((r) => ({
    value: r.slug,
    label: r.name,
    hint: r.slug === recommendedRuntime ? tt('installModal.recommendedRuntime') : '',
  }));
  const buildLabel = build
    ? builds.items.find((row) => row.key === build)?.label
      || tt('installModal.loaderBuildLabel', { build })
    : tt('installModal.loaderBuildLatest');
  const wipe = forcedWipe || mode === 'wipe';
  // Every wipe is confirmed by hand: the typed server name here, or the
  // step-up (password, provider or emailed code) in reset mode. An edition
  // switch used to skip this on
  // the strength of a dialog that a page refresh would never have shown.
  const nameOk = !wipe || resetMode || matchesConfirmName(confirmName, serverName);
  const asked = item.variables || [];

  const title = resetMode
    ? tt('dashboard.resetServer')
    : isCurrent
      ? tt('installModal.changeVersionTitle', { name: item.name })
      : tt('installModal.installTitle', { name: item.name });
  const lead = resetMode
    ? tt('installModal.resetLead')
    : forcedWipe
      ? tt('installModal.wipeRequiredEdition')
      : tt('installModal.selectVersionAndImage');
  const ctaLabel = busy
    ? tt('installModal.installing')
    : resetMode
      ? tt('dashboard.resetServer')
      : wipe
        ? tt('changeVersion.resetAndChangeButton')
        : isCurrent
          ? tt('changeVersion.changeVersionButton')
          : tt('installModal.installTitle', { name: item.name });

  async function install({ skipPassword = false } = {}) {
    if (!selected) return;
    if (wipe && !resetMode && !matchesConfirmName(confirmName, serverName)) {
      setError(tt('serverSoftware.typeNameToConfirm'));
      return;
    }
    if (resetMode && !skipPassword && code.active) {
      setError('');
      if (!(await code.verify())) return;
    } else if (resetMode && !skipPassword) {
      if (!password.trim()) {
        setError(tt('installModal.passwordRequired'));
        return;
      }
      const check = await confirmAccountPassword(password, reauth.email);
      if (!check.ok) {
        setError(
          check.reason === 'password'
            ? tt('installModal.incorrectPassword')
            : reauthErrorMessage(check.reason, ta),
        );
        return;
      }
    }
    const missing = missingVariableNames(item, extraVars);
    if (missing.length) {
      setError(`${item.name} needs ${missing.join(', ')}`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.post(`portal/servers/${uuid}/software/change`, {
        target_key: item.key,
        version: selected,
        mode: wipe ? 'wipe' : 'keep',
        confirm_server_name: wipe ? serverName : undefined,
        variables: Object.keys(extraVars).length ? extraVars : undefined,
        runtime_template_slug: effectiveRuntime || undefined,
        build: build || undefined,
      });
      onQueued();
    } catch (err) {
      setError(formatApiError(err) || tt('installModal.installing'));
      setBusy(false);
    }
  }

  async function installOauth(provider) {
    setError('');
    const check = await confirmAccountOAuth(provider);
    if (!check.ok) {
      setError(reauthErrorMessage(check.reason, ta));
      return;
    }
    await install({ skipPassword: true });
  }

  return html`
    <section
      ref=${root}
      class=${wipe ? 'mcsh-sw-panel mcsh-sw-panel--danger' : 'mcsh-sw-panel'}
      aria-labelledby="mcsh-sw-panel-title"
    >
      <div class="mcsh-sw-strip">
        <button type="button" class="mcsh-sw-strip-back" onClick=${onBack}>
          <${Icon} name="arrow-left" size=${16} />
          <span>${tt('installModal.allSoftware')}</span>
        </button>
        <div class="mcsh-sw-chips" role="group" aria-label=${tt('installModal.software')}>
          ${items.map((row) => {
            const on = row.key === item.key;
            return html`
              <button
                type="button"
                key=${row.key}
                class=${on ? 'mcsh-sw-chip mcsh-sw-chip--on' : 'mcsh-sw-chip'}
                aria-pressed=${on}
                onClick=${() => !on && onPickItem?.(row)}
              >
                <${SoftIcon} src=${row.icon_url} alt="" color=${row.color} size=${14} />
                <span>${row.name}</span>
                ${row.key === currentKey
                  && html`<span class="mcsh-sw-chip-now" title=${tt('versionTab.current')}></span>`}
              </button>
            `;
          })}
        </div>
      </div>

      <header class="mcsh-sw-panel-head">
        <span class="mcsh-sw-panel-mark" style=${item.color ? `background:${item.color}22` : ''}>
          <${SoftIcon} src=${item.icon_url} alt=${item.name} color=${item.color} size=${22} />
        </span>
        <div class="mcsh-sw-panel-copy">
          <h2 id="mcsh-sw-panel-title" class="mcsh-sw-panel-title" tabindex="-1">
            <span>${title}</span>
            ${isCurrent && !resetMode
              && html`<span class="mcsh-sw-now">${tt('installModal.currentSoftware')}</span>`}
            ${item.experimental && html`<span class="mcsh-sw-exp">${tt('installModal.experimental')}</span>`}
            ${item.deprecated && html`<span class="mcsh-sw-dep">DEP</span>`}
          </h2>
          <p class="mcsh-sw-panel-lead">${lead}</p>
          ${(resetMode || item.description || (item.categories || []).length > 0)
            && html`
              <p class="mcsh-sw-panel-meta">
                ${resetMode && html`<strong>${item.name}</strong>`}
                ${item.description && html`<span>${item.description}</span>`}
                ${(item.categories || []).map(
                  (tag) => html`<span class="mcsh-sw-pill" key=${tag}>${tag}</span>`,
                )}
              </p>
            `}
        </div>
      </header>

      <${Section}
        title=${tt('versionTab.versionsTitle')}
        sub=${tt('installModal.versionSubtitle')}
        aside=${html`
          ${(loading || versions.length > VERSION_PREVIEW)
            && html`
              <label class="mcsh-sw-search-field mcsh-sw-search-field--sm">
                <${Icon} name="search" size=${14} class="mcsh-sw-search-icon" />
                <input
                  id="mcsh-sw-ver-search"
                  class="mcsh-sw-search-input"
                  type="search"
                  maxlength="200"
                  disabled=${loading}
                  value=${query}
                  placeholder=${tt('installModal.searchVersions')}
                  onInput=${(e) => setQuery(e.target.value)}
                />
              </label>
            `}
          <label class="mcsh-check mcsh-sw-unsupported">
            <input
              type="checkbox"
              checked=${showUnsupported}
              onChange=${(e) => setShowUnsupported(e.target.checked)}
            />
            <span>${tt('installModal.showUnsupported')}</span>
          </label>
        `}
      >
        ${loading
          ? html`
            <div class="mcsh-sw-versions" aria-hidden="true">
              ${Array.from({ length: 8 }, (_, i) => html`<div key=${i} class="mcsh-skel mcsh-sw-tile-skel"></div>`)}
            </div>
          `
          : loadError && !versions.length
            ? html`
              <div class="mcsh-sw-err mcsh-sw-err--sm">
                <p>${loadError}</p>
                <button type="button" class="mcsh-sw-retry" onClick=${() => versionsRes.reload()}>
                  <${Icon} name="refresh-cw" size=${16} />
                  ${tt('versionTab.retry')}
                </button>
              </div>
            `
            : html`
            <div class="mcsh-sw-versions" role="group" aria-label=${tt('installModal.version')}>
              ${preview.rows.map(
                (row) => html`
                  <${VersionTile}
                    key=${row.version_id}
                    row=${row}
                    on=${row.version_id === selected}
                    current=${row.version_id === currentVersion}
                    latest=${row.version_id === latestId}
                    recommended=${row.version_id === recommendedVersion}
                    onSelect=${() => setSelected(row.version_id)}
                  />
                `,
              )}
            </div>
            ${foldable
              && html`
                <button type="button" class="mcsh-sw-more" onClick=${() => setShowAll((v) => !v)}>
                  <${Icon} name=${showAll ? 'chevron-up' : 'chevron-down'} size=${14} />
                  ${showAll
                    ? tt('installModal.showFewerVersions')
                    : tt('installModal.showAllVersions', { count: visible.length })}
                </button>
              `}
            ${visible.length === 0 && (query || showUnsupported)
              && html`<p class="mcsh-sw-empty-inline">${tt('installModal.noVersionsFound')}</p>`}
            ${visible.length === 0 && !query && !showUnsupported
              && html`
                <p class="mcsh-sw-empty-inline">
                  ${tt('installModal.noSupportedVersions')}${' '}
                  <button type="button" class="mcsh-link mcsh-linkbtn" onClick=${() => setShowUnsupported(true)}>
                    ${tt('installModal.showUnsupported')}
                  </button>
                </p>
              `}
          `}
      <//>

      <${Section}
        title=${tt('installModal.filesTitle')}
        sub=${forcedWipe ? '' : tt('installModal.filesSubtitle')}
      >
        ${forcedWipe
          ? html`
            <div class="mcsh-sw-mode mcsh-sw-mode--wipe mcsh-sw-mode--locked">
              <span class="mcsh-sw-mode-radio"><${Icon} name="lock" size=${11} /></span>
              <span class="mcsh-sw-mode-copy">
                <span class="mcsh-sw-mode-title">
                  ${tt('changeVersion.resetAndChange')}
                  <span class="mcsh-sw-dep">${tt('changeVersion.destructive')}</span>
                </span>
                <span class="mcsh-sw-mode-desc">
                  ${wipeReason === 'reset'
                    ? tt('installModal.wipeRequiredReset')
                    : tt('installModal.wipeRequiredEdition')}
                </span>
              </span>
            </div>
          `
          : html`
            <div class="mcsh-sw-modes" role="radiogroup" aria-label=${tt('installModal.filesTitle')}>
              <button
                type="button"
                role="radio"
                aria-checked=${mode === 'keep'}
                class=${mode === 'keep' ? 'mcsh-sw-mode mcsh-sw-mode--on' : 'mcsh-sw-mode'}
                onClick=${() => setMode('keep')}
              >
                <span class="mcsh-sw-mode-radio"></span>
                <span class="mcsh-sw-mode-copy">
                  <span class="mcsh-sw-mode-title">${tt('changeVersion.changeOnly')}</span>
                  <span class="mcsh-sw-mode-desc">${tt('changeVersion.changeOnlyDescription')}</span>
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked=${mode === 'wipe'}
                class=${mode === 'wipe' ? 'mcsh-sw-mode mcsh-sw-mode--wipe mcsh-sw-mode--on' : 'mcsh-sw-mode mcsh-sw-mode--wipe'}
                onClick=${() => setMode('wipe')}
              >
                <span class="mcsh-sw-mode-radio"></span>
                <span class="mcsh-sw-mode-copy">
                  <span class="mcsh-sw-mode-title">
                    ${tt('changeVersion.resetAndChange')}
                    <span class="mcsh-sw-dep">${tt('changeVersion.destructive')}</span>
                  </span>
                  <span class="mcsh-sw-mode-desc">${tt('changeVersion.resetDescription')}</span>
                </span>
              </button>
            </div>
          `}
      <//>

      ${!loading && (runtimes.length > 0 || pickable)
        && html`
          <section class="mcsh-sw-sec mcsh-sw-sec--adv">
            <button
              type="button"
              class="mcsh-sw-adv-toggle"
              aria-expanded=${advanced}
              onClick=${() => setAdvanced((v) => !v)}
            >
              <${Icon} name="sliders" size=${14} />
              <span class="mcsh-sw-adv-label">${tt('installModal.advanced')}</span>
              <span class="mcsh-sw-adv-sum">
                ${runtimeName && html`<span>${runtimeName}</span>`}
                ${pickable && html`<span>${buildLabel}</span>`}
              </span>
              <${Icon} name="chevron-down" size=${14} class=${advanced ? 'mcsh-sw-adv-chev is-open' : 'mcsh-sw-adv-chev'} />
            </button>
            ${advanced
              && html`
                <div class="mcsh-sw-adv-grid">
                  ${runtimes.length > 0 && html`
                    <div class="mcsh-sw-field">
                      <label class="mcsh-sw-var" for="mcsh-sw-runtime">
                        <span>${tt('installModal.javaRuntime')}</span>
                      </label>
                      <${Select}
                        id="mcsh-sw-runtime"
                        value=${effectiveRuntime}
                        options=${runtimeOptions}
                        onChange=${(value) => setRuntime(value)}
                        aria-label=${tt('installModal.javaRuntime')}
                      />
                      <p class="mcsh-sw-adv-hint">
                        ${chosen?.required_java
                          ? tt('installModal.javaRuntimeHint', { java: chosen.required_java })
                          : tt('installModal.javaRuntimeHintNoRequirement')}
                      </p>
                    </div>
                  `}
                  ${pickable
                    && html`
                      <div class="mcsh-sw-field">
                        <label class="mcsh-sw-var" for="mcsh-sw-build">
                          <span>${tt('installModal.loaderBuild')}</span>
                        </label>
                        <${Select}
                          id="mcsh-sw-build"
                          value=${build}
                          disabled=${builds.loading}
                          options=${[
                            { value: '', label: tt('installModal.loaderBuildLatest') },
                            ...builds.items.map((row) => ({
                              value: row.key,
                              label: row.label,
                              hint: row.experimental ? tt('installModal.experimental') : '',
                            })),
                          ]}
                          onChange=${(value) => setBuild(value)}
                          aria-label=${tt('installModal.loaderBuild')}
                        />
                        <p class="mcsh-sw-adv-hint">
                          ${builds.loading
                            ? tt('installModal.loadingBuilds')
                            : tt('installModal.loaderBuildHint')}
                        </p>
                      </div>
                    `}
                </div>
              `}
            ${runtimeTooOld
              && html`
                <div class="mcsh-sw-note mcsh-sw-note--warn">
                  <${Icon} name="alert-triangle" size=${16} />
                  <div>
                    <h4>${tt('installModal.javaTooOldTitle')}</h4>
                    <p>${tt('installModal.javaTooOldBody', { java: chosen.required_java })}</p>
                  </div>
                </div>
              `}
          </section>
        `}

      ${asked.length > 0
        && html`
          <${Section}
            title=${asked.some((entry) => entry.required !== false)
              ? tt('installModal.variablesTitle')
              : tt('installModal.variablesOptionalTitle')}
          >
            <div class="mcsh-sw-adv-grid">
              ${asked.map(
                (entry) => html`
                  <label class="mcsh-sw-var" key=${entry.name}>
                    <span>${entry.name}</span>
                    <input
                      class="mcsh-sw-confirm-input"
                      maxlength="2000"
                      placeholder=${entry.required === false ? entry.default : ''}
                      value=${extraVars[entry.name] || ''}
                      onInput=${(e) => setExtraVars((prev) => ({ ...prev, [entry.name]: e.target.value }))}
                    />
                  </label>
                `,
              )}
            </div>
          <//>
        `}

      ${wipe
        && html`
          <${Section}
            tone="danger"
            title=${resetMode ? tt('installModal.confirmResetTitle') : tt('installModal.confirmWipeTitle')}
          >
            <div class="mcsh-sw-note mcsh-sw-note--err">
              <${Icon} name="alert-triangle" size=${16} />
              <div>
                <h4>${tt('installModal.wipeServerFiles')}</h4>
                ${resetMode
                  ? html`<p>${tt('changeVersion.resetWarning')}</p>`
                  : html`
                    <p>${tt('installModal.wipeDescription')}</p>
                    <p>${tt('installModal.wipeWarning')}</p>
                  `}
              </div>
            </div>
            ${resetMode
              ? html`
                <${StepUpFields}
                  code=${code}
                  hasPassword=${reauth.hasPassword}
                  connections=${reauth.connections}
                  password=${password}
                  busy=${busy}
                  loading=${reauth.loading}
                  inputClass="mcsh-sw-confirm-input mcsh-sw-password"
                  passwordLabel=${tt('installModal.enterPasswordToConfirm')}
                  passwordPlaceholder=${tt('installModal.password')}
                  onPassword=${(value) => {
                    setPassword(value);
                    setError('');
                  }}
                  onOauth=${installOauth}
                />
              `
              : html`
                <label class="mcsh-sw-var mcsh-sw-confirm">
                  <span>${tt('serverSoftware.typeNameToConfirm')}</span>
                  <input
                    class="mcsh-sw-confirm-input"
                    maxlength="191"
                    value=${confirmName}
                    placeholder=${serverName}
                    autocomplete="off"
                    onInput=${(e) => setConfirmName(e.target.value)}
                  />
                </label>
              `}
          <//>
        `}

      ${error
        && html`
          <div class="mcsh-sw-panel-err" role="alert">
            <${Icon} name="alert-triangle" size=${16} />
            <p>${error}</p>
          </div>
        `}

      <${AddonInline} uuid=${uuid} kind=${KIND_BACKUPS} form="row" compact=${true} owner=${server?.is_owner !== false} />

      <div class="mcsh-sw-foot">
        <div class="mcsh-sw-sum" aria-live="polite">
          <span class="mcsh-sw-sum-icon">
            <${SoftIcon} src=${item.icon_url} alt="" color=${item.color} size=${16} />
          </span>
          <span class="mcsh-sw-sum-copy">
            <strong>${item.name}${chosen ? ` ${chosen.name || chosen.version_id}` : ''}</strong>
            <span class="mcsh-sw-sum-meta">
              ${runtimeName && html`<span>${runtimeName}</span>`}
              ${pickable && build && html`<span>${buildLabel}</span>`}
              <span class=${wipe ? 'mcsh-sw-sum-wipe' : ''}>
                ${wipe ? tt('installModal.wipesFiles') : tt('installModal.keepsFiles')}
              </span>
            </span>
          </span>
        </div>
        <div class="mcsh-sw-foot-actions">
          <button type="button" class="mcsh-sw-ghost" disabled=${busy} onClick=${onCancel}>
            ${tt('installModal.cancel')}
          </button>
          <button
            type="button"
            class=${wipe ? 'mcsh-sw-danger' : 'mcsh-sw-apply'}
            disabled=${busy || loading || !selected || !nameOk || (resetMode && !stepUpReady)}
            onClick=${install}
          >
            ${busy && html`<${Icon} name="loader" size=${16} class="mcsh-sw-spin" />`}
            ${ctaLabel}
          </button>
        </div>
      </div>
    </section>
  `;
}

export function SoftwareTab({ uuid, server, edition, onSoftware, onNavigateToConsole }) {
  const tt = useT('server');
  const href = useLocationHref();
  // Switching edition, picking new software, resetting, the crossplay bridge
  // and the Bedrock update all reach the API as software mutations, which it
  // aliases onto settings.reinstall. A subuser without that key sees what is
  // installed and is told what the rest would need, rather than a catalog
  // whose every card ends in a 403.
  const canChange = allows(server, 'settings.reinstall');
  // The context and the catalog are read through the panel's cache: a tab seen
  // before draws them at once and asks again in the background, and the other
  // tabs that need the context share this one.
  const contextRes = useSoftwareContext(uuid);
  const catalogRes = useResource(
    `${uuid}:software:catalog`,
    () => api.get(`portal/servers/${uuid}/software/catalog`).then(presentCatalog),
    { words: (err) => formatApiError(err) || tt('versionTab.failedToLoadVersionInfo') },
  );
  const context = useMemo(
    () => (contextRes.data ? presentContext(contextRes.data) : contextRes.error ? presentContext({ edition }) : null),
    [contextRes.data, contextRes.error, edition],
  );
  const catalog = catalogRes.data;
  const catalogLoading = !catalog && !catalogRes.error;
  const catalogError = catalog ? '' : catalogRes.error;
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const [currentEdition, setCurrentEdition] = useState(context?.edition || normalizeEdition(edition));
  const [selectedEdition, setSelectedEdition] = useState(context?.edition || normalizeEdition(edition));
  const typeLoading = !context;
  const [confirmType, setConfirmType] = useState(false);
  const [typeError, setTypeError] = useState('');
  const [typeBusy, setTypeBusy] = useState(false);
  const [typeConfirmName, setTypeConfirmName] = useState('');
  const [finalizing, setFinalizing] = useState(false);
  const [typeVars, setTypeVars] = useState({});
  const [activeChange, setActiveChange] = useState(null);
  const catalogRef = useRef(null);
  // A search that shortens the catalog, an edition card that opens its warning
  // and a panel that opens in place of the grid all move what is below them:
  // those boxes slide to their new place instead of jumping.
  useGlide({ root: '.mcsh-sw' });

  const [basePath, search = ''] = href.split('?');
  const query = new URLSearchParams(search);
  const installKey = query.get('install') || '';
  const resetIntent = query.get('reset') === '1';

  async function loadCatalog() {
    setCatalogRefreshing(true);
    try {
      await catalogRes.reload();
    } finally {
      setCatalogRefreshing(false);
    }
  }

  /** Read the context again (a crossplay or Via change) and keep the page where it is. */
  function load() {
    return reloadSoftwareContext(uuid);
  }

  // Whenever the context lands, the edition cards follow it and the panel's
  // own software state does too. `join` rides along so How to Join follows a
  // crossplay toggle made here: the CrossplayCard reloads this context when
  // it changes.
  useEffect(() => {
    const ctx = contextRes.data;
    if (!ctx) return;
    const presented = presentContext(ctx);
    setCurrentEdition(presented.edition);
    setSelectedEdition(presented.edition);
    onSoftware?.({
      edition: presented.edition,
      kinds: Array.isArray(ctx?.supported_kinds) ? ctx.supported_kinds : false,
      join: joinEditions(ctx),
    });
  }, [contextRes.data]);

  useEffect(() => {
    let alive = true;
    const isChange = (row) => {
      const kind = String(row?.kind || '');
      return (kind === 'software_change' || row?.mode === 'wipe' || row?.mode === 'replace')
        && !isJobTerminal(row);
    };
    // The context's snapshot puts the strip up at once; the poll keeps the
    // bar moving and takes it down when the job ends. Reading the snapshot
    // alone left "in progress" on screen until the tab was opened again.
    const fromContext = (context?.active_installs || []).find(isChange);
    if (fromContext) setActiveChange((prev) => prev || fromContext);
    const refresh = () => {
      listActiveSoftwareJobs(uuid)
        .then((rows) => {
          if (alive) setActiveChange((rows || []).find(isChange) || null);
        })
        .catch(() => {
          /* a poll that fails keeps the last row; the next one corrects it */
        });
    };
    refresh();
    const timer = setInterval(refresh, 4000);
    const onVis = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [uuid, context?.active_installs]);

  const items = catalog?.items || [];
  const groups = catalog?.groups || [];
  const javaPool = useMemo(() => javaItems(items), [items]);
  const current = currentCatalogItem(items, context);
  const currentKey = current?.key || context?.specialization_slug || '';
  const currentVersion = context?.game_version || '';

  // A Java key in the URL of a Bedrock server is an edition switch in
  // progress. It is the same state as picking Java in the type card, so a
  // refresh lands where it left off instead of on the Bedrock update card.
  const urlItem = installKey ? javaPool.find((row) => row.key === installKey) || null : null;
  const switchingToJava = currentEdition === 'bedrock' && (selectedEdition === 'java' || Boolean(urlItem));
  const shownEdition = switchingToJava ? 'java' : selectedEdition;
  const showJava = currentEdition === 'java' || switchingToJava;
  // The dashboard's Danger Zone lands here for Java servers; Bedrock resets
  // there directly, so the flag means nothing on a Bedrock server.
  const resetMode = resetIntent && currentEdition === 'java';
  const panelItem = showJava ? urlItem : null;

  // Arriving with `reset=1` and no software named opens the panel once, on
  // what the server runs today. After that the customer's own "All software"
  // is a real way back to the grid rather than a round trip to the same panel.
  const resetArrival = useRef(resetIntent && !installKey);
  const openingReset = resetArrival.current && resetMode && !urlItem && javaPool.length > 0;
  useEffect(() => {
    if (typeLoading || !resetArrival.current || !resetMode || urlItem) return;
    resetArrival.current = false;
    const target = currentCatalogItem(javaPool, context) || javaPool[0];
    if (target) navigate(softwareTabHref(basePath, { install: target.key, reset: true }), { replace: true });
  }, [typeLoading, resetMode, urlItem, javaPool]);

  const dirty = shownEdition !== currentEdition;
  const toJava = shownEdition === 'java';
  const targetItem = pickEditionItem(items, shownEdition);
  const requiredOnSwitch = toJava
    ? []
    : (targetItem?.required_variables || []).filter((entry) => !entry.default);

  function openPanel(item) {
    navigate(softwareTabHref(basePath, { install: item.key, reset: resetMode }));
  }

  /**
   * Back to the grid; a reset or edition switch in progress stays in progress.
   *
   * The panel pushed its address on top of the grid's, so closing pops that
   * entry when it can. Replacing it left the grid's address twice in a row,
   * and the customer's next Back appeared to do nothing.
   */
  function closePanel() {
    if (switchingToJava) setSelectedEdition('java');
    closeTo(softwareTabHref(basePath, { reset: resetMode }));
  }

  /** Drop the panel and whatever mode it was in. */
  function leaveMode() {
    setSelectedEdition(currentEdition);
    closeTo(softwareTabHref(basePath));
  }

  function selectEdition(id) {
    setSelectedEdition(id);
    if (!urlItem || id === shownEdition) return;
    if (id === currentEdition) {
      // Re-picking Bedrock while a Java key in the URL holds the switch open.
      navigate(softwareTabHref(basePath), { replace: true });
    } else {
      // Leaving the edition makes the open panel moot; the type card's
      // warning and Apply are the next step now.
      navigate(softwareTabHref(basePath, { reset: resetMode }), { replace: true });
    }
  }

  async function queueChange(item, version, mode, variables) {
    const queued = await api.post(`portal/servers/${uuid}/software/change`, {
      target_key: item.key,
      version: version || 'latest',
      mode,
      confirm_server_name: mode === 'wipe' ? serverConfirmName(server) : undefined,
      variables: variables && Object.keys(variables).length ? variables : undefined,
    });
    rememberSoftwareJob(uuid, queued);
    staleSoftwareContext(uuid);
    return queued;
  }

  async function applyTypeChange() {
    setTypeError('');
    if (!targetItem) {
      setTypeError(tt('serverType.applyFailed'));
      return;
    }
    if (!matchesConfirmName(typeConfirmName, serverConfirmName(server))) {
      setTypeError(tt('serverSoftware.typeNameToConfirm'));
      return;
    }
    const missing = missingVariableNames(targetItem, typeVars);
    if (missing.length) {
      setTypeError(`${targetItem.name} needs ${missing.join(', ')}`);
      return;
    }
    setTypeBusy(true);
    try {
      await queueChange(targetItem, 'latest', 'wipe', typeVars);
      onSoftware?.({ edition: 'bedrock', kinds: false });
      navigate(`/servers/${uuid}/installing`);
    } catch (err) {
      setTypeError(formatApiError(err) || tt('serverType.applyFailed'));
      setTypeBusy(false);
    }
  }

  function queued() {
    staleSoftwareContext(uuid);
    setFinalizing(true);
    onSoftware?.({ edition: shownEdition, kinds: false });
    navigate(`/servers/${uuid}/installing`);
  }

  return html`
    <div class="mcsh-sw">
      <div class="mcsh-sw-head">
        <span class="mcsh-sw-mark"><${Icon} name="pickaxe" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('serverSoftware.title')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('serverSoftware.subtitle')}</p>
        </div>
      </div>
      <${ManagementBanner} uuid=${uuid} owner=${server?.is_owner !== false} />

      ${activeChange && html`
        <section class="mcsh-sw-resume">
          <div class="mcsh-sw-resume-copy">
            <strong>${tt('softwareJobs.resume')}</strong>
            <p>${tt('softwareJobs.inProgress')}</p>
          </div>
          <a class="mcsh-btn mcsh-btn-accent" href=${`/servers/${uuid}/installing`} onClick=${(e) => {
            e.preventDefault();
            rememberSoftwareJob(uuid, activeChange);
            navigate(`/servers/${uuid}/installing`);
          }}>${tt('softwareJobs.running')}</a>
          <${JobProgress} job=${activeChange} class="mcsh-sw-resume-bar" />
        </section>
      `}

      ${!canChange && !typeLoading && html`
        <div class="mcsh-sw-java">
          <${InstalledBanner} current=${current} context=${context} onChange=${null} />
          <p class="mcsh-muted mcsh-sm mcsh-sw-readonly">${tt('serverSoftware.changeNeedsPermission')}</p>
        </div>
      `}

      ${canChange && html`
      <${TypeCard}
        loading=${typeLoading}
        currentEdition=${currentEdition}
        selectedEdition=${shownEdition}
        onSelect=${selectEdition}
        dirty=${dirty}
        toJava=${toJava}
        onApply=${() => {
          setTypeError('');
          setTypeVars(extraVariableDefaults(targetItem));
          setTypeConfirmName('');
          setConfirmType(true);
        }}
        onContinue=${() => {
          catalogRef.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
        }}
      />
      `}

      ${canChange
        && typeLoading
        && html`
          <div class="mcsh-sw-java" aria-hidden="true">
            <div class="mcsh-skel mcsh-sw-banner-skel"></div>
            <${CatalogSkeleton} />
          </div>
        `}

      ${canChange
        && !typeLoading
        && showJava
        && html`
          <div class="mcsh-sw-java" ref=${catalogRef}>
            <${InstalledBanner}
              current=${current}
              context=${context}
              onChange=${!panelItem && !switchingToJava && !resetMode && current
                ? () => openPanel(current)
                : null}
            />
            ${!panelItem && switchingToJava
              && html`
                <${IntentBanner}
                  tone="warn"
                  icon="alert-triangle"
                  title=${tt('serverType.pickJavaSoftwareTitle')}
                  body=${tt('serverType.pickJavaSoftwareSubtitle')}
                  onCancel=${leaveMode}
                />
              `}
            ${!panelItem && resetMode && !openingReset
              && html`
                <${IntentBanner}
                  tone="danger"
                  icon="rotate-ccw"
                  title=${tt('dashboard.resetServer')}
                  body=${tt('installModal.resetLead')}
                  onCancel=${leaveMode}
                />
              `}
            ${openingReset && html`<${CatalogSkeleton} />`}
            ${panelItem
              ? html`
                <${InstallPanel}
                  key=${`${panelItem.key}:${resetMode ? 'reset' : switchingToJava ? 'switch' : 'change'}`}
                  uuid=${uuid}
                  server=${server}
                  item=${panelItem}
                  items=${javaPool}
                  currentKey=${currentKey}
                  currentVersion=${currentVersion}
                  forcedWipe=${resetMode || switchingToJava}
                  resetMode=${resetMode}
                  wipeReason=${resetMode ? 'reset' : switchingToJava ? 'edition' : ''}
                  onPickItem=${openPanel}
                  onBack=${closePanel}
                  onCancel=${leaveMode}
                  onQueued=${queued}
                />
              `
              : !openingReset
                && html`
                  <${JavaCatalog}
                    items=${items}
                    groups=${groups}
                    loading=${catalogLoading || catalogRefreshing}
                    error=${catalogError}
                    currentKey=${currentKey}
                    onReload=${loadCatalog}
                    onPick=${openPanel}
                  />
                `}
            <p class="mcsh-sw-credit">
              <span>${tt('serverSoftware.poweredBy')}</span>
              <a
                class="mcsh-sw-credit-link"
                href="https://mcjars.app"
                target="_blank"
                rel="noopener noreferrer"
              >
                mcjars.app
                <${Icon} name="arrow-up-right" size=${12} />
              </a>
            </p>
          </div>
        `}

      ${canChange
        && !typeLoading
        && currentEdition === 'java'
        && !switchingToJava
        && !panelItem
        && html`
          <${CrossplayCard} uuid=${uuid} context=${context} onChanged=${load} />
          <${ViaCard} uuid=${uuid} context=${context} onChanged=${load} />
        `}

      ${!typeLoading
        && currentEdition === 'bedrock'
        && !switchingToJava
        && (context?.bedrock_update || context?.bedrock_udp_window)
        && html`
          <${BedrockDedicatedCard}
            uuid=${uuid}
            context=${context}
            canChange=${canChange}
            targetKey=${currentKey || pickEditionItem(items, 'bedrock')?.key || 'minecraft-bedrock'}
            onQueued=${() => {
              staleSoftwareContext(uuid);
              onSoftware?.({ edition: 'bedrock', kinds: false });
              navigate(`/servers/${uuid}/installing`);
            }}
          />
        `}

      ${canChange
        && !typeLoading
        && currentEdition === 'bedrock'
        && !switchingToJava
        && !context?.bedrock_update
        && html`
          <${BedrockUpdate}
            uuid=${uuid}
            targetKey=${pickEditionItem(items, 'bedrock')?.key || 'minecraft-bedrock'}
            onQueued=${() => {
              staleSoftwareContext(uuid);
              onSoftware?.({ edition: 'bedrock', kinds: false });
              navigate(`/servers/${uuid}/installing`);
            }}
          />
        `}

      ${confirmType
        && html`
          <${TypeConfirm}
            uuid=${uuid}
            owner=${server?.is_owner !== false}
            error=${typeError}
            busy=${typeBusy}
            serverName=${serverConfirmName(server)}
            confirmName=${typeConfirmName}
            onConfirmName=${(value) => {
              setTypeConfirmName(value);
              setTypeError('');
            }}
            extraVars=${typeVars}
            required=${requiredOnSwitch}
            onVar=${(name, value) => setTypeVars((prev) => ({ ...prev, [name]: value }))}
            onClose=${() => !typeBusy && setConfirmType(false)}
            onConfirm=${applyTypeChange}
          />
        `}

      ${finalizing
        && html`
          <${Portal}>
            <div class="mcsh-sw-final">
              <${Icon} name="loader" size=${20} class="mcsh-sw-spin" />
              <p>${tt('serverType.finalizing')}</p>
            </div>
          <//>
        `}
    </div>
  `;
}
