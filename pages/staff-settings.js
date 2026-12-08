/**
 * Brand settings, for org admins.
 *
 * How the brand presents itself, how it invoices, who to write to, how many
 * tickets Tier 1 may hold, the page visitors read when a site behind the
 * brand is down, how its emails look, the feature switches the console
 * already reads (coupons, required two-factor), and the brand's own API
 * keys. The SMTP credentials,
 * gateway configuration and custom domain are not here on purpose: those
 * stay with the platform API and its owner-level checks.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { SkeletonRows } from '../components/skeleton.js';
import { MarketingSettings } from '../components/staff-settings-marketing.js';
import { SeoSettings } from '../components/staff-settings-seo.js';
import { can, fetchMe, roleLabel, useMe } from '../lib/staff-view.js';
import {
  Avatar,
  Button,
  Callout,
  ChoiceCard,
  CopyText,
  DataTable,
  EmptyState,
  Facts,
  Field,
  LoadError,
  Meter,
  Panel,
  PickField,
  RowSub,
  RowTitle,
  Segmented,
  StaffModal,
  StaffGate,
  StaffPage,
  StaffWait,
  StatusPill,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
  ago,
  describe,
  toDate,
  useLoad,
  useStaffConfirm,
  useTab,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const TABS = [
  { key: 'brand', label: 'Brand', icon: 'globe' },
  { key: 'invoicing', label: 'Invoicing', icon: 'receipt' },
  { key: 'support-desk', label: 'Support desk', icon: 'inbox' },
  { key: 'error-page', label: 'Error page', icon: 'alert-triangle' },
  { key: 'emails', label: 'Emails', icon: 'mail' },
  { key: 'seo', label: 'SEO', icon: 'search' },
  { key: 'marketing', label: 'Marketing', icon: 'megaphone' },
  { key: 'features', label: 'Features', icon: 'sliders' },
  { key: 'developers', label: 'Developers', icon: 'key' },
];

/** How much of a failure the origin-down page tells a visitor. */
const ERROR_PAGE_DETAIL = [
  { value: 'reference', label: 'A reference', body: 'One line with the request ID and time, so a customer can quote it to support.', icon: 'hash' },
  { value: 'minimal', label: 'Words only', body: 'Your heading, message and support link; the request ID travels in the response headers.', icon: 'file-text' },
  { value: 'full', label: 'Everything', body: 'The network diagram and the diagnostics: request ID, edge, time and failure class.', icon: 'network' },
];

const ERROR_PAGE_TEXT = ['heading', 'message', 'logo_url', 'accent_color', 'support_url', 'support_label', 'updates_url', 'updates_label', 'background_color', 'surface_color', 'text_color'];

/** The look: a palette to start from, the brand's colors over it, corners and font. */
const ERROR_PAGE_THEMES = [
  { value: 'light', label: 'Light', body: 'Pale page, white card, dark text.', icon: 'circle' },
  { value: 'dark', label: 'Dark', body: 'Near-black page and card, light text, hairline borders.', icon: 'square' },
];
const ERROR_PAGE_RADII = [
  { value: 'sharp', label: 'Sharp corners' },
  { value: 'soft', label: 'Soft corners' },
  { value: 'round', label: 'Rounded' },
];
const ERROR_PAGE_FONTS = [
  { value: 'inter', label: 'Inter (Google Fonts)' },
  { value: 'system', label: "The visitor's system font" },
];
const ERROR_PAGE_STATUS_STYLES = [
  { value: 'plain', label: 'Small line above the heading' },
  { value: 'pill', label: 'Rounded badge with a dot' },
  { value: 'tag', label: 'Sharp status tag under the message' },
  { value: 'inline', label: 'Quietly, in the reference line under the message' },
];
const ERROR_PAGE_CHOICE_DEFAULTS = { theme: 'light', radius: 'soft', font: 'inter', status_style: 'plain' };
const ERROR_PAGE_PALETTE = {
  light: { background_color: '#f9fafb', surface_color: '#ffffff', text_color: '#111827' },
  dark: { background_color: '#0b0d10', surface_color: '#12151a', text_color: '#f3f4f6' },
};
const STATUS_CODES = [{ value: 502, label: '502' }, { value: 504, label: '504' }];

const ERROR_PAGE_HELP = 'The Error 502/504 label, the “Powered by Coritan” footer and the Coritan-Ray response headers stay on every page: that is how a visitor and support know which network answered. A domain with a page of its own keeps that page.';

/** The brand's email design: the same palette-then-pin idea as the error page. */
const EMAIL_THEMES = [
  { value: 'light', label: 'Light', body: 'Pale background, white card, dark text.', icon: 'circle' },
  { value: 'dark', label: 'Dark', body: 'Near-black background and card, light text, hairline borders.', icon: 'square' },
];
const EMAIL_RADII = [
  { value: 'sharp', label: 'Sharp corners' },
  { value: 'soft', label: 'Soft corners' },
  { value: 'round', label: 'Rounded, pill buttons' },
];
const EMAIL_FONTS = [
  { value: 'system', label: "The reader's system font" },
  { value: 'inter', label: 'Inter' },
  { value: 'plex', label: 'IBM Plex Sans, Syne headings' },
];
const EMAIL_HEADERS = [
  { value: 'auto', label: 'By the logo’s shape: a wide logo alone, a square one beside the name' },
  { value: 'mark_and_name', label: 'Square logo beside the brand name' },
  { value: 'logo', label: 'The logo alone, for a wordmark' },
  { value: 'name', label: 'The brand name alone' },
];
/** What the preview can show; the API's `options.samples` names the same four. */
const EMAIL_SAMPLES = [
  { value: 'welcome', label: 'Welcome' },
  { value: 'invoice', label: 'Invoice' },
  { value: 'action', label: 'Suspension' },
  { value: 'reply', label: 'Reply' },
];
const EMAIL_CHOICE_DEFAULTS = { theme: 'light', radius: 'soft', font: 'system', header: 'auto' };
const EMAIL_TEXT = ['accent_color', 'background_color', 'surface_color', 'text_color', 'logo_url', 'footer_text'];
const EMAIL_HELP = 'Every email the brand sends uses this design: invoices, password resets, ticket replies and suspensions. The platform team writes the wording of each email, and you choose how it looks. Warnings keep their amber and red, and a button’s label turns dark on a pale accent so it stays readable.';

/** "Could not save the brand settings · Time zone is not an IANA name": the error toast, with the API's reason. */
const fail = (what, err) => showToast(`Could not ${what} · ${describe(err)}`, 'error');

/**
 * The brand tab: one panel per group, one form, one Save. A group's `facts`
 * are read-only rows under its fields: the custom domain is set through the
 * platform, so it is shown beside the identity it belongs to, not edited.
 */
