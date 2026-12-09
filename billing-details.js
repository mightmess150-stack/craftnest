/**
 * Who the account's invoices are made out to, and the dialog that changes it.
 *
 * Reads and saves `portal/billing-details` through the shared `BILLING` read.
 * The API renders every invoice PDF from these details when it is downloaded,
 * so a change here reaches the PDFs of past invoices too. The email is the
 * account's own and changes on the profile page.
 */
import { h } from '../vendor/preact.mjs';
import { useMemo, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useT } from '../lib/i18n.js';
import { useResource } from '../lib/panel-resource.js';
import { BILLING } from '../lib/account-data.js';
import { LIMITS, billingBody, billingLines, countryOptions, formOf } from '../lib/billing-details.js';
import { Alert, Field, Modal } from './ui.js';
import { showToast } from './toast.js';

const html = htm.bind(h);

function BillingDetailsDialog({ details, onClose, onSaved }) {
  const t = useT('account');
  const [values, setValues] = useState(() => formOf(details));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const countries = useMemo(countryOptions, []);
  const set = (key) => (e) => {
    const value = e.target.value;
    setValues((now) => ({ ...now, [key]: value }));
  };

  async function save(e) {
    e?.preventDefault?.();
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const saved = await api.patch('portal/billing-details', billingBody(values));
      onSaved(saved);
    } catch (err) {
      setProblem(formatApiError(err) || t('billingDetails.failed'));
      setBusy(false);
    }
  }

  const input = (key, label, { autocomplete, hint } = {}) => html`
    <${Field} label=${label} id=${`bd-${key}`} hint=${hint}>
      <input
        id=${`bd-${key}`}
        class="mcsh-input"
        type="text"
        maxlength=${LIMITS[key]}
        autocomplete=${autocomplete || 'off'}
        value=${values[key]}
        onInput=${set(key)}
        disabled=${busy}
      />
    <//>
  `;

  return html`
    <${Modal}
      title=${t('billingDetails.title')}
      onClose=${busy ? undefined : onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onClose}>${t('billingDetails.cancel')}</button>
        <button type="submit" form="billing-details-form" class="mcsh-btn mcsh-btn-accent" disabled=${busy}>
          ${busy ? t('billingDetails.saving') : t('billingDetails.save')}
        </button>
      `}
    >
      <form id="billing-details-form" class="mcsh-bd-form" onSubmit=${save} noValidate>
        <p class="mcsh-bd-lead">${t('billingDetails.lead')}</p>
        <div class="mcsh-bd-row">
          ${input('first_name', t('billingDetails.firstName'), { autocomplete: 'given-name' })}
          ${input('last_name', t('billingDetails.lastName'), { autocomplete: 'family-name' })}
        </div>
        ${input('company', t('billingDetails.company'), { autocomplete: 'organization', hint: t('billingDetails.optional') })}
        <${Field} label=${t('billingDetails.country')} id="bd-country">
          <select
            id="bd-country"
            class="mcsh-select"
            autocomplete="country"
            value=${values.country_code}
            onChange=${set('country_code')}
            disabled=${busy}
          >
            <option value="">${t('billingDetails.countryPlaceholder')}</option>
            ${countries.map((row) => html`<option key=${row.value} value=${row.value}>${row.label}</option>`)}
          </select>
        <//>
        ${input('line1', t('billingDetails.line1'), { autocomplete: 'address-line1' })}
        ${input('line2', t('billingDetails.line2'), { autocomplete: 'address-line2', hint: t('billingDetails.optional') })}
        <div class="mcsh-bd-row">
          ${input('city', t('billingDetails.city'), { autocomplete: 'address-level2' })}
          ${input('postal_code', t('billingDetails.postalCode'), { autocomplete: 'postal-code' })}
        </div>
        ${input('state', t('billingDetails.state'), { autocomplete: 'address-level1', hint: t('billingDetails.optional') })}
        <p class="mcsh-hint">
          ${t('billingDetails.emailNote', { email: details?.email || '' })}${' '}
          <a class="mcsh-link" href="/account/profile" onClick=${go('/account/profile')}>${t('billingDetails.profileLink')}</a>
        </p>
        ${problem && html`<${Alert} tone="error">${problem}<//>`}
      </form>
    <//>
  `;
}

/**
 * The "Billed to" block of an invoice: the details as the PDF prints them,
 * with Edit. Until they answer it keeps the height of three lines, so the
 * card it sits in does not grow under the reader.
 */
export function BilledTo() {
  const t = useT('account');
  const read = useResource(BILLING.key, BILLING.load, { words: () => 'failed' });
  const [open, setOpen] = useState(false);
  const details = read.data;
  const lines = billingLines(details);

  function saved(next) {
    read.setData(next);
    setOpen(false);
    showToast(t('billingDetails.saved'));
  }

  return html`
    <div class="mcsh-bl-billto">
      <div class="mcsh-bl-label-row">
        <p class="mcsh-bl-label">${t('billingDetails.billedTo')}</p>
        ${details && lines.length > 0 && html`
          <button type="button" class="mcsh-bl-link" onClick=${() => setOpen(true)}>
            <${Icon} name="pencil" size=${12} />${t('billingDetails.edit')}
          </button>
        `}
      </div>
      ${!details && !read.error && html`<div class="mcsh-skel mcsh-bl-billto--wait"></div>`}
      ${!details && read.error && html`<p class="mcsh-bl-billto-none">${t('billingDetails.unavailable')}</p>`}
      ${details && html`
        <address class="mcsh-bl-address">
          ${lines.map((line, i) => html`<span key=${i} class=${i === 0 ? 'is-lead' : ''}>${line}</span>`)}
          ${details.email && html`<span class="is-quiet">${details.email}</span>`}
        </address>
        ${lines.length === 0 && html`
          <p class="mcsh-bl-billto-none">${t('billingDetails.empty')}</p>
          <button type="button" class="mcsh-bl-btn mcsh-bl-btn--sm" onClick=${() => setOpen(true)}>
            <${Icon} name="plus" size=${13} />${t('billingDetails.add')}
          </button>
        `}
      `}
      ${open && html`<${BillingDetailsDialog} details=${details} onClose=${() => setOpen(false)} onSaved=${saved} />`}
    </div>
  `;
}
