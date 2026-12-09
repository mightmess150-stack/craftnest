/**
 * Site chrome: the navbar, the footer and the two shells.
 *
 * Structure and copy follow the original exactly: three links reading Home,
 * Create Server and Server List, then a Wallet button, a Servers dropdown, the
 * user menu whose first item is "Client Area", and the language switcher after
 * a divider. Every string comes from the `navigation` namespace rather than
 * being written here.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useLayoutEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { clearTokens, endSupportSession, isElevatedSession, isImpersonated, isLoggedIn, isFullAccessSession, setTokens, supportSessionCustomerId, supportSessionOrigin } from '../auth.js';
import { Icon } from '../lib/icons.js';
import { go, isActivePath } from '../lib/nav.js';
import {
  LOCALIZED_PAGES,
  NATIVE_NAMES,
  SUPPORTED_LANGUAGES,
  assetPrefix,
  currentLanguage,
  localizedPath,
  useT,
} from '../lib/i18n.js';
import { ensureStylesheet } from '../lib/stylesheets.js';
import { getCurrentPath, localeHref, navigate } from '../router.js';
import { isStaffLoggedIn, lastStaffPage, onStaffAuthStorageChange } from '../staff-auth.js';
import { AssistantLauncher } from './assistant-launcher.js';
import { CookieSettingsLink } from './consent-banner.js';
import { NewsletterForm } from './newsletter-form.js';
import { LanguageBanner } from './language-banner.js';
import { LanguageSwitcher } from './language-switcher.js';
import { CurrencyPicker } from './currency-picker.js';
import { DRAWER_MS, leavingClass, prefersReducedMotion, usePresence } from './presence.js';
import { Portal } from './portal.js';
import { useScrollLock } from './scroll-lock.js';
import { SkeletonRows } from './skeleton.js';
import { displayName } from '../lib/account.js';
import { ME } from '../lib/account-data.js';
import { useResource } from '../lib/panel-resource.js';
import { noticeParts } from '../lib/notice-text.js';
import { loadNotices, loadedNotices } from '../lib/notices.js';
import { addressLine, isBeingDeleted, serviceHref, serviceName } from '../lib/service-state.js';
import { useMyServers } from '../lib/use-services.js';
import { refreshServices } from '../lib/services-store.js';

const html = htm.bind(h);
const tn = useT('navigation');
const tc = useT('common');

export const DISCORD_URL = 'https://discord.gg/mcserverhost';

/**
 * The logo at the boot shell's own address, which carries the versioned
 * prefix: the navbar paints over the shell's copy without a second download.
 * Read on first render, since Node imports this module in the tests.
 */
let logo = null;
function logoSrc() {
  if (!logo) logo = `${assetPrefix()}/images/logo-128.webp`;
  return logo;
}

/**
 * The wallet drawer carries every payment rail (Stripe, PayPal, PayNow and the
 * crypto deposit flow), so it loads for signed-in visitors only, after the
 * page has painted. A Wallet press before it lands opens it once it does.
 * Its rules are in the whole stylesheet only, which a public page's own sheet
 * does not carry, so the whole sheet comes with it.
 */
const loadWalletDrawer = () => Promise.all([import('./wallet-drawer.js'), ensureStylesheet('app')])
  .then(([m]) => m);

function openWallet() {
  loadWalletDrawer().then((m) => m.openWallet()).catch(() => {});
}

