/**
 * "Powered by modrinth.com · curseforge.com" under a marketplace grid: one
 * link per provider whose results are on the page (`lib/providers.js`).
 *
 * The class names are the caller's so each tab keeps the look it already
 * has; only the list of who to credit is shared.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { creditsFor } from '../lib/providers.js';

const html = htm.bind(h);

export function ProviderCredits({ items, fallback = null, className = 'mcsh-pl-credit', linkClass = 'mcsh-pl-credit-link' }) {
  const tt = useT('server');
  const credits = creditsFor(items, fallback);
  if (!credits.length) return null;
  return html`
    <p class=${className}>
      <span>${tt('serverSoftware.poweredBy')}</span>
      ${credits.map((provider, index) => html`
        <span key=${provider.host} class="mcsh-provider-credit">
          ${index > 0 && html`<span aria-hidden="true">·</span>`}
          <a class=${linkClass} href=${provider.href} target="_blank" rel="noopener noreferrer">
            ${provider.host}
            <${Icon} name="arrow-up-right" size=${12} />
          </a>
        </span>
      `)}
    </p>
  `;
}
