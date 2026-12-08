/**
 * Saved reports, on the report builder (`pages/staff-reports.js`): the panel
 * that lists a member's own reports and the ones shared with the team, and
 * the dialog that saves one. A saved report is a view of the `report` list
 * (`staff/views`): its query is the builder's address, and it may be mailed
 * on a schedule (daily or weekly at 07:00 in the brand's time) to up to 20
 * addresses. Only the member who saved a report changes it or deletes it.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { RECIPIENTS_MAX, SCHEDULES, checkSavedReport, parseRecipients, scheduleWords } from '../lib/staff-billing.js';
import { can } from '../lib/staff-view.js';
import {
  Button, Callout, Checkbox, EmptyState, Field, Menu, Panel, PickField, RowSub, RowTitle, StaffModal, TextArea, TextInput, ago, iconNode, needsRole, useStaffConfirm, when,
} from './staff-ui.js';

const html = htm.bind(h);

/** The words a refusal of the views route is shown in. */
function reasonOf(err) {
  const detail = err?.detail ?? err?.message;
  if (typeof detail === 'string' && detail) return detail;
  if (detail && typeof detail === 'object') return detail.message || detail.detail || 'The report was not saved';
  return 'The report was not saved';
}

/**
 * Save the report the builder shows, as a new one (`view` is null) or over
 * one the member owns. `query` is what the builder keeps in its address. The
 * schedule and its recipients are for billing roles, which is everyone who
 * can open the builder; a scheduled report needs an address to send to.
 */
