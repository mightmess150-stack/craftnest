/**
 * The coupon editor: one dialog for a new coupon and for changing one, set
 * out in the order a person decides it. The type first, then the code, the
 * discount, the products it applies to, the limits and dates, and the rules.
 * One sentence at the top reads the coupon back as it stands and changes as
 * the form does. What the API would refuse is said under the field and the
 * first bad one takes the focus. Closing with changes that were not saved
 * asks first.
 *
 * The API lets the code, the kind and the currency be set once, so those
 * lock when a coupon is edited. A coupon applies to the first invoice of a
 * new order; that is a rule of the checkout, stated here and not a switch.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import {
  COUPON_CAMPAIGN_MAX, COUPON_FIELD_IDS, couponDirty, couponErrors, couponForm, couponPatch, couponPayload, couponSummary, discountText, newCouponForm,
} from '../lib/staff-billing.js';
import {
  Button, Callout, Checkbox, ChoiceCard, Field, StaffModal, TextInput, describe, useStaffConfirm,
} from './staff-ui.js';

const html = htm.bind(h);

/** One panel of the editor: a number, a name, a line of what it decides, and its fields. */
function Step({ n, title, hint, children }) {
  return html`
    <section class="mcsh-staff-editor__step">
      <header class="mcsh-staff-editor__head">
        <span class="mcsh-staff-editor__n" aria-hidden="true">${n}</span>
        <div>
          <h3 class="mcsh-staff-editor__title">${title}</h3>
          ${hint && html`<p class="mcsh-quiet mcsh-xs">${hint}</p>`}
        </div>
      </header>
      <div class="mcsh-staff-editor__body">${children}</div>
    </section>
  `;
}

