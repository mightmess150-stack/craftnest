/**
 * The Minecraft server icon as a field of the dashboard's Server Display panel,
 * under the message of the day it is shown beside in the server list.
 *
 * Any picture in, the exact 64×64 PNG Minecraft shows in the multiplayer
 * list out. The row shows the icon on disk at its real size, says when the
 * game is ignoring it (with Fix it, which re-encodes the file already there),
 * and takes a drop, a paste or a pick. A pick opens a dialog with the API's
 * own renderings: one per way of squaring a picture that is not square, and
 * the server list entry as players will see it. What is approved there is
 * what lands on the server.
 *
 * The field reads `/server-icon.png` through the file routes' permissions:
 * `file.read` to see it, `file.create` to upload, `file.delete` to remove.
 * It stays away until the API has answered, and for good when the answer
 * says the software has no server list icon (Bedrock, or not Minecraft).
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { useResource } from '../lib/panel-resource.js';
import { allows } from '../lib/subusers.js';
import {
  FIT_MODES,
  SERVER_ICON_ACCEPT,
  ServerIconFileError,
  dataUriToFile,
  imageFileFrom,
  prepareIconFile,
  serverIconApi,
} from '../lib/server-icon.js';
import { PanelDialog } from './panel-dialog.js';
import { OverlayCancel } from './presence.js';
import { showToast } from './toast.js';
import { useConfirm } from './ui.js';

const html = htm.bind(h);

const FIT_KEYS = {
  cover: { label: 'serverIcon.fitCover', hint: 'serverIcon.fitCoverHint' },
  contain: { label: 'serverIcon.fitContain', hint: 'serverIcon.fitContainHint' },
  stretch: { label: 'serverIcon.fitStretch', hint: 'serverIcon.fitStretchHint' },
};

export function IconTile({ src, alt }) {
  return html`
    <span class=${`mcsh-sicon-tile${src ? '' : ' is-empty'}`}>
      ${src
        ? html`<img src=${src} width="64" height="64" alt=${alt} />`
        : html`<span class="mcsh-sicon-empty" aria-hidden="true">?</span>`}
    </span>
  `;
}

function ServerListRow({ src, name, tt }) {
  return html`
    <div class="mcsh-sicon-list" role="img" aria-label=${tt('serverIcon.rowAlt')}>
      <${IconTile} src=${src} alt="" />
      <div class="mcsh-sicon-list__text">
        <div class="mcsh-sicon-list__name">${name || tt('serverIcon.defaultName')}</div>
        <div class="mcsh-sicon-list__motd">${tt('serverIcon.defaultMotd')}</div>
      </div>
      <div class="mcsh-sicon-list__ping" aria-hidden="true">
        <span></span><span></span><span></span><span></span><span></span>
      </div>
    </div>
  `;
}

function describeSource(source, tt) {
  if (!source) return '';
  const parts = [];
  if (source.format) parts.push(String(source.format).replace('JPEG', 'JPG'));
  if (source.width && source.height) parts.push(`${source.width}×${source.height}`);
  if (source.frames > 1) parts.push(tt('serverIcon.framesUsed', { count: source.frames }));
  if (source.has_alpha) parts.push(tt('serverIcon.transparent'));
  return parts.join(' · ');
}

export function describeProblems(current, tt) {
  const problems = current?.problems || [];
  if (!problems.length) return '';
  if (problems.includes('is_directory')) return tt('serverIcon.problemDirectory');
  if (problems.includes('too_large')) return tt('serverIcon.problemTooLarge');
  if (problems.includes('unreadable')) return tt('serverIcon.problemUnreadable');
  const bits = [];
  if (problems.includes('not_png')) {
    bits.push(tt('serverIcon.problemFormat', { format: String(current.format || 'non-PNG').replace('JPEG', 'JPG') }));
  }
  if (problems.includes('wrong_size') && current.width && current.height) bits.push(`${current.width}×${current.height}`);
  return tt('serverIcon.problemWrong', { what: bits.length ? bits.join(', ') : tt('serverIcon.problemNotExpected') });
}

function describeError(err, tt) {
  if (err instanceof ServerIconFileError) {
    if (err.code === 'too_large') return tt('serverIcon.tooLarge', { size: err.extra?.size ?? '' });
    if (err.code === 'no_file') return tt('serverIcon.chooseFirst');
    if (err.code === 'svg_unreadable') return tt('serverIcon.svgUnreadable');
    return tt('serverIcon.svgUndrawable');
  }
  return formatApiError(err);
}

/** The pick's dialog: how to square it, and the server list entry it makes. */
function IconDialog({ pending, serverName, busy, error, onFit, onSave, onPickAnother, onClose, tt }) {
  const source = pending.preview?.source;
  const notSquare = source?.square === false;
  const chosen = pending.preview?.variants?.[pending.fit];
  const saving = busy === 'save';
  return html`
    <${PanelDialog}
      title=${tt('serverIcon.title')}
      busy=${saving}
      onClose=${onClose}
      footer=${html`
        <${OverlayCancel} class="mcsh-btn mcsh-btn-ghost" disabled=${saving}>${tt('serverIcon.cancel')}<//>
        <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${Boolean(busy)} onClick=${onSave}>
          <${Icon} name=${saving ? 'loader' : 'check'} size=${14} class=${saving ? 'mcsh-spin-icon' : ''} />
          ${saving ? tt('serverIcon.saving') : tt('serverIcon.save')}
        </button>
      `}
    >
      <div class="mcsh-sicon-pick">
        <div class="mcsh-sicon-pick__head">
          <strong>${pending.file?.name || tt('serverIcon.yourPicture')}</strong>
          <span>${describeSource(source, tt)}</span>
          <button type="button" class="mcsh-jvm-link" disabled=${Boolean(busy)} onClick=${onPickAnother}>
            ${tt('serverIcon.pickAnother')}
          </button>
        </div>
        ${notSquare && html`
          <p class="mcsh-set-hint">${tt('serverIcon.notSquare')}</p>
          <div class="mcsh-sicon-fits" role="radiogroup" aria-label=${tt('serverIcon.fitLabel')}>
            ${FIT_MODES.map((fit) => {
              const variant = pending.preview?.variants?.[fit];
              if (!variant) return null;
              const active = pending.fit === fit;
              return html`
                <button
                  key=${fit}
                  type="button"
                  role="radio"
                  aria-checked=${active ? 'true' : 'false'}
                  class=${`mcsh-sicon-fit${active ? ' is-active' : ''}`}
                  disabled=${Boolean(busy)}
                  onClick=${() => onFit(fit)}
                >
                  <${IconTile} src=${variant.icon} alt=${tt('serverIcon.previewAlt', { fit: tt(FIT_KEYS[fit].label) })} />
                  <span class="mcsh-sicon-fit__label">${tt(FIT_KEYS[fit].label)}</span>
                  <span class="mcsh-sicon-fit__hint">${tt(FIT_KEYS[fit].hint)}</span>
                </button>
              `;
            })}
          </div>
        `}
        <${ServerListRow} src=${chosen?.icon} name=${serverName} tt=${tt} />
        <p class="mcsh-set-hint">${tt('serverIcon.restartHint')}</p>
        ${error && html`
          <div class="mcsh-set-cd-err">
            <${Icon} name="alert-triangle" size=${16} />
            <p>${error}</p>
          </div>
        `}
      </div>
    <//>
  `;
}

