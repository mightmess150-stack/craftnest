/**
 * Password field and/or connected-provider buttons for step-up verification.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { OAUTH_PROVIDERS, providerIcon, providerLabel } from '../lib/oauth.js';
import { Spinner } from './ui.js';

const html = htm.bind(h);

function uniqueProviders(connections) {
  const seen = new Set();
  const out = [];
  for (const row of connections || []) {
    const id = String(row?.provider || '').toLowerCase();
    if (!id || seen.has(id)) continue;
    if (!OAUTH_PROVIDERS.some((p) => p.id === id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function ReauthFields({
  hasPassword = true,
  connections = [],
  password = '',
  onPassword,
  onOauth,
  busy = false,
  loading = false,
  passwordLabel,
  passwordPlaceholder,
  inputClass = 'mcsh-del-input',
}) {
  const t = useT('auth');
  const providers = uniqueProviders(connections);
  const showPassword = hasPassword !== false;
  const showOauth = providers.length > 0;

  if (loading) {
    return html`
      <div class="mcsh-reauth mcsh-reauth--boot">
        <${Spinner} size=${20} />
      </div>
    `;
  }

  if (!showPassword && !showOauth) {
    return html`<p class="mcsh-reauth-err">${t('reauth.noMethod')}</p>`;
  }

  return html`
    <div class="mcsh-reauth">
      ${showPassword
        && html`
          <label class="mcsh-reauth-field">
            <span>${passwordLabel || t('reauth.enterPassword')}</span>
            <input
              class=${inputClass}
              type="password"
              maxlength="4096"
              autocomplete="current-password"
              placeholder=${passwordPlaceholder || t('reauth.passwordPlaceholder')}
              value=${password}
              disabled=${busy}
              onInput=${(e) => onPassword?.(e.target.value)}
            />
          </label>
        `}
      ${showPassword && showOauth
        && html`
          <div class="mcsh-reauth-or"><span>${t('reauth.orConfirmWith')}</span></div>
        `}
      ${showOauth
        && html`
          <div class="mcsh-reauth-oauth">
            ${providers.map(
              (id) => html`
                <button
                  type="button"
                  key=${id}
                  class="mcsh-oauth__btn"
                  disabled=${busy}
                  onClick=${() => onOauth?.(id)}
                >
                  ${providerIcon(id, { size: 18 })}
                  <span>${t('reauth.confirmWith', { provider: providerLabel(id) })}</span>
                </button>
              `,
            )}
          </div>
        `}
    </div>
  `;
}
