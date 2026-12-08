/**
 * The `?` sheet of the staff console's shortcuts. `staff-shortcuts.js` holds
 * the listener and the sheet's open state; the shell loads this module the
 * first time the sheet opens.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { readsInvoices } from '../lib/staff-view.js';
import { COMMAND_PREFIX, scopesFor } from '../lib/staff-commands.js';
import { Kbd, StaffModal } from './staff-ui.js';
import { modKey } from './staff-palette.js';
import { goSequences } from './staff-shortcuts.js';
import { ConsoleGuide } from './staff-guide.js';

const html = htm.bind(h);

/** One shortcut: what it does on the left, its keys on the right. `chord` joins the keys with +; a sequence shows them side by side. */
function Row({ keys, chord = false, children }) {
  return html`
    <div class="mcsh-staff-shortcuts__row">
      <dt>${children}</dt>
      <dd>
        ${chord
          ? html`<${Kbd} keys=${keys} />`
          : keys.map((k, i) => html`<${Kbd} key=${i}>${k}<//>`)}
      </dd>
    </div>
  `;
}

/**
 * The `?` sheet: every shortcut in three columns (anywhere and in a list, in
 * the search, `g` + key), then the console guide (the six groups with one line
 * each and the pages this member may open, as links). It fits a 1440×900
 * window without scrolling; on a phone, which has no keyboard, the stylesheet
 * keeps only the map. The sheet itself takes focus, so the first link is not
 * outlined as though picked.
 */
export function ShortcutsHelp({ me, onClose }) {
  const mod = modKey();
  const go = goSequences(me);
  return html`
    <${StaffModal} title="Shortcuts and the console map" subtitle="Press ? anywhere to open this sheet; shortcuts wait while you type or a dialog is open." icon="keyboard" size="xl" onClose=${onClose} class="mcsh-staff-shortcuts-sheet">
      <div class="mcsh-staff-shortcuts" data-autofocus tabindex="-1">
        <section class="mcsh-staff-shortcuts__col">
          <h3 class="mcsh-staff-shortcuts__h">Anywhere</h3>
          <dl class="mcsh-staff-shortcuts__list">
            <${Row} keys=${[mod, 'K']} chord>Search the console<//>
            <${Row} keys=${['/']}>Focus the search<//>
            <${Row} keys=${['?']}>Show this sheet<//>
            <${Row} keys=${['Esc']}>Close a dialog or menu<//>
          </dl>
          <h3 class="mcsh-staff-shortcuts__h">In a list <span class="mcsh-staff-shortcuts__note">the first table on the page</span></h3>
          <dl class="mcsh-staff-shortcuts__list">
            <${Row} keys=${['j', 'k']}>Move down or up a row<//>
            <${Row} keys=${['↵']}>Open the row (quick view)<//>
            <${Row} keys=${['o']}>Open the row's own page<//>
            <${Row} keys=${['x']}>Tick the row<//>
          </dl>
        </section>
        <section class="mcsh-staff-shortcuts__col">
          <h3 class="mcsh-staff-shortcuts__h">In the search</h3>
          <dl class="mcsh-staff-shortcuts__list">
            <${Row} keys=${['↑', '↓']}>Move through the results<//>
            <${Row} keys=${['↵']}>Open the highlighted result<//>
            <div class="mcsh-staff-shortcuts__row mcsh-staff-shortcuts__row--prefixes">
              <dt>Search one kind only: ${scopesFor(me).map((s) => html`<${Kbd} key=${s.prefix}>${s.prefix}<//> `)}</dt>
            </div>
            <${Row} keys=${[COMMAND_PREFIX]}>List commands only<//>
            <${Row} keys=${['#1842']}>A ticket number opens that ticket<//>
            ${readsInvoices(me) && html`<${Row} keys=${['MCS-10471']}>An invoice number finds that invoice<//>`}
            <${Row} keys=${['21']}>A number offers every ID match<//>
            <${Row} keys=${['UUID']}>A server's UUID opens that server<//>
          </dl>
        </section>
        <section class="mcsh-staff-shortcuts__col mcsh-staff-shortcuts__col--go">
          <h3 class="mcsh-staff-shortcuts__h">Go to <span class="mcsh-staff-shortcuts__note">press <${Kbd}>g<//>, then the key</span></h3>
          <dl class="mcsh-staff-shortcuts__list mcsh-staff-shortcuts__list--flow">
            ${go.map((s) => html`<${Row} key=${s.href} keys=${['g', s.key]}>${s.label}<//>`)}
          </dl>
        </section>
      </div>
      <h3 class="mcsh-staff-shortcuts__h mcsh-staff-shortcuts__map">How the console is organized</h3>
      <${ConsoleGuide} me=${me} compact onNavigate=${onClose} />
    <//>
  `;
}
