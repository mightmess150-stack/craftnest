/**
 * Settings › SEO: how the brand looks in search results and on social cards.
 *
 * `GET staff/settings/seo` answers the saved block (`seo`), what an empty
 * field falls back to (`defaults`), the limits, the networks a profile link
 * may name, the storefront's host and the state of IndexNow. The form holds
 * five panels under one Save: Search appearance, Social profiles, Verification
 * and Robots (with Hold indexing, which confirms and saves on its own). The
 * redirect table and the IndexNow key save on their own too, because each is
 * one action on a list and "Test a path" reads what is saved. `PUT` takes only
 * the fields it is sent, and an empty one goes back to the brand's default.
 *
 * The model between the "the model" and "end of the model" comments is plain
 * functions. The admin console and Minehost's console each carry the same
 * text, and `tests/test_org_seo.py` fails when one drifts.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { SkeletonRows } from './skeleton.js';
import { can } from '../lib/staff-view.js';
import {
  Button, Callout, CopyText, DataTable, EmptyState, Field, LoadError, Menu, Panel, PickField, StaffModal,
  StaffSection, StatusPill, TextArea, TextInput, Toggle, describe, needsRole, useStaffConfirm,
} from './staff-ui.js';

const html = htm.bind(h);

const PATH = 'staff/settings/seo';
const GUIDE = 'https://www.coritan.com/docs/organizations/seo/';

// --- the model: one copy in each console that edits search settings, held equal by tests/test_org_seo.py ---

export const clean = (value) => (typeof value === 'string' ? value.trim() : '');

/** The lines of a text box, trimmed, with the empty ones and repeats left out. */
export function linesOf(text) {
  const seen = new Set();
  return String(text || '').split('\n').map((line) => line.trim()).filter((line) => {
    if (!line || seen.has(line)) return false;
    seen.add(line);
    return true;
  });
}

export const VERIFY_TOKENS = ['google', 'bing', 'yandex'];
export const VERIFY_FILES = ['google_file', 'bing_file', 'yandex_file'];

const TOKEN = /^[A-Za-z0-9_-]{1,128}$/;
const FILE_PATTERN = {
  google_file: /^google[0-9a-f]{16}\.html$/,
  bing_file: /^[A-Fa-f0-9]{32}$/,
  yandex_file: /^yandex_[0-9a-f]{16}\.html$/,
};
const OG_PATH = /^\/assets\/[A-Za-z0-9_./-]{1,200}\.(?:jpg|jpeg|png|webp)$/;
const RESERVED = ['/api', '/assets', '/staff', '/admin', '/t/', '/ws', '/health', '/robots.txt', '/sitemap', '/llms', '/.well-known'];

/** The form's text as the saved block holds it, so what the form shows and what is compared are one shape. */
export function formOf(seo, networks) {
  const block = seo && typeof seo === 'object' ? seo : {};
  const social = {};
  (networks || []).forEach((n) => { social[n.key] = clean(block.social?.[n.key]); });
  const verification = {};
  [...VERIFY_TOKENS, ...VERIFY_FILES].forEach((key) => { verification[key] = clean(block.verification?.[key]); });
  return {
    site_name: clean(block.site_name),
    alt_names: (block.alt_names || []).join('\n'),
    home_title: clean(block.home_title),
    home_description: clean(block.home_description),
    og_image: clean(block.og_image),
    og_image_alt: clean(block.og_image_alt),
    social,
    verification,
    robots_extra: (block.robots_extra || []).join('\n'),
  };
}

/** What a save sends for the form's panels. Empty values are sent as empty, which clears them. */
export function bodyOf(form) {
  const keep = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, clean(v)]).filter(([, v]) => v));
  return {
    site_name: clean(form.site_name),
    alt_names: linesOf(form.alt_names),
    home_title: clean(form.home_title),
    home_description: clean(form.home_description),
    og_image: clean(form.og_image),
    og_image_alt: clean(form.og_image_alt),
    social: keep(form.social),
    verification: keep(form.verification),
    robots_extra: linesOf(form.robots_extra),
  };
}

/** The panels with a change, by name, between two forms. */
export function changedPanels(a, b) {
  const x = bodyOf(a);
  const y = bodyOf(b);
  const same = (keys) => keys.every((k) => JSON.stringify(x[k]) === JSON.stringify(y[k]));
  const out = [];
  if (!same(['site_name', 'alt_names', 'home_title', 'home_description', 'og_image', 'og_image_alt'])) out.push('Search appearance');
  if (!same(['social'])) out.push('Social profiles');
  if (!same(['verification'])) out.push('Verification');
  if (!same(['robots_extra'])) out.push('Robots');
  return out;
}

