/**
 * The fleet's narrower questions, in a drawer off the Servers toolbar.
 *
 * The Watch bucket says where to start; these say which of those were made
 * this week, belong to owners with one email pattern, hold a second port,
 * have been up a fortnight, or have averaged high CPU for the last hour.
 * Every field is optional, they combine with AND, and they ride in the URL
 * so a view can be shared; the ones in force show as chips on the toolbar
 * (`filterChips`). `*` in a text field is a wildcard.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { Button, Drawer, Field, PickField, TextInput } from './staff-ui.js';

const html = htm.bind(h);

/** Query keys, in the order the API and the URL carry them. */
export const FILTER_KEYS = [
  'name', 'owner', 'software', 'created_after', 'created_before',
  'min_extra_ports', 'up_days_min', 'cpu_min', 'cpu_of_limit_min', 'cpu_window',
];

export const EMPTY_FILTERS = Object.freeze(Object.fromEntries(FILTER_KEYS.map((k) => [k, ''])));

export function readFilters(params) {
  const out = { ...EMPTY_FILTERS };
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (value) out[key] = value;
  }
  return out;
}

export function writeFilters(url, filters) {
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value && !(key === 'cpu_window' && !filters.cpu_min && !filters.cpu_of_limit_min)) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
}

/** Adds the set filters to a request's params; `cpu_window` only when a CPU bound is set. */
export function applyFilters(params, filters) {
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (!value) continue;
    if (key === 'cpu_window' && !filters.cpu_min && !filters.cpu_of_limit_min) continue;
    params.set(key, value);
  }
  return params;
}

export function activeFilterCount(filters) {
  return FILTER_KEYS.filter((k) => k !== 'cpu_window' && filters[k]).length;
}

const CPU_UNITS = [
  { value: 'core', label: '% of one core' },
  { value: 'limit', label: '% of its CPU limit' },
];
const CPU_WINDOWS = [
  { value: '1h', label: 'Over the last hour' },
  { value: '15m', label: 'Over the last 15 minutes' },
];

const windowLabel = (w) => (w === '15m' ? '15 min' : '1 h');

/**
 * The filters in force as toolbar chips: `[{ key, label, onRemove }]`.
 * `clear(patch)` receives the keys to empty. The CPU bound takes its window
 * with it, so the address does not keep a window nothing reads.
 */
export function filterChips(filters, clear) {
  const chips = [];
  const one = (key, label, patch = { [key]: '' }) => chips.push({ key, label, onRemove: () => clear(patch) });
  if (filters.name) one('name', `Name: ${filters.name}`);
  if (filters.owner) one('owner', `Owner: ${filters.owner}`);
  if (filters.software) one('software', `Software: ${filters.software}`);
  if (filters.created_after && filters.created_before) one('created', `Created ${filters.created_after} – ${filters.created_before}`, { created_after: '', created_before: '' });
  else if (filters.created_after) one('created_after', `Created after ${filters.created_after}`);
  else if (filters.created_before) one('created_before', `Created before ${filters.created_before}`);
  if (filters.min_extra_ports) one('min_extra_ports', `${filters.min_extra_ports}+ extra port${Number(filters.min_extra_ports) === 1 ? '' : 's'}`);
  if (filters.up_days_min) one('up_days_min', `Up ${filters.up_days_min}+ days`);
  if (filters.cpu_of_limit_min) one('cpu', `CPU ≥ ${filters.cpu_of_limit_min}% of limit · ${windowLabel(filters.cpu_window)}`, { cpu_of_limit_min: '', cpu_min: '', cpu_window: '' });
  else if (filters.cpu_min) one('cpu', `CPU ≥ ${filters.cpu_min}% · ${windowLabel(filters.cpu_window)}`, { cpu_min: '', cpu_of_limit_min: '', cpu_window: '' });
  return chips;
}

const pick = (value) => Object.fromEntries(FILTER_KEYS.map((k) => [k, value[k] || '']));