/**
 * What the server's icon file holds, read through the panel's cache. The
 * General view reads it too, to draw its rows all at once.
 */
export function useServerIcon(uuid, canRead) {
  const active = Boolean(uuid) && canRead;
  const res = useResource(
    active ? `${uuid}:server-icon` : `${uuid}:server-icon:off`,
    () => (active ? serverIconApi.get(uuid) : Promise.resolve(null)),
    { words: (err) => formatApiError(err) },
  );
  return {
    current: res.data,
    loadError: res.data ? '' : res.error,
    // Nothing more to wait for: it answered, failed or may not be read.
    settled: !active || Boolean(res.data) || Boolean(res.error),
    reload: res.reload,
    setCurrent: res.setData,
  };
}

export function ServerIconField({ uuid, server }) {
  const tt = useT('server');
  const canRead = allows(server, 'file.read');
  const canUpload = allows(server, 'file.create');
  const canRemove = allows(server, 'file.delete');
  const { current, loadError, reload, setCurrent } = useServerIcon(uuid, canRead);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [savedRecently, setSavedRecently] = useState(false);
  const inputRef = useRef(null);
  const alive = useRef(true);
  const { confirm: confirmDialog, modal: confirmModal } = useConfirm();

  useEffect(() => () => { alive.current = false; }, []);

  if (!canRead) return null;
  if (!current && !loadError) return null;
  if (current?.support?.supported === false) return null;

  const serverName = server?.name || '';

  async function choose(file) {
    if (!file || !canUpload) return;
    setError('');
    setBusy('preview');
    try {
      const prepared = await prepareIconFile(file);
      const preview = await serverIconApi.preview(uuid, prepared);
      if (!alive.current) return;
      const fit = FIT_MODES.includes(preview?.suggested_fit) ? preview.suggested_fit : 'cover';
      setPending({ file: prepared, preview, fit });
    } catch (err) {
      if (alive.current) setError(describeError(err, tt));
    } finally {
      if (alive.current) setBusy('');
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function write(file, fit, toastKey) {
    setBusy(toastKey === 'serverIcon.fixed' ? 'fix' : 'save');
    setError('');
    try {
      const result = await serverIconApi.save(uuid, file, fit);
      if (!alive.current) return;
      setCurrent((prev) => ({ ...(prev || {}), ...result }));
      setPending(null);
      setSavedRecently(true);
      showToast(tt(toastKey), 'ok');
    } catch (err) {
      if (alive.current) setError(describeError(err, tt));
    } finally {
      if (alive.current) setBusy('');
    }
  }

  async function remove() {
    const ok = await confirmDialog({
      title: tt('serverIcon.removeTitle'),
      body: html`<p>${tt('serverIcon.removeBody')}</p>`,
      confirmLabel: tt('serverIcon.remove'),
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    setBusy('remove');
    setError('');
    try {
      await serverIconApi.remove(uuid);
      if (!alive.current) return;
      setCurrent((prev) => ({
        ...(prev || {}), present: false, icon: null, valid: false, problems: [], width: null, height: null,
      }));
      setSavedRecently(true);
      showToast(tt('serverIcon.removed'), 'ok');
    } catch (err) {
      if (alive.current) setError(describeError(err, tt));
    } finally {
      if (alive.current) setBusy('');
    }
  }

  const pick = () => inputRef.current?.click();
  // The whole box opens the picker for a pointer; the link inside stays the
  // keyboard's way in, so the box holds no control inside another.
  const onBoxClick = (e) => {
    if (disabled || e.target.closest('button, a, input')) return;
    pick();
  };
  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    choose(imageFileFrom(e.dataTransfer));
  };
  const onPaste = (e) => {
    const file = imageFileFrom(e.clipboardData);
    if (!file) return;
    e.preventDefault();
    choose(file);
  };

  const problem = current?.present ? describeProblems(current, tt) : '';
  const fixable = canUpload && Boolean(problem) && Boolean(current?.icon) && !current.problems?.includes('unreadable');
  const disabled = Boolean(busy);
  const hint = loadError || tt('serverIcon.intro');
  const dropProps = canUpload
    ? {
      onDragOver: (e) => { e.preventDefault(); if (!dragging) setDragging(true); },
      onDragLeave: () => setDragging(false),
      onDrop,
      onPaste,
    }
    : {};

  const body = html`
      ${loadError
        ? html`
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${reload}>
              <${Icon} name="refresh-cw" size=${14} /> ${tt('serverIcon.retry')}
            </button>
          `
        : html`
            <div class="mcsh-sicon" ...${dropProps}>
              <div
                class=${`mcsh-sicon-drop${dragging ? ' is-dragging' : ''}${canUpload ? ' is-pickable' : ''}${canUpload && disabled ? ' is-busy' : ''}`}
                onClick=${canUpload ? onBoxClick : undefined}
              >
                <${IconTile} src=${current?.valid ? current.icon : null} alt=${tt('serverIcon.title')} />
                <div class="mcsh-sicon-drop__copy">
                  ${canUpload
                    ? busy === 'preview'
                      ? html`<p><${Icon} name="loader" size=${14} class="mcsh-spin-icon" /> ${tt('serverIcon.preparing')}</p>`
                      : html`<p>${tt('serverIcon.dropHere')} <button type="button" class="mcsh-jvm-link" disabled=${disabled} onClick=${pick}>${tt('serverIcon.chooseFile')}</button></p>`
                    : null}
                  <p class="mcsh-sicon-drop__hint">
                    ${savedRecently ? tt('serverIcon.restartNow') : canUpload ? tt('serverIcon.dropHint') : tt('serverIcon.restartHint')}
                  </p>
                </div>
                ${current?.present && canRemove && html`
                  <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-sicon-drop__remove" disabled=${disabled} onClick=${remove}>
                    <${Icon} name="trash" size=${14} /> ${busy === 'remove' ? tt('serverIcon.removing') : tt('serverIcon.remove')}
                  </button>
                `}
              </div>

              ${problem && html`
                <div class="mcsh-alert mcsh-alert--warn mcsh-alert--row mcsh-sicon-note">
                  <${Icon} name="alert-triangle" size=${16} />
                  <p>${problem}</p>
                  ${fixable && html`
                    <button
                      type="button"
                      class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                      disabled=${disabled}
                      onClick=${() => write(dataUriToFile(current.icon, 'server-icon-fix.png'), 'cover', 'serverIcon.fixed')}
                    >
                      ${busy === 'fix' ? tt('serverIcon.fixing') : tt('serverIcon.fixIt')}
                    </button>
                  `}
                </div>
              `}

              ${error && !pending && html`
                <div class="mcsh-set-cd-err">
                  <${Icon} name="alert-triangle" size=${16} />
                  <p>${error}</p>
                </div>
              `}

              ${canUpload && html`
                <input
                  ref=${inputRef}
                  type="file"
                  accept=${SERVER_ICON_ACCEPT}
                  hidden
                  onChange=${(e) => choose(e.target.files?.[0])}
                />
              `}
            </div>
          `}

      ${pending && html`
        <${IconDialog}
          pending=${pending}
          serverName=${serverName}
          busy=${busy}
          error=${error}
          tt=${tt}
          onFit=${(fit) => setPending({ ...pending, fit })}
          onSave=${() => write(pending.file, pending.fit, 'serverIcon.saved')}
          onPickAnother=${pick}
          onClose=${() => !busy && setPending(null)}
        />
      `}
      ${confirmModal}
  `;

  return html`
    <div id="server-icon" class="mcsh-field">
      <label class="mcsh-label">${tt('serverIcon.title')}</label>
      ${body}
      <p class=${loadError ? 'mcsh-hint mcsh-sicon-field__hint is-bad' : 'mcsh-hint mcsh-sicon-field__hint'}>${hint}</p>
    </div>
  `;
}
