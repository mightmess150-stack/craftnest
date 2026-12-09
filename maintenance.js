/**
 * Maintenance mode: the whole storefront replaced by one page while the brand
 * has it switched on (`branding.maintenance.enabled`), with a countdown when
 * an end time is set and the Discord link for updates.
 *
 * Staff signed into the console still see the site, so the people doing the
 * maintenance can check their work; the router decides that, this only draws.
 * Strings carry English fallbacks like the 404 does: this can paint before the
 * `errors` namespace has landed.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { DISCORD_URL } from './layout.js';

const html = htm.bind(h);

function remaining(endsAt) {
  const end = new Date(endsAt).getTime();
  if (!Number.isFinite(end)) return null;
  const ms = end - Date.now();
  if (ms <= 0) return null;
  const total = Math.floor(ms / 1000);
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}

export function MaintenancePage({ maintenance }) {
  const t = useT('errors');
  const [left, setLeft] = useState(() => (maintenance?.ends_at ? remaining(maintenance.ends_at) : null));

  useEffect(() => {
    if (!maintenance?.ends_at) return undefined;
    const tick = () => setLeft(remaining(maintenance.ends_at));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [maintenance?.ends_at]);

  const message = (maintenance?.message || '').trim();
  const cells = left
    ? [
        ['days', left.days],
        ['hours', left.hours],
        ['minutes', left.minutes],
        ['seconds', left.seconds],
      ]
    : [];

  return html`
    <main class="mcsh-notfound mcsh-maint" data-maintenance="on">
      <div class="mcsh-notfound__inner">
        <div class="mcsh-notfound__logo">
          <img src="/assets/images/logo.png" alt=${t('notFound.logoAlt', { defaultValue: 'Logo' })} />
        </div>
        <h1 class="mcsh-notfound__title mcsh-maint__title">
          ${t('maintenance.title', { defaultValue: "We'll Be Right Back" })}
        </h1>
        <p class="mcsh-notfound__desc">
          ${message || t('maintenance.description', {
            defaultValue: 'The site is undergoing scheduled maintenance to improve your experience.',
          })}
        </p>
        ${left
          && html`
            <p class="mcsh-maint__lead">${t('maintenance.backIn', { defaultValue: "We'll be back in" })}</p>
            <div class="mcsh-maint__clock" role="timer" aria-live="off">
              ${cells.map(([key, value]) => html`
                <div class="mcsh-maint__cell" key=${key}>
                  <span class="mcsh-maint__num">${String(value).padStart(2, '0')}</span>
                  <span class="mcsh-maint__unit">${t(`maintenance.${key}`, { defaultValue: key })}</span>
                </div>
              `)}
            </div>
          `}
        <p class="mcsh-notfound__foot">${t('maintenance.updatesInfo', { defaultValue: 'For updates and information:' })}</p>
        <div class="mcsh-notfound__actions">
          <a class="mcsh-nf-secondary" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
            <img src="/assets/images/discord-80.webp" alt="Discord" width="20" height="20" />
            ${t('maintenance.joinDiscord', { defaultValue: 'Join our Discord Server' })}
          </a>
        </div>
        <p class="mcsh-notfound__foot">${t('maintenance.thankYou', { defaultValue: 'Thank you for your patience and understanding.' })}</p>
      </div>
    </main>
  `;
}

/** Whether this visitor should see the maintenance page for this path. */
export function maintenanceApplies(branding, path, { staff = false } = {}) {
  if (!branding?.maintenance?.enabled) return false;
  if (staff) return false;
  const p = String(path || '/');
  // Staff must be able to reach the console to switch it back off, and the
  // status page is the one thing a visitor wants during a maintenance window.
  if (p === '/staff' || p.startsWith('/staff/')) return false;
  if (p === '/status' || p.startsWith('/status/')) return false;
  return true;
}