/**
 * The drawer. `value` is the list's filters (the drawer reads its own keys;
 * status and node are the toolbar's picks); Apply hands back only what it
 * owns, through `onChange`, then closes.
 */
export function FleetFilters({ value, onChange, onClear, onClose }) {
  const [draft, setDraft] = useState(() => pick(value));
  const cpuUnit = draft.cpu_of_limit_min ? 'limit' : 'core';
  const cpuValue = draft.cpu_of_limit_min || draft.cpu_min || '';
  const set = (key, v) => setDraft((prev) => ({ ...prev, [key]: v }));
  const setCpu = (unit, v) => setDraft((prev) => ({ ...prev, cpu_min: unit === 'core' ? v : '', cpu_of_limit_min: unit === 'limit' ? v : '' }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(pick(value));
  const active = activeFilterCount(value);

  const submit = (e) => {
    e?.preventDefault();
    if (!dirty) { onClose?.(); return; }
    onChange({ ...draft });
    onClose?.();
  };

  const footer = html`
    ${active > 0 && html`<${Button} variant="ghost" icon="x" onClick=${() => { onClear?.(); onClose?.(); }}>Clear filters<//>`}
    <${Button} variant="accent" icon="filter" type="submit" form="staff-fleet-filters" disabled=${!dirty}>Apply filters<//>
  `;

  return html`
    <${Drawer} title="Filter servers" subtitle="Fields combine; * matches anything" icon="filter" onClose=${onClose} footer=${footer}>
      <form id="staff-fleet-filters" class="mcsh-stack" onSubmit=${submit} aria-label="Server filters">
        <${Field} label="Server name" id="ff-name">
          <${TextInput} maxlength="200" value=${draft.name} placeholder="survival-*" autofocus onChange=${(v) => set('name', v)} />
        <//>
        <${Field} label="Owner" id="ff-owner" hint="An email pattern or a name">
          <${TextInput} maxlength="200" value=${draft.owner} placeholder="*@proton.me" onChange=${(v) => set('owner', v)} />
        <//>
        <${Field} label="Software" id="ff-software">
          <${TextInput} maxlength="100" value=${draft.software} placeholder="Paper, Fabric…" onChange=${(v) => set('software', v)} />
        <//>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${Field} label="Created from" id="ff-from">
            <${TextInput} type="date" value=${draft.created_after} onChange=${(v) => set('created_after', v)} />
          <//>
          <${Field} label="Created to" id="ff-to">
            <${TextInput} type="date" value=${draft.created_before} onChange=${(v) => set('created_before', v)} />
          <//>
        </div>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${Field} label="Extra ports, at least" id="ff-ports">
            <${TextInput} type="number" min="0" max="64" value=${draft.min_extra_ports} placeholder="1" onChange=${(v) => set('min_extra_ports', v)} />
          <//>
          <${Field} label="Up for at least (days)" id="ff-up">
            <${TextInput} type="number" min="0" max="3650" value=${draft.up_days_min} placeholder="7" onChange=${(v) => set('up_days_min', v)} />
          <//>
        </div>
        <div class="mcsh-staff-filters__pair">
          <${Field} label="Average CPU, at least" id="ff-cpu">
            <${TextInput} type="number" min="0" max=${cpuUnit === 'limit' ? 100 : 100000} value=${cpuValue} placeholder=${cpuUnit === 'limit' ? '90' : '80'} onChange=${(v) => setCpu(cpuUnit, v)} />
          <//>
          <${PickField} id="ff-cpu-unit" label="Measured as" value=${cpuUnit} options=${CPU_UNITS} onChange=${(u) => setCpu(u, cpuValue)} />
        </div>
        <${PickField} id="ff-cpu-window" label="CPU averaged" value=${draft.cpu_window || '1h'} options=${CPU_WINDOWS} onChange=${(v) => set('cpu_window', v)} hint="Sampled twice a minute by the node sweep" />
      </form>
    <//>
  `;
}
