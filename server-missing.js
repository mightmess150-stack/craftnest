/**
 * Unknown or gone server. Live copy lives on `server.serverDetail`.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useT } from '../lib/i18n.js';

const html = htm.bind(h);

export function ServerMissing() {
  const tt = useT('server');
  return html`
    <div class="mcsh-slist">
      <div class="mcsh-slist-empty">
        <span class="mcsh-slist-empty__mark"><${Icon} name="server" size=${32} /></span>
        <h2>${tt('serverDetail.serverNotFound')}</h2>
        <p>${tt('serverDetail.serverNotFoundDescription')}</p>
        <a class="mcsh-slist__create" href="/servers" onClick=${go('/servers')}>
          ${tt('serverDetail.backToServers')}
        </a>
      </div>
    </div>
  `;
}