/** `coupon` is null for a new one. `onSaved` runs after the API took it. */
export function CouponEditor({ coupon, products = [], onClose, onSaved }) {
  const editing = Boolean(coupon);
  const initial = useRef(coupon ? couponForm(coupon) : newCouponForm());
  const [form, setForm] = useState(initial.current);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [server, setServer] = useState({});
  const { confirm, modal } = useStaffConfirm();
  const set = (key) => (value) => { setForm((prev) => ({ ...prev, [key]: value })); setFailure(''); setServer({}); };
  const errors = couponErrors(form, { editing });
  const shown = tried ? { ...errors, ...server } : server;
  const dirty = couponDirty(form, initial.current);
  const summary = couponSummary(form, products);
  const toggleProduct = (id) => setForm((prev) => ({ ...prev, applies_to: prev.applies_to.includes(id) ? prev.applies_to.filter((x) => x !== id) : [...prev.applies_to, id] }));

  // A browser tab closed or reloaded with changes in the form asks first, as closing the dialog does.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const focusField = (key) => {
    const el = document.getElementById(COUPON_FIELD_IDS[key]);
    el?.focus();
    el?.scrollIntoView?.({ block: 'center' });
  };

  const requestClose = async () => {
    if (busy) return;
    if (dirty) {
      const ok = await confirm({
        title: 'Discard your changes?',
        body: html`<p>${editing ? `The changes to ${coupon.code} are not saved.` : 'The new coupon is not saved.'}</p>`,
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
        danger: true,
        icon: 'trash',
      });
      if (!ok) return;
    }
    onClose();
  };

  const submit = async (e) => {
    e?.preventDefault();
    if (busy) return;
    setTried(true);
    const first = Object.keys(COUPON_FIELD_IDS).find((key) => errors[key]);
    if (first) {
      focusField(first);
      return;
    }
    setBusy(true);
    setFailure('');
    try {
      if (editing) {
        const body = couponPatch(form, coupon);
        if (!Object.keys(body).length) {
          onClose();
          return;
        }
        const out = await staffApi.patch(`staff/coupons/${coupon.id}`, body);
        showToast(`${coupon.code} updated · ${discountText(out || { ...coupon, value: form.value })} off`);
      } else {
        const payload = couponPayload(form);
        const out = await staffApi.post('staff/coupons', payload);
        showToast(`Coupon ${out?.code || payload.code} created · ${discountText(out || payload)} off first invoices`);
      }
      initial.current = form;
      onSaved?.();
    } catch (err) {
      const reason = describe(err);
      if (err?.status === 409) {
        setServer({ code: reason });
        focusField('code');
      } else setFailure(reason);
      showToast(`Could not ${editing ? `save ${coupon.code}` : 'create the coupon'} · ${reason}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = html`
    <${Button} variant="ghost" onClick=${requestClose} disabled=${busy}>Cancel<//>
    <${Button} variant="accent" icon=${editing ? 'save' : 'percent'} type="submit" form="staff-coupon" loading=${busy}>${editing ? 'Save changes' : 'Create coupon'}<//>
  `;

  return html`
    <${StaffModal} title=${editing ? `Edit ${coupon.code}` : 'New coupon'} subtitle=${editing ? 'The code, kind and currency are fixed once created' : 'A code customers type at checkout'} icon="percent" size="lg" footer=${footer} busy=${busy} onClose=${requestClose}>
      <form id="staff-coupon" class="mcsh-stack" onSubmit=${submit} noValidate>
        <div class="mcsh-staff-coupon-summary" aria-live="polite">
          <span class="mcsh-staff-coupon-summary__label">${editing ? 'This coupon' : 'The coupon so far'}</span>
          <strong>${summary}</strong>
        </div>

        <div class="mcsh-staff-choices" role="radiogroup" aria-label="Kind of coupon">
          <${ChoiceCard} on=${form.kind === 'percent'} icon="percent" title="Percent off" body="A share of the first invoice, in any currency" disabled=${busy || editing} onPick=${() => set('kind')('percent')} />
          <${ChoiceCard} on=${form.kind === 'fixed'} icon="banknote" title="Fixed amount off" body="A set sum, in one currency" disabled=${busy || editing} onPick=${() => set('kind')('fixed')} />
        </div>

        <${Step} n=${1} title="Code" hint="What customers type at checkout">
          <${Field} label="Code" id=${COUPON_FIELD_IDS.code} required hint=${editing ? 'Fixed once created' : 'Letters, digits, dashes and underscores'} error=${shown.code || ''}>
            <${TextInput} mono value=${form.code} maxlength="40" placeholder="SPRING20" onChange=${(v) => set('code')(v.toUpperCase())} disabled=${busy || editing} data-autofocus=${editing ? undefined : 'true'} autocomplete="off" spellcheck="false" />
          <//>
          <${Field} label="Description" id="cp-desc" optional hint="Internal; customers never see it">
            <${TextInput} value=${form.description} maxlength="200" placeholder="Spring campaign; Discord giveaway" onChange=${set('description')} disabled=${busy} />
          <//>
          <${Field} label="Campaign" id="cp-campaign" optional hint="Reports group the orders that use this code by this name">
            <${TextInput} value=${form.campaign} maxlength=${String(COUPON_CAMPAIGN_MAX)} placeholder="summer-launch" onChange=${set('campaign')} disabled=${busy} autocomplete="off" spellcheck="false" />
          <//>
        <//>

        <${Step} n=${2} title="Discount" hint=${form.kind === 'percent' ? 'Up to 100 percent' : 'One currency; the code only applies to invoices in it'}>
          <${Field} label=${form.kind === 'percent' ? 'Percent off' : `Amount off (${String(form.currency || '').trim().toUpperCase() || 'currency'})`} id=${COUPON_FIELD_IDS.value} required error=${shown.value || ''}>
            <${TextInput} type="number" min="0.01" step="0.01" max=${form.kind === 'percent' ? '100' : '1000000'} value=${form.value} placeholder=${form.kind === 'percent' ? '20' : '5.00'} onChange=${set('value')} disabled=${busy} data-autofocus=${editing ? 'true' : undefined} />
          <//>
          ${form.kind === 'fixed' && html`
            <${Field} label="Currency" id=${COUPON_FIELD_IDS.currency} required hint=${editing ? 'Fixed once created' : 'Three letters, such as USD'} error=${shown.currency || ''}>
              <${TextInput} mono value=${form.currency} maxlength="3" placeholder="USD" onChange=${(v) => set('currency')(v.toUpperCase())} disabled=${busy || editing} autocomplete="off" spellcheck="false" />
            <//>
          `}
        <//>

        <${Step} n=${3} title="Applies to products" hint=${products.length ? 'Tick the products it works on, or none for every product' : 'Every product'}>
          ${products.length > 0 ? html`
            <div class="mcsh-staff-editor__products">
              ${products.map((p) => html`<${Checkbox} key=${p.id} checked=${form.applies_to.includes(p.id)} onChange=${() => toggleProduct(p.id)} disabled=${busy} label=${p.name} />`)}
            </div>
            <p class="mcsh-hint">${form.applies_to.length ? `${form.applies_to.length} of ${products.length} products` : 'None ticked: every product'}</p>
          ` : html`<p class="mcsh-quiet mcsh-sm">The brand has no products yet, so the code applies to every product it sells later.</p>`}
        <//>

        <${Step} n=${4} title="Limits and dates" hint="How many times it works, and when">
          <${Field} label="Total uses" id=${COUPON_FIELD_IDS.max} optional hint="Blank for unlimited" error=${shown.max || ''}>
            <${TextInput} type="number" min="1" step="1" max="2147483647" value=${form.max_redemptions} placeholder="Unlimited" onChange=${set('max_redemptions')} disabled=${busy} />
          <//>
          <div class="mcsh-staff-editor__pair">
            <${Field} label="Valid from" id=${COUPON_FIELD_IDS.start} optional hint="Blank to start now">
              <${TextInput} type="date" value=${form.starts_at} onChange=${set('starts_at')} disabled=${busy} />
            <//>
            <${Field} label="Valid until" id=${COUPON_FIELD_IDS.end} optional hint="Blank for open-ended; the last day counts" error=${shown.end || ''}>
              <${TextInput} type="date" value=${form.ends_at} min=${form.starts_at || undefined} onChange=${set('ends_at')} disabled=${busy} />
            <//>
          </div>
        <//>

        <${Step} n=${5} title="Rules" hint="Who can use it, and on what">
          <${Field} label="Uses per customer" id=${COUPON_FIELD_IDS.per} hint="0 for unlimited" error=${shown.per || ''}>
            <${TextInput} type="number" min="0" max="100" step="1" value=${form.per_customer_limit} onChange=${set('per_customer_limit')} disabled=${busy} />
          <//>
          <${Callout} tone="muted" compact icon="receipt">
            It comes off the first invoice of a new order. Renewals keep the recurring price.
          <//>
        <//>
        ${failure && html`<${Callout} tone="danger" compact>${failure}<//>`}
      </form>
      ${modal}
    <//>
  `;
}
