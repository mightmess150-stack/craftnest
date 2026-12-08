/**
 * Advanced Settings (`?tab=advanced`), the last entry in the panel sidebar.
 *
 * One tabbed page for everything about how the server is named and reached.
 * It replaces two sidebar tabs that split that between them and repeated
 * each other: Server Settings (display name, subdomain, custom domain) and
 * Network Settings (the same hostname again, the floating IP, the ports).
 *
 * The tabs are the questions a player arrives with, one each:
 *
 *   General        what is it called, what do players type, whether Bedrock
 *                  players can type it too, whether players on other
 *                  Minecraft versions can join, the picture beside it in the
 *                  server list, how much memory the JVM gets, which flags
 *                  it boots with, and the one-shot safe-mode start, all in
 *                  one settings list
 *   Custom domain  point my own domain at it
 *   Networking     give it an address of its own, open another port. The
 *                  tab reads "Ports and networking", so a customer who looks
 *                  for where to add a port finds the word
 *
 * Each tab is one column, so nothing sits beside something taller than
 * itself. The active tab rides in the address (`&view=network`), so a guide
 * can link straight to it and Back returns to the tab you left. Old links
 * keep answering: `?tab=network`, `&view=ip` and `&view=ports` all open
 * Networking, `?tab=listing` opens General.
 *
 * Cards come from the two files the old tabs left behind: `server-settings.js`
 * for General and Custom domain, `server-network.js` for Networking and the
 * allocations hook they share; the Bedrock crossplay row under the address is
 * `server-advanced-bedrock.js`, the cross-version row under it (ViaVersion
 * and ViaBackwards) is `server-advanced-via.js`. The server icon lives in the
 * dashboard's Server Display panel (`components/server-icon-field.js`). The
 * allocations are loaded once, here, so the address row's ip:port fallback,
 * the IP pane's "players join" line and the port rows all read the same list. The Bedrock row reloads them
 * when it gives Geyser a port or hands one back.
 *
 * Every plan gets the same tabs, the free one included. The network tabs
 * used to be an upgrade lock on a free server, on the grounds that its
 * ip:port is shared infrastructure; that kept free customers from even
 * seeing their ports, let alone adding the second one their plan includes.
 * The lock is gone, and the plan's own limits do the gating: the Ports pane
 * reads them from the allocations payload. A subuser gets the tabs their
 * permissions cover: General with the address read-only and, with
 * `startup.read`, the Java rows (editable with `startup.update`); with
 * `allocation.read`, Networking with the ports alone. Renaming, the
 * subdomain, the custom domain and the floating IP belong to the owner. The
 * IP is bought and billed on the owner's account, so a subuser's own address
 * list has no business here.
 */
import { Fragment, h } from '../vendor/preact.mjs';
import { useEffect, useRef } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { allows } from '../lib/subusers.js';
import { useGlide } from '../lib/panel-glide.js';
import { useSoftwareContext } from '../lib/software-context.js';
import { Spinner } from '../components/ui.js';
import { showToast } from '../components/toast.js';
import { CustomDomainCard, DisplayNameRow, ServerAddressRow, ServerNodeRow } from './server-settings.js';
import { NetworkSections, useAllocations } from './server-network.js';
import { JavaRows, SafeModeRow, useJvmSettings } from './server-advanced-java.js';
import { BedrockRow } from './server-advanced-bedrock.js';
import { ViaRow } from './server-advanced-via.js';

const html = htm.bind(h);

export const DEFAULT_VIEW = 'general';

/**
 * Where an old link lands. Network Settings opened on the address and the
 * IP; Server Settings and its older `config` alias on the name.
 */
const ENTRY_VIEWS = { network: 'network', listing: 'general', config: 'general' };

/** The two network views that used to be tabs of their own are one now. */
const VIEW_ALIASES = { ip: 'network', ports: 'network' };

/** The tab's address: the default view keeps the short form. */
export function advancedHref(uuid, view) {
  const base = `/servers/${uuid}?tab=advanced`;
  return view && view !== DEFAULT_VIEW ? `${base}&view=${view}` : base;
}

/** The tabs this visitor gets, in order. `key` is the `&view=` value. */
export function advancedTabs({ isOwner, canSeePorts }, tt) {
  return [
    { key: 'general', icon: 'sliders', label: tt('advanced.tabGeneral') },
    isOwner && { key: 'domain', icon: 'link', label: tt('advanced.tabDomain') },
    (isOwner || canSeePorts) && { key: 'network', icon: 'network', label: tt('advanced.tabNetwork') },
  ].filter(Boolean);
}

/**
 * Which tab to show for what the address asks. An old alias picks its
 * landing; a view this visitor does not have falls to the first they do.
 */
export function resolveView(tabs, requested, entry) {
  const keys = tabs.map((t) => t.key);
  const asked = requested || ENTRY_VIEWS[entry] || DEFAULT_VIEW;
  const wanted = VIEW_ALIASES[asked] || asked;
  if (keys.includes(wanted)) return wanted;
  return keys[0] || DEFAULT_VIEW;
}

/**
 * The rows of General that wait on the server (crossplay, cross-version play,
 * the Java settings, safe mode), drawn in their own sizes until the
 * answers are in. They are drawn together, once, so none is put in above
 * another that is already on screen.
 */
