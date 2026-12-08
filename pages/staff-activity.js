/**
 * Activity: the brand's activity log.
 *
 * Every staff action the console has ever made lands here, along with the
 * customers' own account changes. Admins read all of it; everyone else reads
 * their own actions, and sees the rest through the customer, order or server
 * they are looking at (the Activity tabs). The chips above the list are the
 * areas of the log with how many entries each holds, biggest first; who, when
 * and what to search for are filters in the address so a view can be sent to
 * a colleague or saved. A row that names a customer, an order, an invoice or a
 * server peeks at it, an entry that changed something says what, and an admin
 * can download the filtered log as a CSV.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { downloadWithToken } from '../components/staff-invoice-actions.js';
import { can, fetchMe, useMe } from '../lib/staff-view.js';
import { ActivityTable, actionLabel } from '../components/staff-activity-table.js';
import { activitySpan } from '../lib/staff-billing.js';
import { periodDefaults, presetLabel, rangeText } from '../lib/staff-period.js';
import {
  Button, Panel, PeriodPicker, SearchField, Segmented, StaffPage, Toolbar, ViewsMenu, describe, humanize, needsRole, useLoad, useUrlFilters,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const RESOURCES = [
  { value: '', label: 'Any record' },
  { value: 'customer', label: 'Customers' },
  { value: 'org_service', label: 'Orders' },
  { value: 'invoice', label: 'Invoices' },
  { value: 'container', label: 'Servers' },
  { value: 'member', label: 'Team' },
  { value: 'refund_request', label: 'Refunds' },
];

const WHOSE = [
  { value: 'all', label: 'Everyone', icon: 'users' },
  { value: 'mine', label: 'Mine', icon: 'user' },
];

/** The windows the older address (`?days=`) spoke in, as the periods that replaced them. */
const LEGACY_DAYS = { 7: 'last_7', 30: 'last_30', 90: 'last_90', all: 'all_time' };

const HELP = 'Every staff action made through this console and every change a customer makes to their own account, kept for two years. The whole log is for admins; everyone else reads their own actions here and the rest through the Activity tab of a customer, order or server.';

const PRESETS = [
  { key: 'money', label: 'Money moves', icon: 'coins', query: { area: 'invoice.' } },
  { key: 'support', label: 'Support sessions', icon: 'user-check', query: { area: 'customer.impersonated' } },
];

