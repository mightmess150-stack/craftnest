/**
 * Datapacks tab: the mods tab parameterised for `kind: 'datapack'`, with the
 * safe-mode card on top.
 *
 * A datapack is browsed, versioned and installed like a mod, into the world's
 * datapacks folder. The card is here because this is where a customer lands
 * when a pack has stopped the server from booting: one start with `--safeMode`
 * gets the server up on the vanilla datapack so the pack can be disabled or
 * removed from the Installed view.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { SafeModeCard } from '../components/safe-mode-card.js';
import { reloadSoftwareContext, useSoftwareContext } from '../lib/software-context.js';
import { ModsTab } from './server-mods.js';

const html = htm.bind(h);

export const DATAPACK_LABELS = {
  title: 'serverDetail.tabDatapacks',
  subtitle: 'datapacks.subtitle',
  searchPlaceholder: 'datapacks.searchPlaceholder',
  loading: 'datapacks.loading',
  noneFound: 'datapacks.noneFound',
  noneDesc: 'datapacks.noneDesc',
  installTitle: 'datapacks.installTitle',
  installDesc: 'datapacks.installDesc',
  installButton: 'datapacks.install',
  installSuccess: 'datapacks.installSuccess',
  installFailed: 'datapacks.installFailed',
};

export function DatapacksTab({ uuid, status = '', onPower, owner = true }) {
  const { data: context, error } = useSoftwareContext(uuid);

  // The card is on every Java server, so until the context is read its place
  // is held at its size and the page below does not move when it arrives.
  const toolbox = context
    ? html`
      <${SafeModeCard}
        uuid=${uuid}
        safeMode=${context.safe_mode || null}
        status=${status}
        onPower=${onPower}
        onChanged=${() => reloadSoftwareContext(uuid)}
      />
    `
    : error
      ? null
      : html`<div class="mcsh-skel mcsh-safe-skel" aria-hidden="true"></div>`;

  return html`
    <${ModsTab}
      uuid=${uuid}
      kind="datapack"
      labels=${DATAPACK_LABELS}
      toolbox=${toolbox}
      owner=${owner}
    />
  `;
}