export function SaveReportDialog({ view, query, me, onSaved, onClose }) {
  const editing = Boolean(view);
  const [name, setName] = useState(view?.name || '');
  const [shared, setShared] = useState(Boolean(view?.shared));
  const [schedule, setSchedule] = useState(view?.schedule || '');
  const [recipients, setRecipients] = useState((view?.recipients || []).join(', '));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [taken, setTaken] = useState('');
  const canShare = can(me, 'support');
  const errors = checkSavedReport({ name, schedule, recipients });
  const shown = tried ? errors : {};

  const pickSchedule = (next) => {
    setSchedule(next);
    // A scheduled report goes to somebody: the member's own address until they name others.
    if (next && !recipients.trim() && me?.email) setRecipients(me.email);
  };

  const submit = async (e) => {
    e?.preventDefault();
    if (busy) return;
    setTried(true);
    if (Object.keys(errors).length) {
      document.getElementById(errors.name ? 'rs-name' : 'rs-recipients')?.focus();
      return;
    }
    const list = schedule ? parseRecipients(recipients).list : [];
    setBusy(true);
    setFailure('');
    setTaken('');
    try {
      const body = { name: name.trim(), query, shared: canShare && shared, schedule: schedule || null, recipients: schedule ? list : null };
      const saved = editing
        ? await staffApi.patch(`staff/views/${encodeURIComponent(view.id)}`, body)
        : await staffApi.post('staff/views', { entity: 'report', pinned: false, ...body });
      showToast(`Report “${name.trim()}” ${editing ? 'updated' : 'saved'}${schedule ? ` · mailed ${schedule === 'daily' ? 'every day' : 'every Monday'} at 07:00` : ''}`);
      onSaved?.(saved);
    } catch (err) {
      const why = reasonOf(err);
      if (err?.status === 409) {
        setTaken(why);
        document.getElementById('rs-name')?.focus();
      } else setFailure(why);
      showToast(`Could not ${editing ? 'update' : 'save'} the report · ${why}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} variant="accent" icon="save" type="submit" form="staff-save-report" loading=${busy}>${editing ? 'Save changes' : 'Save report'}<//>
  `;
  return html`
    <${StaffModal} title=${editing ? 'Update this report' : 'Save this report'} subtitle=${editing ? 'The report below replaces what was saved' : 'It keeps the figure, the split, the chart and the period'} icon="save" size="md" footer=${footer} busy=${busy} onClose=${onClose}>
      <form id="staff-save-report" class="mcsh-stack" onSubmit=${submit} noValidate>
        <${Field} label="Name" id="rs-name" required error=${shown.name || taken || ''}>
          <${TextInput} value=${name} onChange=${(v) => { setName(v); setTaken(''); }} maxlength="80" placeholder="Weekly revenue by plan" data-autofocus="true" autocomplete="off" disabled=${busy} />
        <//>
        ${canShare && html`<${Checkbox} label="Share with the team" description="Everyone on the team can open it. Only you can change it." checked=${shared} onChange=${setShared} disabled=${busy} />`}
        <${PickField} id="rs-schedule" label="Mail it" value=${schedule} options=${SCHEDULES} onChange=${pickSchedule} disabled=${busy}
          hint="Sent in the brand's time. A mailed report covers the same number of days again each time, ending the day before." />
        ${schedule && html`
          <${Field} label="Send it to" id="rs-recipients" required error=${shown.recipients || ''} hint=${`Up to ${RECIPIENTS_MAX} addresses, separated by commas or spaces. Billing roles and higher can receive reports.`}>
            <${TextArea} rows=${2} maxlength="2000" value=${recipients} onChange=${setRecipients} placeholder="billing@example.com, finance@example.com" disabled=${busy} />
          <//>
        `}
        ${failure && html`<${Callout} tone="danger" compact>${failure}<//>`}
      </form>
    <//>
  `;
}

/**
 * The saved reports of the brand's team: the member's own first, then the
 * ones shared with them. `active` is the id of the report the builder shows
 * exactly. Load puts a report on the builder; Update and Delete are the
 * owner's.
 */
export function SavedReports({ views, loaded, supported, error, me, active, onLoad, onSave, onUpdate, onDelete }) {
  const { confirm, modal } = useStaffConfirm();
  const list = Array.isArray(views) ? views : [];
  const canWrite = supported && can(me, 'billing');

  const remove = async (view) => {
    const ok = await confirm({
      title: `Delete “${view.name}”?`,
      body: html`<p>${view.shared ? 'The team loses it too. ' : ''}${view.schedule ? 'It is no longer mailed. ' : ''}This cannot be undone.</p>`,
      confirmLabel: 'Delete report',
      danger: true,
    });
    if (ok) onDelete(view);
  };

  return html`
    <${Panel} icon="layers" title="Saved reports" subtitle="Yours and the ones shared with the team"
      action=${supported && html`<${Button} size="sm" variant="outline" icon="plus" onClick=${onSave} disabledReason=${canWrite ? undefined : needsRole('billing')}>Save as new…<//>`}>
      ${!supported ? html`<${Callout} tone="muted" compact>Saved reports are not available on this server.<//>`
        : error && !list.length ? html`<${Callout} tone="danger" compact>${error}<//>`
          : loaded && list.length === 0 ? html`<${EmptyState} compact icon="layers" title="No saved reports yet" body="Set up a report you read often and save it. It can be mailed to the team every morning or every Monday." />`
            : html`
              <ul class="mcsh-staff-saved">
                ${list.map((v) => html`
                  <li key=${v.id} class=${`mcsh-staff-saved__row${active === v.id ? ' is-on' : ''}`}>
                    <div class="mcsh-staff-saved__copy">
                      <${RowTitle}>${v.name}<//>
                      <${RowSub} title=${`${v.mine ? 'Yours' : `Shared by ${v.owner_name || 'a teammate'}`} · saved ${when(v.updated_at)}`}>${[v.mine ? (v.shared ? 'Yours, shared' : 'Yours') : `Shared by ${v.owner_name || 'a teammate'}`, v.updated_at ? ago(v.updated_at) : ''].filter(Boolean).join(' · ')}<//>
                      ${v.schedule && html`<span class="mcsh-staff-saved__mail">${iconNode('mail', 12)}${scheduleWords(v.schedule)}${Array.isArray(v.recipients) ? ` · ${v.recipients.length === 1 ? '1 address' : `${v.recipients.length} addresses`}` : ''}</span>`}
                    </div>
                    <div class="mcsh-staff-saved__acts">
                      ${active === v.id ? html`<span class="mcsh-quiet mcsh-xs">Showing</span>` : html`<${Button} size="sm" variant="outline" onClick=${() => onLoad(v)}>Load<//>`}
                      ${v.mine && canWrite && html`
                        <${Menu} ariaLabel=${`Actions for ${v.name}`} items=${[
                          { label: 'Update…', icon: 'pencil', hint: 'Replace it with the report on screen', onClick: () => onUpdate(v) },
                          { separator: true },
                          { label: 'Delete…', icon: 'trash', danger: true, onClick: () => remove(v) },
                        ]} />
                      `}
                    </div>
                  </li>
                `)}
              </ul>
            `}
      ${modal}
    <//>
  `;
}

