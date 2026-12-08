/**
 * The pick cell of a table: a checkbox wrapped in a label, kept apart from
 * the bulk tools so a list can draw its ticks without loading them.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';

const html = htm.bind(h);

/**
 * A row's checkbox, wrapped in a label that fills its cell: the whole cell
 * is the target and the row's click handler leaves labels alone, so ticking
 * never opens the row. The same element heads the column for select-all.
 */
export function Tick({ checked, onChange, label, indeterminate = false }) {
  return html`
    <label class="mcsh-staff-tick" onClick=${(e) => e.stopPropagation()}>
      <input type="checkbox" checked=${checked} ref=${(el) => { if (el) el.indeterminate = Boolean(indeterminate && !checked); }} onChange=${onChange} aria-label=${label} />
    </label>
  `;
}
