/**
 * 404. Logo, the big green code, two ways out.
 *
 * Every string carries its English fallback because this is the one component
 * that reliably paints before its namespace exists. `boot()` mounts as soon as
 * the chrome namespaces land and loads the rest in the background without
 * re-rendering, and the router imports this statically rather than behind the
 * lazy `import()` that buys every other page enough time. Without the
 * fallbacks a 404 renders `notFound.code` and never recovers.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { DISCORD_URL } from './layout.js';

const html = htm.bind(h);

export function NotFound() {
  const t = useT('errors');
  return html`
    <div class="mcsh-notfound">
      <div class="mcsh-notfound__inner">
        <div class="mcsh-notfound__logo">
          <img src="/assets/images/logo.png" alt=${t('notFound.logoAlt', { defaultValue: 'MCServerHost Logo' })} />
        </div>
        <h1 class="mcsh-notfound__code">${t('notFound.code', { defaultValue: '404' })}</h1>
        <h2 class="mcsh-notfound__title">${t('notFound.title', { defaultValue: 'Page Not Found' })}</h2>
        <p class="mcsh-notfound__desc">
          ${t('notFound.description', {
            defaultValue: "The page you're looking for doesn't exist or has been moved.",
          })}
        </p>
        <div class="mcsh-notfound__actions">
          <a class="mcsh-nf-primary" href="/" onClick=${go('/')}>
            ${t('notFound.goHome', { defaultValue: 'Go Home' })}
          </a>
          <a class="mcsh-nf-secondary" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
            <img src="/assets/images/discord-80.webp" alt=${t('notFound.discordAlt', { defaultValue: 'Discord' })} width="20" height="20" />
            ${t('notFound.getHelpOnDiscord', { defaultValue: 'Get Help on Discord' })}
          </a>
        </div>
        <p class="mcsh-notfound__foot">
          ${t('notFound.needAssistance', {
            defaultValue: 'Need assistance? Our community is here to help!',
          })}
        </p>
      </div>
    </div>
  `;
}
