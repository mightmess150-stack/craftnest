/**
 * "This is a new account", over an empty server list.
 *
 * Signing in with Google or Discord under an email we had no account for
 * creates one. A player who signed in another way before lands in this empty
 * account and thinks their server is gone (tickets 2383, 2384, 2187). The API
 * sets `new_account_notice` on `auth/me` while such an account has no services
 * and the notice is not dismissed; this says where their servers are.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { useT } from '../lib/i18n.js';
import { Alert } from './ui.js';

const html = htm.bind(h);

const PROVIDER_NAMES = { google: 'Google', discord: 'Discord' };

export function NewAccountNotice() {
  const t = useT();
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    let live = true;
    api.get('auth/me')
      .then((me) => { if (live) setNotice(me?.new_account_notice || null); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  if (!notice) return null;
  const provider = PROVIDER_NAMES[notice.provider] || notice.provider || 'Google';
  const dismiss = () => {
    setNotice(null);
    api.post('auth/me/new-account-notice/dismiss').catch(() => {});
  };
  return html`
    <${Alert} tone="info">
      <strong>${t('servers.newAccountTitle')}</strong>
      <p>${t('servers.newAccountBody', { provider })}</p>
      <button type="button" class="mcsh-btn mcsh-btn--ghost mcsh-btn--sm" onClick=${dismiss}>
        ${t('servers.newAccountDismiss')}
      </button>
    <//>
  `;
}
