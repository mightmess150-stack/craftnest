/**
 * Create an account for someone who ordered by phone or email.
 *
 * No password is chosen here: the customer gets a link to set their own, so
 * staff never know it. The modal opens from the customers directory.
 */
import { h } from '../vendor/preact.mjs';
import { useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { navigate } from '../router.js';
import { showToast } from './toast.js';
import { Button, Checkbox, Field, StaffModal, TextInput, describe } from './staff-ui.js';

const html = htm.bind(h);

export function NewCustomerModal({ onClose, onCreated }) {
  const [form, setForm] = useState({ email: '', first_name: '', last_name: '', company: '', phone: '', currency: '' });
  const [sendSetup, setSendSetup] = useState(true);
  const [busy, setBusy] = useState(false);
  const set = (key) => (value) => setForm((prev) => ({ ...prev, [key]: value }));
  const ready = /.+@.+\..+/.test(form.email.trim());

  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const body = { email: form.email.trim(), send_setup_email: sendSetup };
      for (const key of ['first_name', 'last_name', 'company', 'phone']) if (form[key].trim()) body[key] = form[key].trim();
      if (form.currency.trim()) body.currency = form.currency.trim().toUpperCase();
      const out = await staffApi.post('staff/customers', body);
      showToast(out?.setup_email_sent ? `Customer ${body.email} created · set-password link sent` : `Customer ${body.email} created`);
      onCreated?.(out);
      if (out?.customer?.id) navigate(`/staff/customers/${out.customer.id}`);
    } catch (err) {
      showToast(`Could not create ${form.email.trim()} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${StaffModal}
      title="New customer"
      subtitle="They set their own password from the link; staff never see it"
      icon="user-plus"
      onClose=${onClose}
      busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-new-customer" variant="accent" icon="user-plus" loading=${busy} disabled=${!ready}>Create customer<//>
      `}
    >
      <form id="staff-new-customer" class="mcsh-stack" onSubmit=${submit}>
        <${Field} label="Email" id="nc-email" required hint="Their sign-in, and where the set-password link goes">
          <${TextInput} type="email" autofocus maxlength="255" value=${form.email} onChange=${set('email')} disabled=${busy} placeholder="name@example.com" />
        <//>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${Field} label="First name" id="nc-first" optional><${TextInput} value=${form.first_name} maxlength="100" onChange=${set('first_name')} disabled=${busy} /><//>
          <${Field} label="Last name" id="nc-last" optional><${TextInput} value=${form.last_name} maxlength="100" onChange=${set('last_name')} disabled=${busy} /><//>
          <${Field} label="Company" id="nc-company" optional><${TextInput} value=${form.company} maxlength="255" onChange=${set('company')} disabled=${busy} /><//>
          <${Field} label="Phone" id="nc-phone" optional><${TextInput} type="tel" value=${form.phone} maxlength="50" onChange=${set('phone')} disabled=${busy} /><//>
          <${Field} label="Currency" id="nc-currency" optional hint="Blank picks the brand's default"><${TextInput} mono value=${form.currency} maxlength="3" placeholder="USD" onChange=${set('currency')} disabled=${busy} /><//>
        </div>
        <${Checkbox} checked=${sendSetup} onChange=${setSendSetup} disabled=${busy} label="Email them a link to set their password" />
      </form>
    <//>
  `;
}
