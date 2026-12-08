/**
 * Marketing › Subscribers: the newsletter form's settings, the leads it collected, a CSV of everyone the brand
 * may mail, and the suppression list of addresses that get no marketing email.
 *
 * Every route is under `staff/marketing/subscribers` and needs an admin: `GET`/`PUT settings`, `GET` the leads
 * (`q`, `source`, `consent`, `limit`, `offset`, with `counts` for the whole brand), `GET export.csv`,
 * `DELETE {id}` a lead, and `GET`/`POST suppressions` and `DELETE suppressions/{id}`. A refusal about one input
 * answers `422 { detail, field }`; the export answers 429 past 12 an hour. The tab's own filters have their own
 * address keys (`lead_*`, `list_*`), so another tab's filters never read them.
 *
 * What the tab decides without drawing is in `lib/staff-marketing-audience.js`.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useMemo, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { Select } from './select.js';
import { can } from '../lib/staff-view.js';
import {
  Button, Callout, DataTable, EmptyState, Field, HelpTip, LoadError, Panel, RowSub, RowTitle, SearchField, Segmented, StaffSection, Stat, StatStrip,
  StaffGate, StaffWait, StatusPill, TextArea, TextInput, Toggle, Toolbar, Link, ago, customerHref, describe, needsRole, num, useStaffConfirm, useUrlFilters, when,
} from './staff-ui.js';
import {
  CONSENT_MAX, CONSENT_OPTIONS, EXPORT_PATH, EXPORT_ROWS, LEAD_FILTERS, LEAD_PAGE, LIST_FILTERS, LIST_PAGE, SEARCH_MAX, addressBody, addressProblem,
  characters, consentPill, downloadExport, leadQuery, leadsOf, limitSentence, listQuery, reasonPill, settingWords, settingsBody, settingsDirty, settingsDraftOf,
  settingsOf, settingsProblems, sourcesOf, suppressionSource, suppressionsOf, textOf, useRead, utcOf, fieldOf,
} from '../lib/staff-marketing-audience.js';

const html = htm.bind(h);

const BASE = 'staff/marketing/subscribers';
const EXPORT_HELP = `The file lists leads who agreed to email and active customers who agreed to marketing email, once for each address. It leaves out every address on the suppression list and holds at most ${num(EXPORT_ROWS)} rows. You can export 12 times an hour.`;

/** The newsletter form's switches and the words beside its checkbox. */
function SettingsPanel({ saved, canEdit, onSaved }) {
  const [draft, setDraft] = useState(() => settingsDraftOf(saved));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const seen = useRef(saved);
  const reason = canEdit ? '' : needsRole('admin');

  useEffect(() => {
    if (seen.current === saved) return;
    seen.current = saved;
    setDraft(settingsDraftOf(saved));
  }, [saved]);

  const edit = (key, value) => {
    setDraft((now) => ({ ...now, [key]: value }));
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
  };
  const dirty = settingsDirty(saved, draft);
  const typed = String(draft.consent_text || '').length;

  const submit = async (e) => {
    e.preventDefault();
    if (!canEdit || busy || !dirty) return;
    const problems = settingsProblems(draft);
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      const answer = await staffApi.put(`${BASE}/settings`, settingsBody(saved, draft));
      onSaved(answer);
      const words = settingWords(answer?.changed);
      showToast(words ? `Newsletter form saved · ${words}` : 'Newsletter form already had these settings', 'success');
    } catch (err) {
      const field = fieldOf(err, ['enabled', 'turnstile', 'consent_text']);
      if (field) setErrors({ [field]: describe(err) });
      else showToast(`Could not save the newsletter form · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <form class="mcsh-staff-subs__card" noValidate onSubmit=${submit}>
      <${Panel} icon="mail" title="Newsletter form" subtitle="The sign-up form in the storefront footer."
        action=${html`<${StatusPill} status=${saved.enabled ? 'live' : 'draft'} label=${saved.enabled ? 'Taking sign-ups' : 'Off'} size="sm" />`}
        footer=${html`
          <span class=${`mcsh-staff-subs__unsaved${dirty ? ' is-dirty' : ''}`}>${dirty ? 'Unsaved changes' : 'Saved'}</span>
          ${dirty && html`<${Button} size="sm" variant="ghost" onClick=${() => { setDraft(settingsDraftOf(saved)); setErrors({}); }} disabled=${busy}>Discard<//>`}
          ${dirty && html`<${Button} type="submit" size="sm" variant="accent" icon="save" loading=${busy} disabledReason=${reason}>Save settings<//>`}
        `}
      >
        <${Toggle} label="Take sign-ups" description="While it is off, the footer shows no sign-up form."
          checked=${draft.enabled} disabled=${!canEdit || busy} onChange=${(on) => edit('enabled', on)} />
        <${Toggle} label="Check visitors with Turnstile" description="Applies only when the brand has Turnstile keys."
          checked=${draft.turnstile} disabled=${!canEdit || busy} onChange=${(on) => edit('turnstile', on)} />
        <${Field} label="Words beside the checkbox" error=${errors.consent_text}
          hint=${saved.default_consent_text ? `An empty box uses the default: ${saved.default_consent_text}` : 'An empty box uses the default words.'}>
          <${TextArea} rows=${3} value=${draft.consent_text} maxlength=${CONSENT_MAX} disabled=${!canEdit || busy} onChange=${(text) => edit('consent_text', text)} />
          <div class="mcsh-staff-subs__counter">
            ${saved.default_consent_text && draft.consent_text !== saved.default_consent_text && html`
              <${Button} size="sm" variant="quiet" disabled=${!canEdit || busy} onClick=${() => edit('consent_text', saved.default_consent_text)}>Use the default words<//>
            `}
            <span class=${`mcsh-staff-subs__count${typed >= CONSENT_MAX ? ' is-full' : ''}`}>${characters(typed, CONSENT_MAX)}</span>
          </div>
        <//>
      <//>
    </form>
  `;
}

/** The leads the form collected, with search, source and consent filters and the lead's menu. */
function LeadsPanel({ read, filters, update, reset, canEdit, settings, busy, onDelete }) {
  const [seen, setSeen] = useState([]);
  const answer = read.data ? leadsOf(read.data) : null;
  const rows = answer ? answer.rows : [];

  useEffect(() => {
    if (!answer) return;
    setSeen((now) => {
      const next = sourcesOf(now, answer.rows, filters.lead_source);
      return next.length === now.length ? now : next;
    });
  }, [read.data]);

  const sources = sourcesOf(seen, rows, filters.lead_source);
  const filtered = Boolean(filters.lead_q || filters.lead_source || filters.lead_consent);
  const reason = canEdit ? '' : needsRole('admin');
  const chips = [
    filters.lead_q && { key: 'q', label: `Search: ${filters.lead_q}`, onRemove: () => update({ lead_q: '' }) },
    filters.lead_source && { key: 'source', label: `Source: ${filters.lead_source}`, onRemove: () => update({ lead_source: '' }) },
    filters.lead_consent && { key: 'consent', label: filters.lead_consent === 'yes' ? 'Agreed' : 'Did not agree', onRemove: () => update({ lead_consent: '' }) },
  ].filter(Boolean);

  const columns = [
    {
      key: 'email', label: 'Address',
      render: (r) => html`<${RowTitle}>${r.email}<//>${textOf(r.consent_text) && html`<${RowSub} title=${r.consent_text}>${r.consent_text}<//>`}`,
    },
    { key: 'source', label: 'Source', hideBelow: 'md', render: (r) => textOf(r.source, '—') },
    {
      key: 'status', label: 'Status',
      render: (r) => {
        const pill = consentPill(r);
        return html`
          <span class="mcsh-staff-subs__pills">
            <${StatusPill} status=${pill.status} label=${pill.label} size="sm" />
            ${r.suppressed && html`<${StatusPill} status="blocked" label="Suppressed" size="sm" title="On the suppression list, so it gets no marketing email whatever its consent says." />`}
          </span>
        `;
      },
    },
    {
      key: 'customer', label: 'Customer', hideBelow: 'lg',
      render: (r) => (r.customer_id ? html`<${Link} href=${customerHref(r.customer_id)}>Customer #${r.customer_id}<//>` : '—'),
    },
    { key: 'created_at', label: 'Added', align: 'right', shrink: true, render: (r) => html`<span title=${when(utcOf(r.created_at))}>${ago(utcOf(r.created_at))}</span>` },
  ];

  return html`
    <${Panel} id="subscribers-leads" icon="users" title="Leads" subtitle="Addresses visitors gave the newsletter form, newest first." flush>
      <${Toolbar} active=${chips} onReset=${filtered ? reset : undefined} count=${answer ? answer.total : undefined} countLabel=${answer?.total === 1 ? 'lead' : 'leads'}>
        <${SearchField} value=${filters.lead_q} onChange=${(text) => update({ lead_q: text })} debounce=${250} size="sm" placeholder="Search by address" ariaLabel="Search leads" maxlength=${SEARCH_MAX} />
        <div class="mcsh-staff-toolbar__picks">
          <${Select} value=${filters.lead_source} onChange=${(v) => update({ lead_source: v })} aria-label="Source" class="mcsh-staff-pick"
            options=${[{ value: '', label: 'Any source' }, ...sources.map((s) => ({ value: s, label: s }))]} />
          <${Segmented} ariaLabel="Consent" options=${CONSENT_OPTIONS} value=${filters.lead_consent} onChange=${(v) => update({ lead_consent: v })} />
        </div>
      <//>
      <${DataTable} rows=${rows} rowKey=${(r) => r.id} columns=${columns} stack=${true} loading=${read.loading && !answer}
        emptyIcon="mail" emptyTitle=${filtered ? 'No leads match these filters' : 'No leads yet'}
        emptyBody=${filtered ? 'Clear a filter to widen the view.' : settings.enabled ? 'Each address a visitor gives the footer form appears here.' : 'Turn on the newsletter form above, and each address a visitor gives it appears here.'}
        emptyAction=${filtered ? html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>` : undefined}
        menuLabel=${(r) => `Actions for ${r.email}`}
        rowMenu=${(r) => [{ label: 'Delete lead…', icon: 'trash', danger: true, disabled: Boolean(busy) || !canEdit, hint: reason || undefined, onClick: () => onDelete(r) }]}
        pagination=${{ offset: filters.lead_offset, limit: LEAD_PAGE, total: answer ? answer.total : 0, onPageChange: (offset) => update({ lead_offset: offset }, true) }} />
    <//>
  `;
}

/** The suppression list: a form to add an address, the list, and Take off the list on each row. */
function ListPanel({ read, filters, update, canEdit, busy, onAdd, onLift }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const answer = read.data ? suppressionsOf(read.data) : null;
  const rows = answer ? answer.rows : [];
  const reason = canEdit ? '' : needsRole('admin');
  const filtered = Boolean(filters.list_q);

  const submit = async (e) => {
    e.preventDefault();
    if (!canEdit || busy) return;
    const problem = addressProblem(email);
    setError(problem);
    if (problem) return;
    const refused = await onAdd(addressBody(email));
    if (refused === true) setEmail('');
    else if (typeof refused === 'string') setError(refused);
  };

  const columns = [
    { key: 'email', label: 'Address', render: (r) => html`<${RowTitle}>${r.email}<//>` },
    { key: 'reason', label: 'Reason', render: (r) => { const pill = reasonPill(r.reason); return html`<${StatusPill} status=${pill.status} label=${pill.label} size="sm" />`; } },
    { key: 'source', label: 'Added by', hideBelow: 'md', render: (r) => suppressionSource(r.source) },
    { key: 'created_at', label: 'Added', align: 'right', shrink: true, render: (r) => html`<span title=${when(utcOf(r.created_at))}>${ago(utcOf(r.created_at))}</span>` },
  ];

  return html`
    <${Panel} id="subscribers-suppressions" icon="ban" title="Suppression list" subtitle="Addresses that get no marketing email, whatever their consent says." flush>
      <form class="mcsh-staff-subs__add" noValidate onSubmit=${submit}>
        <div class="mcsh-staff-subs__add-row">
          <${Field} label="Add an address" error=${error} class="mcsh-staff-subs__add-field">
            <${TextInput} type="email" value=${email} maxlength=${SEARCH_MAX} placeholder="alex@example.com" autocomplete="off" spellcheck=${false}
              disabled=${!canEdit} onChange=${(text) => { setEmail(text); if (error) setError(''); }} />
          <//>
          <${Button} type="submit" size="sm" variant="accent" icon="plus" loading=${busy === 'add'} disabledReason=${reason} class="mcsh-staff-subs__add-go">Add address<//>
        </div>
        <p class="mcsh-hint">Added with the reason Manual. Flow emails still waiting for the address are canceled.</p>
      </form>
      <${Toolbar} count=${answer ? answer.total : undefined} countLabel=${answer?.total === 1 ? 'address' : 'addresses'}
        active=${filters.list_q ? [{ key: 'q', label: `Search: ${filters.list_q}`, onRemove: () => update({ list_q: '' }) }] : []}
        onReset=${filtered ? () => update({ list_q: '' }) : undefined}>
        <${SearchField} value=${filters.list_q} onChange=${(text) => update({ list_q: text })} debounce=${250} size="sm" placeholder="Search the list" ariaLabel="Search the suppression list" maxlength=${SEARCH_MAX} />
      <//>
      <${DataTable} rows=${rows} rowKey=${(r) => r.id} columns=${columns} stack=${true} loading=${read.loading && !answer}
        emptyIcon="ban" emptyTitle=${filtered ? 'No addresses match this search' : 'Nobody is on the list'}
        emptyBody=${filtered ? 'Try a different part of the address.' : 'An address lands here when someone selects the unsubscribe link, or when you add it above.'}
        emptyAction=${filtered ? html`<${Button} size="sm" variant="outline" onClick=${() => update({ list_q: '' })}>Clear search<//>` : undefined}
        menuLabel=${(r) => `Actions for ${r.email}`}
        rowMenu=${(r) => [{ label: 'Take off the list…', icon: 'x', disabled: Boolean(busy) || !canEdit, hint: reason || undefined, onClick: () => onLift(r) }]}
        pagination=${{ offset: filters.list_offset, limit: LIST_PAGE, total: answer ? answer.total : 0, onPageChange: (offset) => update({ list_offset: offset }, true) }} />
    <//>
  `;
}

/** Marketing › Subscribers. `me` is the signed-in member; only an admin changes anything. */
export function SubscribersTab({ me }) {
  const canEdit = Boolean(me) && can(me, 'admin');
  const reason = canEdit ? '' : needsRole('admin');
  const { filters: leadFilters, update: leadUpdate, reset: leadReset } = useUrlFilters(LEAD_FILTERS);
  const { filters: listFilters, update: listUpdate } = useUrlFilters(LIST_FILTERS);
  const settingsRead = useRead(`${BASE}/settings`);
  const leadsRead = useRead(`${BASE}?${leadQuery(leadFilters)}`);
  const listRead = useRead(`${BASE}/suppressions?${listQuery(listFilters)}`);
  const [busy, setBusy] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState(null);
  const { confirm, modal } = useStaffConfirm();

  const setLeads = (patch, paging) => leadUpdate(paging ? patch : { lead_offset: 0, ...patch });
  const setList = (patch, paging) => listUpdate(paging ? patch : { list_offset: 0, ...patch });

  const settings = useMemo(() => (settingsRead.data ? settingsOf(settingsRead.data) : null), [settingsRead.data]);
  const counts = useMemo(() => (leadsRead.data ? leadsOf(leadsRead.data).counts : null), [leadsRead.data]);
  const refused = [settingsRead, leadsRead].find((r) => r.status === 403 || r.status === 404);
  const ready = Boolean(settingsRead.data || settingsRead.error) && Boolean(leadsRead.data || leadsRead.error);
  const failed = [settingsRead, leadsRead, listRead].find((r) => r.error && r.status !== 403 && r.status !== 404);

  const reloadLists = () => { leadsRead.reload(); listRead.reload(); };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const result = await downloadExport(EXPORT_PATH, 'subscribers.csv');
      setExported(result);
      showToast(`${num(result.rows)} ${result.rows === 1 ? 'address' : 'addresses'} exported to ${result.name}`, 'success');
    } catch (err) {
      const said = err?.status === 429 ? limitSentence(err, describe(err)) : describe(err);
      showToast(`Could not export the subscribers · ${said}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  const deleteLead = async (row) => {
    const yes = await confirm({
      title: `Delete ${row.email}?`,
      body: html`<p>This removes the lead for good. The customer with this address, their consent and the suppression list are not touched, so an address that unsubscribed stays unsubscribed.</p>`,
      confirmLabel: 'Delete lead',
      danger: true,
      icon: 'trash',
    });
    if (!yes) return;
    setBusy(`lead:${row.id}`);
    try {
      await staffApi.delete(`${BASE}/${row.id}`);
      showToast(`${row.email} deleted from the leads`, 'success');
      if (leadFilters.lead_offset > 0 && leadsOf(leadsRead.data).rows.length === 1) leadUpdate({ lead_offset: Math.max(0, leadFilters.lead_offset - LEAD_PAGE) });
      else leadsRead.reload();
    } catch (err) {
      showToast(`Could not delete ${row.email} · ${describe(err)}`, 'error');
      leadsRead.reload();
    } finally {
      setBusy('');
    }
  };

  const addAddress = async (body) => {
    setBusy('add');
    try {
      const answer = await staffApi.post(`${BASE}/suppressions`, body);
      const address = textOf(answer?.suppression?.email, body.email);
      showToast(answer?.added === false ? `${address} was already on the suppression list` : `${address} added to the suppression list`, 'success');
      reloadLists();
      return true;
    } catch (err) {
      if (err?.status === 422 && fieldOf(err, ['email', 'reason'])) return describe(err);
      showToast(`Could not add ${body.email} · ${describe(err)}`, 'error');
      return false;
    } finally {
      setBusy('');
    }
  };

  const liftAddress = async (row) => {
    const yes = await confirm({
      title: `Take ${row.email} off the list?`,
      body: html`<p>${row.email} can get marketing email again, but this does not give their consent back. They are not mailed until they ask to be, by signing up to the newsletter again or by turning on marketing email in their account.</p>`,
      confirmLabel: 'Take off the list',
      icon: 'x',
    });
    if (!yes) return;
    setBusy(`lift:${row.id}`);
    try {
      await staffApi.delete(`${BASE}/suppressions/${row.id}`);
      showToast(`${row.email} taken off the suppression list`, 'success');
      reloadLists();
    } catch (err) {
      showToast(`Could not take ${row.email} off the list · ${describe(err)}`, 'error');
      reloadLists();
    } finally {
      setBusy('');
    }
  };

  if (refused?.status === 403) {
    return html`
      <div class="mcsh-staff-subs">
        <${StaffSection} icon="mail" title="Subscribers" />
        <${EmptyState} icon="lock" title="Admins change these" body="Only an admin can read or change subscribers. Ask one of them for what you need." />
      </div>
    `;
  }
  if (refused?.status === 404) {
    return html`
      <div class="mcsh-staff-subs">
        <${StaffSection} icon="mail" title="Subscribers" />
        <${EmptyState} icon="mail" title="Subscribers are not available on this server" body="The server did not answer with subscribers." />
      </div>
    `;
  }

  return html`
    <div class="mcsh-staff-subs">
      <${StaffSection} icon="mail" title="Subscribers" description="Newsletter sign-ups, and the addresses that asked not to be mailed."
        actions=${html`
          <${HelpTip} text=${EXPORT_HELP} label="What the export holds" />
          <${Button} size="sm" variant="outline" icon="download" loading=${exporting} disabledReason=${reason} onClick=${exportCsv}>Export CSV<//>
        `} />
      ${exported?.truncated && html`
        <${Callout} tone="warn" title=${`The file holds the first ${num(EXPORT_ROWS)} addresses`}
          actions=${html`<${Button} size="sm" variant="ghost" onClick=${() => setExported(null)}>Dismiss<//>`}>
          ${exported.name} stops at ${num(exported.rows)} rows because the list is longer. Some addresses are not in it.
        <//>
      `}
      ${failed && html`<${LoadError} message=${describe(failed.error)} onRetry=${() => { settingsRead.reload(); reloadLists(); }} />`}
      <${StaffGate} ready=${ready} wait=${html`<${StaffWait} tiles=${3} rows=${8} toolbar=${false} />`}>
        <${StatStrip} cols=${3}>
          <${Stat} icon="mail" label="Leads" value=${counts ? num(counts.leads) : undefined} sub="Gave an address to the form" loading=${!counts && !leadsRead.error} />
          <${Stat} icon="users" label="Consenting customers" value=${counts ? num(counts.consenting_customers) : undefined} sub="Active and agreed to email" loading=${!counts && !leadsRead.error} />
          <${Stat} icon="ban" label="Suppressed" value=${counts ? num(counts.suppressed) : undefined} sub="Get no marketing email" loading=${!counts && !leadsRead.error} />
        <//>
        ${settings && html`<${SettingsPanel} saved=${settings} canEdit=${canEdit} onSaved=${(answer) => settingsRead.set(answer)} />`}
        <${LeadsPanel} read=${leadsRead} filters=${leadFilters} update=${setLeads} reset=${leadReset} canEdit=${canEdit} settings=${settings || { enabled: false }} busy=${busy} onDelete=${deleteLead} />
        <${ListPanel} read=${listRead} filters=${listFilters} update=${setList} canEdit=${canEdit} busy=${busy} onAdd=${addAddress} onLift=${liftAddress} />
      <//>
      ${modal}
    </div>
  `;
}