const BRAND_GROUPS = [
  {
    key: 'identity', icon: 'building', title: 'Identity', subtitle: 'The name customers see, the addresses they write to and the domain they find it on',
    fields: [
      { key: 'company_name', label: 'Brand name', maxlength: 255, hint: 'On the storefront, emails and invoices' },
      { key: 'timezone', label: 'Time zone', maxlength: 50, hint: 'An IANA name such as Europe/Amsterdam' },
      { key: 'support_email', label: 'Support email', maxlength: 255, type: 'email', hint: 'Where customers write and where inquiries land' },
      { key: 'billing_email', label: 'Billing email', maxlength: 255, type: 'email', hint: 'On invoices and receipts' },
    ],
    facts: (s) => [
      { label: 'Custom domain', value: s.custom_domain || html`<span class="mcsh-quiet">None</span>`, mono: Boolean(s.custom_domain), help: 'Set through the platform, not from here' },
      { label: 'Verified', value: s.custom_domain ? html`<${StatusPill} status=${s.custom_domain_verified ? 'active' : 'pending'} label=${s.custom_domain_verified ? 'Verified' : 'Not yet'} />` : '—' },
    ],
  },
  {
    key: 'look', icon: 'palette', title: 'Look', subtitle: 'The logo, the favicon and the two colors the storefront is painted with',
    fields: [
      { key: 'logo_url', label: 'Logo URL', maxlength: 500, type: 'url', hint: 'https:// only' },
      { key: 'favicon_url', label: 'Favicon URL', maxlength: 500, type: 'url', hint: 'A square PNG or SVG' },
      { key: 'primary_color', label: 'Primary color', maxlength: 7, color: true, hint: 'Buttons, links and highlights' },
      { key: 'secondary_color', label: 'Secondary color', maxlength: 7, color: true, hint: 'Backgrounds behind the primary' },
    ],
  },
  {
    key: 'legal', icon: 'scroll-text', title: 'Legal pages', subtitle: 'Linked from the footer and agreed to at checkout',
    fields: [
      { key: 'terms_url', label: 'Terms URL', maxlength: 500, type: 'url' },
      { key: 'privacy_url', label: 'Privacy URL', maxlength: 500, type: 'url' },
    ],
  },
];

const INVOICE_GROUPS = [
  {
    key: 'entity', icon: 'building', title: 'Legal entity', subtitle: 'Printed at the top of every invoice',
    fields: [
      { key: 'legal_name', label: 'Legal name', maxlength: 255, hint: 'Above the address' },
      { key: 'registration_number', label: 'Registration number', maxlength: 100 },
      { key: 'tax_id', label: 'Tax ID', maxlength: 100, hint: 'VAT number or EIN' },
      { key: 'country_code', label: 'Country', maxlength: 2, hint: 'Two letters, such as NL' },
      { key: 'registered_address', label: 'Registered address', maxlength: 2000, textarea: true, hint: 'Line breaks are kept' },
    ],
  },
  {
    key: 'invoices', icon: 'receipt', title: 'Invoices', subtitle: 'How new invoices are numbered and taxed, and when they fall due',
    fields: [
      { key: 'invoice_prefix', label: 'Invoice prefix', maxlength: 20, hint: 'Such as INV-; new invoices only' },
      { key: 'default_currency', label: 'Default currency', maxlength: 3, hint: 'Three letters; must be enabled on the platform' },
      { key: 'tax_rate', label: 'Tax rate (%)', type: 'number', step: '0.01', min: 0, max: 100 },
      { key: 'payment_terms_days', label: 'Payment terms (days)', type: 'number', min: 0, max: 120, hint: 'How long a new invoice has before it is overdue' },
      { key: 'invoice_footer', label: 'Invoice footer', maxlength: 4000, textarea: true, hint: 'Under every invoice' },
    ],
  },
];

const HEX = /^#[0-9a-f]{6}$/i;

/** A hex color as text with a swatch beside it that also picks. */
function ColorField({ id, label, hint, value, onChange, disabled = false, placeholder = '#1ad76f', maxlength = 20 }) {
  const text = String(value ?? '');
  const hex = HEX.test(text.trim()) ? text.trim().toLowerCase() : (HEX.test(placeholder) ? placeholder : '#000000');
  return html`
    <${Field} label=${label} id=${id} hint=${hint} error=${text.trim() && !HEX.test(text.trim()) ? 'Six hex digits after #, such as #1ad76f' : ''}>
      <div id=${`${id}-row`} class="mcsh-staff-inline">
        <${TextInput} id=${id} maxlength=${maxlength} value=${text} onChange=${onChange} placeholder=${placeholder} mono disabled=${disabled} />
        <input type="color" class="mcsh-staff-swatch" title=${`Pick ${String(label).toLowerCase()}`} aria-label=${`Pick ${String(label).toLowerCase()}`} value=${hex} disabled=${disabled} onInput=${(e) => onChange(e.target.value)} />
      </div>
    <//>
  `;
}

/** One field of a settings group, bound to the draft. */
function SettingField({ f, value, onChange, disabled }) {
  const id = `set-${f.key}`;
  if (f.color) return html`<${ColorField} id=${id} label=${f.label} hint=${f.hint} maxlength=${f.maxlength} value=${value} onChange=${onChange} disabled=${disabled} />`;
  return html`
    <${Field} label=${f.label} id=${id} hint=${f.hint}>
      ${f.textarea
        ? html`<${TextArea} rows=${3} maxlength=${f.maxlength} value=${value} onChange=${onChange} disabled=${disabled} />`
        : html`<${TextInput} type=${f.type || 'text'} step=${f.step} min=${f.min} max=${f.max} maxlength=${f.maxlength} value=${value} onChange=${onChange} disabled=${disabled} />`}
    <//>
  `;
}

/**
 * One form over a set of grouped fields; only changed keys are sent. The
 * Save appears once something differs from what is stored and says what it
 * saves; until then there is nothing to press.
 */
function SettingsForm({ groups, settings, onSaved, what = 'settings' }) {
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft({}); }, [settings?.updated_at]);
  const value = (key) => (key in draft ? draft[key] : (settings?.[key] ?? ''));
  const changed = Object.keys(draft).filter((k) => String(draft[k] ?? '') !== String(settings?.[k] ?? ''));
  const set = (key) => (v) => setDraft((d) => ({ ...d, [key]: v }));

  const save = async (e) => {
    e.preventDefault();
    if (!changed.length) return;
    setBusy(true);
    try {
      const body = {};
      for (const k of changed) body[k] = draft[k] === '' ? null : draft[k];
      const out = await staffApi.patch('staff/settings', body);
      const n = Object.keys(out?.changed || {}).length || changed.length;
      showToast(`${n} ${what.replace(/ settings$/, '')} setting${n === 1 ? '' : 's'} saved`);
      setDraft({});
      onSaved?.();
    } catch (err) {
      fail(`save the ${what}`, err);
    } finally {
      setBusy(false);
    }
  };

  return html`
    <form class="mcsh-stack" onSubmit=${save}>
      ${groups.map((g) => html`
        <${Panel} key=${g.key} icon=${g.icon} title=${g.title} subtitle=${g.subtitle}>
          <div class="mcsh-staff-grid mcsh-staff-grid--pair">
            ${g.fields.filter((f) => !f.textarea).map((f) => html`<${SettingField} key=${f.key} f=${f} value=${value(f.key)} onChange=${set(f.key)} disabled=${busy} />`)}
          </div>
          ${g.fields.filter((f) => f.textarea).map((f) => html`<${SettingField} key=${f.key} f=${f} value=${value(f.key)} onChange=${set(f.key)} disabled=${busy} />`)}
          ${g.facts && settings && html`<${Facts} cols=${2} items=${g.facts(settings)} />`}
        <//>
      `)}
      ${changed.length > 0 && html`
        <div class="mcsh-staff-inline mcsh-staff-inline--end">
          <span class="mcsh-quiet mcsh-sm">${changed.length} change${changed.length === 1 ? '' : 's'} not saved</span>
          <${Button} size="sm" onClick=${() => setDraft({})} disabled=${busy}>Discard<//>
          <${Button} type="submit" variant="accent" size="sm" icon="save" loading=${busy}>Save ${what}<//>
        </div>
      `}
    </form>
  `;
}

