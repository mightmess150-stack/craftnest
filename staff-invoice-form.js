/**
 * Raise an invoice by hand: a setup fee, an add-on, a correction, or several
 * of them on one invoice.
 *
 * A dialog on the invoices list and the customer hub, in three panels:
 * Customer (search, or start with one; optionally tie the lines to one of
 * their orders so the invoice shows on the order's invoice list), Line items
 * (up to fifty, each a description, a quantity and a unit price, then the
 * tax, with the running total in the panel's foot) and Terms (due days, a
 * note the customer sees, whether to email it). Each line comes to its
 * quantity times its unit price rounded to the currency's smallest unit, as
 * the API prices it. The one primary button says what it raises: "Raise
 * invoice for $12.00".
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { SkeletonRows } from './skeleton.js';
import {
  Avatar,
  Button,
  Checkbox,
  ChoiceCard,
  Field,
  IconButton,
  Panel,
  PickField,
  StaffModal,
  TextArea,
  TextInput,
  customerName,
  dateOnly,
  describe,
  humanize,
  money,
  useLoad,
} from './staff-ui.js';

const html = htm.bind(h);

/** The most lines one invoice raised by hand carries, as the API takes them. */
const MAX_LINES = 50;

let lineSeq = 0;
const blankLine = () => ({ key: ++lineSeq, description: '', quantity: '1', unitPrice: '' });

/** Decimal places of the currency's smallest unit: 2 for USD, 0 for JPY. */
function fractionDigits(currency) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch {
    return 2;
  }
}

/** Quantity times unit price, rounded half up to the currency's smallest unit; 0 until both are set. */
function lineTotal(line, digits) {
  const quantity = Number(line.quantity);
  const price = Number(line.unitPrice);
  if (!(quantity > 0) || !(price > 0)) return 0;
  const exact = quantity * price;
  const shifted = Math.round(Number(`${exact}e${digits}`));
  return Number.isFinite(shifted) ? shifted / 10 ** digits : Math.round(exact * 10 ** digits) / 10 ** digits;
}

const lineReady = (line, digits) => Boolean(line.description.trim()) && lineTotal(line, digits) > 0;

function InvoiceLine({ line, index, count, currency, digits, disabled, onChange, onRemove }) {
  const many = count > 1;
  return html`
    <div class="mcsh-stack" role=${many ? 'group' : undefined} aria-label=${many ? `Line ${index + 1}` : undefined}>
      <${Field} label=${many ? `Line item ${index + 1}` : 'Line item'} id=${`inv-desc-${line.key}`} required hint=${index === 0 ? 'What the customer reads on the invoice' : undefined}>
        <${TextInput} value=${line.description} maxlength="500" placeholder=${index === 0 ? 'Setup fee for the dedicated IP' : 'Extra backup slot'} onChange=${(v) => onChange(line.key, { description: v })} disabled=${disabled} />
      <//>
      <div class="mcsh-staff-grid mcsh-staff-grid--pair">
        <${Field} label="Quantity" id=${`inv-qty-${line.key}`}>
          <${TextInput} type="number" min="0.0001" max="100000" step="0.0001" value=${line.quantity} onChange=${(v) => onChange(line.key, { quantity: v })} disabled=${disabled} />
        <//>
        <${Field} label=${`Unit price (${currency})`} id=${`inv-price-${line.key}`} required>
          <${TextInput} type="number" min="0.0001" step="0.0001" placeholder=${digits > 0 ? '12.00' : '1200'} max="10000000" value=${line.unitPrice} onChange=${(v) => onChange(line.key, { unitPrice: v })} disabled=${disabled} />
        <//>
      </div>
      ${many && html`
        <div class="mcsh-staff-inline mcsh-staff-inline--between">
          <span class="mcsh-quiet mcsh-sm">Line total ${money(lineTotal(line, digits), currency)}</span>
          <${IconButton} icon="trash" label=${`Remove line ${index + 1}`} disabled=${disabled} onClick=${() => onRemove(line.key)} />
        </div>
      `}
    </div>
  `;
}

