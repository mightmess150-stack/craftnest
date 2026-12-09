/**
 * Offers for a server add-on, placed where the customer needs it, in three
 * forms of one slot:
 *
 * - `chip`: a small button beside a number ("Add CPU" by the CPU limit);
 * - `row`: one line with a button, as a banner on a tab or a line in a dialog;
 * - `nudge`: the same line with a dismiss button, for a moment the page has
 *   noticed (the CPU has been near its limit).
 *
 * Every form draws nothing unless the offer can be bought now, so a store with
 * no add-ons, a server shared with the customer, a failed read and a server
 * that already has the add-on leave no empty box. `reserve` holds the height
 * of a `row` while the answer is on its way, for a banner the page would
 * otherwise push down when it arrives. All of them open the one `AddonSheet`,
 * and share the one request `useServerAddons` makes for the server.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useT } from '../lib/i18n.js';
import { shortDate } from '../lib/format.js';
import { useDisplayCurrency } from '../lib/display-currency.js';
import { useManagedServers } from '../lib/support-data.js';
import { useServerAddons } from '../lib/use-server-addons.js';
import { useReserve } from '../lib/use-reserve.js';
import {
  KIND_CPU,
  KIND_MANAGEMENT,
  attachedStage,
  cpuShare,
  cpuStreak,
  nameKey,
  nudgeSnoozed,
  perKey,
  placementState,
  snoozeNudge,
  unpaidOrderHref,
} from '../lib/server-addons.js';
import { AddonSheet, addonName, priceText } from './addon-sheet.js';

const html = htm.bind(h);

/** A banner's height on a desktop, for the first visit. */
const BANNER_PX = 52;
/** And on a phone, where its words and button take three lines. */
const BANNER_PX_NARROW = 119;

const KIND_ICON = {
  container_cpu: 'cpu',
  container_auto_backups: 'archive',
  server_management: 'wrench',
};

function browserStorage() {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Whether the CPU has stayed at 90% of its limit or more for a minute of
 * samples, and the server's nudge is not dismissed. Read on every live sample
 * (the panel's socket sends about one a second). `dismiss` hides it for a week
 * on this browser.
 */
export function useHighCpu(uuid, cpuAbsolute, limitPercent) {
  const since = useRef(null);
  const [snoozed, setSnoozed] = useState(() => nudgeSnoozed(uuid, Date.now(), browserStorage()));
  const now = Date.now();
  const streak = cpuStreak(since.current, cpuShare(cpuAbsolute, limitPercent), now);
  since.current = streak.since;
  return {
    due: streak.due && !snoozed,
    dismiss() {
      snoozeNudge(uuid, Date.now(), browserStorage());
      setSnoozed(true);
    },
  };
}

/** The link to the ticket form with the Server Management template, for the server `uuid`. */
function AskTeam({ uuid, class: className = 'mcsh-btn mcsh-btn-accent mcsh-btn--sm' }) {
  const tt = useT('server');
  const { servers } = useManagedServers();
  const found = servers.find((row) => row.uuid === uuid);
  const href = `/support/new?template=managed${found ? `&service=${found.id}` : ''}`;
  return html`<a class=${className} href=${href} onClick=${go(href)}>${tt('serverAddons.askTeam')}</a>`;
}

/**
 * One slot for one kind of add-on. `owner` is false for a server shared with
 * the customer, which asks nothing and draws nothing. `waiting` also draws a
 * line for an order that waits for payment; the other placements stay quiet
 * about it. `when` lets a nudge hold back until the page has its reason.
 */
export function AddonInline({
  uuid,
  kind,
  form = 'row',
  owner = true,
  reserve = false,
  waiting = false,
  heldAction = false,
  compact = false,
  dismissible = false,
  when = true,
  onDismiss = null,
}) {
  const tt = useT('server');
  useDisplayCurrency();
  const view = useServerAddons(uuid, { owner });
  const [open, setOpen] = useState(false);
  const [snoozed, setSnoozed] = useState(() => dismissible && nudgeSnoozed(uuid, Date.now(), browserStorage(), kind));
  const found = placementState(view.offers, view.attached, kind);
  const { state, offer } = found;
  const name = addonName(tt, offer || { kind });
  const { box, reserved } = useReserve(uuid, kind, BANNER_PX, reserve && owner && !view.loading, BANNER_PX_NARROW);
  const dismiss = onDismiss || (dismissible ? () => {
    snoozeNudge(uuid, Date.now(), browserStorage(), kind);
    setSnoozed(true);
  } : null);

  if (!owner) return null;
  if (view.loading) return reserve && reserved > 0 ? html`<div class="mcsh-sa-slot" style=${`min-height:${reserved}px`} aria-hidden="true"></div>` : null;

  const sheet = open && offer && html`
    <${AddonSheet}
      uuid=${uuid}
      offer=${offer}
      quantity=${1}
      onClose=${() => setOpen(false)}
      onChanged=${() => view.reload()}
    />
  `;

  if (state === 'held' && heldAction && kind === KIND_MANAGEMENT) {
    return html`
      <div ref=${box} class="mcsh-sa mcsh-sa--row mcsh-sa--held">
        <span class="mcsh-sa__mark"><${Icon} name=${KIND_ICON[kind]} size=${16} /></span>
        <p class="mcsh-sa__text">${tt('serverAddons.held.server_management')}</p>
        <${AskTeam} uuid=${uuid} />
      </div>
    `;
  }

  if (state === 'waiting' && waiting) {
    const href = unpaidOrderHref(offer, view.attached);
    return html`
      <div ref=${box} class="mcsh-sa mcsh-sa--row">
        <span class="mcsh-sa__mark"><${Icon} name=${KIND_ICON[kind] || 'plus-circle'} size=${16} /></span>
        <p class="mcsh-sa__text">${tt('serverAddons.waiting', { name })}</p>
        <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${href} onClick=${go(href)}>${tt('upgrades.viewOrder')}</a>
      </div>
    `;
  }

  if (state !== 'offer' || !when || snoozed) return null;

  if (form === 'chip') {
    return html`
      <span class="mcsh-sa-chip-wrap">
        <button
          type="button"
          class="mcsh-sa-chip"
          aria-label=${tt(`serverAddons.chipLabel.${kind}`)}
          onClick=${() => setOpen(true)}
        >
          <${Icon} name="plus" size=${11} />
          <span class="mcsh-sa-chip__full">${tt(`serverAddons.chip.${kind}`)}</span>
          <span class="mcsh-sa-chip__short">${tt(`serverAddons.chipShort.${kind}`)}</span>
        </button>
        ${sheet}
      </span>
    `;
  }

  const dismissable = form === 'nudge';
  return html`
    <div ref=${box} class=${`mcsh-sa mcsh-sa--${dismissable ? 'nudge' : 'row'}${compact ? ' mcsh-sa--compact' : ''}`} role=${dismissable ? 'status' : undefined}>
      <span class="mcsh-sa__mark"><${Icon} name=${KIND_ICON[kind] || 'plus-circle'} size=${16} /></span>
      <p class="mcsh-sa__text">
        ${tt(`serverAddons.${dismissable ? 'nudge' : 'row'}.${kind}`, { price: priceText(offer.price, offer.currency), period: tt(perKey(offer.cycle)) })}
      </p>
      <div class="mcsh-sa__act">
        <button
          type="button"
          class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
          aria-label=${tt('serverAddons.addNamed', { name })}
          onClick=${() => setOpen(true)}
        >${tt('upgrades.add')}</button>
        ${dismiss && html`
          <button type="button" class="mcsh-sa-x" aria-label=${tt('serverAddons.dismiss')} onClick=${dismiss}>
            <${Icon} name="x" size=${14} />
          </button>
        `}
      </div>
      ${sheet}
    </div>
  `;
}

/**
 * The high CPU nudge under the usage strip: it draws after a minute of samples
 * at 90% of the limit or more, and a dismissal keeps it away for a week.
 */
export function CpuNudge({ uuid, owner = true, cpuAbsolute, limitPercent }) {
  const { due, dismiss } = useHighCpu(uuid, cpuAbsolute, limitPercent);
  const view = useServerAddons(uuid, { owner });
  const shown = owner && due && placementState(view.offers, view.attached, KIND_CPU).state === 'offer';
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    if (!shown) {
      setGrown(false);
      return undefined;
    }
    const frame = requestAnimationFrame(() => setGrown(true));
    return () => cancelAnimationFrame(frame);
  }, [shown]);
  if (!shown) return null;
  return html`
    <div class=${grown ? 'mcsh-sa-fold is-open' : 'mcsh-sa-fold'}>
      <div class="mcsh-sa-fold__inner">
        <${AddonInline} uuid=${uuid} kind=${KIND_CPU} form="nudge" owner=${owner} onDismiss=${dismiss} />
      </div>
    </div>
  `;
}