/** The shape of a settings tab while `staff/settings` is on its way. */
function FormSkeleton({ panels = 2 }) {
  return html`
    <div class="mcsh-stack">
      ${Array.from({ length: panels }).map((_, i) => html`<${Panel} key=${i}><${SkeletonRows} rows=${3} height="2.5rem" panel=${false} /><//>`)}
    </div>
  `;
}

/** One of the switches the console reads; `name` is the feature key the API takes. */
function FeatureSwitch({ name, on, title, body, disabled, onChange }) {
  return html`<${Toggle} checked=${Boolean(on)} label=${title} description=${body} disabled=${disabled} onChange=${(next) => onChange(name, next)} />`;
}

/**
 * How the ticket desk is shared out. Tier 1 holds at most this many open
 * tickets at once; the other tiers have no limit.
 */
function SupportDeskPanel() {
  const desk = useLoad(() => staffApi.get('staff/settings/support-desk'), []);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const d = desk.data;
  const shown = draft ?? (d ? String(d.tier1_claim_limit) : '');
  const n = Number(shown);
  const valid = Boolean(d) && shown !== '' && Number.isInteger(n) && n >= d.min && n <= d.max;
  const dirty = Boolean(d) && draft != null && n !== d.tier1_claim_limit;

  const save = async (e) => {
    e.preventDefault();
    if (!valid || !dirty) return;
    setBusy(true);
    try {
      await staffApi.patch('staff/settings/support-desk', { tier1_claim_limit: n });
      showToast(`Tier 1 may hold ${n} ticket${n === 1 ? '' : 's'} at once`);
      setDraft(null);
      desk.reload();
    } catch (err) {
      fail('save the claim limit', err);
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${Panel} icon="inbox" title="Support desk" subtitle="How the ticket queue is shared out"
      footer=${dirty && html`
        <${Button} size="sm" onClick=${() => setDraft(null)} disabled=${busy}>Discard<//>
        <${Button} type="submit" form="support-desk" variant="accent" size="sm" icon="save" disabled=${!valid} loading=${busy}>Save claim limit<//>
      `}
    >
      ${desk.error && html`<${LoadError} message=${desk.error} onRetry=${desk.reload} />`}
      ${!d && !desk.error && html`<${SkeletonRows} rows=${1} height="2.5rem" panel=${false} />`}
      ${d && html`
        <form id="support-desk" class="mcsh-stack" onSubmit=${save}>
          <${Field} label="Tickets Tier 1 may hold at once" id="sd-limit" error=${!valid && shown !== '' ? `A whole number from ${d.min} to ${d.max}` : ''}
            hint=${`Take next, replying to an unclaimed ticket and being assigned one all stop at this many open tickets, so nobody takes more than they can answer. ${d.default_tier1_claim_limit} unless set; Tier 2 and up have no limit.`}
          >
            <${TextInput} type="number" min=${d.min} max=${d.max} step="1" value=${shown} onChange=${setDraft} disabled=${busy} invalid=${!valid && shown !== ''} class="mcsh-staff-input--narrow" />
          <//>
        </form>
      `}
    <//>
  `;
}

/** The support desk tab: the limit and who holds what, drawn together once the four reads they make are in. */
function SupportDeskTab() {
  // The same reads as the two panels' (identical loaders share one answer).
  const limit = useLoad(() => staffApi.get('staff/settings/support-desk'), []);
  const held = useLoad(() => staffApi.get('staff/settings/support-desk').catch(() => null), []);
  const team = useLoad(() => staffApi.get('staff/team'), []);
  const stats = useLoad(() => staffApi.get('chat/staff/stats'), []);
  return html`
    <${StaffGate} ready=${!limit.loading && !held.loading && !team.loading && !stats.loading} wait=${html`<${StaffWait} rows=${4} height="3rem" toolbar=${false} />`}>
      <${SupportDeskPanel} />
      <${WhoHoldsWhat} />
    <//>
  `;
}

//: A claim with no reply for this long is flagged: a customer waiting behind a name.
const STALE_CLAIM_S = 24 * 3600;

/**
 * Who holds what: everyone who answers tickets, the open tickets on their
 * name against the number they may hold, and when they last replied on one
 * of them. Read from the team and the inbox's figures (`chat/staff/stats`
 * names each engineer holding tickets), so a person with none still has a
 * row. A row opens that person's open tickets in the inbox.
 */
