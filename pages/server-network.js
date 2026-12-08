/**
 * The network half of Advanced Settings: its Floating IP and Ports tabs
 * (which `server-advanced.js` shows one at a time), plus the allocations hook
 * the whole page reads.
 *
 * Every plan gets both tabs, the free one included. A free server's ports
 * are on its node's shared address and the plan caps them at two, but they
 * are still the customer's to see, copy, add and remove; what the plan
 * withholds is expressed by the allocations payload (`allocation_limit`) and
 * the `extra_allocations` entitlement, not by hiding the tabs. General and
 * Custom domain are how a free server is usually reached and stay whatever
 * the plan.
 *
 * The Floating IP pane, and a Ports pane of rows with inline copy / primary
 * / remove. The IP pane holds the whole lifecycle in one place, so nothing
 * about the address needs the account area: attach one you own, move one over
 * from another server, order a new one that lands here by itself, set reverse
 * DNS, detach. The IP pane has no title of its own. The Ports pane is headed
 * "Ports", so a customer who came to add a port sees the word on the card
 * as well as on the tab ("Ports and networking"). The hostname and its
 * subdomain are the General tab's address row (`server-settings.js`), not
 * this file's.
 *
 * The address is the customer's own, so the game's default ports (25565 for
 * Java, 19132 for Bedrock) open on it the moment it attaches, and the
 * server's own default becomes the primary (the one players type). Any other
 * port in the unprivileged range can be added on it; those rows say "On your
 * IP" and go with the address on detach. Node-range ports keep publishing on
 * the float too, and are what the server falls back to when it leaves.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { hostPort } from '../lib/format.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { go } from '../lib/nav.js';
import { upgradeHref } from '../lib/upgrade-intent.js';
import { isFreeServer, sendServerPower } from '../lib/server-power.js';
import { useResource } from '../lib/panel-resource.js';
import { allows } from '../lib/subusers.js';
import { OverlayClose, leavingClass, useOverlay } from '../components/presence.js';
import { Portal } from '../components/portal.js';
import { Select } from '../components/select.js';
import { Spinner, useConfirm } from '../components/ui.js';
import { showToast } from '../components/toast.js';
import {
  allocationCap,
  allocationRequestRequired,
  allocationsUsed,
  asAllocationList,
  canCreateAllocation,
  canDeleteAllocation,
  canUpdateAllocation,
  dedicatedPortProblem,
  defaultPortEdition,
  escapeHtml,
  gameDefaultPort,
  isLimitError,
  isRestartRequiredError,
  joinTarget,
  publishNoticeKey,
  releaseNoticeKey,
} from '../lib/network.js';
import { ipCountryCode, ipRegionCode } from '../lib/locations.js';
import { IPS, networkingApi } from '../lib/networking-api.js';
import { withActionLock } from '../lib/ip-order-session.js';
import { IpOrderForm, LocationFlag } from './ips.js';

const html = htm.bind(h);

/** Location line for an IP row: geo label, falling back to the pool slug. */
function ipWhere(ip) {
  return ip?.geo_label || ip?.pool_name || ip?.pool_slug || '';
}

/** "IPv4" / "IPv6" from the inventory row, defaulting to v4. */
function ipVersionLabel(ip) {
  const raw = String(ip?.version || '').toLowerCase();
  if (raw.includes('6')) return 'IPv6';
  return 'IPv4';
}

/**
 * Where an address is, in full: its country's flag, the city and country, the
 * pool's region code when the label does not already say it, and the address
 * family with its prefix. `expanded` is the hero; rows get flag and label.
 */
export function IpLocation({ ip, t, expanded = false }) {
  const where = ipWhere(ip);
  const code = ipCountryCode(ip);
  const region = expanded ? ipRegionCode(ip) : '';
  const bits = String(ip?.address || '').includes(':') ? 128 : 32;
  const prefix = Number(ip?.prefix_len) || bits;
  const single = prefix === bits;
  return html`
    <span class=${expanded ? 'mcsh-fip-where mcsh-fip-where--full' : 'mcsh-fip-where'}>
      <${LocationFlag} code=${code} pool=${ip} size=${expanded ? 14 : 12} />
      ${where && html`<span class="mcsh-fip-where-label">${where}</span>`}
      ${region && html`<span class="mcsh-fip-where-region" title=${t('ips.locationRegion')}>${region}</span>`}
      ${expanded && html`
        <span class="mcsh-ips-dot" aria-hidden="true"></span>
        <span class="mcsh-fip-where-family">${ipVersionLabel(ip)}</span>
        <span class="mcsh-fip-where-prefix">/${prefix}</span>
        <span class="mcsh-fip-where-note">
          ${single ? t('ips.singleAddress') : bits === 32 ? t('ips.addressCount', { count: 2 ** (32 - prefix) }) : null}
        </span>
      `}
    </span>
  `;
}

/**
 * The host-side delivery state of an attachment, as a pill key. Rows written
 * before the column existed carry null and are live: the address was placed
 * synchronously on attach then as now, only the bookkeeping is newer.
 */
export function deliveryState(ip) {
  const raw = String(ip?.host_state || '').toLowerCase();
  if (!raw || raw === 'delivered') return 'live';
  if (raw === 'failed') return 'failed';
  if (raw === 'removing') return 'removing';
  return 'pending';
}

/**
 * What a player types once the float is attached: the address alone when the
 * primary sits on the game's own default port, else address:port.
 */
export function playerJoinAddress(publishIp, items, game = null) {
  const target = joinTarget(publishIp, items, game);
  return target ? target.address : '';
}

function DeliveryPill({ state, t }) {
  const label = {
    live: t('ips.deliveryLive'),
    pending: t('ips.deliveryPending'),
    failed: t('ips.deliveryFailed'),
    removing: t('ips.deliveryRemoving'),
  }[state] || t('ips.deliveryLive');
  return html`<span class=${`mcsh-fip-state is-${state}`}>${label}</span>`;
}

/** The note under the default port: which edition it serves, or what players must add. */
function defaultPortNote(row, game, t) {
  if (!row) return t('ips.defaultPortUnset');
  const port = Number(row.effective_port || row.port);
  const edition = defaultPortEdition(port);
  const serverDefault = gameDefaultPort(game);
  if (edition === 'java') {
    return port === serverDefault ? t('ips.defaultPortJava') : t('ips.defaultPortJavaOther');
  }
  if (edition === 'bedrock') {
    return port === serverDefault ? t('ips.defaultPortBedrock') : t('ips.defaultPortBedrockOther');
  }
  if (!row.dedicated) return t('ips.defaultPortNodeNote', { port });
  return t('ips.defaultPortCustomNote', { port });
}