export function StaffActivityPage() {
  // useMe() misses a `me` that lands between its first render and its effect
  // (the shell's request resolving first); fetchMe() joins that same request.
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const admin = can(me, 'admin');
  const defaults = useRef((() => { const p = periodDefaults(); return { q: '', mine: false, actor: '', area: '', action: '', resource: '', days: '', range: p.range, from: '', to: '', offset: 0 }; })()).current;
  const { filters, update, reset, active } = useUrlFilters(defaults);
  const mine = Boolean(filters.mine);
  // The action list and the team only feed the picks: they are asked for when the pointer or the focus reaches
  // the picks. A member the address already names is a chip, so the team is read for that too, and an action the
  // address names shows its count in the pick, so the actions are read for that once the rows are in.
  const [wantPicks, setWantPicks] = useState(false);
  const [rowsIn, setRowsIn] = useState(false);
  const actions = useLoad(() => staffApi.get('staff/activity/actions').catch(() => []), [], { key: 'activity:actions', enabled: wantPicks || (Boolean(filters.action) && rowsIn) });
  const team = useLoad(() => (admin ? staffApi.get('staff/team').catch(() => []) : Promise.resolve([])), [admin], { enabled: admin && (wantPicks || Boolean(filters.actor)) });
  const [exporting, setExporting] = useState(false);

  // An address with the older `?days=` keeps working: it becomes the period that stands for it.
  useEffect(() => {
    if (filters.days) update({ days: '', range: LEGACY_DAYS[filters.days] || defaults.range, from: '', to: '' });
  }, [filters.days]);

  // Support and billing read their own actions; the actor is fixed to them.
  const onlyMine = !admin || mine;
  const actorId = onlyMine ? (me?.user_id ? String(me.user_id) : '') : filters.actor;
  const teamRows = Array.isArray(team.data) ? team.data : [];
  const actionRows = Array.isArray(actions.data) ? actions.data : [];
  const { since, until } = activitySpan(filters);
  const ready = !onlyMine || Boolean(me);

  // The chips count the log under every filter but the area and the action, so the other areas keep their numbers once one is chosen.
  const around = { resource_type: filters.resource, actor_id: actorId, since, until, q: filters.q };
  const facetKey = JSON.stringify(around);
  // The rows come first: the counts are asked for once the table has its first answer. The key holds the filters the
  // counts follow and nothing else, so a new page of the same list asks for no new counts.
  const facets = useLoad(() => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(around)) if (v) qs.set(k, String(v));
    return staffApi.get(`staff/activity/facets?${qs}`).catch(() => null);
  }, [facetKey], { key: `activity:facets:${facetKey}`, enabled: ready && rowsIn });
  const areas = Array.isArray(facets.data?.areas) ? facets.data.areas : [];
  const areaOf = (a) => a.prefix ?? a.key;
  const areaValue = filters.area || areas.find((a) => filters.action && filters.action.startsWith(areaOf(a)))?.prefix || '';
  const areaPrefix = filters.area || '';
  const areaCount = areaValue ? areas.find((a) => areaOf(a) === areaValue)?.count : facets.data?.total;

  // The action and the member the address names are options before their lists are in, so each pick reads what is chosen.
  const actionOptions = [{ value: '', label: 'Any action' }, ...actionRows
    .filter((a) => !areaPrefix || a.action.startsWith(areaPrefix))
    .map((a) => ({ value: a.action, label: humanize(actionLabel(a.action)), hint: `${a.count}` })),
  ...(filters.action && !actionRows.some((a) => a.action === filters.action) ? [{ value: filters.action, label: humanize(actionLabel(filters.action)) }] : [])];
  const actorOptions = [{ value: '', label: 'Anyone' }, ...teamRows.map((m) => ({ value: String(m.user_id), label: m.name })),
    ...(filters.actor && !teamRows.some((m) => String(m.user_id) === filters.actor) ? [{ value: filters.actor, label: `Member #${filters.actor}` }] : [])];

  const chipLabel = {
    range: () => (filters.range === 'custom' ? rangeText(filters.from, filters.to) : presetLabel(filters.range)),
    resource: () => RESOURCES.find((r) => r.value === filters.resource)?.label,
    action: () => humanize(actionLabel(filters.action)),
    actor: () => teamRows.find((m) => String(m.user_id) === filters.actor)?.name || `Member #${filters.actor}`,
    q: () => `“${filters.q}”`,
  };
  const chips = active
    .map((k) => (k === 'from' || k === 'to' ? 'range' : k))
    .filter((k, i, all) => chipLabel[k] && all.indexOf(k) === i && (k !== 'actor' || !onlyMine))
    .map((k) => ({ key: k, label: chipLabel[k](), onRemove: () => update(k === 'range' ? { range: defaults.range, from: '', to: '' } : { [k]: defaults[k] }) }));
  const filtered = chips.some((c) => c.key !== 'range') || Boolean(filters.area);
  const windowed = filters.range !== 'all_time';
  const window_ = (filters.range === 'custom' ? rangeText(filters.from, filters.to) : presetLabel(filters.range) || 'this period').toLowerCase();
  // The table loads its own rows; Refresh bumps a counter it depends on, and
  // the table reports back while the next set is on its way.
  const [refresh, setRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);

  const exportCsv = async () => {
    const qs = new URLSearchParams();
    const wanted = { action: filters.action || filters.area, resource_type: filters.resource, actor_id: actorId, since, until, q: filters.q };
    for (const [k, v] of Object.entries(wanted)) if (v) qs.set(k, String(v));
    setExporting(true);
    try {
      await downloadWithToken(`staff/activity/export.csv${qs.toString() ? `?${qs}` : ''}`, 'activity.csv');
      showToast(filtered ? 'The filtered activity log exported as CSV' : 'The activity log exported as CSV');
    } catch (err) {
      showToast(`Could not export the activity log · ${describe(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  return html`
    <${StaffPage} icon="history" title=${onlyMine ? 'My activity' : 'Activity'}
      subtitle=${onlyMine ? 'What you did, and when; each row opens the record it is about' : 'Who did what, and when: every staff action and every account change'}
      help=${HELP} onRefresh=${() => { setRefresh((n) => n + 1); if (ready && rowsIn) facets.reload(); }} refreshing=${refreshing} updatedAt=${updatedAt}
      actions=${html`<${Button} size="sm" variant="ghost" icon="download" loading=${exporting} onClick=${exportCsv} title="The log as filtered, as a CSV"
        disabledReason=${admin ? undefined : needsRole('admin')}>Export CSV<//>`}
    >
      <${Panel} flush=${true}>
        <${Toolbar} active=${chips} onReset=${chips.length || filters.area ? reset : undefined}
          count=${facets.data ? areaCount : undefined} countLabel=${areaCount === 1 ? 'entry' : 'entries'}
        >
          <${SearchField} maxlength=${120} value=${filters.q} onChange=${(text) => update({ q: text })} debounce=${300} shortcut size="sm" placeholder="Action word or record number" ariaLabel="Search the log" />
          ${admin && html`<${Segmented} ariaLabel="Whose actions" value=${mine ? 'mine' : 'all'} options=${WHOSE} onChange=${(v) => update({ mine: v === 'mine', actor: '' })} />`}
          <div class="mcsh-staff-toolbar__picks" onPointerOver=${() => setWantPicks(true)} onfocusin=${() => setWantPicks(true)}>
            <${PeriodPicker} value=${filters} onChange=${(patch) => update(patch)} allowCompare=${false} ariaLabel="Period" />
            <${Select} value=${filters.resource} options=${RESOURCES} onChange=${(v) => update({ resource: v })} aria-label="Record" class="mcsh-staff-pick" />
            <${Select} value=${filters.action} options=${actionOptions} onChange=${(v) => update({ action: v })} aria-label="Action" class="mcsh-staff-pick" />
            ${!onlyMine && html`<${Select} value=${filters.actor} options=${actorOptions} onChange=${(v) => update({ actor: v })} aria-label="Who" class="mcsh-staff-pick" />`}
            <${ViewsMenu} entity="activity" filters=${filters} defaults=${defaults} presets=${PRESETS} onApply=${(patch) => update(patch)} />
          </div>
        <//>
        ${(areas.length > 0 || (facets.loading && !facets.data)) && html`
          <div class="mcsh-staff-areas">
            <${Segmented} ariaLabel="Area of the log" value=${areaValue}
              options=${[{ value: '', label: 'Everything', count: facets.data?.total }, ...areas.map((a) => ({ value: areaOf(a), label: a.label, count: a.count }))]}
              onChange=${(v) => update({ area: v, action: '' })} />
          </div>
        `}
        ${onlyMine && !me ? '' : html`
          <${ActivityTable}
            peek=${true}
            params=${{ action: filters.action || filters.area, resource_type: filters.resource, actor_id: actorId, since, until, q: filters.q }}
            offset=${filters.offset}
            onOffset=${(next) => update({ offset: next })}
            refresh=${refresh}
            onLoading=${setRefreshing}
            onLoaded=${(at) => { setUpdatedAt(at); setRowsIn(true); }}
            emptyTitle=${filtered ? 'No entries match these filters' : windowed ? `No entries${onlyMine ? ' of yours' : ''} in ${window_}` : onlyMine ? 'No entries of yours yet' : 'No entries yet'}
            emptyBody=${filtered ? undefined : windowed ? 'Entries are kept for two years.' : 'Actions appear here the moment they happen.'}
            emptyAction=${filtered ? html`<${Button} size="sm" onClick=${reset}>Clear filters<//>` : windowed ? html`<${Button} size="sm" onClick=${() => update({ range: 'all_time', from: '', to: '' })}>Show all time<//>` : undefined}
          />
        `}
      <//>
    <//>
  `;
}