function WalletDrawerWhenLoaded() {
  const [Drawer, setDrawer] = useState(null);
  useEffect(() => {
    let alive = true;
    loadWalletDrawer()
      .then((m) => alive && setDrawer(() => m.WalletDrawer))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return Drawer ? html`<${Drawer} />` : null;
}

/**
 * The Medal offer popup, for signed-in customers on every page. It asks the API
 * only once the page is idle, and only when the customer has not seen it for a
 * week (components/medal-popup.js), so a public page pays for the module and
 * nothing else.
 */
const loadMedalPopup = () => Promise.all([import('./medal-popup.js'), ensureStylesheet('app')])
  .then(([m]) => m);

function MedalPopupWhenLoaded({ path }) {
  const [Popup, setPopup] = useState(null);
  useEffect(() => {
    let alive = true;
    loadMedalPopup()
      .then((m) => alive && setPopup(() => m.MedalPopup))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return Popup ? html`<${Popup} path=${path} search=${location.search} />` : null;
}

const BAR_SLIDE_MS = 160;
let shellBefore = null;

/** Where each box of the shell is, noted just before a bar closes. */
function rememberShell() {
  const root = document.querySelector('.mcsh-shell');
  shellBefore = root ? new Map([...root.children].map((el) => [el, el.getBoundingClientRect().top])) : null;
}

/**
 * A bar that closes takes its height out of the page, and the header, the page
 * and the footer all move up by it. They slide from where they were to where
 * they are: the page is laid out once, in its final shape, and the move is a
 * translation, so nothing is reported as a layout shift (MineSMP's DESIGN.md,
 * section 10, rule 7). Runs in the commit that removed the bar.
 */
function glideShell() {
  const before = shellBefore;
  shellBefore = null;
  if (!before || prefersReducedMotion() || typeof Element.prototype.animate !== 'function') return;
  for (const [el, top] of before) {
    if (!el.isConnected) continue;
    const dy = top - el.getBoundingClientRect().top;
    if (Math.abs(dy) < 1) continue;
    el.animate(
      [{ translate: `0 ${dy}px` }, { translate: '0 0' }],
      { duration: BAR_SLIDE_MS, easing: 'cubic-bezier(.2, .7, .2, 1)' },
    );
  }
}

const BANNER_KEY = 'discord-banner-dismissed';

/** Sits above the navbar until dismissed, which is remembered. */
function DiscordBanner() {
  const t = useT('navigation');
  const [visible, setVisible] = useState(() => {
    try {
      return localStorage.getItem(BANNER_KEY) !== 'true';
    } catch {
      return true;
    }
  });

  useLayoutEffect(glideShell, [visible]);

  if (!visible) return null;

  return html`
    <div class="mcsh-banner">
      <div class="mcsh-banner__inner">
        <img src="/assets/images/discord-80.webp" alt="Discord" width="24" height="24" />
        <p>
          <span class="mcsh-banner__wide">${t('discordBanner.message')}</span>
          <span class="mcsh-banner__narrow">${t('discordBanner.messageMobile')}</span>
        </p>
        <a class="mcsh-banner__cta" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
          <span class="mcsh-banner__wide">${t('discordBanner.joinNow')}</span>
          <span class="mcsh-banner__narrow">${t('discordBanner.joinMobile')}</span>
        </a>
        <button
          type="button"
          class="mcsh-banner__close"
          aria-label=${t('discordBanner.dismiss')}
          onClick=${() => {
            rememberShell();
            try {
              localStorage.setItem(BANNER_KEY, 'true');
            } catch {
              /* In private mode the banner comes back next visit, which is fine. */
            }
            setVisible(false);
          }}
        >
          <${Icon} name="x" size=${18} />
        </button>
      </div>
    </div>
  `;
}

/**
 * The three links, in order. Labels resolve from `navigation`.
 *
 * The original marks a link current only on its exact path, and that is kept
 * for Home and Create Server. Community is a section: its guides, server list,
 * forum and member pages all live under `/community`. Its link stays current
 * anywhere beneath that path instead of going dark the moment somebody opens
 * Guides.
 */
function menuItems(t) {
  return [
    { label: t('navbar.home'), path: '/' },
    { label: t('navbar.createServer'), path: '/products' },
    { label: t('navbar.community'), path: '/community', section: true },
  ];
}

/** Whether a navbar link reads as current: by prefix for a section, exactly otherwise. */
function isCurrentItem(path, item) {
  return isActivePath(path, item.path, { exact: !item.section });
}

async function logout() {
  try {
    await api.post('auth/logout');
  } catch {
    // The local session is what matters; a failed revoke must not trap
    // somebody in a shell they are trying to leave.
  }
  clearTokens();
  navigate('/');
}

function serverName(service) {
  return serviceName(service);
}

function serverAddress(service) {
  return (
    service?.join_address
    || service?.resource?.detail?.join_address
    || service?.resource?.address
    || service?.config?.gameproxy_fqdn
    || ''
  );
}

function Avatar({ user, size }) {
  const px = `${size}px`;
  const src = user?.avatar_url || user?.profile_picture || '';
  if (src) {
    return html`
      <span class="mcsh-avatar" style=${`width:${px};height:${px}`}>
        <img src=${src} alt="" />
      </span>
    `;
  }
  return html`
    <span class="mcsh-avatar" style=${`width:${px};height:${px}`}>
      <${Icon} name="user" size=${Math.round(size * 0.5)} />
    </span>
  `;
}

/**
 * The dropdown's body.
 *
 * A skeleton until the first answer lands: "No servers yet" while the request
 * is still out tells a customer with four servers that they have none, and it
 * is the first thing they see after signing in.
 */
function ServersMenuBody({ t, servers, ready, onPick }) {
  if (!ready) {
    return html`
      <div class="mcsh-dd__list">
        <${SkeletonRows} rows=${2} height="2.75rem" panel=${false} />
      </div>
    `;
  }
  if (servers.length === 0) {
    return html`
      <div class="mcsh-dd__empty">
        <${Icon} name="gamepad-2" size=${32} />
        <span>${tn('navbar.noServersYet')}</span>
      </div>
    `;
  }
  return html`
    <${Fragment}>
      <div class="mcsh-dd__cap">
        <p class="mcsh-dd__label">${t('navbar.myServers')}</p>
      </div>
      <div class="mcsh-dd__list">
        ${servers.map((s) => {
          // Listed until it has gone, like on `/servers`, and just as closed.
          if (isBeingDeleted(s)) {
            return html`
              <div class="mcsh-dd__row is-inert" key=${s.id}>
                <span class="mcsh-dd__icon"><${Icon} name="trash" size=${16} /></span>
                <span class="mcsh-dd__copy">
                  <span class="mcsh-dd__name">${serverName(s)}</span>
                  <span class="mcsh-dd__addr">${addressLine(s, '', t).text}</span>
                </span>
              </div>
            `;
          }
          const href = serviceHref(s);
          return html`
            <a
              class="mcsh-dd__row"
              key=${s.id}
              href=${href}
              onClick=${(e) => {
                onPick();
                go(href)(e);
              }}
            >
              <span class="mcsh-dd__icon"><${Icon} name="server" size=${16} /></span>
              <span class="mcsh-dd__copy">
                <span class="mcsh-dd__name">${serverName(s)}</span>
                <span class="mcsh-dd__addr">
                  ${addressLine(s, serverAddress(s), t).text}
                </span>
              </span>
            </a>
          `;
        })}
      </div>
    <//>
  `;
}

/** Escape closes a menu that is open, wherever the focus is. */
function useEscapeToClose(open, close) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
}

function ServersDropdown({ t, servers, ready }) {
  const [open, setOpen] = useState(false);
  const menu = usePresence(open);
  useEscapeToClose(open, () => setOpen(false));
  return html`
    <div style="position:relative">
      <button
        type="button"
        class=${`mcsh-navbtn mcsh-navbtn--servers${open ? ' is-open' : ''}`}
        onClick=${() => {
          // Opening it is a request to be told what is true now, so ask again
          // rather than paint whatever the last poll left behind.
          if (!open) refreshServices();
          setOpen((v) => !v);
        }}
      >
        <${Icon} name="gamepad-2" size=${16} />
        <span>${t('navbar.servers')}</span>
        <span class="mcsh-navbtn__chev"><${Icon} name="chevron-down" size=${14} /></span>
      </button>
      ${menu.shown
        && html`
          <${Fragment}>
            <div class="mcsh-dd__scrim" onClick=${() => setOpen(false)}></div>
            <div class=${leavingClass('mcsh-dd mcsh-dd--servers', menu.leaving)}>
              <${ServersMenuBody}
                t=${t}
                servers=${servers}
                ready=${ready}
                onPick=${() => setOpen(false)}
              />
              <div class="mcsh-dd__foot">
                <a
                  href="/servers"
                  onClick=${(e) => {
                    setOpen(false);
                    go('/servers')(e);
                  }}
                  >${t('navbar.viewAllServers')}</a
                >
              </div>
            </div>
          <//>
        `}
    </div>
  `;
}

function UserMenu({ t }) {
  // The same answer the dashboard and the profile read, and the one boot waited
  // for, so the name is in the first paint and the button never changes width.
  const { data: user } = useResource(ME.key, ME.load, { words: () => '' });
  const [open, setOpen] = useState(false);
  const menu = usePresence(open);
  useEscapeToClose(open, () => setOpen(false));
  return html`
    <div style="position:relative">
      <button
        type="button"
        class=${`mcsh-navbtn${open ? ' is-open' : ''}`}
        onClick=${() => setOpen((v) => !v)}
      >
        <${Avatar} user=${user} size=${28} />
        <span class="mcsh-truncate" style="max-width:100px;color:#d1d5db">
          ${displayName(user) || t('navbar.account')}
        </span>
        <span class="mcsh-navbtn__chev"><${Icon} name="chevron-down" size=${14} /></span>
      </button>
      ${menu.shown
        && html`
          <${Fragment}>
            <div class="mcsh-dd__scrim" onClick=${() => setOpen(false)}></div>
            <div class=${leavingClass('mcsh-dd mcsh-dd--user', menu.leaving)}>
              <div class="mcsh-dd__head">
                <${Avatar} user=${user} size=${36} />
                <span style="min-width:0">
                  <span class="mcsh-dd__user" style="display:block">
                    ${displayName(user) || t('navbar.account')}
                  </span>
                  <span class="mcsh-dd__email" style="display:block">${user?.email || ''}</span>
                </span>
              </div>
              <a
                class="mcsh-dd__item"
                href="/account"
                onClick=${(e) => {
                  setOpen(false);
                  go('/account')(e);
                }}
              >
                <${Icon} name="settings" size=${16} />${t('navbar.accountSettings')}
              </a>
              <a
                class="mcsh-dd__item"
                href="/servers?tab=snapshots"
                onClick=${(e) => {
                  setOpen(false);
                  go('/servers?tab=snapshots')(e);
                }}
              >
                <${Icon} name="hard-drive" size=${16} />${t('navbar.snapshots')}
              </a>
              <a
                class="mcsh-dd__item"
                href="/support"
                onClick=${(e) => {
                  setOpen(false);
                  go('/support')(e);
                }}
              >
                <${Icon} name="life-buoy" size=${16} />${t('navbar.support')}
              </a>
              ${user?.staff_member && html`
                <a
                  class="mcsh-dd__item"
                  href="/staff"
                  onClick=${(e) => {
                    setOpen(false);
                    go('/staff')(e);
                  }}
                >
                  <${Icon} name="shield" size=${16} />${t('navbar.staffConsole')}
                </a>
              `}
              <button type="button" class="mcsh-dd__item mcsh-dd__item--danger" onClick=${logout}>
                <${Icon} name="log-out" size=${16} />${t('navbar.signOut')}
              </button>
            </div>
          <//>
        `}
    </div>
  `;
}

function MobileDrawer({ t, items, authed, servers, path, onClose, leaving }) {
  useScrollLock();
  return html`
    <${Portal}>
    <${Fragment}>
      <div class=${leavingClass('mcsh-drawer-scrim', leaving)} onClick=${onClose}></div>
      <nav class=${leavingClass('mcsh-drawer', leaving)}>
        <div class="mcsh-drawer__head">
          <a href="/" onClick=${(e) => { onClose(); go('/')(e); }}>
            <img src=${logoSrc()} alt=${t('logoAlt')} width="28" height="28" />
          </a>
          <button type="button" class="mcsh-burger" aria-label=${tc('actions.close')} onClick=${onClose}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>

        <div class="mcsh-drawer__body">
          ${items.map(
            (item) => html`
              <a
                href=${item.path}
                class=${isCurrentItem(path, item) ? 'is-active' : ''}
                onClick=${(e) => {
                  onClose();
                  go(item.path)(e);
                }}
                >${item.label}</a
              >
            `,
          )}

          ${authed
            && html`
              <div class="mcsh-drawer__sep"></div>
              <button type="button" onClick=${() => { onClose(); openWallet(); }}>
                <${Icon} name="wallet" size=${18} />${t('navbar.wallet')}
              </button>
              <a href="/servers?tab=snapshots" onClick=${(e) => { onClose(); go('/servers?tab=snapshots')(e); }}>
                <${Icon} name="hard-drive" size=${18} />${t('navbar.snapshots')}
              </a>
              <a href="/account" onClick=${(e) => { onClose(); go('/account')(e); }}>
                <${Icon} name="settings" size=${18} />${t('navbar.accountSettings')}
              </a>
              <a href="/support" onClick=${(e) => { onClose(); go('/support')(e); }}>
                <${Icon} name="life-buoy" size=${18} />${t('navbar.support')}
              </a>
              ${servers.length > 0
                && html`
                    <p class="mcsh-dd__label">${t('navbar.myServers')}</p>
                    ${servers.slice(0, 4).map((s) => {
                      const href = serviceHref(s);
                      return html`
                        <a
                          class="mcsh-drawer__server"
                          key=${s.id}
                          href=${href}
                          onClick=${(e) => { onClose(); go(href)(e); }}
                        >
                          <span class="mcsh-drawer__server-icon"><${Icon} name="server" size=${14} /></span>
                          <span class="mcsh-dd__copy">
                            <span class="mcsh-dd__name">${serverName(s)}</span>
                            <span class="mcsh-dd__addr">
                              ${addressLine(s, serverAddress(s), t).text}
                            </span>
                          </span>
                        </a>
                      `;
                    })}
                    ${servers.length > 4
                      && html`
                          <a href="/servers" onClick=${(e) => { onClose(); go('/servers')(e); }}>
                            ${t('navbar.viewAllCount', { count: servers.length })}
                          </a>
                        `}
                  `}
            `}
        </div>

        <div class="mcsh-drawer__foot">
          <${CurrencyPicker} variant="nav" sheet id="mcsh-drawer-currency" onClose=${onClose} />
          <${LanguageSwitcher} variant="mobile" onClose=${onClose} />
          ${authed
            ? html`
                <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--block" onClick=${logout}>
                  <${Icon} name="log-out" size=${18} />${t('navbar.signOut')}
                </button>
              `
            : html`
                <a
                  class="mcsh-btn mcsh-btn-ghost mcsh-btn--block"
                  href="/login"
                  onClick=${(e) => { onClose(); go('/login')(e); }}
                  >${t('navbar.login')}</a
                >
                <a
                  class="mcsh-btn mcsh-btn-accent mcsh-btn--block"
                  href="/signup"
                  onClick=${(e) => { onClose(); go('/signup')(e); }}
                  >${t('navbar.signUp')}</a
                >
              `}
        </div>
      </nav>
    <//>
    <//>
  `;
}

export function Navbar() {
  const t = useT('navigation');
  const [menuOpen, setMenuOpen] = useState(false);
  const drawer = usePresence(menuOpen, DRAWER_MS);
  const authed = isLoggedIn();
  const path = getCurrentPath();
  const items = menuItems(t);
  // The shared store, not a fetch of its own: the bar has to agree with
  // whatever `/servers` and the panel are showing at the same moment. It does
  // not drive the polling. Opening the dropdown refreshes the list, and there
  // is no point polling this endpoint while someone reads the pricing page.
  const { servers, ready } = useMyServers({ poll: false });

  return html`
    <${Fragment}>
      <nav class="mcsh-header">
        <div class="mcsh-header__wrap">
          <div class="mcsh-header__row">
            <div class="mcsh-header__left">
              <a class="mcsh-brand" href="/" onClick=${go('/')}>
                <img src=${logoSrc()} alt=${t('logoAlt')} width="32" height="32" />
              </a>
              <div class="mcsh-nav">
                ${items.map(
                  (item) => html`
                    <a
                      href=${item.path}
                      class=${isCurrentItem(path, item) ? 'is-active' : ''}
                      onClick=${go(item.path)}
                      >${item.label}</a
                    >
                  `,
                )}
              </div>
            </div>

            <div class="mcsh-header__actions">
              ${authed
                ? html`
                    <button type="button" class="mcsh-navbtn" onClick=${openWallet}>
                      <${Icon} name="wallet" size=${16} />
                      <span>${t('navbar.wallet')}</span>
                    </button>
                    <${ServersDropdown} t=${t} servers=${servers} ready=${ready} />
                    <span class="mcsh-header__sep"></span>
                    <${UserMenu} t=${t} />
                  `
                : html`
                    <a class="mcsh-login" href="/login" onClick=${go('/login')}>${t('navbar.login')}</a>
                    <a class="mcsh-signup" href="/signup" onClick=${go('/signup')}>${t('navbar.signUp')}</a>
                  `}
              <span class="mcsh-header__sep"></span>
              <${CurrencyPicker} variant="nav" id="mcsh-nav-currency" />
              <${LanguageSwitcher} />
            </div>

            <button
              type="button"
              class="mcsh-burger"
              aria-expanded=${menuOpen ? 'true' : 'false'}
              onClick=${() => setMenuOpen(!menuOpen)}
            >
              <span class="mcsh-sr-only">${t('navbar.openMainMenu')}</span>
              <${Icon} name=${drawer.shown ? 'x' : 'menu'} size=${20} />
            </button>
          </div>
        </div>
      </nav>

      ${drawer.shown
        && html`
          <${MobileDrawer}
            t=${t}
            items=${items}
            authed=${authed}
            servers=${servers}
            path=${path}
            leaving=${drawer.leaving}
            onClose=${() => setMenuOpen(false)}
          />
        `}
    <//>
  `;
}

const SOCIALS = [
  { href: DISCORD_URL, img: '/assets/images/discord-80.webp', alt: 'Discord' },
  { href: 'https://twitter.com/thefreehost', img: '/assets/images/x-48.webp', alt: 'X' },
  { href: 'https://www.tiktok.com/@mcserverhost', img: '/assets/images/tiktok-48.webp', alt: 'TikTok' },
];

/** The four columns, in the original's order. */
function footerColumns(t) {
  return [
    {
      heading: t('footer.sections.services'),
      links: [
        { label: t('footer.links.minecraftHosting'), href: '/products' },
        { label: t('footer.links.freeMinecraftHosting'), href: '/create-free-server' },
        { label: t('footer.links.accountArea'), href: '/account' },
        { label: t('footer.links.serverDashboard'), href: '/servers' },
      ],
    },
    {
      heading: t('footer.sections.community'),
      links: [
        { label: t('navbar.community'), href: '/community' },
        { label: t('footer.links.guides'), href: '/community/guides' },
        { label: t('footer.links.minecraftServerList'), href: '/community/servers' },
        { label: t('footer.links.members'), href: '/community/members' },
        { label: t('footer.links.serviceStatus'), href: '/status' },
        { label: t('footer.links.downloads'), href: '/downloads' },
      ],
    },
    {
      heading: t('footer.sections.company'),
      links: [
        { label: t('footer.links.careers'), href: '/careers' },
        { label: t('footer.links.support'), href: '/support' },
        { label: t('footer.links.contactUs'), href: '/contact' },
        { label: t('footer.links.paynowTos'), href: 'https://paynow.gg/terms-of-use', external: true },
      ],
    },
    {
      heading: t('footer.sections.legal'),
      links: [
        { label: t('footer.links.termsOfService'), href: '/tos' },
        { label: t('footer.links.privacyPolicy'), href: '/privacy' },
        { label: t('footer.links.refundPolicy'), href: '/refund-policy' },
      ],
    },
  ];
}

/**
 * Every language as a link to the page the visitor is on (the home page of
 * each language on a page with one address), so the copies link to each other
 * in the page itself and not only in the head.
 */
function FooterLanguages({ t }) {
  const current = currentLanguage();
  const path = getCurrentPath().replace(/\/+$/, '') || '/';
  const hasCopies = LOCALIZED_PAGES.includes(path);
  return html`
    <div class="mcsh-footer__langs">
      <h3>${t('footer.languages')}</h3>
      <ul>
        ${SUPPORTED_LANGUAGES.map(
          (code) => html`
            <li key=${code}>
              <a
                href=${hasCopies ? localeHref(code) : localizedPath('/', code)}
                hreflang=${code}
                lang=${code}
                class=${code === current ? 'is-active' : ''}
                aria-current=${code === current ? 'true' : undefined}
              >${NATIVE_NAMES[code]}</a>
            </li>
          `,
        )}
      </ul>
    </div>
  `;
}

export function Footer() {
  const t = useT('navigation');
  const year = new Date().getFullYear();
  const columns = footerColumns(t);

  return html`
    <footer class="mcsh-footer">
      <div class="mcsh-footer__wrap">
        <div class="mcsh-footer__top">
          <div>
            <a class="mcsh-footer__brand" href="/" onClick=${go('/')}>
              <img src=${logoSrc()} alt="" width="28" height="28" />
              <span translate="no">MCServerHost</span>
            </a>
            <p class="mcsh-footer__tag">${t('footer.tagline')}</p>
            <div class="mcsh-footer__social">
              ${SOCIALS.map(
                (s) => html`
                  <a href=${s.href} target="_blank" rel="noopener" aria-label=${s.alt}>
                    <img src=${s.img} alt=${s.alt} width="16" height="16" />
                  </a>
                `,
              )}
            </div>
          </div>

          <div class="mcsh-footer__cols">
            ${columns.map(
              (col) => html`
                <div>
                  <h3>${col.heading}</h3>
                  <ul>
                    ${col.links.map(
                      (link) => html`
                        <li>
                          ${link.external
                            ? html`<a href=${link.href} target="_blank" rel="noopener">${link.label}</a>`
                            : html`<a href=${link.href} onClick=${go(link.href)}>${link.label}</a>`}
                        </li>
                      `,
                    )}
                  </ul>
                </div>
              `,
            )}
          </div>
        </div>
      </div>

      <div class="mcsh-footer__wrap">
        <${FooterLanguages} t=${t} />
      </div>

      <div class="mcsh-footer__wrap">
        <${NewsletterForm} />
      </div>

      <div class="mcsh-footer__bottom">
        <div class="mcsh-footer__wrap">
          <div class="mcsh-footer__bottom-inner">
            <div class="mcsh-footer__legal">
              <span>© ${year} Coritan LLC</span>
              <span aria-hidden="true">·</span>
              <span>382 NE 191st St #423171, Miami, FL 33179, US</span>
              <span aria-hidden="true">·</span>
              <span>${t('footer.tradingName')}</span>
            </div>
            <div class="mcsh-footer__bottom-links">
              <a href="/tos" onClick=${go('/tos')}>${t('footer.links.termsOfService')}</a>
              <a href="/privacy" onClick=${go('/privacy')}>${t('footer.links.privacyPolicy')}</a>
              <${CookieSettingsLink} />
            </div>
          </div>
        </div>
      </div>
    </footer>
  `;
}

/**
 * A support session, said loudly.
 *
 * The original has no such bar. Coritan can hand an admin a read-only session,
 * and the refusals need explaining. It sits above everything, so it cannot be
 * missed.
 */
function SupportSessionBar() {
  const { data: me } = useResource(ME.key, ME.load, { words: () => '' });
  const email = me?.email || '';

  const full = isFullAccessSession();
  const elevated = !full && isElevatedSession();
  const suffix = full ? 'Full' : elevated ? 'Elevated' : '';
  return html`
    <div class=${`mcsh-support-bar${full ? ' mcsh-support-bar--full' : elevated ? ' mcsh-support-bar--elevated' : ''}`} role="status">
      <strong>${tn(`supportSession.title${suffix}`)}</strong>
      <span>${tn(`supportSession.body${suffix}`, { email: email || tn('supportSession.thisCustomer') })}</span>
      <button type="button" onClick=${endSupportSessionAndReturn}>${tn('supportSession.endSession')}</button>
    </div>
  `;
}

/**
 * Ending a support session is not signing out. The support token is revoked,
 * the member's own storefront session goes back where it was (or a fresh one
 * is minted from the console when they had none), and the console reopens on
 * the customer the session was for.
 */
async function endSupportSessionAndReturn() {
  const customerId = supportSessionCustomerId();
  const origin = supportSessionOrigin();
  try {
    await api.post('auth/logout');
  } catch {
    // The token expires on its own within the half hour; leaving matters more.
  }
  const restored = endSupportSession();
  // Opened from the admin console or the coritan.com dashboard: that console
  // is still open in its own tab, so the session ends here, on the storefront.
  if (origin !== 'staff') {
    navigate('/');
    return;
  }
  if (!restored) {
    try {
      const { isStaffLoggedIn } = await import('../staff-auth.js');
      if (isStaffLoggedIn()) {
        const { staffApi } = await import('../staff-api.js');
        const session = await staffApi.post('staff/auth/customer-session');
        if (session?.access_token) setTokens(session.access_token, session.refresh_token || null, { newSession: true });
      }
    } catch {
      // No storefront session of their own, then; the console still works.
    }
  }
  navigate(customerId ? `/staff/customers/${customerId}` : '/staff');
}

const STAFF_BAR_HIDDEN_KEY = '_mcsh_staffbar_hidden';

function staffBarHidden() {
  try {
    return sessionStorage.getItem(STAFF_BAR_HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * A staff member browsing the storefront as themselves (outside a support
 * session) gets a slim bar with the way back to the console, landing on the
 * page they left. Hidden, it shrinks to a corner pill for the session, so the
 * page can be seen as a customer sees it without losing the way back. A
 * support session has its own bar and its own way back, so this one stays
 * out of its way.
 */
function StaffReturnBar() {
  const [staff, setStaff] = useState(isStaffLoggedIn);
  const [hidden, setHidden] = useState(staffBarHidden);
  const [me, setMe] = useState(null);

  useEffect(() => onStaffAuthStorageChange({
    onLogout: () => setStaff(false),
    onLogin: () => setStaff(true),
  }), []);

  // The member's name, from the console's own cache. It loads only for staff,
  // so a customer never fetches the staff modules.
  useEffect(() => {
    if (!staff) return undefined;
    let alive = true;
    import('../lib/staff-view.js')
      .then((m) => m.fetchMe())
      .then((data) => {
        if (!alive) return;
        if (data) setMe(data);
        // An expired console session was cleared on the way: no bar, then.
        if (!isStaffLoggedIn()) setStaff(false);
      })
      .catch(() => alive && setStaff(isStaffLoggedIn()));
    return () => {
      alive = false;
    };
  }, [staff]);

  if (!staff) return null;
  const back = lastStaffPage();
  const hide = () => {
    try {
      sessionStorage.setItem(STAFF_BAR_HIDDEN_KEY, '1');
    } catch {
      /* ignore */
    }
    setHidden(true);
  };

  if (hidden) {
    return html`
      <a class="mcsh-staffback__pill" href=${back} onClick=${go(back)} title=${tn('staffBar.back')}>
        <${Icon} name="shield" size=${13} />${tn('staffBar.pill')}
      </a>
    `;
  }
  return html`
    <div class="mcsh-staffback" role="status">
      <span class="mcsh-staff-mark">${tn('staffBar.title')}</span>
      <span class="mcsh-staffback__text">${me?.name ? tn('staffBar.bodyNamed', { name: me.name }) : tn('staffBar.body')}</span>
      <a class="mcsh-staffback__back" href=${back} onClick=${go(back)}>
        <${Icon} name="arrow-left" size=${14} />${tn('staffBar.back')}
      </a>
      <button type="button" class="mcsh-staffback__hide" onClick=${hide} title=${tn('staffBar.hide')} aria-label=${tn('staffBar.hide')}>
        <${Icon} name="x" size=${14} />
      </button>
    </div>
  `;
}

const NOTICE_DISMISSED_KEY = '_mcsh_notices_dismissed';

function dismissedNotices() {
  try {
    const raw = sessionStorage.getItem(NOTICE_DISMISSED_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

/**
 * What the brand's staff want every customer to see right now: a planned
 * maintenance, an incident under way, an announcement. Signed-in customers
 * get the ones for their audience; visitors get the ones for everyone. Each
 * bar can be closed for the session; a resolved incident goes on its own.
 */
function NoticeBar() {
  const tc = useT('common');
  const [notices, setNotices] = useState(() => loadedNotices() || []);
  const [dismissed, setDismissed] = useState(dismissedNotices);
  // Boot waits a short while for the notices, so they are in the first paint.
  // One that comes later is drawn over the bottom of the page: put above the
  // header it would push everything the visitor is reading down.
  const [late, setLate] = useState(false);
  const [early] = useState(() => loadedNotices() !== null);

  useEffect(() => {
    let alive = true;
    loadNotices().then((list) => {
      if (!alive) return;
      if (!early && list.length) setLate(true);
      setNotices(list);
    });
    return () => {
      alive = false;
    };
  }, []);

  const shown = notices.filter((n) => !dismissed.has(n.id)).slice(0, 2);
  useLayoutEffect(glideShell, [shown.length]);
  if (!shown.length) return null;

  const dismiss = (id) => {
    if (!late) rememberShell();
    const next = new Set(dismissed);
    next.add(id);
    setDismissed(next);
    try {
      sessionStorage.setItem(NOTICE_DISMISSED_KEY, JSON.stringify([...next]));
    } catch {
      /* private mode */
    }
  };

  const bodyParts = (body) => noticeParts(body).map((part) => {
    if (!part.href) return part.text;
    const url = new URL(part.href);
    const here = url.origin === window.location.origin;
    return html`<a href=${part.href} onClick=${here ? go(url.pathname + url.search + url.hash) : undefined}>${part.text}</a>`;
  });

  const bars = shown.map((n) => html`
    <div key=${n.id} class=${`mcsh-notice-bar mcsh-notice-bar--${n.kind || 'info'}`} role="status">
      <${Icon} name=${n.kind === 'incident' ? 'alert-triangle' : n.kind === 'maintenance' ? 'wrench' : 'megaphone'} size=${16} />
      <p><strong>${n.title}</strong>${n.body ? html` <span>${bodyParts(n.body)}</span>` : ''}</p>
      ${(n.kind === 'incident' || n.kind === 'maintenance') && html`<a class="mcsh-notice-bar__link" href="/status" onClick=${go('/status')}>${tc('systemStatus.title')}</a>`}
      <button type="button" class="mcsh-notice-bar__close" aria-label=${tc('actions.close')} onClick=${() => dismiss(n.id)}>
        <${Icon} name="x" size=${14} />
      </button>
    </div>
  `);
  return late ? html`<div class="mcsh-notice-late">${bars}</div>` : bars;
}

/**
 * Every page sits in this, in the original's order: the support banner where
 * the original has its impersonation banner, then the brand's notices, the
 * Discord banner, the navbar, the page, the footer, and the wallet drawer and
 * the Medal offer for signed-in visitors.
 */
export function MainLayout({ children }) {
  return html`
    <div class="mcsh-shell">
      ${isImpersonated() ? html`<${SupportSessionBar} />` : html`<${StaffReturnBar} />`}
      <${NoticeBar} />
      <${LanguageBanner} path=${getCurrentPath()} hrefFor=${localeHref} />
      <${DiscordBanner} />
      <${Navbar} />
      <main class="mcsh-main">${children}</main>
      <${Footer} />
      ${isLoggedIn() && html`<${WalletDrawerWhenLoaded} />`}
      ${isLoggedIn() && !isImpersonated() && html`<${MedalPopupWhenLoaded} path=${getCurrentPath()} />`}
      ${!isImpersonated() && html`<${AssistantLauncher} />`}
    </div>
  `;
}

export { logout, menuItems, footerColumns, SOCIALS };
