/**
 * Open a ticket on a customer's behalf, after a call or to reach out about
 * something staff noticed first. The customer sees a system line saying
 * staff opened it, then the message, and is emailed like any reply.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { navigate } from '../router.js';
import { PRIORITIES } from '../lib/staff-tickets.js';
import { showToast } from './toast.js';
import {
  Avatar, Button, Checkbox, Field, PickField, StaffModal, TextArea, TextInput, customerName, departmentOptions, describe, useDepartments, useLoad,
} from './staff-ui.js';

const html = htm.bind(h);

function CustomerPicker({ value, onPick }) {
  const [q, setQ] = useState('');
  const [needle, setNeedle] = useState('');
  useEffect(() => { const t = setTimeout(() => setNeedle(q), 250); return () => clearTimeout(t); }, [q]);
  const results = useLoad(() => (needle.trim().length >= 2 ? staffApi.get(`staff/search?q=${encodeURIComponent(needle.trim())}`) : Promise.resolve(null)), [needle]);
  const customers = results.data?.customers || [];
  if (value) {
    return html`
      <div class="mcsh-staff-picked">
        <${Avatar} text=${value.email || value.name} size=${28} />
        <span class="mcsh-staff-who__text"><span class="mcsh-staff-who__name">${customerName(value)}</span><span class="mcsh-staff-who__mail">${value.email}</span></span>
        <${Button} size="sm" onClick=${() => onPick(null)}>Change<//>
      </div>
    `;
  }
  return html`
    <${Field} label="Customer" id="tk-cust" required hint=${needle.trim().length >= 2 && !results.loading && !customers.length ? `Nobody matches “${needle.trim()}”.` : 'Search by email or name.'}>
      <${TextInput} autofocus placeholder="sam@example.com" maxlength="200" value=${q} onChange=${setQ} autocomplete="off" />
      ${customers.length > 0 && html`
        <ul class="mcsh-staff-picklist" role="listbox" aria-label="Matching customers">
          ${customers.slice(0, 6).map((c) => html`<li key=${c.id}><button type="button" role="option" onClick=${() => onPick(c)}><${Avatar} text=${c.email || c.name} size=${24} /><span class="mcsh-staff-who__text"><span class="mcsh-staff-who__name">${customerName(c)}</span><span class="mcsh-staff-who__mail">${c.email}</span></span></button></li>`)}
        </ul>
      `}
    <//>
  `;
}

export function NewTicketModal({ customer: initialCustomer = null, onClose, onCreated }) {
  const [customer, setCustomer] = useState(initialCustomer);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [priority, setPriority] = useState('medium');
  const [department, setDepartment] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [assignMe, setAssignMe] = useState(true);
  const [busy, setBusy] = useState(false);
  const departments = useDepartments();
  const hub = useLoad(() => (customer?.id ? staffApi.get(`staff/customers/${customer.id}`).catch(() => null) : Promise.resolve(null)), [customer?.id]);
  const services = (hub.data?.services || []).filter((s) => !['terminated', 'pending_termination'].includes(String(s.status)));
  const ready = customer?.id && subject.trim() && body.trim();

  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const out = await staffApi.post('chat/staff/conversations', {
        customer_id: customer.id,
        subject: subject.trim(),
        body: body.trim(),
        priority,
        department: department || null,
        service_id: serviceId ? Number(serviceId) : null,
        assign_to_me: assignMe,
      });
      showToast(`Ticket #${out?.conversation_number || out?.id} opened for ${customerName(customer)}`);
      onCreated?.(out);
      if (out?.id) navigate(`/staff/inbox/${out.id}`);
    } catch (err) {
      showToast(`Could not open a ticket for ${customerName(customer)} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${StaffModal}
      title="New ticket"
      subtitle="Opened on the customer's behalf"
      icon="inbox"
      onClose=${onClose}
      busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-new-ticket" variant="accent" icon="send" disabled=${!ready} loading=${busy}>Open ticket<//>
      `}
    >
      <form id="staff-new-ticket" class="mcsh-stack" onSubmit=${submit}>
        <${CustomerPicker} value=${customer} onPick=${(c) => { setCustomer(c); setServiceId(''); }} />
        <${Field} label="Subject" id="tk-subject" required>
          <${TextInput} value=${subject} maxlength="255" onChange=${setSubject} disabled=${busy} />
        <//>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${PickField} id="tk-priority" label="Priority" value=${priority} disabled=${busy} options=${PRIORITIES.filter((p) => p.value)} onChange=${setPriority} />
          <${PickField} id="tk-department" label="Department" value=${department} disabled=${busy} options=${[{ value: '', label: 'No department' }, ...departmentOptions(departments)]} onChange=${setDepartment} />
          ${customer && services.length > 0 && html`
            <${PickField} id="tk-service" label="About an order" hint="Leave it on the account when the ticket is not about one server." value=${serviceId} disabled=${busy}
              options=${[{ value: '', label: 'The account' }, ...services.map((s) => ({ value: String(s.id), label: s.hostname || s.product_name || `#${s.id}` }))]}
              onChange=${setServiceId} />
          `}
        </div>
        <${Field} label="Message to the customer" id="tk-body" required hint="They get it by email and see it in their support area.">
          <${TextArea} rows=${5} value=${body} maxlength="20000" onChange=${setBody} disabled=${busy} />
        <//>
        <${Checkbox} checked=${assignMe} disabled=${busy} onChange=${setAssignMe} label="Assign it to me" description="Otherwise it waits in the queue for the department" />
      </form>
    <//>
  `;
}
