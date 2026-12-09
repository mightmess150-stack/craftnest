/**
 * The Daily snapshots row under the header of a server's Snapshots tab.
 *
 * `GET portal/servers/{uuid}/auto-backups` says which state the server is in
 * (`autoBackupsStage`): on, paused, or on with no room left. A switch pauses
 * and resumes it (`PUT`); the add-on stays and keeps renewing while paused. A
 * server without the add-on gets the offer in the same row, through the add-on
 * sheet. A server shared with the customer, a store that does not sell it and a
 * failed read draw nothing. The row holds its height while the answer is on its
 * way, so the list under it does not move when it lands.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useT } from '../lib/i18n.js';
import { bytes, dateTime } from '../lib/format.js';
import { useDisplayCurrency } from '../lib/display-currency.js';
import { markStale, useResource } from '../lib/panel-resource.js';
import { useServerAddons } from '../lib/use-server-addons.js';
import { useReserve } from '../lib/use-reserve.js';
import { useSnapshotAllowance } from '../lib/use-snapshot-allowance.js';
import { allowanceRemaining } from '../lib/backups.js';
import { showToast } from './toast.js';
import { AddonSheet, priceText } from './addon-sheet.js';
import {
  KIND_BACKUPS,
  addonsKey,
  autoBackupsBody,
  autoBackupsKey,
  autoBackupsPath,
  autoBackupsStage,
  nudgeSnoozed,
  perKey,
  placementState,
  snoozeNudge,
  unpaidOrderHref,
} from '../lib/server-addons.js';

const html = htm.bind(h);

/** The row's height on a desktop, in every state, for the first visit. */
const ROW_PX = 84;
/** And on a phone, where the offer's words wrap onto six lines and the button sits under them. */
const ROW_PX_NARROW = 200;