function CustomerPicker({ value, onPick, disabled }) {
  const [q, setQ] = useState('');
  const [needle, setNeedle] = useState('');
  const results = useLoad(() => (needle.trim().length >= 2 ? staffApi.get(`staff/search?q=${encodeURIComponent(needle.trim())}`) : Promise.resolve(null)), [needle]);
  useEffect(() => {
    const t = setTimeout(() => setNeedle(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const customers = (results.data?.customers || []).slice(0, 5);
  const searching = needle.trim().length >= 2;

  if (value) {
    return html`
      <div class="mcsh-staff-picked">
        <${Avatar} text=${value.email || value.name} size=${28} />
        <span class="mcsh-staff-who__text">
          <span class="mcsh-staff-who__name">${customerName(value)}</span>
          <span class="mcsh-staff-who__mail">${value.email}</span>
        </span>
        <${Button} size="sm" variant="quiet" icon="arrow-right-left" onClick=${() => onPick(null)} disabled=${disabled}>Change<//>
      </div>
    `;
  }
  return html`
    <${Field} label="Customer" id="inv-cust" required hint=${searching && !results.loading && customers.length === 0 ? `Nobody matches “${needle.trim()}”` : 'Search by email or name'}>
      <${TextInput} type="search" placeholder="jane@example.com" maxlength="200" value=${q} onChange=${setQ} disabled=${disabled} autocomplete="off" data-autofocus="true" />
    <//>
    ${results.loading && searching && html`<${SkeletonRows} rows=${2} height="2.75rem" panel=${false} />`}
    ${customers.length > 0 && html`
      <div class="mcsh-staff-choices mcsh-staff-choices--stack" role="radiogroup" aria-label="Matching customers">
        ${customers.map((c) => html`
          <${ChoiceCard} key=${c.id} on=${false} icon="user" title=${customerName(c)} body=${c.email !== customerName(c) ? c.email : undefined} disabled=${disabled} onPick=${() => onPick(c)} />
        `)}
      </div>
    `}
  `;
}

export function NewInvoiceDrawer({ customer: initialCustomer = null, onClose, onCreated }) {
  const [customer, setCustomer] = useState(initialCustomer);
  const [serviceId, setServiceId] = useState('');
  const [lines, setLines] = useState(() => [blankLine()]);
  const [tax, setTax] = useState('0');
  const [dueDays, setDueDays] = useState('7');
  const [notes, setNotes] = useState('');
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState(false);

  const hub = useLoad(() => (customer?.id ? staffApi.get(`staff/customers/${customer.id}`).catch(() => null) : Promise.resolve(null)), [customer?.id]);
  const services = (hub.data?.services || []).filter((s) => !['terminated', 'pending_termination'].includes(String(s.status)));
  const currency = customer?.currency || hub.data?.customer?.currency || 'USD';
  const digits = fractionDigits(currency);
  const subtotal = lines.reduce((sum, line) => sum + lineTotal(line, digits), 0);
  const taxAmount = Number(tax) || 0;
  const total = subtotal + taxAmount;
  const unfinished = lines.findIndex((line) => !lineReady(line, digits));
  const ready = Boolean(customer?.id && unfinished === -1 && taxAmount >= 0);
  const dueOn = new Date(Date.now() + (Number(dueDays) || 0) * 86400000);

  const editLine = (key, patch) => setLines((all) => all.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  const removeLine = (key) => setLines((all) => (all.length > 1 ? all.filter((line) => line.key !== key) : all));
  const addLine = () => setLines((all) => (all.length < MAX_LINES ? [...all, blankLine()] : all));

  const submit = async (e) => {
    e?.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      const out = await staffApi.post('staff/invoices', {
        customer_id: customer.id,
        lines: lines.map((line) => ({
          description: line.description.trim(),
          quantity: String(Number(line.quantity)),
          unit_price: String(Number(line.unitPrice)),
          service_id: serviceId ? Number(serviceId) : null,
        })),
        tax: taxAmount.toFixed(digits),
        currency,
        due_days: Number(dueDays) || 0,
        notes: notes.trim() || null,
        send_email: sendEmail,
      });
      showToast(`${out?.invoice_number || 'Invoice'} raised for ${money(out?.total ?? total, out?.currency || currency)} · ${customerName(customer)}${sendEmail ? ' · emailed' : ''}`);
      onCreated?.(out);
    } catch (err) {
      showToast(`Could not raise the invoice for ${customerName(customer)} · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
    <${Button} variant="accent" icon="receipt" type="submit" form="staff-new-invoice" disabled=${!ready} loading=${busy}>${total > 0 ? `Raise invoice for ${money(total, currency)}` : 'Raise invoice'}<//>
  `;

  return html`
    <${StaffModal} title="New invoice" subtitle="Raised by hand: a setup fee, an add-on, a correction" icon="receipt" size="lg" footer=${footer} busy=${busy} onClose=${onClose}>
      <form id="staff-new-invoice" class="mcsh-stack" onSubmit=${submit}>
        <${Panel} title="Customer" subtitle="Who pays, and which of their orders the lines belong to">
          <${CustomerPicker} value=${customer} disabled=${busy} onPick=${(c) => { setCustomer(c); setServiceId(''); }} />
          ${customer && hub.loading && html`<${SkeletonRows} rows=${1} height="2.5rem" panel=${false} />`}
          ${customer && !hub.loading && services.length > 0 && html`
            <${PickField} id="inv-service" label="For an order" value=${serviceId} disabled=${busy} hint="Optional; the invoice then shows on the order's list"
              options=${[{ value: '', label: 'The account, not one order' }, ...services.map((s) => ({ value: String(s.id), label: s.hostname || s.product_name || `#${s.id}`, hint: `${s.product_name || ''}${s.product_name ? ' · ' : ''}${humanize(s.status)}` }))]}
              onChange=${setServiceId} />
          `}
        <//>
        <${Panel} title="Line items" subtitle=${`${lines.length === 1 ? 'One line' : `${lines.length} lines`}, priced in ${currency}`}
          footer=${html`
            <span class="mcsh-quiet mcsh-sm">Subtotal ${money(subtotal, currency)} · Tax ${money(taxAmount, currency)}</span>
            <strong>Total ${money(total, currency)}</strong>
          `}>
          ${lines.map((line, index) => html`
            <${InvoiceLine} key=${line.key} line=${line} index=${index} count=${lines.length} currency=${currency} digits=${digits} disabled=${busy} onChange=${editLine} onRemove=${removeLine} />
          `)}
          <div class="mcsh-staff-inline mcsh-staff-inline--between">
            <${Button} size="sm" icon="plus" disabled=${busy || lines.length >= MAX_LINES} onClick=${addLine}
              title=${lines.length >= MAX_LINES ? `An invoice carries at most ${MAX_LINES} lines` : undefined}>Add line<//>
            ${lines.length > 1 && unfinished !== -1 && html`<span class="mcsh-quiet mcsh-sm">Line ${unfinished + 1} needs a description and a price, or remove it</span>`}
          </div>
          <div class="mcsh-staff-grid mcsh-staff-grid--pair">
            <${Field} label=${`Tax (${currency})`} id="inv-tax" hint="An amount for the whole invoice; 0 when none applies">
              <${TextInput} type="number" min="0" step=${digits > 0 ? (1 / 10 ** digits).toFixed(digits) : '1'} max="10000000" value=${tax} onChange=${setTax} disabled=${busy} />
            <//>
          </div>
        <//>
        <${Panel} title="Terms" subtitle="When it is due, what the customer reads, whether they hear about it">
          <div class="mcsh-staff-grid mcsh-staff-grid--pair">
            <${Field} label="Due in (days)" id="inv-due" hint=${`Due ${dateOnly(dueOn)}${Number(dueDays) === 0 ? ' · today' : ''}`}>
              <${TextInput} type="number" min="0" max="365" value=${dueDays} onChange=${setDueDays} disabled=${busy} />
            <//>
          </div>
          <${Field} label="Note on the invoice" id="inv-notes" optional hint="Shown to the customer under the line items">
            <${TextArea} rows=${2} maxlength="2000" value=${notes} onChange=${setNotes} disabled=${busy} placeholder="Agreed with you on the 3rd; thanks for your patience" />
          <//>
          <${Checkbox} checked=${sendEmail} onChange=${setSendEmail} disabled=${busy} label="Email the customer the invoice" description="The invoice email with a link to pay; off for one you will send yourself" />
        <//>
      </form>
    <//>
  `;
}