/** The words for what is unsaved: "Search appearance and Robots", or "4 panels". */
export function unsavedText(panels) {
  if (!panels.length) return '';
  if (panels.length === 1) return `Unsaved changes to ${panels[0]}`;
  if (panels.length === 2) return `Unsaved changes to ${panels[0]} and ${panels[1]}`;
  return `Unsaved changes to ${panels.length} panels`;
}

const isHttps = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !/\s/.test(value);
  } catch {
    return false;
  }
};

/** Every problem the form holds before it is sent, by field (`social.x`, `verification.google`, `home_title`). The API checks the same rules. */
export function checkForm(form, limits, networks) {
  const out = {};
  const max = (key, fallback) => (typeof limits?.[key] === 'object' ? limits[key].max : limits?.[key]) || fallback;
  if (clean(form.site_name).length > max('site_name', 80)) out.site_name = `Use ${max('site_name', 80)} characters or fewer.`;
  const alts = linesOf(form.alt_names);
  if (alts.length > (limits?.alt_names || 5)) out.alt_names = `List up to ${limits?.alt_names || 5} names.`;
  else if (alts.some((n) => n.length > 80)) out.alt_names = 'Each name is 80 characters or fewer.';
  if (clean(form.home_title).length > max('home_title', 120)) out.home_title = `Use ${max('home_title', 120)} characters or fewer.`;
  if (clean(form.home_description).length > max('home_description', 320)) out.home_description = `Use ${max('home_description', 320)} characters or fewer.`;
  if (clean(form.og_image_alt).length > (limits?.og_image_alt || 420)) out.og_image_alt = `Use ${limits?.og_image_alt || 420} characters or fewer.`;
  const image = clean(form.og_image);
  if (image && !(OG_PATH.test(image) && !image.includes('..')) && !isHttps(image)) out.og_image = 'Use an https:// address, or a path under /assets/ that ends in .jpg, .png or .webp.';
  (networks || []).forEach((n) => {
    const url = clean(form.social[n.key]);
    if (!url) return;
    if (!isHttps(url) || url.length > (limits?.social_url || 300)) out[`social.${n.key}`] = `Use an https:// link to your ${n.label} profile.`;
    else if (n.hosts?.length && !n.hosts.some((host) => new URL(url).hostname.toLowerCase().replace(/^www\./, '') === host || new URL(url).hostname.toLowerCase().endsWith(`.${host}`))) {
      out[`social.${n.key}`] = `A ${n.label} link is on ${n.hosts.join(' or ')}.`;
    }
  });
  VERIFY_TOKENS.forEach((key) => {
    const value = clean(form.verification[key]);
    if (value && !TOKEN.test(value)) out[`verification.${key}`] = 'Letters, digits, - and _ only, up to 128 characters.';
  });
  VERIFY_FILES.forEach((key) => {
    const value = clean(form.verification[key]);
    if (value && !FILE_PATTERN[key].test(value)) out[`verification.${key}`] = FILE_HINT[key];
  });
  linesOf(form.robots_extra).forEach((line) => {
    const path = line.replace(/^disallow:\s*/i, '');
    if (!path.startsWith('/') || path.startsWith('//') || /[\s#:\\]/.test(path) || path.length > (limits?.robots_path || 200)) out.robots_extra = `${path.slice(0, 40)} is not a path. Start with / and use no spaces, colons or #.`;
    else if (path === '/') out.robots_extra = 'A path of / would block the whole site. Use Hold indexing for that.';
  });
  if (linesOf(form.robots_extra).length > (limits?.robots_extra || 50)) out.robots_extra = `List up to ${limits?.robots_extra || 50} paths.`;
  return out;
}

export const FILE_HINT = {
  google_file: 'The file name Google gives, such as google0123456789abcdef.html.',
  bing_file: 'The 32 character code from Bing\'s BingSiteAuth.xml.',
  yandex_file: 'The file name Yandex gives, such as yandex_0123456789abcdef.html.',
};

/** How full a counted field is: past its limit, past the length a result shows, or fine. */
export function countState(length, guide, max) {
  if (length > max) return 'over';
  if (length > guide) return 'long';
  return 'ok';
}

/** The text a search result would show: cut at the length it shows, with an ellipsis. */
export function snippet(text, guide) {
  const value = clean(text);
  return value.length > guide ? `${value.slice(0, guide - 1).trimEnd()}…` : value;
}

/** What is wrong with a redirect being added or edited, or null. `rows` are the saved ones, `editing` the index being changed. */
export function redirectProblem(row, rows, editing = -1) {
  const from = clean(row.from).replace(/\/+$/, '') || (clean(row.from).startsWith('/') ? '/' : '');
  const to = clean(row.to);
  if (!from.startsWith('/') || from.startsWith('//')) return 'The old address starts with a single /.';
  if (/[\s?#\\]/.test(from) || from.split('/').includes('..') || from.length > 300) return 'The old address is a path only, with no spaces, query or #.';
  if (from === '/') return 'The home page cannot be redirected.';
  if (RESERVED.some((p) => from === p.replace(/\/$/, '') || from.startsWith(p.endsWith('/') ? p : `${p}/`))) return 'The old address is under a path the platform needs.';
  if (!to || /[\s\\]/.test(to) || to.length > 500) return 'The new address is empty, too long or has spaces.';
  if (!(to.startsWith('/') && !to.startsWith('//')) && !isHttps(to)) return 'The new address is a path or an https:// address.';
  if (to.startsWith('/') && (to.split(/[?#]/)[0].replace(/\/+$/, '') || '/') === from) return 'The new address is the old one.';
  if (rows.some((r, i) => i !== editing && r.from === from)) return `${from} already has a redirect.`;
  const next = rows.map((r, i) => (i === editing ? null : r)).filter(Boolean).concat([{ from, to }]);
  const target = (r) => (r.to.startsWith('/') ? (r.to.split(/[?#]/)[0].replace(/\/+$/, '') || '/') : null);
  const table = new Map(next.map((r) => [r.from, target(r)]));
  for (const start of table.keys()) {
    let node = start;
    let hops = 0;
    const seen = new Set([start]);
    while (table.has(node)) {
      hops += 1;
      const step = table.get(node);
      if (step === null) break;
      if (seen.has(step)) return `That would loop: ${start} comes back to ${step}.`;
      seen.add(step);
      node = step;
    }
    if (hops > 3) return `That chain from ${start} is ${hops} redirects long. Search engines follow 3 or fewer.`;
  }
  return null;
}

/** The sentence "Test a path" answers with. */
export function verdictText(result) {
  if (!result) return '';
  if (result.kind === 'redirect') return `${result.status === 302 ? 'Temporary' : 'Permanent'} redirect (${result.status || 301}) to ${result.redirect_to}`;
  if (result.kind === 'indexable') return `A page search engines can list: ${result.title || result.path}`;
  if (result.kind === 'noindex') return 'A page kept out of search (noindex)';
  return 'Not found (404)';
}

// --- end of the model ---

const STATUS_OPTIONS = [
  { value: '301', label: '301 · Permanent' },
  { value: '302', label: '302 · Temporary' },
];

const HOLD_HELP = 'Every page answers "noindex, nofollow" and robots.txt says "Disallow: /", so search engines drop the site from results. Use it while a host is not the address people should find. Turn it off when the site goes live.';

function Counter({ value, guide, max }) {
  const length = clean(value).length;
  const state = countState(length, guide, max);
  return html`<span class=${`mcsh-staff-seo__count is-${state}`}>${length} of ${guide} characters${length > guide ? ` · results cut at about ${guide}` : ''}</span>`;
}

/** The result as a search engine draws it: the brand, the address, the title and the description. */
function Serp({ name, url, title, description }) {
  return html`
    <div class="mcsh-staff-seo__serp" aria-label="How the home page may look in search results">
      <span class="mcsh-staff-seo__serp-site">${name}<span class="mcsh-staff-seo__serp-url">${url}</span></span>
      <span class="mcsh-staff-seo__serp-title">${snippet(title, 60) || '—'}</span>
      <span class="mcsh-staff-seo__serp-desc">${snippet(description, 160) || '—'}</span>
    </div>
  `;
}

function SearchPanel({ form, data, errors, canEdit, onChange }) {
  const d = data.defaults || {};
  const lim = data.limits || {};
  const title = clean(form.home_title) || d.home_title || '';
  const description = clean(form.home_description) || d.home_description || '';
  const host = data.host?.canonical || 'example.com';
  const imageSrc = clean(form.og_image) || d.og_image || '';
  const imageUrl = imageSrc.startsWith('/') && data.host?.url ? `${data.host.url}${imageSrc}` : imageSrc;
  return html`
    <${Panel} icon="search" title="Search appearance" subtitle="What the home page says in search results and when a link to it is shared">
      <div class="mcsh-staff-seo__pair">
        <${Field} label="Site name" error=${errors.site_name} hint=${`How results name the site. Empty uses ${d.site_name || 'the brand name'}.`}>
          <${TextInput} value=${form.site_name} maxlength=${lim.site_name || 80} placeholder=${d.site_name} disabled=${!canEdit} onChange=${(v) => onChange('site_name', v)} />
        <//>
        <${Field} label="Other names" error=${errors.alt_names} hint="One per line, up to 5. Names people use for the brand.">
          <${TextArea} rows=${3} value=${form.alt_names} maxlength=${(lim.alt_names || 5) * 84} placeholder=${(d.alt_names || []).join('\n')} disabled=${!canEdit} onChange=${(v) => onChange('alt_names', v)} />
        <//>
      </div>
      <${Field} label="Home page title" error=${errors.home_title}
        hint=${html`<${Counter} value=${title} guide=${lim.home_title?.guide || 60} max=${lim.home_title?.max || 120} /> Empty uses the brand's own title.`}>
        <${TextInput} value=${form.home_title} maxlength=${lim.home_title?.max || 120} placeholder=${d.home_title} disabled=${!canEdit} onChange=${(v) => onChange('home_title', v)} />
      <//>
      <${Field} label="Home page description" error=${errors.home_description}
        hint=${html`<${Counter} value=${description} guide=${lim.home_description?.guide || 160} max=${lim.home_description?.max || 320} /> Empty uses the brand's own description.`}>
        <${TextArea} rows=${3} value=${form.home_description} maxlength=${lim.home_description?.max || 320} placeholder=${d.home_description} disabled=${!canEdit} onChange=${(v) => onChange('home_description', v)} />
      <//>
      <${Serp} name=${clean(form.site_name) || d.site_name || host} url=${host} title=${title} description=${description} />
      <div class="mcsh-staff-seo__pair">
        <${Field} label="Social image" error=${errors.og_image} hint="An https:// address, or a path under /assets/. About 1200 by 630 pixels. Empty uses the brand's own image.">
          <${TextInput} mono value=${form.og_image} maxlength=${lim.og_image || 500} placeholder=${d.og_image} autocomplete="off" spellcheck=${false} disabled=${!canEdit} onChange=${(v) => onChange('og_image', v)} />
        <//>
        <${Field} label="Social image description" error=${errors.og_image_alt} hint="What the picture shows, for someone who cannot see it.">
          <${TextInput} value=${form.og_image_alt} maxlength=${lim.og_image_alt || 420} placeholder=${d.og_image_alt} disabled=${!canEdit} onChange=${(v) => onChange('og_image_alt', v)} />
        <//>
      </div>
      ${imageUrl && html`<img class="mcsh-staff-seo__image" src=${imageUrl} alt=${clean(form.og_image_alt) || d.og_image_alt || ''} width="1200" height="630" loading="lazy" />`}
    <//>
  `;
}

function SocialPanel({ form, data, errors, canEdit, onChange }) {
  const networks = data.networks || [];
  const lim = data.limits || {};
  return html`
    <${Panel} icon="link" title="Social profiles" subtitle="Listed as the brand's own profiles. An https:// link on each network's own address.">
      <div class="mcsh-staff-seo__grid mcsh-staff-seo__grid--3">
        ${networks.map((n) => html`
          <${Field} key=${n.key} label=${n.label} error=${errors[`social.${n.key}`]}>
            <${TextInput} mono value=${form.social[n.key] || ''} maxlength=${lim.social_url || 300} autocomplete="off" spellcheck=${false}
              placeholder=${n.hosts?.length ? `https://${n.hosts[0]}/…` : 'https://…'} disabled=${!canEdit} onChange=${(v) => onChange(`social.${n.key}`, v)} />
          <//>
        `)}
      </div>
    <//>
  `;
}

function VerificationPanel({ form, data, errors, canEdit, onChange }) {
  const files = data.files || {};
  const lim = data.limits || {};
  const base = data.host?.url || '';
  const fileUrl = { google_file: files.google, bing_file: files.bing, yandex_file: files.yandex };
  const labels = { google: 'Google', bing: 'Bing', yandex: 'Yandex' };
  return html`
    <${Panel} icon="shield-check" title="Verification" subtitle="Prove the brand owns this site to the search engines, with a tag or a file.">
      <div class="mcsh-staff-seo__grid mcsh-staff-seo__grid--3">
        ${VERIFY_TOKENS.map((key) => html`
          <${Field} key=${key} label=${`${labels[key]} tag`} error=${errors[`verification.${key}`]} hint="The content of the meta tag, not the whole tag.">
            <${TextInput} mono value=${form.verification[key] || ''} maxlength=${lim.token || 128} autocomplete="off" spellcheck=${false}
              disabled=${!canEdit} onChange=${(v) => onChange(`verification.${key}`, v)} />
          <//>
        `)}
      </div>
      <div class="mcsh-staff-seo__grid mcsh-staff-seo__grid--3">
        ${VERIFY_FILES.map((key) => html`
          <${Field} key=${key} label=${`${labels[key.replace('_file', '')]} file`} error=${errors[`verification.${key}`]} hint=${FILE_HINT[key]}>
            <${TextInput} mono value=${form.verification[key] || ''} maxlength=${64} autocomplete="off" spellcheck=${false}
              disabled=${!canEdit} onChange=${(v) => onChange(`verification.${key}`, v)} />
          <//>
        `)}
      </div>
      ${VERIFY_FILES.some((key) => fileUrl[key]) && html`
        <div class="mcsh-staff-seo__served">
          <span class="mcsh-staff-seo__served-title">The site serves</span>
          ${VERIFY_FILES.filter((key) => fileUrl[key]).map((key) => html`<${CopyText} key=${key} value=${fileUrl[key]} />`)}
        </div>
      `}
      ${!base && html`<${Callout} tone="muted" compact>This organization has no storefront host yet, so no file can be served.<//>`}
    <//>
  `;
}

function RobotsPanel({ form, data, errors, canEdit, onChange, onHold, holding }) {
  const lim = data.limits || {};
  const hold = Boolean(data.seo?.hold_indexing);
  return html`
    <${Panel} icon="cpu" title="Robots" subtitle="Paths crawlers should not fetch, and a switch that keeps the whole site out of search"
      action=${html`<${StatusPill} status=${hold ? 'blocked' : 'live'} label=${hold ? 'Held' : 'Indexable'} size="sm" />`}>
      <${Field} label="Extra paths to block" error=${errors.robots_extra} hint="One path per line, such as /private or /tmp/*. They are added to robots.txt as Disallow lines. The staff console is always blocked.">
        <${TextArea} mono rows=${4} value=${form.robots_extra} maxlength=${(lim.robots_extra || 50) * ((lim.robots_path || 200) + 1)} spellcheck=${false}
          placeholder="/private" disabled=${!canEdit} onChange=${(v) => onChange('robots_extra', v)} />
      <//>
      <div class="mcsh-staff-seo__hold">
        <span class="mcsh-staff-seo__hold-copy">
          <span class="mcsh-staff-seo__hold-title">Hold indexing</span>
          <span class="mcsh-staff-seo__hold-body">${HOLD_HELP}</span>
        </span>
        <${Toggle} checked=${hold} disabled=${!canEdit || holding} aria-label="Hold indexing" onChange=${onHold} />
      </div>
      ${hold && html`<${Callout} tone="warn" compact>Indexing is on hold. Search engines will drop this site from results until you turn it off.<//>`}
    <//>
  `;
}

function RedirectDialog({ row, rows, index, busy, onSave, onClose }) {
  const [draft, setDraft] = useState({ from: row?.from || '', to: row?.to || '', status: String(row?.status || 301) });
  const [problem, setProblem] = useState('');
  const submit = (e) => {
    e.preventDefault();
    const found = redirectProblem(draft, rows, index);
    setProblem(found || '');
    if (!found) onSave({ from: clean(draft.from).replace(/\/+$/, '') || '/', to: clean(draft.to), status: Number(draft.status) });
  };
  const set = (key) => (value) => { setDraft((d) => ({ ...d, [key]: value })); setProblem(''); };
  return html`
    <${StaffModal} title=${index >= 0 ? 'Edit redirect' : 'Add a redirect'} subtitle="Send visitors and crawlers from an old address to a new one" icon="arrow-right" size="md" busy=${busy} onClose=${onClose}
      footer=${html`
        <${Button} variant="ghost" onClick=${onClose} disabled=${busy}>Cancel<//>
        <${Button} type="submit" form="seo-redirect-form" variant="accent" icon="save" loading=${busy}>${index >= 0 ? 'Save redirect' : 'Add redirect'}<//>
      `}>
      <form id="seo-redirect-form" class="mcsh-staff-seo__form" noValidate onSubmit=${submit}>
        ${problem && html`<${Callout} tone="danger" compact>${problem}<//>`}
        <${Field} label="Old address" hint="A path on this site, such as /old-page.">
          <${TextInput} mono data-autofocus value=${draft.from} maxlength=${300} placeholder="/old-page" autocomplete="off" spellcheck=${false} onChange=${set('from')} />
        <//>
        <${Field} label="New address" hint="A path on this site, or an https:// address.">
          <${TextInput} mono value=${draft.to} maxlength=${500} placeholder="/new-page" autocomplete="off" spellcheck=${false} onChange=${set('to')} />
        <//>
        <${PickField} label="Status" value=${draft.status} options=${STATUS_OPTIONS} onChange=${set('status')}
          hint="Use 301 when the move is for good. Use 302 while you try it." />
      </form>
    <//>
  `;
}

function RedirectsPanel({ data, canEdit, onSaveRows }) {
  const rows = data.seo?.redirects || [];
  const lim = data.limits || {};
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState('');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState(null);
  const [testError, setTestError] = useState('');
  const { confirm, modal } = useStaffConfirm();
  const hasHost = Boolean(data.host?.has_storefront);

  const save = async (next, said) => {
    setBusy(true);
    const ok = await onSaveRows(next, said);
    setBusy(false);
    if (ok) setDialog(null);
  };
  const remove = async (row) => {
    const yes = await confirm({ title: `Delete the redirect from ${row.from}?`, body: html`<p>Visitors and crawlers who ask for ${row.from} get a 404 instead of ${row.to}.</p>`, confirmLabel: 'Delete redirect', danger: true, icon: 'trash' });
    if (yes) await save(rows.filter((r) => r.from !== row.from), `Redirect from ${row.from} deleted`);
  };
  const test = async (e) => {
    e.preventDefault();
    if (!clean(path)) return;
    setTesting(true);
    setTestError('');
    try {
      setResult(await staffApi.get(`${PATH}/test-path?path=${encodeURIComponent(clean(path))}`));
    } catch (err) {
      setResult(null);
      setTestError(describe(err));
    } finally {
      setTesting(false);
    }
  };
  const atLimit = rows.length >= (lim.redirects || 200);
  return html`
    <${Panel} icon="arrow-right" title="Redirects" subtitle="Addresses that moved. Search results and bookmarks follow each one."
      action=${canEdit && html`<${Button} size="sm" icon="plus" disabled=${atLimit} onClick=${() => setDialog({ index: -1 })}>Add redirect…<//>`}>
      <${DataTable}
        compact
        stack
        rows=${rows}
        rowKey=${(r, i) => `redirect-${i}`}
        emptyIcon="arrow-right" emptyTitle="No redirects yet" emptyBody="Add one when a page moves, so its address keeps working."
        columns=${[
          { key: 'from', label: 'Old address', fill: true, render: (r) => html`<code class="mcsh-staff-seo__path" title=${r.from}>${r.from}</code>` },
          { key: 'to', label: 'New address', fill: true, render: (r) => html`<code class="mcsh-staff-seo__path" title=${r.to}>${r.to}</code>` },
          { key: 'status', label: 'Status', shrink: true, render: (r) => html`<${StatusPill} status=${r.status === 302 ? 'pending' : 'live'} label=${r.status === 302 ? '302 · Temporary' : '301 · Permanent'} size="sm" />` },
          { key: 'actions', label: '', srLabel: 'Actions', shrink: true, align: 'right', interactive: true,
            render: (r) => canEdit && html`<${Menu} ariaLabel=${`Actions for the redirect from ${r.from}`} align="right" items=${[
              { label: 'Edit…', icon: 'pencil', onClick: () => setDialog({ index: rows.findIndex((x) => x.from === r.from) }) },
              { label: 'Delete…', icon: 'trash', danger: true, onClick: () => remove(r) },
            ]} />` },
        ]}
      />
      <form class="mcsh-staff-seo__test" onSubmit=${test}>
        <${Field} label="Test a path" hint=${hasHost ? 'What a visitor gets for an address today, with the settings that are saved.' : 'This organization has no storefront to test a path on.'}>
          <${TextInput} mono value=${path} maxlength=${300} placeholder="/old-page" autocomplete="off" spellcheck=${false} disabled=${!hasHost} onChange=${setPath} />
        <//>
        <${Button} type="submit" variant="outline" icon="search" loading=${testing} disabled=${!hasHost || !clean(path)}>Test path<//>
      </form>
      ${result && html`<${Callout} tone=${result.kind === 'not_found' ? 'warn' : 'info'} compact title=${result.path}>${verdictText(result)}<//>`}
      ${testError && html`<${Callout} tone="danger" compact>Could not test the path · ${testError}<//>`}
      ${dialog && html`
        <${RedirectDialog} row=${dialog.index >= 0 ? rows[dialog.index] : null} rows=${rows} index=${dialog.index} busy=${busy} onClose=${() => setDialog(null)}
          onSave=${(row) => save(dialog.index >= 0 ? rows.map((r, i) => (i === dialog.index ? row : r)) : [...rows, row], dialog.index >= 0 ? `Redirect from ${row.from} saved` : `Redirect from ${row.from} added`)} />
      `}
      ${modal}
    <//>
  `;
}

function IndexNowPanel({ data, canEdit, onKey, onSend }) {
  const key = data.seo?.indexnow_key || '';
  const state = data.indexnow || {};
  const [busy, setBusy] = useState('');
  const { confirm, modal } = useStaffConfirm();
  const run = async (name, work) => { setBusy(name); try { await work(); } finally { setBusy(''); } };
  const replace = async () => {
    const yes = await confirm({ title: 'Make a new IndexNow key?', body: html`<p>The old key stops working at once and the site serves the new one. Search engines pick it up on the next submission.</p>`, confirmLabel: 'Make new key', icon: 'key' });
    if (yes) await run('key', () => onKey('create'));
  };
  const remove = async () => {
    const yes = await confirm({ title: 'Remove the IndexNow key?', body: html`<p>The site stops serving the key and stops sending changed pages to search engines.</p>`, confirmLabel: 'Remove key', danger: true, icon: 'trash' });
    if (yes) await run('key', () => onKey('remove'));
  };
  const send = async () => {
    const yes = await confirm({ title: 'Send every page to search engines now?', body: html`<p>We send every address in the sitemap to IndexNow in batches of 100. You can do this ${state.per_hour || 4} times an hour.</p>`, confirmLabel: 'Send all URLs', icon: 'send' });
    if (yes) await run('send', onSend);
  };
  return html`
    <${Panel} icon="zap" title="IndexNow" subtitle="Tell Bing and other engines when a guide, a listing or a thread goes live or comes down"
      action=${html`<${StatusPill} status=${state.ready ? 'live' : 'draft'} label=${state.ready ? 'On' : 'Off'} size="sm" />`}>
      ${key ? html`
        <div class="mcsh-staff-seo__served">
          <span class="mcsh-staff-seo__served-title">Key</span>
          <${CopyText} value=${key} />
          ${data.files?.indexnow && html`<${CopyText} value=${data.files.indexnow} />`}
          <p class="mcsh-staff-seo__quiet">The site serves this key as a text file, which is how search engines know the request is ours.</p>
        </div>
      ` : html`<p class="mcsh-staff-seo__quiet">There is no key yet. Make one to turn IndexNow on.</p>`}
      ${key && !state.ready && state.reason && html`<${Callout} tone="warn" compact>${state.reason}<//>`}
      <div class="mcsh-staff-seo__actions">
        ${!key && html`<${Button} variant="accent" icon="key" loading=${busy === 'key'} disabledReason=${canEdit ? '' : needsRole('admin')} disabled=${!data.host?.has_storefront} onClick=${() => run('key', () => onKey('create'))}>Make key<//>`}
        ${key && html`<${Button} variant="accent" icon="send" loading=${busy === 'send'} disabled=${!state.ready || !canEdit} onClick=${send}>Send all URLs now…<//>`}
        ${key && html`<${Button} variant="ghost" icon="refresh-cw" disabled=${!canEdit || Boolean(busy)} onClick=${replace}>Make new key…<//>`}
        ${key && html`<${Button} variant="ghost" icon="trash" disabled=${!canEdit || Boolean(busy)} onClick=${remove}>Remove key…<//>`}
      </div>
      ${modal}
    <//>
  `;
}

export function SeoSettings({ me }) {
  const [state, setState] = useState({ data: null, error: '', status: 0 });
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [holding, setHolding] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const formRef = useRef(null);
  const { confirm, modal } = useStaffConfirm();

  useEffect(() => {
    let alive = true;
    setState((now) => ({ ...now, error: '', status: 0 }));
    staffApi.get(PATH).then((data) => {
      if (!alive) return;
      setState({ data, error: '', status: 0 });
      setForm(formOf(data.seo, data.networks));
      setErrors({});
    }).catch((err) => {
      if (alive) setState({ data: null, error: describe(err), status: err?.status || 0 });
    });
    return () => { alive = false; };
  }, [attempt]);

  const canEdit = Boolean(me) && can(me, 'admin');
  const data = state.data;
  const saved = data ? formOf(data.seo, data.networks) : null;
  const changed = data && form ? changedPanels(saved, form) : [];

  const take = (answer, said) => {
    setState({ data: answer, error: '', status: 0 });
    setForm((now) => (changed.length && now ? now : formOf(answer.seo, answer.networks)));
    if (said) showToast(said);
  };
  const edit = (key, value) => {
    setForm((now) => {
      if (!key.includes('.')) return { ...now, [key]: value };
      const [group, name] = key.split('.');
      return { ...now, [group]: { ...now[group], [name]: value } };
    });
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
    setSaveError('');
  };
  const discard = () => { setForm(saved); setErrors({}); setSaveError(''); };

  const submit = async (e) => {
    e.preventDefault();
    if (!canEdit || !changed.length || busy) return;
    const problems = checkForm(form, data.limits, data.networks);
    setErrors(problems);
    if (Object.keys(problems).length) {
      requestAnimationFrame(() => formRef.current?.querySelector('[aria-invalid="true"]')?.focus());
      return;
    }
    setBusy(true);
    try {
      const answer = await staffApi.put(PATH, bodyOf(form));
      setState({ data: answer, error: '', status: 0 });
      setForm(formOf(answer.seo, answer.networks));
      setErrors({});
      setSaveError('');
      showToast(changed.length > 2 ? 'Search settings saved' : `${changed.join(' and ')} saved`);
    } catch (err) {
      setSaveError(describe(err));
      showToast(`Could not save search settings · ${describe(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveRedirects = async (rows, said) => {
    try {
      take(await staffApi.put(PATH, { redirects: rows }), said);
      return true;
    } catch (err) {
      showToast(`Could not save the redirects · ${describe(err)}`, 'error');
      return false;
    }
  };

  const hold = async (next) => {
    const yes = await confirm(next
      ? { title: 'Hold indexing?', body: html`<p>${HOLD_HELP}</p>`, confirmLabel: 'Hold indexing', danger: true, icon: 'cpu' }
      : { title: 'Turn indexing back on?', body: html`<p>Pages stop saying noindex and robots.txt lets crawlers in again. Search engines list the site as they crawl it.</p>`, confirmLabel: 'Turn indexing on', icon: 'cpu' });
    if (!yes) return;
    setHolding(true);
    try {
      take(await staffApi.put(PATH, { hold_indexing: next }), next ? 'Indexing is on hold' : 'Indexing is on again');
    } catch (err) {
      showToast(`Could not change Hold indexing · ${describe(err)}`, 'error');
    } finally {
      setHolding(false);
    }
  };

  const key = async (what) => {
    try {
      const answer = what === 'create' ? await staffApi.post(`${PATH}/indexnow-key`, {}) : await staffApi.delete(`${PATH}/indexnow-key`);
      take(answer, what === 'create' ? 'IndexNow key made' : 'IndexNow key removed');
    } catch (err) {
      showToast(`Could not ${what === 'create' ? 'make' : 'remove'} the IndexNow key · ${describe(err)}`, 'error');
    }
  };
  const sendAll = async () => {
    try {
      await staffApi.post(`${PATH}/indexnow/submit`, {});
      showToast('Every page is queued for IndexNow');
    } catch (err) {
      showToast(`Could not send the pages · ${describe(err)}`, 'error');
    }
  };

  if (state.status === 403) {
    return html`
      <${StaffSection} icon="search" title="SEO" />
      <${EmptyState} icon="lock" title="Admins change these" body="Only an admin can read or change search settings. Ask one of them for what you need." />
    `;
  }

  return html`
    <div class="mcsh-staff-seo">
      <${StaffSection} icon="search" title="SEO"
        description=${html`How the storefront appears in search and on social cards. An empty field uses the brand's own default. <a href=${GUIDE} target="_blank" rel="noopener">Read the guide</a>.`} />
      ${data && !canEdit && html`<${Callout} tone="muted" icon="lock" compact>${needsRole('admin')} to change search settings.<//>`}
      ${data && !data.host?.has_storefront && html`<${Callout} tone="warn" compact>This organization has no storefront host, so redirects cannot be tested and IndexNow cannot send.<//>`}
      ${state.error && html`<${LoadError} message=${state.error} onRetry=${() => setAttempt((n) => n + 1)} />`}
      ${!data && !state.error && html`<div class="mcsh-staff-seo__stack" aria-busy="true">${[5, 4, 3].map((rows, i) => html`<${Panel} key=${i}><${SkeletonRows} rows=${rows} height="2.75rem" panel=${false} /><//>`)}</div>`}
      ${data && form && html`
        <form ref=${formRef} class="mcsh-staff-seo__stack" noValidate onSubmit=${submit}>
          <${SearchPanel} form=${form} data=${data} errors=${errors} canEdit=${canEdit} onChange=${edit} />
          <${SocialPanel} form=${form} data=${data} errors=${errors} canEdit=${canEdit} onChange=${edit} />
          <${VerificationPanel} form=${form} data=${data} errors=${errors} canEdit=${canEdit} onChange=${edit} />
          <${RobotsPanel} form=${form} data=${data} errors=${errors} canEdit=${canEdit} onChange=${edit} onHold=${hold} holding=${holding} />
          ${canEdit && changed.length > 0 && html`
            <div class="mcsh-staff-seo__bar" role="status">
              <span class="mcsh-staff-seo__bar-text">${saveError ? `Could not save · ${saveError}` : unsavedText(changed)}</span>
              <span class="mcsh-staff-seo__bar-actions">
                <${Button} size="sm" variant="ghost" onClick=${discard} disabled=${busy}>Discard<//>
                <${Button} type="submit" size="sm" variant="accent" icon="save" loading=${busy}>Save search settings<//>
              </span>
            </div>
          `}
        </form>
        <div class="mcsh-staff-seo__stack">
          <${RedirectsPanel} data=${data} canEdit=${canEdit} onSaveRows=${saveRedirects} />
          <${IndexNowPanel} data=${data} canEdit=${canEdit} onKey=${key} onSend=${sendAll} />
        </div>
      `}
      ${modal}
    </div>
  `;
}