function browserStorage() {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Where snapshot space is bought: the account's Snapshots view on the server list, with its offer open. */
export const SPACE_HREF = '/servers?tab=snapshots&add=1';

const PILL = {
  on: { tone: 'accent', key: 'serverAddons.ds.statusOn' },
  no_room: { tone: 'warn', key: 'serverAddons.ds.statusNoRoom' },
  paused: { tone: '', key: 'serverAddons.ds.statusPaused' },
};

function Switch({ checked, busy, label, onChange }) {
  return html`
    <button
      type="button"
      role="switch"
      class=${`mcsh-ds__switch${checked ? ' is-on' : ''}`}
      aria-checked=${checked ? 'true' : 'false'}
      aria-label=${label}
      disabled=${busy}
      onClick=${() => onChange(!checked)}
    ><span class="mcsh-ds__knob"></span></button>
  `;
}

export function DailySnapshotsRow({ uuid, owner = true }) {
  const tt = useT('server');
  const tc = useT('common');
  useDisplayCurrency();
  const asked = owner !== false;
  const addons = useServerAddons(uuid, { owner });
  const found = useResource(
    asked ? autoBackupsKey(uuid) : `${uuid}:auto-backups:off`,
    () => (asked ? api.get(autoBackupsPath(uuid)) : Promise.resolve(null)),
    { words: (err) => err },
  );
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [snoozed, setSnoozed] = useState(() => nudgeSnoozed(uuid, Date.now(), browserStorage(), KIND_BACKUPS));
  const allowance = useSnapshotAllowance();
  const status = asked ? found.data : null;
  const stage = autoBackupsStage(status);
  const offer = placementState(addons.offers, addons.attached, KIND_BACKUPS);
  const name = tt('serverAddons.kind.container_auto_backups');

  const waiting = asked && !status && !found.error;
  const loading = waiting || (asked && addons.loading && stage === 'not_included');
  const { box, reserved } = useReserve(uuid, 'ds', ROW_PX, asked && !loading, ROW_PX_NARROW);

  if (!asked) return null;
  if (loading) return reserved > 0 ? html`<div class="mcsh-ds mcsh-ds--wait" style=${`min-height:${reserved}px`} aria-hidden="true"></div>` : null;
  const known = stage === 'on' || stage === 'paused' || stage === 'no_room';
  const offered = stage === 'not_included' && offer.state === 'offer';
  const unpaid = stage === 'not_included' && offer.state === 'waiting';
  if (!known && !offered && !unpaid) return null;
  if (offered && snoozed) return null;
  // Daily snapshots need room: with the space full an order would buy a backup that finds none.
  const full = Boolean(allowance) && (allowance.over || allowanceRemaining(allowance) <= 0);

  async function setEnabled(enabled) {
    if (saving) return;
    setSaving(true);
    try {
      const next = await api.put(autoBackupsPath(uuid), autoBackupsBody(enabled));
      found.setData(next);
      markStale(addonsKey(uuid));
      showToast(enabled ? tt('serverAddons.ds.resumed') : tt('serverAddons.ds.pausedToast'), 'ok');
    } catch (err) {
      showToast(formatApiError(err) || tt('serverAddons.ds.toggleFailed'), 'error');
      found.reload();
    } finally {
      setSaving(false);
    }
  }

  const keep = Number(status?.keep) || 7;
  const pill = PILL[stage];
  const href = unpaid ? unpaidOrderHref(offer.offer, addons.attached) : '';

  return html`
    <section ref=${box} class=${offered ? 'mcsh-ds mcsh-ds--dismissible' : 'mcsh-ds'} aria-label=${name}>
      <span class="mcsh-up-mark"><${Icon} name="archive" size=${18} /></span>
      <div class="mcsh-ds__main">
        <div class="mcsh-ds__title">
          <strong>${name}</strong>
          ${pill && html`<span class=${`mcsh-pill${pill.tone ? ` mcsh-pill--${pill.tone}` : ''}`}>${tt(pill.key)}</span>`}
          ${known && status?.source === 'boost' && html`<span class="mcsh-pill" data-source="boost">${tc('boostUnlock.autoBackupsFromBoosts')}</span>`}
        </div>
        <p class="mcsh-ds__sub">
          ${stage === 'on' && tt('serverAddons.ds.onNote', {
            count: keep,
            next: status.next_run_at ? dateTime(status.next_run_at) : '—',
          })}
          ${stage === 'paused' && tt('serverAddons.ds.pausedNote')}
          ${known && status?.last_backup && ` ${tt('serverAddons.ds.last', { when: dateTime(status.last_backup.created_at), size: bytes(status.last_backup.size_bytes) })}`}
          ${stage === 'no_room' && html`
            <span>${tt('serverAddons.ds.noRoom')}</span>
            ${' '}
            <a class="mcsh-link" href=${SPACE_HREF} onClick=${go(SPACE_HREF)}>${tt('snapshots.addSpace')}</a>
          `}
          ${offered && !full && tt('serverAddons.ds.offer', {
            count: keep,
            price: priceText(offer.offer.price, offer.offer.currency),
            period: tt(perKey(offer.offer.cycle)),
          })}
          ${offered && full && html`
            <span>${tt('serverAddons.ds.full')}</span>
            ${' '}
            <a class="mcsh-link mcsh-bk-space" href=${SPACE_HREF} onClick=${go(SPACE_HREF)}>${tt('snapshots.addSpace')}</a>
          `}
          ${unpaid && tt('serverAddons.waiting', { name })}
        </p>
      </div>
      ${known && html`<${Switch} checked=${stage !== 'paused'} busy=${saving} label=${name} onChange=${setEnabled} />`}
      ${offered && !full && html`
        <button
          type="button"
          class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
          aria-label=${tt('serverAddons.addNamed', { name })}
          onClick=${() => setOpen(true)}
        >${tt('upgrades.add')}</button>
      `}
      ${offered && html`
        <button type="button" class="mcsh-sa-x" aria-label=${tt('serverAddons.dismiss')} onClick=${() => {
          snoozeNudge(uuid, Date.now(), browserStorage(), KIND_BACKUPS);
          setSnoozed(true);
        }}>
          <${Icon} name="x" size=${14} />
        </button>
      `}
      ${unpaid && html`<a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${href} onClick=${go(href)}>${tt('upgrades.viewOrder')}</a>`}
      ${open && offer.offer && html`
        <${AddonSheet}
          uuid=${uuid}
          offer=${offer.offer}
          quantity=${1}
          onClose=${() => setOpen(false)}
          onChanged=${() => addons.reload()}
        />
      `}
    </section>
  `;
}