const WAIT_ROWS = ['bedrock', 'via', 'heap', 'java', 'flags', 'safe'];

function GeneralWait() {
  return html`
    <${Fragment}>
      ${WAIT_ROWS.map((row) => html`
        <div key=${row} class="mcsh-adv-item mcsh-adv-wait" data-row=${row} aria-hidden="true">
          <div class="mcsh-skel mcsh-adv-wait__copy"></div>
          <div class="mcsh-skel mcsh-adv-wait__ctrl"></div>
        </div>
      `)}
    <//>
  `;
}

function TabStrip({ uuid, tabs, view, label }) {
  const navRef = useRef(null);

  // On a phone the strip scrolls sideways; a tab opened from a link would
  // otherwise sit lit but out of sight past the right edge.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || nav.scrollWidth - nav.clientWidth <= 2) return;
    nav.querySelector('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [view]);

  return html`
    <nav class="mcsh-adv-tabs" role="tablist" aria-label=${label} ref=${navRef}>
      ${tabs.map((tab) => {
        const href = advancedHref(uuid, tab.key);
        const active = tab.key === view;
        return html`
          <a
            key=${tab.key}
            role="tab"
            href=${href}
            aria-selected=${active ? 'true' : 'false'}
            class=${active ? 'is-active' : ''}
            onClick=${go(href)}
          >
            <${Icon} name=${tab.icon} size=${15} />
            <span>${tab.label}</span>
          </a>
        `;
      })}
    </nav>
  `;
}

export function AdvancedTab({ uuid, server, onChanged, view: requested, entry, onSoftware, status = '', onPower }) {
  const tt = useT('server');
  const isOwner = server?.is_owner !== false;
  const canSeePorts = isOwner || allows(server, 'allocation.read');
  const canSeeJava = isOwner || allows(server, 'startup.read');
  // The allocations load for anyone who may see the ports, whatever the plan.
  const alloc = useAllocations(uuid, { enabled: Boolean(uuid) && Boolean(server) && canSeePorts });
  // The heap and flags load for anyone who may see the Java rows; they sit on
  // the General view, so nothing else on the page waits on them.
  const jvm = useJvmSettings(uuid, { enabled: Boolean(uuid) && Boolean(server) && canSeeJava });
  // The crossplay and cross-version rows read the software context, and safe
  // mode reads it again. It is read here as well, only to know when General
  // can draw every row.
  const context = useSoftwareContext(uuid);
  const generalReady = Boolean(context.data || context.error) && (!canSeeJava || !jvm.loading);
  // Pressing a switch, a slider or a link in this page reveals things that have
  // no slot of their own (a Save bar, the flag list, a form): they slide in.
  useGlide({ root: '.mcsh-adv' });

  if (!server) {
    return html`<div class="mcsh-adv mcsh-adv--loading"><${Spinner} /></div>`;
  }

  const tabs = advancedTabs({ isOwner, canSeePorts }, tt);
  const view = resolveView(tabs, requested, entry);
  const rows = Array.isArray(alloc.items) ? alloc.items : [];
  const primary = rows.find((r) => r.is_primary) || rows[0] || null;

  return html`
    <div class="mcsh-adv">
      <div class="mcsh-set-head mcsh-adv-head">
        <span class="mcsh-set-mark"><${Icon} name="settings" size=${20} /></span>
        <div>
          <h1 class="mcsh-h4">${tt('advanced.title')}</h1>
          <p class="mcsh-muted mcsh-sm">${tt('advanced.subtitle')}</p>
        </div>
      </div>

      ${tabs.length > 1 && html`<${TabStrip} uuid=${uuid} tabs=${tabs} view=${view} label=${tt('advanced.title')} />`}

      <div class="mcsh-adv-pane" role="tabpanel">
        ${view === 'general' && html`
          <div class="mcsh-adv-list">
            ${allows(server, 'settings.rename') && html`<${DisplayNameRow} uuid=${uuid} server=${server} onSaved=${onChanged} />`}
            <${ServerAddressRow}
              uuid=${uuid}
              server=${server}
              fallbackAddress=${primary?.address || ''}
              onSaved=${onChanged}
            />
            <${ServerNodeRow} server=${server} />
            ${generalReady
              ? html`
                <${BedrockRow} uuid=${uuid} server=${server} onChanged=${alloc.reload} onSoftware=${onSoftware} />
                <${ViaRow} uuid=${uuid} server=${server} onSoftware=${onSoftware} />
                ${canSeeJava && html`<${JavaRows} uuid=${uuid} server=${server} jvm=${jvm} />`}
                ${canSeeJava && html`<${SafeModeRow} uuid=${uuid} status=${status} onPower=${onPower} />`}
              `
              : html`<${GeneralWait} />`}
          </div>
        `}

        ${view === 'domain' && html`
          <${CustomDomainCard} bare uuid=${uuid} server=${server} onToast=${(message) => showToast(message, 'ok')} />
        `}

        ${view === 'network' && html`
          <div class="mcsh-adv-stack">
            <${NetworkSections}
              uuid=${uuid}
              server=${server}
              alloc=${alloc}
              onChanged=${onChanged}
              onPower=${onPower}
              view=${isOwner ? 'network' : 'ports'}
            />
          </div>
        `}
      </div>
    </div>
  `;
}