/**
 * The banner under the header of a tab where the server is set up. It can be
 * dismissed for a week on this browser while it only offers Server Management.
 */
export function ManagementBanner({ uuid, owner = true }) {
  return html`
    <${AddonInline}
      uuid=${uuid}
      kind=${KIND_MANAGEMENT}
      form="row"
      owner=${owner}
      reserve=${true}
      waiting=${true}
      heldAction=${true}
      dismissible=${true}
    />
  `;
}

/**
 * "Add-ons on this server": one line under the plan, naming each add-on the
 * server holds and linking it to the page where it is managed, cancelled or
 * kept. Draws nothing when the server holds none.
 */
export function HeldAddons({ uuid, owner = true }) {
  const tt = useT('server');
  const view = useServerAddons(uuid, { owner });
  const rows = view.attached.filter((row) => attachedStage(row) !== 'none');
  const { box, reserved } = useReserve(uuid, 'held', 0, owner && !view.loading);
  if (!owner) return null;
  if (view.loading) return reserved > 0 ? html`<div style=${`min-height:${reserved}px`} aria-hidden="true"></div>` : null;
  if (!rows.length) return null;
  return html`
    <p ref=${box} class="mcsh-sa-held">
      <span class="mcsh-sa-held__label">${tt('serverAddons.heldTitle')}</span>
      ${rows.map((row) => {
        const href = `/account/subscriptions/${row.id}`;
        const stage = attachedStage(row);
        const key = nameKey(row.kind);
        const name = key ? tt(key) : row.name;
        const note = stage === 'ending' && row.due
          ? tt('serverAddons.heldEnds', { date: shortDate(row.due) })
          : stage === 'pending'
            ? tt('serverAddons.heldPending')
            : stage === 'suspended'
              ? tt('serverAddons.heldSuspended')
              : row.kind === KIND_CPU ? tt('serverAddons.cpuExtra', { extra: row.quantity * 100 }) : '';
        return html`
          <a key=${row.id} class="mcsh-sa-held__item mcsh-link" href=${href} onClick=${go(href)}>
            ${name}${note ? html` <span class="mcsh-sa-held__note">(${note})</span>` : null}
          </a>
        `;
      })}
    </p>
  `;
}