function WhoHoldsWhat() {
  const team = useLoad(() => staffApi.get('staff/team'), []);
  const stats = useLoad(() => staffApi.get('chat/staff/stats'), []);
  const desk = useLoad(() => staffApi.get('staff/settings/support-desk').catch(() => null), []);
  const claims = new Map((stats.data?.claims || []).map((c) => [Number(c.user_id), c]));
  const members = (Array.isArray(team.data) ? team.data : []).filter((m) => m.role !== 'readonly' && m.can_sign_in !== false);
  const now = Date.now();
  const rows = members.map((m) => {
    const c = claims.get(Number(m.user_id));
    const tier1 = String(m.role) === 'support_tier1';
    return {
      user_id: m.user_id,
      name: m.name,
      role: m.role,
      open: c?.open ?? 0,
      limit: c ? c.claim_limit : (tier1 ? desk.data?.tier1_claim_limit ?? null : null),
      last_reply_at: c?.last_reply_at || null,
    };
  }).sort((a, b) => b.open - a.open || String(a.name).localeCompare(String(b.name)));
  const stale = (r) => r.open > 0 && (!r.last_reply_at || (now - toDate(r.last_reply_at)?.getTime()) / 1000 > STALE_CLAIM_S);
  const loading = (team.loading || stats.loading) && !team.data;
  const error = team.error || stats.error;
  return html`
    <${Panel} icon="users" title="Who holds what" subtitle="Open tickets on each person's name, against how many they may hold" flush
      action=${html`<${Button} size="sm" icon="inbox" href="/staff/inbox?view=open">Open the inbox<//>`}>
      ${error && html`<${LoadError} message=${error} onRetry=${() => { team.reload(); stats.reload(); }} />`}
      <${DataTable}
        compact
        loading=${loading}
        rows=${rows}
        rowKey=${(r) => r.user_id}
        rowHref=${(r) => `/staff/inbox?view=open&assigned_to=${r.user_id}`}
        emptyIcon="users" emptyTitle="Nobody answers tickets yet" emptyBody="Members with a support, billing, admin or owner role show here."
        columns=${[
          { key: 'who', label: 'Person', fill: true, render: (r) => html`<span class="mcsh-staff-who mcsh-staff-who--static"><${Avatar} text=${r.name} size=${26} tone="muted" /><span class="mcsh-staff-cell"><span>${r.name}</span><${RowSub}>${roleLabel(r.role)}<//></span></span>` },
          { key: 'open', label: 'Holding', render: (r) => (r.limit != null
            ? html`<span class="mcsh-staff-analytics-hold"><${Meter} value=${r.open} max=${Number(r.limit) || 1} label=${`${r.name} holds ${r.open} of ${r.limit}`} /><span class="mcsh-staff-nowrap">${r.open} of ${r.limit}</span></span>`
            : html`<span class="mcsh-staff-nowrap">${r.open} <span class="mcsh-quiet">· no limit</span></span>`) },
          { key: 'last', label: 'Last reply', shrink: true, render: (r) => html`<span class=${stale(r) ? 'mcsh-staff-late' : 'mcsh-quiet'} title=${r.last_reply_at ? when(r.last_reply_at) : undefined}>${r.last_reply_at ? ago(r.last_reply_at) : r.open ? 'No reply yet' : '—'}</span>` },
        ]}
      />
    <//>
  `;
}

/**
 * The page visitors read when a route of this brand cannot reach its origin.
 *
 * `GET staff/settings/error-page` returns the stored block, the brand fields
 * it falls back to, and the host the preview names. Only changed keys are
 * sent; a field cleared to empty goes back to the brand default.
 */
function ErrorPagePanel() {
  const page = useLoad(() => staffApi.get('staff/settings/error-page'), []);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(502);
  const [preview, setPreview] = useState({ doc: '', state: 'idle' });
  const stored = page.data?.config;
  const defaults = page.data?.defaults || {};

  useEffect(() => { setDraft({}); }, [page.data]);

  const value = (key) => (key in draft ? draft[key] : (stored?.[key] ?? ''));
  const set = (key) => (v) => setDraft((d) => ({ ...d, [key]: v }));
  const enabled = 'enabled' in draft ? draft.enabled : Boolean(stored?.enabled);
  const detail = value('detail') || 'reference';
  const choice = (key) => value(key) || ERROR_PAGE_CHOICE_DEFAULTS[key];
  const palette = ERROR_PAGE_PALETTE[choice('theme')] || ERROR_PAGE_PALETTE.light;
  const changed = Object.keys(draft).filter((k) => String(draft[k] ?? '') !== String(stored?.[k] ?? ''));

  const merged = () => {
    const out = {};
    for (const k of ERROR_PAGE_TEXT) {
      const v = String(value(k) ?? '').trim();
      if (v) out[k] = v;
    }
    out.enabled = enabled;
    out.detail = detail;
    for (const k of Object.keys(ERROR_PAGE_CHOICE_DEFAULTS)) out[k] = choice(k);
    return out;
  };

  useEffect(() => {
    if (!page.data) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreview((p) => ({ ...p, state: 'loading' }));
      try {
        const doc = await staffApi.post('staff/settings/error-page/preview', { error_page: merged(), status });
        if (!cancelled) setPreview({ doc: typeof doc === 'string' ? doc : '', state: 'ready' });
      } catch (err) {
        if (!cancelled) setPreview({ doc: '', state: err?.status === 400 ? 'invalid' : 'error' });
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [page.data, JSON.stringify(draft), status]);

  const save = async (e) => {
    e.preventDefault();
    if (!changed.length) return;
    setBusy(true);
    try {
      const body = {};
      for (const k of changed) body[k] = k === 'enabled' ? Boolean(draft[k]) : (draft[k] === '' ? null : draft[k]);
      await staffApi.patch('staff/settings/error-page', body);
      showToast('Error page saved · live at the edge within seconds');
      setDraft({});
      page.reload();
    } catch (err) {
      fail('save the error page', err);
    } finally {
      setBusy(false);
    }
  };

  const fallback = (key, what) => (defaults[key] ? `Empty uses the brand ${what}: ${defaults[key]}` : `Empty shows no ${what}`);
  const previewNote = preview.state === 'invalid' ? 'A field is not valid yet. Saving shows which one.'
    : preview.state === 'error' ? 'The preview could not be rendered.' : '';

  return html`
    <div class="mcsh-staff-errpage">
      <${StaffGate} ready=${Boolean(page.data) || Boolean(page.error)} wait=${html`<${StaffWait} rows=${3} height="3rem" toolbar=${false} />`}>
      <form class="mcsh-stack" onSubmit=${save}>
        <${Panel} icon="alert-triangle" title="Error page" subtitle="What visitors read when a site behind the brand is down" help=${ERROR_PAGE_HELP}
          action=${page.data && html`<${Toggle} checked=${enabled} disabled=${busy} aria-label="Use this brand's error page" onChange=${(v) => setDraft((d) => ({ ...d, enabled: v }))} />`}
        >
          ${page.error && html`<${LoadError} message=${page.error} onRetry=${page.reload} />`}
          ${!page.data && !page.error && html`<${SkeletonRows} rows=${4} height="2.5rem" panel=${false} />`}
          ${page.data && html`
            ${!enabled && html`<${Callout} tone="info" compact>Off: visitors see Coritan's own page. Turn it on to put this brand's words on it.<//>`}
            <${Field} label="Heading" id="ep-heading" hint="Up to 80 characters; the page says “We’ll be right back” unless you write something else">
              <${TextInput} maxlength="80" placeholder="We'll be right back" value=${value('heading')} onChange=${set('heading')} disabled=${busy} />
            <//>
            <${Field} label="Message" id="ep-message" hint="Up to 500 characters, written for customers; line breaks are kept">
              <${TextArea} rows=${4} maxlength="500" value=${value('message')} onChange=${set('message')} disabled=${busy} />
            <//>
            <div class="mcsh-field mcsh-staff-field">
              <span class="mcsh-label mcsh-staff-field__label">Level of detail</span>
              <div class="mcsh-staff-choices mcsh-staff-choices--stack" role="radiogroup" aria-label="Level of detail">
                ${ERROR_PAGE_DETAIL.map((level) => html`<${ChoiceCard} key=${level.value} on=${detail === level.value} disabled=${busy} icon=${level.icon} title=${level.label} body=${level.body} onPick=${() => setDraft((d) => ({ ...d, detail: level.value }))} />`)}
              </div>
            </div>
          `}
        <//>

        ${page.data && html`
          <${Panel} icon="link" title="Links" subtitle="Where a visitor goes for progress and for help">
            <${Field} label="Updates link" id="ep-updates" hint="A Discord server or a status page">
              <${TextInput} type="url" placeholder="https://discord.gg/yourserver" maxlength="2048" value=${value('updates_url')} onChange=${set('updates_url')} disabled=${busy} />
            <//>
            <${Field} label="Updates button" id="ep-updates-label" hint="Up to 40 characters; “Updates” when empty">
              <${TextInput} maxlength="40" placeholder="Join our Discord" value=${value('updates_label')} onChange=${set('updates_label')} disabled=${busy} />
            <//>
            <${Field} label="Support link" id="ep-support" hint=${defaults.support_email ? `Empty shows no support button; mailto:${defaults.support_email} writes to your support address` : 'An https:// URL or a mailto: address; empty shows no support button'}>
              <${TextInput} placeholder="https://example.com/support" maxlength="2048" value=${value('support_url')} onChange=${set('support_url')} disabled=${busy} />
            <//>
            <${Field} label="Support button" id="ep-support-label" hint="Up to 40 characters; “Contact support” when empty">
              <${TextInput} maxlength="40" placeholder="Contact support" value=${value('support_label')} onChange=${set('support_label')} disabled=${busy} />
            <//>
            <${Field} label="Logo URL" id="ep-logo" hint=${`${fallback('logo_url', 'logo')}; the edge embeds the image so it shows while the storefront is down`}>
              <${TextInput} type="url" placeholder="https://cdn.example.com/logo.svg" maxlength="2048" value=${value('logo_url')} onChange=${set('logo_url')} disabled=${busy} />
            <//>
          <//>

          <${Panel} icon="palette" title="Look" subtitle="Start from the palette that matches the storefront, then pin the brand's own colors">
            <div class="mcsh-staff-choices" role="radiogroup" aria-label="Palette">
              ${ERROR_PAGE_THEMES.map((theme) => html`<${ChoiceCard} key=${theme.value} on=${choice('theme') === theme.value} disabled=${busy} icon=${theme.icon} title=${theme.label} body=${theme.body} onPick=${() => setDraft((d) => ({ ...d, theme: theme.value }))} />`)}
            </div>
            <${ColorField} id="ep-bg" label="Page background" hint=${`Empty uses ${palette.background_color}`} placeholder=${palette.background_color} value=${value('background_color')} onChange=${set('background_color')} disabled=${busy} />
            <${ColorField} id="ep-surface" label="Card" hint=${`Empty uses ${palette.surface_color}`} placeholder=${palette.surface_color} value=${value('surface_color')} onChange=${set('surface_color')} disabled=${busy} />
            <${ColorField} id="ep-text" label="Text" hint=${`Empty uses ${palette.text_color}`} placeholder=${palette.text_color} value=${value('text_color')} onChange=${set('text_color')} disabled=${busy} />
            <${ColorField} id="ep-accent" label="Accent" hint=${`${fallback('primary_color', 'color')}; the heading and the support button`} placeholder=${defaults.primary_color || '#1ad76f'} value=${value('accent_color')} onChange=${set('accent_color')} disabled=${busy} />
            <div class="mcsh-staff-grid mcsh-staff-grid--pair">
              <${PickField} id="ep-radius" label="Corners" value=${choice('radius')} options=${ERROR_PAGE_RADII} onChange=${set('radius')} disabled=${busy} />
              <${PickField} id="ep-font" label="Font" value=${choice('font')} options=${ERROR_PAGE_FONTS} onChange=${set('font')} disabled=${busy} hint="The storefront's font lives on the storefront, which is what is down" />
            </div>
            <${PickField} id="ep-status" label="How the page says 502" value=${choice('status_style')} options=${ERROR_PAGE_STATUS_STYLES} onChange=${set('status_style')} disabled=${busy} hint="The status code always appears; this is where and in what shape" />
          <//>

          ${changed.length > 0 && html`
            <div class="mcsh-staff-inline mcsh-staff-inline--end">
              <span class="mcsh-quiet mcsh-sm">${changed.length} change${changed.length === 1 ? '' : 's'} not saved</span>
              <${Button} size="sm" onClick=${() => setDraft({})} disabled=${busy}>Discard<//>
              <${Button} type="submit" variant="accent" size="sm" icon="save" loading=${busy}>Save error page<//>
            </div>
          `}
        `}
      </form>

      ${page.data && html`
        <${Panel} icon="eye" title="Preview" subtitle=${`As a visitor${page.data.preview_host ? ` to ${page.data.preview_host}` : ''} would see it${enabled ? '' : ' once it is on'}; it follows every change here`}
          action=${html`<${Segmented} ariaLabel="Status code" value=${status} onChange=${setStatus} options=${STATUS_CODES} />`}
        >
          <div class="mcsh-staff-errpage-frame" aria-busy=${preview.state === 'loading' ? 'true' : undefined}>
            ${preview.doc && html`<iframe title="Error page preview" sandbox="" referrerpolicy="no-referrer" srcdoc=${preview.doc}></iframe>`}
            ${!preview.doc && preview.state === 'loading' && html`<div class="mcsh-staff-errpage-note"><${SkeletonRows} rows=${3} height="1.5rem" panel=${false} /></div>`}
            ${previewNote && html`<div class="mcsh-staff-errpage-note">${previewNote}</div>`}
          </div>
        <//>
      `}
      <//>
    </div>
  `;
}

/** "Empty uses #0a0a0a", or the name of what it falls back to when the API sent no value. */
const emptyUses = (color, fallback, lead = '') => (color ? `Empty uses ${lead}${color}` : `Empty uses ${fallback} color`);

/** Footer links as they would be saved: trimmed, and empty rows dropped. */
const cleanLinks = (rows) => (rows || [])
  .map((l) => ({ label: String(l?.label || '').trim(), url: String(l?.url || '').trim() }))
  .filter((l) => l.label || l.url);

/**
 * How every email the brand sends looks.
 *
 * `GET staff/settings/email-design` returns the stored design, what it falls
 * back to (the brand's color and logo, each theme's palette) and the samples
 * the preview renders. Only changed keys are saved; a field cleared to empty
 * goes back to its default. The preview and the test send use the design as
 * it is on screen, saved or not.
 */
function EmailDesignPanel() {
  const page = useLoad(() => staffApi.get('staff/settings/email-design'), []);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState('');
  const [sample, setSample] = useState('welcome');
  const [preview, setPreview] = useState({ doc: '', state: 'idle' });
  const stored = page.data?.design;
  const defaults = page.data?.defaults || {};
  const options = page.data?.options || {};
  const maxLinks = options.max_links || 3;

  useEffect(() => { setDraft({}); }, [page.data]);

  const value = (key) => (key in draft ? draft[key] : (stored?.[key] ?? ''));
  const set = (key) => (v) => setDraft((d) => ({ ...d, [key]: v }));
  const choice = (key) => value(key) || EMAIL_CHOICE_DEFAULTS[key];
  const links = 'links' in draft ? draft.links : (stored?.links || []);
  const showAddress = 'show_address' in draft ? Boolean(draft.show_address) : Boolean(stored?.show_address);
  const palette = defaults.palettes?.[choice('theme')] || defaults.palettes?.light || {};
  const isChanged = (k) => {
    if (k === 'links') return JSON.stringify(cleanLinks(draft.links)) !== JSON.stringify(stored?.links || []);
    if (k === 'show_address') return Boolean(draft.show_address) !== Boolean(stored?.show_address);
    return String(draft[k] ?? '').trim() !== String(stored?.[k] ?? '');
  };
  const changed = Object.keys(draft).filter(isChanged);
  const off = Boolean(busy);

  const merged = () => {
    const out = {};
    for (const k of EMAIL_TEXT) out[k] = String(value(k) ?? '').trim() || null;
    for (const k of Object.keys(EMAIL_CHOICE_DEFAULTS)) out[k] = choice(k);
    out.links = cleanLinks(links);
    out.show_address = showAddress;
    return out;
  };

  useEffect(() => {
    if (!page.data) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreview((p) => ({ ...p, state: 'loading' }));
      try {
        const doc = await staffApi.post('staff/settings/email-design/preview', { email_design: merged(), sample });
        if (!cancelled) setPreview({ doc: typeof doc === 'string' ? doc : '', state: 'ready' });
      } catch (err) {
        if (!cancelled) setPreview({ doc: '', state: err?.status === 400 ? 'invalid' : 'error' });
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [page.data, JSON.stringify(draft), sample]);

  const editLinks = (fn) => setDraft((d) => ({ ...d, links: fn([...(('links' in d ? d.links : stored?.links) || [])].map((l) => ({ ...l }))) }));
  const setLink = (i, key) => (v) => editLinks((rows) => { rows[i] = { ...rows[i], [key]: v }; return rows; });

  const save = async (e) => {
    e.preventDefault();
    if (!changed.length) return;
    setBusy('save');
    try {
      const body = {};
      for (const k of changed) {
        if (k === 'links') body.links = cleanLinks(draft.links);
        else if (k === 'show_address') body.show_address = Boolean(draft.show_address);
        else body[k] = String(draft[k] ?? '').trim() || null;
      }
      await staffApi.patch('staff/settings/email-design', body);
      showToast('Email design saved. Every email from now on uses it');
      setDraft({});
      page.reload();
    } catch (err) {
      fail('save the email design', err);
    } finally {
      setBusy('');
    }
  };

  const sendTest = async () => {
    setBusy('test');
    try {
      const out = await staffApi.post('staff/settings/email-design/test', { email_design: merged(), sample });
      showToast(`Test sent to ${out?.to || 'your address'}`);
    } catch (err) {
      fail('send the test email', err);
    } finally {
      setBusy('');
    }
  };

  const previewNote = preview.state === 'invalid' ? 'A field is not valid yet. Saving shows which one.'
    : preview.state === 'error' ? 'The preview could not be rendered.' : '';

  return html`
    <div class="mcsh-staff-errpage mcsh-staff-mailpage">
      <form class="mcsh-stack" onSubmit=${save}>
        <${Panel} icon="palette" title="Look" subtitle="Start from the palette that matches the storefront, then pin the brand's own colors" help=${EMAIL_HELP}>
          ${page.error && html`<${LoadError} message=${page.error} onRetry=${page.reload} />`}
          ${!page.data && !page.error && html`<${SkeletonRows} rows=${4} height="2.5rem" panel=${false} />`}
          ${page.data && html`
            <div class="mcsh-staff-choices" role="radiogroup" aria-label="Palette">
              ${EMAIL_THEMES.map((theme) => html`<${ChoiceCard} key=${theme.value} on=${choice('theme') === theme.value} disabled=${off} icon=${theme.icon} title=${theme.label} body=${theme.body} onPick=${() => setDraft((d) => ({ ...d, theme: theme.value }))} />`)}
            </div>
            <${ColorField} id="em-bg" label="Background" hint=${emptyUses(palette.background_color, "the palette's")} placeholder=${palette.background_color || ''} value=${value('background_color')} onChange=${set('background_color')} disabled=${off} />
            <${ColorField} id="em-surface" label="Card" hint=${emptyUses(palette.surface_color, "the palette's")} placeholder=${palette.surface_color || ''} value=${value('surface_color')} onChange=${set('surface_color')} disabled=${off} />
            <${ColorField} id="em-text" label="Text" hint=${emptyUses(palette.text_color, "the palette's")} placeholder=${palette.text_color || ''} value=${value('text_color')} onChange=${set('text_color')} disabled=${off} />
            <${ColorField} id="em-accent" label="Accent" hint=${`${emptyUses(defaults.accent_color, 'the brand color', 'the brand color, ')}; buttons, links and the line along the top of each email`} placeholder=${defaults.accent_color || ''} value=${value('accent_color')} onChange=${set('accent_color')} disabled=${off} />
            <${PickField} id="em-radius" label="Corners" value=${choice('radius')} options=${EMAIL_RADII} onChange=${set('radius')} disabled=${off} />
            <${PickField} id="em-font" label="Font" value=${choice('font')} options=${EMAIL_FONTS} onChange=${set('font')} disabled=${off} hint="Emails do not download fonts, so a reader without this one installed sees their system font" />
          `}
        <//>

        ${page.data && html`
          <${Panel} icon="file-text" title="Header and footer" subtitle="What goes at the top and bottom of each email">
            <${PickField} id="em-header" label="Header" value=${choice('header')} options=${EMAIL_HEADERS} onChange=${set('header')} disabled=${off} />
            <${Field} label="Logo URL" id="em-logo" hint=${defaults.logo_url ? `Empty uses the brand logo: ${defaults.logo_url}` : 'Empty shows the first letter of the brand name'}>
              <${TextInput} type="url" placeholder="https://cdn.example.com/logo.png" maxlength="2048" value=${value('logo_url')} onChange=${set('logo_url')} disabled=${off} />
            <//>
            <${Field} label="Footer line" id="em-footer" hint=${`Up to ${options.max_footer || 200} characters under every email, such as the brand's tagline`}>
              <${TextInput} maxlength=${options.max_footer || 200} value=${value('footer_text')} onChange=${set('footer_text')} disabled=${off} />
            <//>
            <div class="mcsh-field mcsh-staff-field">
              <span class="mcsh-label mcsh-staff-field__label">Footer links</span>
              <p class="mcsh-hint">Every email already has the support address and a link to the customer's account. Add up to ${maxLinks} more, such as the brand's Discord</p>
              ${links.map((link, i) => html`
                <div key=${i} class="mcsh-staff-inline mcsh-staff-maillink">
                  <${TextInput} aria-label=${`Link ${i + 1} label`} placeholder="Discord" maxlength=${options.max_link_label || 30} value=${link.label || ''} onChange=${setLink(i, 'label')} disabled=${off} />
                  <${TextInput} aria-label=${`Link ${i + 1} address`} type="url" placeholder="https://discord.gg/yourserver" maxlength="2048" value=${link.url || ''} onChange=${setLink(i, 'url')} disabled=${off} />
                  <${Button} size="sm" icon="x" iconOnly label=${`Remove link ${i + 1}`} onClick=${() => editLinks((rows) => rows.filter((_, n) => n !== i))} disabled=${off} />
                </div>
              `)}
              ${links.length < maxLinks && html`<div><${Button} size="sm" icon="plus" onClick=${() => editLinks((rows) => [...rows, { label: '', url: '' }])} disabled=${off}>Add a link<//></div>`}
            </div>
            <${Toggle} checked=${showAddress} disabled=${off || !defaults.has_address} onChange=${(v) => setDraft((d) => ({ ...d, show_address: v }))}
              label="Legal name and address in the footer"
              description=${defaults.has_address ? 'The name and registered address from Invoicing, on one line under every email' : 'Set the legal name and registered address under Invoicing first'} />
          <//>

          ${changed.length > 0 && html`
            <div class="mcsh-staff-inline mcsh-staff-inline--end">
              <span class="mcsh-quiet mcsh-sm">${changed.length} change${changed.length === 1 ? '' : 's'} not saved</span>
              <${Button} size="sm" onClick=${() => setDraft({})} disabled=${off}>Discard<//>
              <${Button} type="submit" variant="accent" size="sm" icon="save" loading=${busy === 'save'} disabled=${off}>Save email design<//>
            </div>
          `}
        `}
      </form>

      ${page.data && html`
        <${Panel} icon="eye" title="Preview" subtitle="A real email from the brand in the design on screen, updated as you edit">
          <div><${Segmented} ariaLabel="Sample email" value=${sample} onChange=${setSample} options=${EMAIL_SAMPLES} /></div>
          <div class="mcsh-staff-errpage-frame mcsh-staff-mailpage-frame" aria-busy=${preview.state === 'loading' ? 'true' : undefined}>
            ${preview.doc && html`<iframe title="Email preview" sandbox="" referrerpolicy="no-referrer" srcdoc=${preview.doc}></iframe>`}
            ${!preview.doc && (preview.state === 'idle' || preview.state === 'loading') && html`<div class="mcsh-staff-errpage-note"><${SkeletonRows} rows=${3} height="1.5rem" panel=${false} /></div>`}
            ${previewNote && html`<div class="mcsh-staff-errpage-note">${previewNote}</div>`}
          </div>
          <div class="mcsh-staff-inline mcsh-staff-inline--end mcsh-staff-mailpage-test">
            <span class="mcsh-quiet mcsh-sm">Goes to your own address, in the design on screen</span>
            <${Button} size="sm" icon="send" loading=${busy === 'test'} disabled=${off} onClick=${sendTest}>Send me a test<//>
          </div>
        <//>
      `}
    </div>
  `;
}

function NewKeyModal({ onClose, onMinted }) {
  const [label, setLabel] = useState('');
  const [rate, setRate] = useState('4000');
  const [minted, setMinted] = useState(null);
  const [busy, setBusy] = useState(false);

  const create = async (e) => {
    e.preventDefault();
    if (!label.trim()) return;
    setBusy(true);
    try {
      const out = await staffApi.post('staff/settings/api-keys', { label: label.trim(), rate_limit_per_hour: Number(rate) || 4000 });
      onMinted?.();
      if (out?.raw_key) {
        setMinted(out);
      } else {
        showToast(`API key “${label.trim()}” created`);
        onClose();
      }
    } catch (err) {
      fail(`create the API key “${label.trim()}”`, err);
    } finally {
      setBusy(false);
    }
  };

  if (minted) {
    return html`
      <${StaffModal} title="Copy the key now" subtitle=${`“${minted.label || label.trim()}” is shown once; only its hash is kept`} icon="key" size="sm" onClose=${onClose} dismissable=${false}
        footer=${html`<${Button} variant="accent" onClick=${onClose}>I have copied it<//>`}
      >
        <div class="mcsh-stack">
          <${Callout} tone="warn" compact>Anything that loses this key needs a new one; it cannot be shown again.<//>
          <${CopyText} value=${minted.raw_key} label="Copy key"><code class="mcsh-staff-code--wrap">${minted.raw_key}</code><//>
        </div>
      <//>
    `;
  }
  return html`
    <${StaffModal} title="New API key" subtitle="For one integration against the org API" icon="key" size="sm" onClose=${onClose} busy=${busy}
      footer=${html`
        <${Button} onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="staff-api-key" variant="accent" icon="key" disabled=${!label.trim()} loading=${busy}>Create key<//>
      `}
    >
      <form id="staff-api-key" class="mcsh-stack" onSubmit=${create}>
        <${Field} label="Label" id="ak-label" hint="What it is for, so it can be revoked with confidence later" required>
          <${TextInput} autofocus maxlength="100" value=${label} onChange=${setLabel} disabled=${busy} placeholder="Discord bot" />
        <//>
        <${Field} label="Requests per hour" id="ak-rate" hint="Between 60 and 100,000">
          <${TextInput} type="number" min="60" max="100000" value=${rate} onChange=${setRate} disabled=${busy} />
        <//>
      </form>
    <//>
  `;
}

function ApiKeys({ confirmDialog }) {
  const keys = useLoad(() => staffApi.get('staff/settings/api-keys'), []);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState('');
  const rows = Array.isArray(keys.data) ? keys.data : [];

  const revoke = async (k) => {
    const ok = await confirmDialog({ title: `Revoke “${k.label}”?`, body: html`<p>Anything using this key stops working at once. A revoked key cannot be brought back; make a new one instead.</p>`, confirmLabel: 'Revoke key', danger: true });
    if (!ok) return;
    setBusy(`rv-${k.id}`);
    try {
      await staffApi.delete(`staff/settings/api-keys/${k.id}`);
      showToast(`API key “${k.label}” revoked`);
      keys.reload();
    } catch (err) {
      fail(`revoke the API key “${k.label}”`, err);
    } finally {
      setBusy('');
    }
  };

  return html`
    <${Panel} icon="key" title="API keys" subtitle="For the brand's own integrations against the org API; a key is shown once" flush=${true}
      help="A key made here holds every permission of the org API (a narrower list was set by the platform team), so make one per integration and revoke it when that integration is retired. Past its hourly limit, requests are refused until the hour turns."
      action=${html`<${Button} variant="accent" size="sm" icon="plus" onClick=${() => setCreating(true)}>New key…<//>`}
    >
      ${keys.error && html`<${LoadError} message=${keys.error} onRetry=${keys.reload} />`}
      <${DataTable}
        loading=${keys.loading}
        rows=${rows}
        emptyIcon="key"
        emptyTitle="No API keys yet"
        emptyBody="An integration such as a Discord bot or a status page authenticates with one."
        emptyAction=${html`<${Button} size="sm" icon="plus" onClick=${() => setCreating(true)}>New key…<//>`}
        columns=${[
          { key: 'label', label: 'Key', fill: true, render: (k) => html`<span class="mcsh-staff-cell"><${RowTitle}>${k.label}<//><${RowSub}>${k.rate_limit_per_hour != null ? `${k.rate_limit_per_hour}/hour` : 'No rate limit'}${k.ip_whitelist?.length ? ` · ${k.ip_whitelist.length} allowed IP${k.ip_whitelist.length === 1 ? '' : 's'}` : ''}${k.permissions?.length ? ` · ${k.permissions.join(', ')}` : ' · every permission'}<//></span>` },
          { key: 'active', label: 'Status', render: (k) => html`<${StatusPill} status=${k.is_active ? 'active' : 'revoked'} />` },
          { key: 'last_used_at', label: 'Last used', hideBelow: 'md', class: 'mcsh-staff-nowrap', render: (k) => (k.last_used_at ? html`<span title=${when(k.last_used_at)}>${ago(k.last_used_at)}</span>` : html`<span class="mcsh-quiet">Never</span>`) },
          { key: 'created_at', label: 'Created', hideBelow: 'lg', class: 'mcsh-staff-nowrap', render: (k) => html`<span title=${when(k.created_at)}>${ago(k.created_at)}</span>` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (k) => (k.is_active ? html`<${Button} size="sm" icon="x" class="mcsh-staff-danger" disabled=${Boolean(busy)} loading=${busy === `rv-${k.id}`} onClick=${() => revoke(k)}>Revoke…<//>` : '') },
        ]}
      />
      ${creating && html`<${NewKeyModal} onClose=${() => setCreating(false)} onMinted=${keys.reload} />`}
    <//>
  `;
}

const FEATURE_WORD = { coupons: 'Coupons', require_mfa: 'Required staff two-factor', require_customer_mfa: 'Required customer two-factor', maintenance: 'Maintenance mode', free_port_requests: 'Port requests for free servers' };

export function StaffSettingsPage() {
  // useMe() misses a `me` that lands between its first render and its effect
  // (the shell's request resolving first); fetchMe() joins that same request.
  const meLate = useLoad(() => fetchMe(), []);
  const me = useMe() || meLate.data;
  const [tab, setTab] = useTab(TABS, 'brand');
  const admin = can(me, 'admin');
  const settings = useLoad(() => (admin ? staffApi.get('staff/settings') : Promise.resolve(null)), [admin]);
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const [busy, setBusy] = useState('');
  const s = settings.data;

  if (me && !admin) {
    return html`
      <${StaffPage} icon="settings" title="Brand settings" subtitle="How the brand presents itself and invoices">
        <${EmptyState} icon="lock" title="Admins change these" body="Only an admin can change brand settings, the support desk, the error page, the email design, feature switches and API keys. Ask one of them for what you need." />
      <//>
    `;
  }

  const setFeature = async (name, value) => {
    const copy = {
      coupons: value ? { title: 'Turn coupons on?', body: 'The checkout offers a code field and the Coupons page can hand out codes.' } : { title: 'Turn coupons off?', body: 'The checkout shows no code field and every code is refused until it is on again. Existing codes are kept.' },
      require_mfa: value ? { title: 'Require two-factor of everyone?', body: 'From their next sign-in, every staff member without an authenticator can only set one up until they have.' } : { title: 'Stop requiring two-factor?', body: 'Members keep the factor they have; new ones may sign in with a password alone.' },
      require_customer_mfa: value ? { title: 'Require two-factor of customers?', body: 'From their next sign-in, every customer without an authenticator can only set one up until they have.' } : { title: 'Stop requiring two-factor of customers?', body: 'Customers keep the factor they have; new ones may sign in with a password or a social sign-in alone.' },
      maintenance: value ? { title: 'Put the storefront into maintenance?', body: 'Every visitor and customer sees the maintenance page instead of the site until this is switched off. Staff signed into this console still see everything. Servers keep running; only the website is affected.' } : { title: 'Take the storefront out of maintenance?', body: 'Visitors and customers see the site again.' },
      free_port_requests: value ? { title: 'Route free servers’ port requests through tickets?', body: 'A free server’s owner asks for a port beyond the primary through a ticket; staff add it from the server’s Network tab. Paid servers are not affected.' } : { title: 'Let free servers add ports themselves?', body: 'A free server’s owner adds ports from their own panel again, within the plan’s limit.' },
    }[name] || { title: `Turn ${FEATURE_WORD[name] || name} ${value ? 'on' : 'off'}?`, body: 'The storefront picks it up within seconds.' };
    const ok = await confirmDialog({ title: copy.title, body: html`<p>${copy.body}</p>`, confirmLabel: value ? 'Turn on' : 'Turn off', danger: !value, icon: 'sliders' });
    if (!ok) return;
    setBusy(name);
    try {
      await staffApi.patch('staff/settings', { features: { [name]: value } });
      showToast(`${FEATURE_WORD[name] || name} turned ${value ? 'on' : 'off'}`);
      settings.reload();
    } catch (err) {
      fail(`turn ${value ? 'on' : 'off'} ${(FEATURE_WORD[name] || name).toLowerCase()}`, err);
    } finally {
      setBusy('');
    }
  };

  return html`
    <${StaffPage} icon="settings" title="Brand settings" subtitle="How the brand presents itself and invoices">
      ${settings.error && html`<${LoadError} message=${settings.error} onRetry=${settings.reload} />`}
      <${Tabs} tabs=${TABS} value=${tab} onChange=${setTab} ariaLabel="Settings" />

      ${tab === 'brand' && html`
        ${s ? html`<${SettingsForm} groups=${BRAND_GROUPS} settings=${s} onSaved=${settings.reload} what="brand settings" />` : html`<${FormSkeleton} panels=${3} />`}
      `}

      ${tab === 'invoicing' && html`
        ${s ? html`<${SettingsForm} groups=${INVOICE_GROUPS} settings=${s} onSaved=${settings.reload} what="invoicing settings" />` : html`<${FormSkeleton} panels=${2} />`}
      `}

      ${tab === 'support-desk' && html`<${SupportDeskTab} />`}

      ${tab === 'error-page' && html`<${ErrorPagePanel} />`}

      ${tab === 'emails' && html`<${EmailDesignPanel} />`}

      ${tab === 'seo' && html`<${SeoSettings} me=${me} />`}

      ${tab === 'marketing' && html`<${MarketingSettings} me=${me} />`}

      ${tab === 'features' && html`
        ${!s ? html`<${FormSkeleton} panels=${1} />` : html`
          <${Panel} icon="sliders" title="Feature switches" subtitle="What an admin flips here; every other feature is set up for the brand by the platform team">
            <div class="mcsh-stack">
              <${FeatureSwitch} name="coupons" on=${Boolean(s.features?.coupons)} title="Coupons" body="A code field on the checkout and a Coupons page for billing roles." disabled=${busy === 'coupons'} onChange=${setFeature} />
              <${FeatureSwitch} name="require_mfa" on=${Boolean(s.features?.require_mfa)} title="Require two-factor for staff" body=${me?.mfa_enabled === false && !s.features?.require_mfa ? 'Every staff member must have an authenticator before they can work; the same switch as the Two-factor policy on the Team page. Set up your own first, under My account.' : 'Every staff member must have an authenticator before they can work; the same switch as the Two-factor policy on the Team page.'} disabled=${busy === 'require_mfa' || (!s.features?.require_mfa && me?.mfa_enabled === false)} onChange=${setFeature} />
              <${FeatureSwitch} name="require_customer_mfa" on=${Boolean(s.features?.require_customer_mfa)} title="Require two-factor for customers" body="Every customer must have an authenticator before they can use the storefront after sign-in." disabled=${busy === 'require_customer_mfa'} onChange=${setFeature} />
              <${FeatureSwitch} name="maintenance" on=${Boolean(s.features?.maintenance)} title="Maintenance mode" body="Visitors and customers see a maintenance page instead of the storefront; staff signed in here still see the site. Servers are not affected." disabled=${busy === 'maintenance'} onChange=${setFeature} />
              <${FeatureSwitch} name="free_port_requests" on=${Boolean(s.features?.free_port_requests)} title="Free servers request extra ports" body="A free server's owner asks for a port beyond the primary through a ticket instead of adding it themselves; staff add it from the server's Network tab. Paid servers are not affected." disabled=${busy === 'free_port_requests'} onChange=${setFeature} />
            </div>
            ${s.other_features?.length > 0 && html`<p class="mcsh-quiet mcsh-xs">Also set up on this brand, outside this console: ${s.other_features.map((f) => f.replace(/_/g, ' ')).join(', ')}. Ask the platform team to change one.</p>`}
          <//>
        `}
      `}

      ${tab === 'developers' && html`<${ApiKeys} confirmDialog=${confirmDialog} />`}
      ${confirmModal}
    <//>
  `;
}