/** A short label for a port's role in the default-port picker. */
function portRoleHint(row, tt) {
  if (row.managed) return tt('network.managedByPlatform');
  if (row.dedicated) {
    const edition = defaultPortEdition(row.effective_port);
    if (edition === 'java') return tt('network.purposes.java-default');
    if (edition === 'bedrock') return tt('network.purposes.bedrock-default');
    return tt('network.onYourIp');
  }
  return tt('network.defaultPortNode', { port: row.port });
}

/**
 * The server's floating IP, start to finish.
 *
 * `publishIp` and `items` come from the allocations call the Ports card
 * already makes, so "players join …" here and the port rows below agree by
 * construction. Attach / move / detach report back through `onChanged` so
 * that list reloads onto the new address.
 */
const NO_TARGETS = [];

function FloatingIpPanel({ server, publishIp, items, game, onChanged, onPublish, onDefaultPort }) {
  const t = useT('account');
  const tt = useT('server');
  // The customer's addresses and where they can attach, read through the
  // panel's cache: a visit after the first draws them at once. The addresses
  // are the read the Networking tab shares (`IPS`), in its shape.
  const ipsRes = useResource(IPS.key, IPS.load);
  const targetsRes = useResource(
    'networking:attach-targets',
    () => networkingApi.attachTargets().catch(() => ({ items: [] })).then((data) => data.items || []),
  );
  const ips = ipsRes.data ? ipsRes.data.items : (ipsRes.error ? [] : null);
  const targets = targetsRes.data || NO_TARGETS;
  const [resolvedPlatformId, setResolvedPlatformId] = useState(
    Number(server?.platform_service_id || 0) || 0,
  );
  const [busyId, setBusyId] = useState(0);
  const [ptr, setPtr] = useState(null);
  const [ptrDraft, setPtrDraft] = useState('');
  const [ptrOpen, setPtrOpen] = useState(false);
  const [orderOpen, setOrderOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const { confirm, modal: confirmModal } = useConfirm();
  const orgServiceId = Number(server?.org_service_id || server?.service_id || 0);
  const knownTarget = targets.find((x) => Number(x.org_service_id) === orgServiceId);
  const platformId = resolvedPlatformId
    || Number(server?.platform_service_id || 0)
    || Number(knownTarget?.service_id || 0);

  async function load() {
    await Promise.all([ipsRes.reload(), targetsRes.reload()]);
  }

  const attached = (ips || []).find((ip) => (
    ip.target_type === 'container' && platformId && Number(ip.target_service_id) === platformId
  )) || null;

  // Reverse DNS is only worth a request once there is an address to name.
  useEffect(() => {
    if (!attached?.service_id) { setPtr(null); return undefined; }
    let alive = true;
    networkingApi.getPtr(attached.service_id).then((row) => {
      if (alive) setPtr(row?.hostname || '');
    }).catch(() => {
      if (alive) setPtr(attached.ptr_hostname || '');
    });
    return () => { alive = false; };
  }, [attached?.service_id]);

  // The card is drawn once the addresses and the places they attach to are both
  // known, so it does not draw twice with a different shape.
  if (ips === null || targetsRes.data == null) {
    return html`
      <section class="mcsh-set-card mcsh-fip mcsh-fip--loading" aria-busy="true">
        <p class="mcsh-set-hint">${t('ips.onServerHint')}</p>
        <div class="mcsh-fip-skeleton"></div>
      </section>
    `;
  }

  const isActive = (ip) => String(ip.service_status || '').toLowerCase() === 'active';
  const free = ips.filter((ip) => !ip.target_type && ip.kind !== 'block' && isActive(ip));
  const elsewhere = ips.filter((ip) => (
    ip.target_type === 'container' && Number(ip.target_service_id) !== platformId && isActive(ip)
  ));
  const targetById = new Map(targets.map((x) => [Number(x.service_id), x]));
  const hostOf = (ip) => {
    const hit = targetById.get(Number(ip.target_service_id));
    return hit?.hostname || hit?.resource_uuid || `#${ip.target_service_id}`;
  };
  const hasAlternatives = free.length > 0 || elsewhere.length > 0;
  const showOrderForm = orderOpen || !hasAlternatives;

  async function resolveTarget() {
    if (platformId) return platformId;
    const targs = await networkingApi.attachTargets();
    const hit = (targs.items || []).find((x) => Number(x.org_service_id) === orgServiceId);
    if (!hit) throw new Error(t('ips.attachNeedTarget'));
    setResolvedPlatformId(Number(hit.service_id));
    return Number(hit.service_id);
  }

  async function afterChange(res) {
    onPublish?.(publishNoticeKey(res?.publish));
    await load();
    onChanged?.();
  }

  // Attach, move and detach all rebind the server's ports and restart a
  // running server so Docker picks the address up; none should be one click.
  async function attach(ip) {
    const ok = await confirm({
      title: t('ips.attachConfirmTitle'),
      body: t('ips.attachConfirmBody', { address: ip.cidr || ip.address || '' }),
      confirmLabel: t('ips.attach'),
    });
    if (!ok) return;
    setBusyId(ip.service_id);
    try {
      const sid = await resolveTarget();
      const res = await withActionLock(`attach:${ip.service_id}`, () => networkingApi.attach(ip.service_id, {
        target_type: 'container',
        target_service_id: sid,
        is_primary: true,
      }));
      showToast(t('ips.attachedOk'), 'success');
      await afterChange(res);
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusyId(0);
    }
  }

  async function moveHere(ip) {
    const ok = await confirm({
      title: t('ips.moveConfirmTitle'),
      body: t('ips.moveConfirmBody', { address: ip.cidr || ip.address || '', name: hostOf(ip) }),
      confirmLabel: t('ips.moveHere'),
    });
    if (!ok) return;
    setBusyId(ip.service_id);
    try {
      const sid = await resolveTarget();
      await withActionLock(`detach:${ip.service_id}`, () => networkingApi.detach(ip.service_id, {}));
      const res = await withActionLock(`attach:${ip.service_id}`, () => networkingApi.attach(ip.service_id, {
        target_type: 'container',
        target_service_id: sid,
        is_primary: true,
      }));
      showToast(t('ips.movedOk'), 'success');
      await afterChange(res);
    } catch (err) {
      // A failed second half leaves the address free, and the reload shows it
      // under "attach one you own" rather than pretending the move happened.
      showToast(formatApiError(err), 'error');
      await load().catch(() => {});
      onChanged?.();
    } finally {
      setBusyId(0);
    }
  }

  async function detach(ip) {
    const ok = await confirm({
      title: t('ips.detachConfirmTitle'),
      body: t('ips.detachConfirmBody'),
      confirmLabel: t('ips.detach'),
      danger: true,
    });
    if (!ok) return;
    setBusyId(ip.service_id);
    try {
      const res = await withActionLock(`detach:${ip.service_id}`, () => networkingApi.detach(ip.service_id, {}));
      showToast(t('ips.detachedOk'), 'success');
      setPtrOpen(false);
      await afterChange(res);
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusyId(0);
    }
  }

  async function savePtr(e) {
    e.preventDefault();
    if (!attached || !ptrDraft.trim()) return;
    setBusyId(attached.service_id);
    try {
      await networkingApi.setPtr(attached.service_id, { hostname: ptrDraft.trim() });
      setPtr(ptrDraft.trim());
      setPtrOpen(false);
      showToast(t('ips.ptrSaved'), 'success');
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setBusyId(0);
    }
  }

  async function copyAddress() {
    if (!attached?.address) return;
    try {
      await navigator.clipboard.writeText(String(attached.address));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch { /* ignore */ }
  }

  const busy = busyId !== 0;
  const state = attached ? deliveryState(attached) : '';
  const join = attached ? joinTarget(publishIp || attached.address, items, game) : null;
  const rows = Array.isArray(items) ? items : [];
  const primary = rows.find((r) => r.is_primary) || null;
  // Any port the server answers on can be the default; managed feature ports
  // are routed as allocated, and a port the software needs (a query or RCON
  // listener) is not where players join.
  const candidates = rows.filter((r) => !r.managed && r.purpose !== 'software');
  const canPickDefault = Boolean(attached) && canUpdateAllocation(server) && candidates.length > 1;

  return html`
    <section class=${attached ? 'mcsh-set-card mcsh-fip mcsh-fip--attached' : 'mcsh-set-card mcsh-fip'}>
      ${confirmModal}
      ${/* No title row: the tab above is named Floating IP. The delivery
          pill rides on the address instead, where the state belongs. */ ''}
      <p class="mcsh-set-hint">${t('ips.onServerHint')}</p>

      ${attached && html`
        <div class="mcsh-fip-hero" key=${attached.service_id}>
          <div class="mcsh-fip-hero-main">
            <span class="mcsh-fip-hero-addr">
              <code class="mcsh-fip-addr">${attached.address}</code>
              <${DeliveryPill} state=${state} t=${t} />
            </span>
            <span class="mcsh-fip-meta">
              <${IpLocation} ip=${attached} t=${t} expanded />
            </span>
          </div>
          <div class="mcsh-fip-hero-actions">
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-fip-copy" onClick=${copyAddress}>
              <${Icon} name="copy" size=${14} />
              ${copied ? tt('network.copiedToClipboard') : tt('network.copyAddress')}
            </button>
            <a
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              href=${`/servers?tab=networking&ip=${attached.service_id}`}
              onClick=${go(`/servers?tab=networking&ip=${attached.service_id}`)}
            >
              <${Icon} name="external-link" size=${14} />
              ${t('ips.details')}
            </a>
            <button
              type="button"
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-fip-detach"
              disabled=${busy}
              onClick=${() => detach(attached)}
            >
              <${Icon} name="x" size=${14} />
              ${t('ips.detach')}
            </button>
          </div>
        </div>

        ${state === 'failed' && html`
          <p class="mcsh-net-error mcsh-fip-error" role="alert">
            ${t('ips.deliveryFailedBody', { error: attached.host_error || t('ips.deliveryUnknown') })}
          </p>
        `}

        <dl class="mcsh-fip-facts">
          <div class="mcsh-fip-fact">
            <dt>${t('ips.playersJoin')}</dt>
            <dd>
              <code>${join?.address || ''}</code>
              ${join?.noPort && html`
                <span class="mcsh-fip-fact-note">${t('ips.noPortNeeded')}</span>
              `}
            </dd>
          </div>
          <div class="mcsh-fip-fact mcsh-fip-fact--default">
            <dt>${tt('network.defaultPort')}</dt>
            <dd>
              ${primary
                ? html`<code>${primary.effective_port}</code>`
                : null}
              <span class="mcsh-fip-fact-note">${defaultPortNote(primary, game, t)}</span>
              ${canPickDefault && html`
                <${Select}
                  id="fip-default-port"
                  class="mcsh-fip-default-pick"
                  value=${primary ? String(primary.id) : ''}
                  options=${candidates.map((r) => ({
                    value: String(r.id),
                    label: String(r.effective_port),
                    hint: portRoleHint(r, tt),
                  }))}
                  onChange=${(v) => {
                    const row = candidates.find((r) => String(r.id) === String(v));
                    if (row && !row.is_primary) onDefaultPort?.(row);
                  }}
                  aria-label=${t('ips.defaultPortPick')}
                />
              `}
            </dd>
          </div>
          <div class="mcsh-fip-fact">
            <dt>${t('ips.ptrTitle')}</dt>
            <dd>
              ${ptrOpen
                ? html`
                  <form class="mcsh-fip-ptr" onSubmit=${savePtr}>
                    <input
                      class="mcsh-input mcsh-fip-ptr-input"
                      maxlength="253"
                      required
                      value=${ptrDraft}
                      onInput=${(e) => setPtrDraft(e.target.value)}
                      placeholder="mc.example.com"
                      aria-label=${t('ips.ptrHostname')}
                    />
                    <button class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" type="submit" disabled=${busy || !ptrDraft.trim()}>
                      ${t('ips.savePtr')}
                    </button>
                    <button class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" type="button" disabled=${busy} onClick=${() => setPtrOpen(false)}>
                      ${tt('network.cancel')}
                    </button>
                  </form>
                `
                : html`
                  ${ptr ? html`<code>${ptr}</code>` : html`<span class="mcsh-fip-fact-note">${t('ips.ptrUnset')}</span>`}
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-fip-ptr-edit"
                    disabled=${ptr === null}
                    onClick=${() => { setPtrDraft(ptr || ''); setPtrOpen(true); }}
                  >
                    <${Icon} name="pencil" size=${14} />
                    ${ptr ? t('ips.editPtr') : t('ips.setPtr')}
                  </button>
                `}
            </dd>
          </div>
        </dl>
      `}

      ${!attached && html`
        <div class="mcsh-fip-empty">
          <span class="mcsh-fip-empty-mark"><${Icon} name="globe" size=${20} /></span>
          <div class="mcsh-fip-empty-copy">
            <strong>${t('ips.noneOnServerTitle')}</strong>
            <p>${t('ips.noneOnServerBody')}</p>
          </div>
        </div>

        ${!!free.length && html`
          <div class="mcsh-fip-group">
            <h4 class="mcsh-fip-group-title">${t('ips.attachExisting')}</h4>
            <div class="mcsh-fip-list">
              ${free.map((ip) => html`
                <div class="mcsh-fip-row" key=${ip.service_id}>
                  <div class="mcsh-fip-row-main">
                    <code class="mcsh-fip-row-addr">${ip.address}</code>
                    <span class="mcsh-fip-row-meta"><${IpLocation} ip=${ip} t=${t} /></span>
                  </div>
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                    disabled=${busy}
                    onClick=${() => attach(ip)}
                  >
                    ${busyId === ip.service_id ? html`<${Spinner} size=${14} />` : html`<${Icon} name="link" size=${14} />`}
                    ${t('ips.attach')}
                  </button>
                </div>
              `)}
            </div>
          </div>
        `}

        ${!!elsewhere.length && html`
          <div class="mcsh-fip-group">
            <h4 class="mcsh-fip-group-title">${t('ips.onOtherServers')}</h4>
            <div class="mcsh-fip-list">
              ${elsewhere.map((ip) => html`
                <div class="mcsh-fip-row" key=${ip.service_id}>
                  <div class="mcsh-fip-row-main">
                    <code class="mcsh-fip-row-addr">${ip.address}</code>
                    <span class="mcsh-fip-row-meta"><${IpLocation} ip=${ip} t=${t} /></span>
                    <span class="mcsh-fip-row-meta">${t('ips.onServerNamed', { name: hostOf(ip) })}</span>
                  </div>
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                    disabled=${busy}
                    onClick=${() => moveHere(ip)}
                  >
                    ${busyId === ip.service_id ? html`<${Spinner} size=${14} />` : html`<${Icon} name="arrow-right-left" size=${14} />`}
                    ${t('ips.moveHere')}
                  </button>
                </div>
              `)}
            </div>
          </div>
        `}

        <div class=${showOrderForm ? 'mcsh-fip-order is-open' : 'mcsh-fip-order'}>
          ${showOrderForm
            ? html`
              <div class="mcsh-fip-order-head">
                <div>
                  <h4 class="mcsh-fip-group-title">${t('ips.orderForServerTitle')}</h4>
                  <p class="mcsh-fip-order-hint">${t('ips.orderForServerHint')}</p>
                </div>
                ${hasAlternatives && html`
                  <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => setOrderOpen(false)}>
                    ${t('ips.hideOrder')}
                  </button>
                `}
              </div>
              <${IpOrderForm}
                embedded
                singleOnly
                attachToOrgServiceId=${orgServiceId || null}
                onOrdered=${() => load().catch(() => {})}
              />
            `
            : html`
              <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-fip-order-toggle" onClick=${() => setOrderOpen(true)}>
                <${Icon} name="plus" size=${14} />
                ${t('ips.orderNew')}
              </button>
            `}
        </div>
      `}
    </section>
  `;
}

function NetModal({ title, mark, markTone = 'cyan', busy, onClose, children, footer }) {
  const { leaving, close } = useOverlay(onClose, { busy });
  return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
    <div
      class=${leavingClass('mcsh-net-modal-scrim', leaving)}
      onClick=${(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div class=${`mcsh-net-modal ${markTone === 'red' ? 'mcsh-net-modal--danger' : ''}`} role="dialog" aria-modal="true" aria-label=${title}>
        <div class="mcsh-net-modal-head">
          <div class="mcsh-net-modal-head-main">
            <span class=${`mcsh-net-modal-mark mcsh-net-modal-mark--${markTone}`}>
              <${Icon} name=${mark} size=${20} />
            </span>
            <h2 class="mcsh-net-modal-title">${title}</h2>
          </div>
          <button type="button" class="mcsh-net-modal-close" onClick=${close} disabled=${busy} aria-label=${title}>
            <${Icon} name="x" size=${20} />
          </button>
        </div>
        <div class="mcsh-net-modal-body">${children}</div>
        ${footer && html`<div class="mcsh-net-modal-foot">${footer}</div>`}
      </div>
    </div>
    <//>
    <//>
  `;
}

//: Purposes the platform labels a port with; anything else is the customer's own.
const PURPOSE_KEYS = new Set([
  'primary', 'bedrock', 'bedrock-udp', 'query', 'rcon', 'extra', 'java-default', 'bedrock-default', 'software',
]);

function purposeLabel(row, tt) {
  let purpose = PURPOSE_KEYS.has(row.purpose) ? row.purpose : (row.is_primary ? 'primary' : 'extra');
  // A port the customer opened on their own IP on a game default is that default,
  // whatever the row was filed under.
  if (row.dedicated && (purpose === 'extra' || purpose === 'primary')) {
    const edition = defaultPortEdition(row.effective_port);
    if (edition) purpose = `${edition}-default`;
  }
  return tt(`network.purposes.${purpose}`);
}

function AllocationRow({ row, server, tt, publishIp, onCopy, onPrimary, onRemove, onPublishPort }) {
  const canUpdate = canUpdateAllocation(server);
  const canDelete = canDeleteAllocation(server);
  const managed = Boolean(row.managed);
  // A platform-managed port (Geyser's NetherNet port, a Bedrock server's UDP window)
  // is released by turning its feature off, not from here, and cannot be primary.
  // A port the software needs can be removed, but it is not a join port.
  const showSetPrimary = !row.is_primary && !managed && row.purpose !== 'software' && canUpdate;
  const showRemove = !row.is_primary && !managed && canDelete;
  // A node port remapped onto 25565 / 19132 by the older overlay: say so, and
  // offer the way back. New setups open the port on the IP itself instead.
  const legacyOverlay = Boolean(publishIp) && !row.dedicated && Boolean(row.publish_port);
  const dedicatedTag = row.dedicated && (row.is_primary || !defaultPortEdition(row.effective_port));
  return html`
    <article class=${[
      'mcsh-net-row',
      row.is_primary ? 'mcsh-net-row--primary' : '',
      row.dedicated ? 'mcsh-net-row--dedicated' : '',
    ].filter(Boolean).join(' ')}>
      <div class="mcsh-net-row-main">
        <code class="mcsh-net-row-addr">${row.address}</code>
        ${row.is_primary && html`<span class="mcsh-net-primary">${tt('network.primary')}</span>`}
        ${!row.is_primary && html`
          <span class=${managed ? 'mcsh-net-purpose mcsh-net-purpose--managed' : 'mcsh-net-purpose'}
            title=${managed ? tt('network.managedHint') : ''}>${purposeLabel(row, tt)}</span>
        `}
        ${dedicatedTag && html`
          <span class="mcsh-net-purpose mcsh-net-purpose--dedicated" title=${tt('network.onYourIpHint', { address: publishIp || row.ip })}>
            ${tt('network.onYourIp')}
          </span>
        `}
      </div>
      ${/* What the port is for, in the words of whoever added it (a staff
          member answering a port request, a recipe's extra port): a line
          under the address, not a tag beside it. A managed port's note only
          repeats its pill. */ ''}
      ${row.notes && !managed && html`<p class="mcsh-net-row-desc">${row.notes}</p>`}
      <div class="mcsh-net-row-meta">
        ${row.ip_alias && html`
          <span><em>${tt('network.alias')}</em> ${row.ip_alias}</span>
        `}
        <span><em>${tt('network.ipAddress')}</em> ${row.publish_ip || row.ip}</span>
        <span><em>${tt('network.portLabel')}</em> ${row.effective_port || row.port}</span>
        ${publishIp && !row.dedicated && html`
          <span><em>${tt('network.nodePortLabel')}</em> ${row.port}</span>
        `}
      </div>
      ${legacyOverlay && canUpdate && !managed && html`
        <div class="mcsh-net-row-publish">
          <span class="mcsh-net-row-note">${tt('network.publishedFromNode', { port: row.port })}</span>
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => onPublishPort(row, null)}>
            ${tt('network.useNodePort')}
          </button>
        </div>
      `}
      <div class="mcsh-net-row-actions">
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-net-row-copy" onClick=${() => onCopy(row)}>
          <${Icon} name="copy" size=${14} />
          ${tt('network.copyAddress')}
        </button>
        ${showSetPrimary && html`
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => onPrimary(row)}>
            <${Icon} name="star" size=${14} />
            ${tt('network.setAsPrimary')}
          </button>
        `}
        ${showRemove && html`
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-net-row-remove" onClick=${() => onRemove(row)}>
            <${Icon} name="trash" size=${14} />
            ${tt('network.removeAllocation')}
          </button>
        `}
        ${managed && !row.is_primary && html`
          <span class="mcsh-net-row-note">${tt('network.managedByPlatform')}</span>
        `}
      </div>
    </article>
  `;
}

/**
 * The add-port sheet once the server has its own IP: any free port on that
 * address, or the next shared node port. Without an IP there is no choice to
 * make and the button allocates a node port directly.
 */
function AddPortForm({ tt, dedicatedIp, items, atNodeLimit, busy, error, onSubmit }) {
  const [where, setWhere] = useState('dedicated');
  const [port, setPort] = useState('');
  const dedicatedFull = dedicatedIp.limit > 0 && dedicatedIp.used >= dedicatedIp.limit;
  const problem = where === 'dedicated' && port !== ''
    ? dedicatedPortProblem(port, dedicatedIp, items)
    : null;
  const reserved = (dedicatedIp.reserved_ports || []).join(', ');
  const canSubmit = !busy && (
    where === 'node' ? !atNodeLimit : !dedicatedFull && port !== '' && !problem
  );
  return html`
    <form
      class="mcsh-net-addform"
      onSubmit=${(e) => {
        e.preventDefault();
        if (!canSubmit) return;
        onSubmit(where === 'dedicated' ? { on_dedicated_ip: true, port: Number(port) } : {});
      }}
    >
      <div class="mcsh-net-add-choice" role="radiogroup" aria-label=${tt('network.addPortTitle')}>
        <label class=${where === 'dedicated' ? 'mcsh-net-add-opt is-active' : 'mcsh-net-add-opt'}>
          <input type="radio" name="add-port-where" value="dedicated" checked=${where === 'dedicated'} onChange=${() => setWhere('dedicated')} />
          <span class="mcsh-net-add-opt-copy">
            <strong>${tt('network.addPortOnIp', { address: dedicatedIp.address })}</strong>
            <span>${tt('network.addPortOnIpHint', { min: dedicatedIp.port_min, max: dedicatedIp.port_max, reserved })}</span>
          </span>
        </label>
        <label class=${where === 'node' ? 'mcsh-net-add-opt is-active' : 'mcsh-net-add-opt'}>
          <input type="radio" name="add-port-where" value="node" checked=${where === 'node'} onChange=${() => setWhere('node')} />
          <span class="mcsh-net-add-opt-copy">
            <strong>${tt('network.addPortOnNode')}</strong>
            <span>${tt('network.addPortOnNodeHint')}</span>
          </span>
        </label>
      </div>
      ${where === 'dedicated' && html`
        <label class="mcsh-net-add-port">
          <span class="mcsh-label">${tt('network.portNumber')}</span>
          <input
            class="mcsh-input mcsh-net-add-port-input"
            type="number"
            inputmode="numeric"
            min=${dedicatedIp.port_min}
            max=${dedicatedIp.port_max}
            step="1"
            placeholder=${tt('network.portPlaceholder')}
            value=${port}
            disabled=${busy || dedicatedFull}
            onInput=${(e) => setPort(e.target.value.replace(/[^\d]/g, ''))}
            aria-invalid=${problem ? 'true' : 'false'}
          />
          <span class="mcsh-net-add-quick">
            ${[25565, 19132].filter((p) => !dedicatedPortProblem(String(p), dedicatedIp, items)).map((p) => html`
              <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" key=${p} onClick=${() => setPort(String(p))}>
                ${p} · ${tt(`network.purposes.${defaultPortEdition(p)}-default`)}
              </button>
            `)}
          </span>
        </label>
        ${problem && html`<p class="mcsh-net-form-error">${tt(problem.key, problem.vars)}</p>`}
        ${dedicatedFull && html`<p class="mcsh-net-form-error">${tt('network.dedicatedLimitDesc', { count: dedicatedIp.limit })}</p>`}
      `}
      ${where === 'node' && atNodeLimit && html`
        <p class="mcsh-net-form-error">${tt('network.allocationLimitPaidInfo')}</p>
      `}
      ${error && html`<p class="mcsh-net-form-error">${error}</p>`}
      <div class="mcsh-net-modal-foot mcsh-net-add-foot">
        <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${!canSubmit}>
          <${Icon} name="plus" size=${16} />
          ${busy ? tt('network.adding') : tt('network.addPort')}
        </button>
      </div>
    </form>
  `;
}

/**
 * The allocations call, made once for the whole page. The Ports card lists
 * them, the Floating IP card reads its publish address from them so "players
 * join …" and the port rows agree by construction, and the Server address
 * card falls back to the primary one when the server has no hostname yet.
 */
export function useAllocations(uuid, { enabled = true } = {}) {
  const active = Boolean(uuid) && enabled;
  // Read through the panel's cache: a visit after the first draws the ports at
  // once, and Refresh asks again without taking the list off the screen.
  const res = useResource(
    active ? `${uuid}:allocations` : `${uuid}:allocations:off`,
    () => (active ? api.get(`portal/servers/${uuid}/allocations`).then(asAllocationList) : Promise.resolve(null)),
    { words: (err) => formatApiError(err) },
  );
  const parsed = res.data;
  const failed = !parsed && Boolean(res.error);

  return useMemo(() => ({
    items: parsed ? parsed.items : failed ? [] : null,
    publishIp: parsed ? parsed.publish_ip : null,
    dedicatedIp: parsed ? parsed.dedicated_ip : null,
    game: parsed ? parsed.game : null,
    allocationLimit: parsed ? parsed.allocation_limit : null,
    allocationBoost: parsed ? parsed.allocation_boost : 0,
    allocationUsed: parsed ? parsed.allocation_used : null,
    loadError: failed ? res.error : '',
    loading: !parsed && !failed,
    reload: () => { res.reload(); },
  }), [parsed, failed, res.error, res.reload]);
}

/**
 * The Networking tab of Advanced Settings: the Floating IP pane above the
 * Ports pane (`view` is `network`) or either on its own (`ip`, `ports`; a
 * subuser without the IP gets `ports`), plus the dialogs both open. One
 * component rather than two because they share the allocations, the
 * confirms and the restart notice: picking a default port in the IP pane
 * opens the same dialog a port row's "Set as primary" does.
 */
export function NetworkSections({ uuid, server, alloc, onChanged, onPower, view = 'network' }) {
  const showIp = view === 'ip' || view === 'network';
  const showPorts = view === 'ports' || view === 'network';
  const tt = useT('server');
  const ta = useT('account');
  const tc = useT('common');
  const { items, publishIp, dedicatedIp, game, allocationLimit, allocationBoost = 0, allocationUsed, loadError, loading, reload } = alloc;
  const [noticeKey, setNoticeKey] = useState('');
  // A port added to a running server on a bridge-network node is published
  // only when Docker recreates the container, at the next start: the notice
  // says so and offers the restart.
  const [restartOffered, setRestartOffered] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const canRestart = allows(server, 'control.restart');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState(null);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    if (!modal) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) closeModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, busy]);

  function closeModal() {
    setModal(null);
    setFormError('');
    setBusy(false);
  }

  const cap = allocationCap(allocationLimit, server);
  // Platform-managed ports and the ones the software needs are not the
  // customer's to spend, and ports on the server's own IP come from no shared
  // range, so none of them counts.
  const used = allocationsUsed(allocationUsed, items);
  const atLimit = cap > 0 && used >= cap;
  const canCreate = canCreateAllocation(server);
  // The brand routes this server's extra ports through a ticket: the add
  // button becomes a request, and an open request is shown instead of a
  // second form.
  const requestRequired = allocationRequestRequired(server);
  const [pendingRequest, setPendingRequest] = useState(null);
  const [requestNote, setRequestNote] = useState('');
  useEffect(() => {
    if (!uuid || !requestRequired) return undefined;
    let alive = true;
    api.get(`portal/servers/${uuid}/allocations/request`)
      .then((data) => { if (alive) setPendingRequest(data?.open_request || null); })
      .catch(() => {});
    return () => { alive = false; };
  }, [uuid, requestRequired]);

  async function submitRequest() {
    const note = requestNote.trim();
    if (note.length < 3) {
      setFormError(tt('network.requestPortNoteRequired'));
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      const out = await api.post(`portal/servers/${uuid}/allocations/request`, { note });
      setPendingRequest(out);
      setRequestNote('');
      closeModal();
      showToast(tt('network.requestPortSent'), 'ok');
    } catch (err) {
      const detail = err?.detail;
      if (detail && typeof detail === 'object' && detail.code === 'already_requested') {
        setPendingRequest({ conversation_id: detail.conversation_id, conversation_number: detail.conversation_number });
        closeModal();
      } else {
        setFormError(formatApiError(err) || tt('network.requestPortFailed'));
      }
    } finally {
      setBusy(false);
    }
  }
  const dedicatedRules = publishIp
    ? (dedicatedIp || {
      address: publishIp, port_min: 1024, port_max: 65535, reserved_ports: [], limit: 0, used: 0,
    })
    : null;

  async function postAllocation(body) {
    setAdding(true);
    setBusy(true);
    setFormError('');
    try {
      const res = await api.post(`portal/servers/${uuid}/allocations`, body || {});
      closeModal();
      if (res?.restart_required) {
        setNoticeKey('ips.portOpensOnRestart');
        setRestartOffered(true);
      }
      reload();
      onChanged?.();
    } catch (err) {
      const msg = formatApiError(err) || '';
      if (body?.on_dedicated_ip) {
        setFormError(msg || tt('network.failedToAddAllocation'));
      } else if (isLimitError(msg) || (items && items.length >= 2)) {
        setModal({ type: 'limit' });
      } else {
        showToast(msg || tt('network.failedToAddAllocation'), 'error');
      }
    } finally {
      setAdding(false);
      setBusy(false);
    }
  }

  async function addAllocation() {
    // With an IP of their own there is a choice to make; without one, the
    // next shared node port is the only thing to add.
    if (dedicatedRules) {
      setFormError('');
      setModal({ type: 'add' });
      return;
    }
    if (atLimit) {
      setModal({ type: 'limit' });
      return;
    }
    await postAllocation({});
  }

  // The primary is what the process binds and what the hostname routes to, so
  // making another port primary rebinds and restarts a running server; the
  // API says whether it did.
  async function submitPrimary(row) {
    setBusy(true);
    setFormError('');
    try {
      const res = await api.post(`portal/servers/${uuid}/allocations/${row.id}/primary`, {});
      closeModal();
      setNoticeKey(publishNoticeKey(res?.publish));
      reload();
      onChanged?.();
    } catch (err) {
      setFormError(formatApiError(err) || tt('network.failedToSetPrimary'));
    } finally {
      setBusy(false);
    }
  }

  // The first request never restarts anything. A running bridge-network
  // server keeps the port until it restarts, so the API answers 409 and the
  // dialog turns into "Remove and restart"; only that consent sends
  // `restart=true`.
  async function submitRemove(row, restart = false) {
    setBusy(true);
    setFormError('');
    try {
      const res = await api.delete(`portal/servers/${uuid}/allocations/${row.id}${restart ? '?restart=true' : ''}`);
      closeModal();
      const key = releaseNoticeKey(res);
      if (key) {
        setNoticeKey(key);
        setRestartOffered(false);
      }
      reload();
      onChanged?.();
    } catch (err) {
      if (!restart && isRestartRequiredError(err)) {
        setModal({ type: 'remove', row, restart: true });
      } else {
        setFormError(formatApiError(err) || tt('network.failedToDeleteAllocation'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function restartForPorts() {
    setRestarting(true);
    try {
      if (onPower) {
        if (!(await onPower('restart'))) return;
      } else {
        await sendServerPower(uuid, 'restart', { free: isFreeServer(server) });
      }
      setRestartOffered(false);
      setNoticeKey('ips.portRestartScheduled');
    } catch (err) {
      showToast(formatApiError(err), 'error');
    } finally {
      setRestarting(false);
    }
  }

  // Reverting a legacy overlay rebinds the container and restarts a running
  // server, exactly like attaching the address did.
  async function submitPublishPort(row, port) {
    setBusy(true);
    setFormError('');
    try {
      const res = await api.post(`portal/servers/${uuid}/allocations/${row.id}/publish-port`, { port });
      closeModal();
      setNoticeKey(publishNoticeKey(res?.publish));
      reload();
      onChanged?.();
    } catch (err) {
      setFormError(formatApiError(err) || tt('network.failedToSetPublishPort'));
    } finally {
      setBusy(false);
    }
  }

  const empty = !loading && !loadError && items.length === 0;
  const free = isFreeServer(server);
  const defaultTarget = modal?.type === 'default' || modal?.type === 'primary'
    ? joinTarget(publishIp || modal.row.publish_ip, [{ ...modal.row, is_primary: true }], game)
    : null;

  return html`
    ${noticeKey && html`
      <p class="mcsh-set-hint mcsh-ips-notice mcsh-net-notice" role="status">
        ${ta(noticeKey)}
        ${restartOffered && noticeKey === 'ips.portOpensOnRestart' && canRestart && html`
          ${' '}
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-net-restart" disabled=${restarting} onClick=${restartForPorts}>
            <${Icon} name="rotate-cw" size=${14} />
            ${restarting ? ta('ips.portRestarting') : ta('ips.portRestartNow')}
          </button>
        `}
      </p>
    `}

    ${showIp && html`
      <${FloatingIpPanel}
        server=${server}
        publishIp=${publishIp}
        items=${items}
        game=${game}
        onChanged=${() => { reload(); onChanged?.(); }}
        onPublish=${setNoticeKey}
        onDefaultPort=${(row) => {
          setFormError('');
          setModal({ type: 'default', row });
        }}
      />
    `}

    ${showPorts && html`
    <section class="mcsh-set-card mcsh-net-ports">
      <div class="mcsh-net-ports-head">
        <div class="mcsh-net-ports-copy">
          <div class="mcsh-set-card-title">
            <${Icon} name="network" size=${16} />
            <h3>${tt('network.portsTitle')}</h3>
          </div>
          <p class="mcsh-set-hint">${tt('network.portsHint')}</p>
          ${publishIp && html`<p class="mcsh-set-hint">${tt('network.defaultPortHint', { address: publishIp })}</p>`}
          <p class="mcsh-set-hint">${tt('network.bindHint')} ${tt('network.proxyHint')}</p>
        </div>
        <div class="mcsh-net-actions">
          <button
            type="button"
            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-net-refresh"
            disabled=${loading}
            onClick=${reload}
          >
            <${Icon} name="refresh-cw" size=${16} class=${loading ? 'mcsh-net-spin' : ''} />
            ${tt('network.refresh')}
          </button>
          ${canCreate
            && html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--sm mcsh-net-add"
                disabled=${adding}
                onClick=${addAllocation}
              >
                <${Icon} name="plus" size=${16} />
                ${adding ? tt('network.adding') : tt('network.addAllocation')}
              </button>
            `}
          ${!canCreate && requestRequired && !pendingRequest
            && html`
              <button
                type="button"
                class="mcsh-btn mcsh-btn-accent mcsh-btn--sm mcsh-net-add"
                onClick=${() => { setFormError(''); setModal({ type: 'request' }); }}
              >
                <${Icon} name="life-buoy" size=${16} />
                ${tt('network.requestPort')}
              </button>
            `}
        </div>
      </div>

      ${requestRequired && pendingRequest
        && html`
          <p class="mcsh-set-hint mcsh-net-notice mcsh-net-request-pending" role="status">
            ${tt('network.requestPortPending', { number: pendingRequest.conversation_number || pendingRequest.conversation_id })}
            ${' '}
            <a class="mcsh-link" href=${`/support/${pendingRequest.conversation_id}`} onClick=${go(`/support/${pendingRequest.conversation_id}`)}>${tt('network.requestPortView')}</a>
          </p>
        `}

      ${loadError
        && html`
          <p class="mcsh-net-error">
            ${loadError}
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${reload}>
              ${tt('network.refresh')}
            </button>
          </p>
        `}

      ${loading && html`
        <div class="mcsh-net-list" aria-hidden="true">
          ${[0, 1, 2].map((i) => html`<div key=${i} class="mcsh-skel mcsh-net-row-skel"></div>`)}
        </div>
      `}

      ${empty
        && html`
          <div class="mcsh-net-empty">
            <h3>${tt('network.noAllocations')}</h3>
            <p>${tt('network.noAllocationsDesc')}</p>
          </div>
        `}

      ${!loading && items && items.length > 0
        && html`
          <div class="mcsh-net-list">
            ${items.map(
              (row) => html`
                <${AllocationRow}
                  key=${row.id}
                  row=${row}
                  server=${server}
                  tt=${tt}
                  publishIp=${publishIp}
                  onPublishPort=${(alloc, port) => {
                    if ((port || null) === (alloc.publish_port || null)) return;
                    setFormError('');
                    setModal({ type: 'publish', row: alloc, port });
                  }}
                  onCopy=${(alloc) => {
                    navigator.clipboard.writeText(alloc.address).then(
                      () => showToast(tt('network.copiedToClipboard'), 'ok'),
                      () => {},
                    );
                  }}
                  onPrimary=${(alloc) => {
                    setFormError('');
                    setModal({ type: 'primary', row: alloc });
                  }}
                  onRemove=${(alloc) => {
                    setFormError('');
                    setModal({ type: 'remove', row: alloc });
                  }}
                />
              `,
            )}
          </div>
        `}
    </section>
    `}

    ${modal?.type === 'add' && dedicatedRules
      && html`
        <${NetModal}
          title=${tt('network.addPortTitle')}
          mark="plus"
          markTone="green"
          busy=${busy}
          onClose=${closeModal}
        >
          <${AddPortForm}
            tt=${tt}
            dedicatedIp=${dedicatedRules}
            items=${items || []}
            atNodeLimit=${atLimit}
            busy=${busy}
            error=${formError}
            onSubmit=${postAllocation}
          />
        <//>
      `}

    ${modal?.type === 'request'
      && html`
        <${NetModal}
          title=${tt('network.requestPortTitle')}
          mark="life-buoy"
          markTone="green"
          busy=${busy}
          onClose=${closeModal}
          footer=${html`
            <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${closeModal}>
              ${tt('network.cancel')}
            </button>
            <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy || requestNote.trim().length < 3} onClick=${submitRequest}>
              <${Icon} name="send" size=${16} />
              ${busy ? tt('network.requestPortSending') : tt('network.requestPortSend')}
            </button>
          `}
        >
          ${formError && html`<p class="mcsh-net-form-error">${formError}</p>`}
          <p class="mcsh-net-modal-copy">${tt('network.requestPortDesc')}</p>
          <label class="mcsh-field">
            <span class="mcsh-label">${tt('network.requestPortNote')}</span>
            <textarea
              class="mcsh-input"
              rows="3"
              maxlength="500"
              value=${requestNote}
              placeholder=${tt('network.requestPortNotePlaceholder')}
              disabled=${busy}
              onInput=${(e) => setRequestNote(e.target.value)}
            ></textarea>
          </label>
        <//>
      `}

    ${modal?.type === 'remove' && !modal.restart
      && html`
        <${NetModal}
          title=${tt('network.removeTitle')}
          mark="alert-triangle"
          markTone="red"
          busy=${busy}
          onClose=${closeModal}
          footer=${html`
            <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${closeModal}>
              ${tt('network.cancel')}
            </button>
            <button type="button" class="mcsh-btn mcsh-net-delete-btn" disabled=${busy} onClick=${() => submitRemove(modal.row)}>
              <${Icon} name="trash" size=${16} />
              ${busy ? tt('network.removing') : tt('network.removeAllocation')}
            </button>
          `}
        >
          ${formError && html`<p class="mcsh-net-form-error">${formError}</p>`}
          <p
            class="mcsh-net-modal-copy"
            dangerouslySetInnerHTML=${{
              __html: tt('network.removeDesc', { address: escapeHtml(modal.row.rawAddress) }),
            }}
          />
          <div class="mcsh-net-danger-box">
            <p>${tt('network.removeWarning')}</p>
          </div>
        <//>
      `}

    ${modal?.type === 'remove' && modal.restart
      && html`
        <${NetModal}
          title=${tt('network.removeRestartTitle')}
          mark="rotate-cw"
          markTone="red"
          busy=${busy}
          onClose=${closeModal}
          footer=${html`
            <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${closeModal}>
              ${tt('network.cancel')}
            </button>
            <button type="button" class="mcsh-btn mcsh-net-delete-btn" disabled=${busy} onClick=${() => submitRemove(modal.row, true)}>
              <${Icon} name="rotate-cw" size=${16} />
              ${busy ? tt('network.removing') : tt('network.removeAndRestart')}
            </button>
          `}
        >
          ${formError && html`<p class="mcsh-net-form-error">${formError}</p>`}
          <p
            class="mcsh-net-modal-copy"
            dangerouslySetInnerHTML=${{
              __html: tt('network.removeRestartDesc', { address: escapeHtml(modal.row.rawAddress) }),
            }}
          />
          <div class="mcsh-net-danger-box">
            <p>${tt('network.removeRestartWarning')}</p>
          </div>
        <//>
      `}

    ${(modal?.type === 'primary' || modal?.type === 'default')
      && html`
        <${NetModal}
          title=${modal.type === 'default' ? tt('network.defaultPortTitle') : tt('network.setPrimaryTitle')}
          mark="star"
          markTone="green"
          busy=${busy}
          onClose=${closeModal}
          footer=${html`
            <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${closeModal}>
              ${tt('network.cancel')}
            </button>
            <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy} onClick=${() => submitPrimary(modal.row)}>
              <${Icon} name="star" size=${16} />
              ${busy
                ? tt('network.setting')
                : modal.type === 'default' ? tt('network.defaultPortApply') : tt('network.setAsPrimary')}
            </button>
          `}
        >
          ${formError && html`<p class="mcsh-net-form-error">${formError}</p>`}
          <p
            class="mcsh-net-modal-copy"
            dangerouslySetInnerHTML=${{
              __html: modal.type === 'default' || publishIp
                ? tt('network.defaultPortDesc', {
                  address: escapeHtml(defaultTarget?.address || modal.row.address),
                })
                : tt('network.setPrimaryDesc', { address: escapeHtml(modal.row.rawAddress) }),
            }}
          />
          <div class="mcsh-net-info-box">
            <p>${publishIp ? tt('network.defaultPortInfo') : tt('network.setPrimaryInfo')}</p>
          </div>
        <//>
      `}

    ${modal?.type === 'publish'
      && html`
        <${NetModal}
          title=${tt('network.publishPortTitle')}
          mark="globe"
          markTone="green"
          busy=${busy}
          onClose=${closeModal}
          footer=${html`
            <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${closeModal}>
              ${tt('network.cancel')}
            </button>
            <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy} onClick=${() => submitPublishPort(modal.row, modal.port)}>
              <${Icon} name="globe" size=${16} />
              ${busy ? tt('network.setting') : tt('network.publishPortApply')}
            </button>
          `}
        >
          ${formError && html`<p class="mcsh-net-form-error">${formError}</p>`}
          <p
            class="mcsh-net-modal-copy"
            dangerouslySetInnerHTML=${{
              __html: tt('network.publishPortDesc', {
                port: escapeHtml(modal.row.port),
                address: escapeHtml(hostPort(publishIp, modal.port || modal.row.port)),
              }),
            }}
          />
          <div class="mcsh-net-info-box">
            <p>${tt('network.publishPortInfo')}</p>
          </div>
        <//>
      `}

    ${modal?.type === 'limit'
      && html`
        <div class="mcsh-net-limit">
          <${NetModal}
            title=${tt('network.allocationLimitTitle')}
            mark="alert-triangle"
            markTone="orange"
            onClose=${closeModal}
            footer=${html`
              ${free && requestRequired && !pendingRequest
                && html`
                  <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${() => { setFormError(''); setModal({ type: 'request' }); }}>
                    <${Icon} name="life-buoy" size=${16} />
                    ${tt('network.requestPort')}
                  </button>
                `}
              ${free
                && html`
                  <a class="mcsh-btn mcsh-btn-accent" href=${upgradeHref(uuid)} onClick=${go(upgradeHref(uuid))}>
                    ${tt('backups.viewPlans')}
                  </a>
                `}
              <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${closeModal}>
                ${tt('network.close')}
              </button>
            `}
          >
            ${free
              ? html`
                  <p class="mcsh-net-modal-copy">${tt('network.allocationLimitFreeDesc', { count: cap })}</p>
                  ${allocationBoost > 0 && html`<p class="mcsh-net-modal-copy" data-from-boosts>${tc('boostUnlock.portsFromBoosts', { count: allocationBoost })}</p>`}
                  <div class="mcsh-net-info-box">
                    <p>${tt('network.allocationLimitFreeInfo')}</p>
                  </div>
                `
              : html`
                  <p class="mcsh-net-modal-copy">${tt('network.allocationLimitPaidDesc', { count: cap })}</p>
                  ${allocationBoost > 0 && html`<p class="mcsh-net-modal-copy" data-from-boosts>${tc('boostUnlock.portsFromBoosts', { count: allocationBoost })}</p>`}
                  <div class="mcsh-net-warn-box">
                    <p>${tt('network.allocationLimitPaidInfo')}</p>
                  </div>
                `}
          <//>
        </div>
      `}
  `;
}
