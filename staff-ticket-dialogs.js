/**
 * The three dialogs a ticket's actions open: hand it to a teammate or
 * another department (Transfer), give it back to the queue (Release) and
 * pass it up a tier (Escalate). Each collects a line for whoever picks the
 * ticket up and calls back with it; the page makes the request.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { roleLabel } from '../lib/staff-view.js';
import { Button, Field, PickField, StaffModal, TextArea, departmentOptions } from './staff-ui.js';

const html = htm.bind(h);

/** Hand the ticket to a teammate or another department, with a line for whoever picks it up. */
export function Transfer({ team, departments, current, busy, onTransfer, onClose }) {
  const [agent, setAgent] = useState('');
  const [department, setDepartment] = useState('');
  const [note, setNote] = useState('');
  const ready = agent || department;
  const submit = (e) => {
    e.preventDefault();
    if (!ready) return;
    onTransfer({ agent_id: agent ? Number(agent) : undefined, department: department || undefined, note: note.trim() || undefined });
    onClose();
  };
  return html`
    <${StaffModal} title="Transfer ticket" subtitle="To a teammate, another department, or both" icon="arrow-right-left" size="sm" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-transfer" variant="accent" icon="arrow-right-left" disabled=${!ready} loading=${busy}>Transfer ticket<//>
      `}
    >
      <form id="staff-transfer" class="mcsh-stack mcsh-staff-transfer" onSubmit=${submit}>
        <${PickField} id="tr-agent" label="To a teammate" value=${agent} disabled=${busy}
          options=${[{ value: '', label: 'Keep the assignee' }, ...team.filter((m) => !m.is_me).map((m) => ({ value: String(m.user_id), label: m.name, hint: m.can_sign_in ? roleLabel(m.role) : 'no password yet', disabled: !m.can_sign_in }))]}
          onChange=${setAgent} />
        <${PickField} id="tr-dept" label="To a department" value=${department} disabled=${busy}
          options=${[{ value: '', label: 'Keep the department' }, ...departmentOptions(departments, current).filter((o) => o.value !== current)]}
          onChange=${setDepartment} />
        <${Field} label="Note for whoever picks it up" id="tr-note" optional hint="Only staff see this note">
          <${TextArea} rows=${2} value=${note} maxlength="2000" disabled=${busy} onChange=${setNote} />
        <//>
      </form>
    <//>
  `;
}

/** Give the ticket back to the queue, with a line for whoever takes it next. */
export function ReleaseModal({ busy, onRelease, onClose }) {
  const [note, setNote] = useState('');
  const submit = (e) => { e.preventDefault(); onRelease(note.trim()); };
  return html`
    <${StaffModal} title="Release to the queue" subtitle="Someone else takes it from here" icon="user-minus" size="sm" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-release" variant="accent" icon="user-minus" loading=${busy}>Release ticket<//>
      `}
    >
      <form id="staff-release" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Note for whoever takes it" id="rl-note" optional hint="Only staff see this note">
          <${TextArea} rows=${3} maxlength="2000" value=${note} disabled=${busy} onChange=${setNote} />
        <//>
        <p class="mcsh-quiet mcsh-sm">Any server access this ticket gave you ends with your hold on it.</p>
      </form>
    <//>
  `;
}

/**
 * Pass the ticket up a tier, back into the queue there. Tiers 1 and 2 send
 * it above themselves; Tier 3 can also lower an escalation or clear it.
 */
export function EscalateModal({ tier, current, busy, onEscalate, onClose }) {
  const choices = [
    tier < 2 && { value: '2', label: 'Tier 2', hint: 'Watches servers, asks for access, reviews moderation' },
    (tier < 3 || current !== 3) && { value: '3', label: 'Tier 3', hint: 'Acts on servers and accounts directly' },
    tier >= 3 && current === 3 && { value: '2', label: 'Tier 2', hint: 'Lower it: Tier 2 can take it' },
    tier >= 3 && current && { value: '', label: 'Any tier', hint: 'Clear the escalation' },
  ].filter(Boolean);
  const [target, setTarget] = useState(choices[0]?.value ?? '');
  const [note, setNote] = useState('');
  const submit = (e) => { e.preventDefault(); onEscalate(target ? Number(target) : null, note.trim()); };
  return html`
    <${StaffModal} title=${tier >= 3 && current ? 'Change the escalation' : 'Escalate the ticket'} subtitle="It goes back to the queue, offered only to that tier and above" icon="arrow-up" size="sm" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-escalate" variant="accent" icon="arrow-up" disabled=${!choices.length} loading=${busy}>${target ? `Escalate to Tier ${target}` : 'Clear the escalation'}<//>
      `}
    >
      <form id="staff-escalate" class="mcsh-stack" onSubmit=${submit}>
        <${PickField} id="es-tier" label="To" value=${target} options=${choices} onChange=${setTarget} disabled=${busy} />
        <${Field} label="What has been tried" id="es-note" optional hint="For the engineer who takes it. Only staff see it.">
          <${TextArea} rows=${3} maxlength="2000" value=${note} disabled=${busy} onChange=${setNote} />
        <//>
      </form>
    <//>
  `;
}
