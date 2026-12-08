/**
 * Settings › Marketing: where the brand's ad and analytics tags are set.
 *
 * `TagsEditor` is the first panel group of the tab and a component of its
 * own (`title` names its heading), so the panels that come after it (campaign
 * links, leads, referrals) sit under their own headings in `MarketingSettings`
 * without touching it. It reads `GET staff/marketing/tags` and writes
 * `PUT staff/marketing/tags` with `{ tags }` (admin and up): the tag ids the
 * storefront puts in its shell, one panel per platform, one Save for all of
 * them. The kinds and their fields come from the API (`kinds`), so a platform
 * the API learns later gets a panel without a change here.
 *
 * The model between the "the model" and "end of the model" comments (`flatOf`,
 * `checkAll`, `bodyOf`, `summary`, `fieldOfError`) is plain functions. The
 * admin console, the coritan.com dashboard and Minehost's console each carry
 * the same text, and `tests/test_staff_marketing_ui.py` fails when one drifts.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { SkeletonRows } from './skeleton.js';
import { can } from '../lib/staff-view.js';
import { Button, Callout, EmptyState, Field, HelpTip, LoadError, Panel, StaffSection, StatusPill, TextInput, Toggle, describe, needsRole } from './staff-ui.js';
import { ConversionsSection } from './staff-settings-conversions.js';
import { AdsSection } from './staff-settings-ads.js';

const html = htm.bind(h);

const PATH = 'staff/marketing/tags';
const GUIDE = 'https://www.coritan.com/docs/organizations/tags/';

// --- the model: one copy in each console that edits tags, held equal by tests/test_staff_marketing_ui.py ---

/** The platforms in the order the editor lists them; a kind the API adds later follows these. */
export const KIND_ORDER = ['ga4', 'google_ads', 'meta', 'tiktok', 'microsoft', 'reddit', 'x', 'gtm'];

const DEBUG_HELP = 'Marks every event as a debug event, so it shows in the Google Analytics DebugView report while you test. Turn it off once the data looks right.';

/** What a field holds when the API names no limit for it. */
const FIELD_MAX = 80;

export const fieldKey = (kind, key) => `${kind}.${key}`;

/** A switch rather than an id: the API types it `boolean`. */
export const isFlag = (field) => field?.type === 'boolean';

export const clean = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

export const textOf = (value, fallback = '') => (typeof value === 'string' && value.trim() ? value : fallback);

export const maxOf = (field) => (Number.isInteger(field?.max_length) && field.max_length > 0 ? field.max_length : FIELD_MAX);

export function getPath(source, path) {
  return String(path).split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), source);
}

function setPath(target, path, value) {
  const parts = String(path).split('.');
  let node = target;
  parts.slice(0, -1).forEach((part) => {
    if (!node[part] || typeof node[part] !== 'object') node[part] = {};
    node = node[part];
  });
  node[parts[parts.length - 1]] = value;
}

/** A kind's fields as the editor draws them: the API's, and GA4's debug switch when an older API leaves it out. */
function fieldsOf(kind) {
  const fields = (Array.isArray(kind.fields) ? kind.fields : [])
    .filter((f) => f && typeof f.key === 'string' && f.key)
    .map((f) => ({ ...f, label: textOf(f.label, f.key), hint: textOf(f.hint), example: textOf(f.example), pattern: textOf(f.pattern) }));
  if (kind.kind === 'ga4' && !fields.some((f) => f.key === 'debug')) {
    fields.push({ key: 'debug', label: 'Debug mode', hint: DEBUG_HELP, example: '', pattern: '', type: 'boolean' });
  }
  return fields;
}

/** The kinds as the editor lists them: known platforms first in `KIND_ORDER`, others after in the API's order. */
export function sortedKinds(kinds) {
  const list = Array.isArray(kinds) ? kinds.filter((k) => k && typeof k.kind === 'string' && k.kind) : [];
  const rank = (k) => {
    const i = KIND_ORDER.indexOf(k.kind);
    return i < 0 ? KIND_ORDER.length : i;
  };
  return list
    .map((k, i) => ({ k, i }))
    .sort((a, b) => rank(a.k) - rank(b.k) || a.i - b.i)
    .map(({ k }) => ({ ...k, label: textOf(k.label, k.kind), fields: fieldsOf(k) }));
}

/** Every field's value keyed `kind.key`: text trimmed, a switch as a boolean. What the form holds and what is compared. */
export function flatOf(kinds, tags) {
  const out = {};
  kinds.forEach((kind) => {
    kind.fields.forEach((field) => {
      const value = getPath(tags?.[kind.kind], field.key);
      out[fieldKey(kind.kind, field.key)] = isFlag(field) ? value === true : clean(value);
    });
  });
  return out;
}

/** The field that names a platform: its first id. A platform is on when it holds a value. */
export const primaryOf = (kind) => kind.fields.find((field) => !isFlag(field)) || null;

export function isOn(kind, flat) {
  const primary = primaryOf(kind);
  return Boolean(primary && clean(flat[fieldKey(kind.kind, primary.key)]));
}

/** The keys of one platform's controls. */
export const keysOf = (kind) => kind.fields.map((field) => fieldKey(kind.kind, field.key));

export const norm = (value) => (typeof value === 'boolean' ? value : clean(value));

/** The kinds with a value that differs between `a` and `b`, two flat maps. */
export function changedKinds(kinds, a, b) {
  return kinds.filter((kind) => keysOf(kind).some((key) => norm(a[key]) !== norm(b[key])));
}

/** A label as it reads inside a sentence: "measurement ID", though "UET tag ID" keeps its capitals. */
function inSentence(label) {
  const text = String(label || 'value');
  return text[1] && text[1] === text[1].toLowerCase() ? text[0].toLowerCase() + text.slice(1) : text;
}

/** "a measurement ID", "an event ID", "a UET tag ID". */
function aLabel(label) {
  const lower = inSentence(label);
  return `${/^[aeiou]/i.test(lower) && !/^(uet|uni|use)/i.test(lower) ? 'an' : 'a'} ${lower}`;
}

/**
 * What is wrong with one field's text against the API's pattern, or null. An
 * empty value leaves the platform out. The API folds an id to its own case
 * before it checks the pattern, so a value that fits in either case passes here.
 */
export function checkField(field, value) {
  const text = clean(value);
  if (isFlag(field) || !text || !field.pattern) return null;
  let pattern = null;
  try {
    pattern = new RegExp(field.pattern);
  } catch {
    return null;
  }
  if ([text, text.toUpperCase(), text.toLowerCase()].some((form) => pattern.test(form))) return null;
  return `Enter ${aLabel(field.label)}${field.example ? `, such as ${field.example}` : ''}.`;
}

/** Every problem the form holds before it is sent, by `kind.key`. A switch or a second field needs the id beside it. */
export function checkAll(kinds, flat) {
  const out = {};
  kinds.forEach((kind) => {
    kind.fields.forEach((field) => {
      const problem = checkField(field, flat[fieldKey(kind.kind, field.key)]);
      if (problem) out[fieldKey(kind.kind, field.key)] = problem;
    });
    const primary = primaryOf(kind);
    if (!primary || clean(flat[fieldKey(kind.kind, primary.key)])) return;
    const orphan = kind.fields.find((field) => field !== primary && norm(flat[fieldKey(kind.kind, field.key)]));
    if (orphan) {
      out[fieldKey(kind.kind, primary.key)] = isFlag(orphan)
        ? `Add the ${inSentence(primary.label)} before turning ${inSentence(orphan.label)} on.`
        : `Add the ${inSentence(primary.label)} before the ${inSentence(orphan.label)}.`;
    }
  });
  return out;
}

/** The `tags` a save sends: what the API sent, with each listed platform rebuilt from the form and an empty one left out. */
export function bodyOf(kinds, tags, flat) {
  const next = JSON.parse(JSON.stringify(tags && typeof tags === 'object' ? tags : {}));
  kinds.forEach((kind) => {
    const primary = primaryOf(kind);
    const bag = {};
    if (primary && clean(flat[fieldKey(kind.kind, primary.key)])) {
      kind.fields.forEach((field) => {
        const value = flat[fieldKey(kind.kind, field.key)];
        if (isFlag(field)) setPath(bag, field.key, Boolean(value));
        else if (clean(value)) setPath(bag, field.key, clean(value));
      });
    }
    if (Object.keys(bag).length) next[kind.kind] = bag;
    else delete next[kind.kind];
  });
  return next;
}

/** What a save did, one phrase per platform it touched: "Meta Pixel turned on", "TikTok Pixel updated". */
export function summary(kinds, before, after) {
  const was = flatOf(kinds, before);
  const now = flatOf(kinds, after);
  return changedKinds(kinds, was, now).map((kind) => {
    const a = isOn(kind, was);
    const b = isOn(kind, now);
    return `${kind.label} ${a === b ? 'updated' : b ? 'turned on' : 'turned off'}`;
  });
}

/**
 * The field a 422 names (`meta.pixel_id`), or null. The API sends it as `field`;
 * a client whose error keeps only the sentence gets it from the sentence, which
 * opens with the platform and the field's label ("Meta pixel id must be …").
 */
export function fieldOfError(err, kinds) {
  const valid = new Set(kinds.flatMap((kind) => keysOf(kind)));
  const named = err?.field ?? err?.body?.field ?? err?.data?.field;
  if (typeof named === 'string') return valid.has(named) ? named : null;
  const text = String(err?.detail ?? err?.message ?? '').toLowerCase();
  const words = new Set(text.split(/[^a-z0-9]+/));
  const hits = [];
  kinds.forEach((kind) => kind.fields.forEach((field) => {
    if (isFlag(field) || !text.includes(field.label.toLowerCase())) return;
    hits.push({ key: fieldKey(kind.kind, field.key), lead: words.has(kind.label.toLowerCase().split(/\s+/)[0]) });
  }));
  const pool = hits.some((hit) => hit.lead) ? hits.filter((hit) => hit.lead) : hits;
  return pool.length === 1 ? pool[0].key : null;
}

// --- end of the model ---

// --- what each platform is for ---------------------------------------------------------

const PLATFORMS = {
  ga4: { icon: 'bar-chart', about: "Counts visits, sign-ups and orders in the brand's Google Analytics 4 property." },
  google_ads: { icon: 'megaphone', about: 'Tells Google Ads which clicks led to a purchase, a sign-up or a lead.' },
  meta: { icon: 'users', about: 'Tells Meta which Facebook and Instagram ad clicks led to a sign-up or an order.' },
  tiktok: { icon: 'smartphone', about: 'Tells TikTok which ad views and clicks led to a sign-up or an order.' },
  microsoft: { icon: 'monitor', about: 'Tells Microsoft Advertising which Bing ad clicks led to a sign-up or an order.' },
  reddit: { icon: 'message-circle', about: 'Tells Reddit which ad clicks led to a sign-up or an order.' },
  x: { icon: 'message-square', about: 'Tells X which ad clicks led to a sign-up or an order.' },
  gtm: { icon: 'tag', about: "Loads the brand's Google Tag Manager container, which holds its other tags." },
};

const LEGACY_NOTE = "This is the brand's earlier Google Analytics setting. Saving moves it to the settings on this page.";

// --- the panels -------------------------------------------------------------------------

function TagPanel({ kind, flat, saved, errors, canEdit, legacy, onChange, onClear }) {
  const meta = PLATFORMS[kind.kind] || { icon: 'tag', about: textOf(kind.summary, `Sends visits and orders to ${kind.label}.`) };
  const on = isOn(kind, saved);
  const changed = changedKinds([kind], saved, flat).length > 0;
  const filled = keysOf(kind).some((key) => Boolean(norm(flat[key])));
  return html`
    <${Panel} id=${`tags-${kind.kind}`} icon=${meta.icon} title=${kind.label} subtitle=${meta.about}
      action=${html`<${StatusPill} status=${on ? 'live' : 'draft'} label=${on ? 'On' : 'Off'} size="sm" />`}
      footer=${html`
        <span class="mcsh-staff-pixels__unsaved">${changed ? 'Unsaved changes' : ''}</span>
        <${Button} size="sm" variant="quiet" icon="x" disabledReason=${canEdit ? '' : needsRole('admin')} disabled=${!filled} aria-label=${`Clear ${kind.label}`} onClick=${() => onClear(kind)}>Clear<//>
      `}
    >
      ${legacy && kind.kind === 'ga4' && html`<${Callout} tone="muted" compact>${LEGACY_NOTE}<//>`}
      ${kind.fields.length === 0 && html`<p class="mcsh-staff-pixels__none">Nothing to set for this platform yet.</p>`}
      ${kind.fields.map((field) => {
        const key = fieldKey(kind.kind, field.key);
        return isFlag(field)
          ? html`
            <div key=${key} class="mcsh-staff-pixels__flag">
              <span class="mcsh-staff-pixels__flag-name">${field.label}${field.hint && html`<${HelpTip} text=${field.hint} />`}</span>
              <${Toggle} checked=${Boolean(flat[key])} disabled=${!canEdit} aria-label=${field.label} onChange=${(next) => onChange(key, next)} />
            </div>
          `
          : html`
            <${Field} key=${key} label=${field.label} hint=${field.hint} error=${errors[key]}>
              <${TextInput} mono value=${flat[key] ?? ''} placeholder=${field.example} maxlength=${maxOf(field)} autocomplete="off" spellcheck=${false}
                disabled=${!canEdit} onChange=${(text) => onChange(key, text)} />
            <//>
          `;
      })}
    <//>
  `;
}

/** The names of what is unsaved, as the save bar says it: "Meta Pixel and TikTok Pixel", or "4 platforms". */
function unsavedText(changed) {
  if (!changed.length) return '';
  const names = changed.map((kind) => kind.label);
  if (names.length === 1) return `Unsaved changes to ${names[0]}`;
  if (names.length === 2) return `Unsaved changes to ${names[0]} and ${names[1]}`;
  return `Unsaved changes to ${names.length} platforms`;
}

/**
 * The tags editor. `me` is the signed-in member (`useMe()`); only an admin
 * and above changes anything, and a member below admin whom the API refuses
 * reads the lock sentence. `title` is the heading, so a page can name it.
 */
export function TagsEditor({ me, title = 'Tags and pixels' }) {
  const [state, setState] = useState({ data: null, error: '', status: 0 });
  const [flat, setFlat] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const formRef = useRef(null);

  useEffect(() => {
    let alive = true;
    setState((now) => ({ ...now, error: '', status: 0 }));
    staffApi.get(PATH).then((data) => {
      if (!alive) return;
      const kinds = sortedKinds(data?.kinds);
      setState({ data: { ...data, kinds }, error: '', status: 0 });
      setFlat(flatOf(kinds, data?.tags));
      setErrors({});
    }).catch((err) => {
      if (alive) setState({ data: null, error: describe(err), status: err?.status || 0 });
    });
    return () => { alive = false; };
  }, [attempt]);

  const canEdit = Boolean(me) && can(me, 'admin');
  const data = state.data;
  const kinds = data?.kinds || [];
  const saved = data ? flatOf(kinds, data.tags) : null;
  const changed = data && flat ? changedKinds(kinds, saved, flat) : [];
  const focusProblem = () => requestAnimationFrame(() => formRef.current?.querySelector('[aria-invalid="true"]')?.focus());

  const edit = (key, value) => {
    setFlat((now) => ({ ...now, [key]: value }));
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
  };
  const clear = (kind) => {
    setFlat((now) => ({ ...now, ...Object.fromEntries(keysOf(kind).map((key) => [key, typeof now[key] === 'boolean' ? false : ''])) }));
    setErrors((now) => ({ ...now, ...Object.fromEntries(keysOf(kind).map((key) => [key, undefined])) }));
  };
  const discard = () => {
    setFlat(saved);
    setErrors({});
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!canEdit || !changed.length || busy) return;
    const problems = checkAll(kinds, flat);
    setErrors(problems);
    if (Object.keys(problems).length) {
      focusProblem();
      return;
    }
    setBusy(true);
    try {
      const answer = await staffApi.put(PATH, { tags: bodyOf(kinds, data.tags, flat) });
      const next = { ...data, ...(answer && typeof answer === 'object' ? answer : {}) };
      next.kinds = sortedKinds(answer?.kinds?.length ? answer.kinds : kinds);
      const said = summary(next.kinds, data.tags, next.tags);
      setState({ data: next, error: '', status: 0 });
      setFlat(flatOf(next.kinds, next.tags));
      setErrors({});
      showToast(said.length ? (said.length > 2 ? `${said.length} tags updated` : said.join(' · ')) : 'Tags saved');
    } catch (err) {
      const field = fieldOfError(err, kinds);
      if (field && err?.status === 422) {
        setErrors({ [field]: describe(err) });
        focusProblem();
      } else {
        showToast(`Could not save tags · ${describe(err)}`, 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  if (state.status === 403) {
    return html`
      <${StaffSection} icon="tag" title=${title} />
      <${EmptyState} icon="lock" title="Admins change these" body="Only an admin can read or change tags and pixels. Ask one of them for what you need." />
    `;
  }

  const privacy = typeof data?.consent?.privacy_path === 'string' ? data.consent.privacy_path : '';
  return html`
    <div class="mcsh-staff-pixels">
      <${StaffSection} icon="tag" title=${title}
        description=${html`Public IDs only. Each tag loads on the storefront once a visitor allows it.${privacy ? html` The consent banner links to <code class="mcsh-staff-pixels__path">${privacy}</code>.` : ''}`} />
      <${Callout} tone="info" icon="shield-check"
        actions=${html`<${Button} size="sm" variant="ghost" icon="external-link" href=${GUIDE} external>Read the guide<//>`}>
        Ad tags only load after a visitor allows marketing cookies. Visitors in the EEA, the UK and Switzerland choose in a banner first, and a browser that sends Global Privacy Control counts as saying no.
      <//>
      ${data?.consent?.banner === false && html`
        <${Callout} tone="warn" compact>The consent banner is off for this brand, so visitors in the EEA, the UK and Switzerland cannot allow ad tags.<//>
      `}
      ${data && !canEdit && html`<${Callout} tone="muted" icon="lock" compact>${needsRole('admin')} to change tags and pixels.<//>`}
      ${state.error && html`<${LoadError} message=${state.error} onRetry=${() => setAttempt((n) => n + 1)} />`}
      ${!data && !state.error && html`
        <div class="mcsh-staff-pixels__grid" aria-busy="true">
          ${[2, 4, 1, 1, 1, 1, 2, 1].map((rows, i) => html`<${Panel} key=${i}><${SkeletonRows} rows=${rows} height="2.75rem" panel=${false} /><//>`)}
        </div>
      `}
      ${data && flat && html`
        <form ref=${formRef} class="mcsh-staff-pixels__form" noValidate onSubmit=${submit}>
          <div class="mcsh-staff-pixels__grid">
            ${kinds.map((kind) => html`
              <${TagPanel} key=${kind.kind} kind=${kind} flat=${flat} saved=${saved} errors=${errors} canEdit=${canEdit}
                legacy=${Boolean(data.legacy_google_analytics)} onChange=${edit} onClear=${clear} />
            `)}
          </div>
          ${canEdit && changed.length > 0 && html`
            <div class="mcsh-staff-pixels__bar" role="status">
              <span class="mcsh-staff-pixels__bar-text">${unsavedText(changed)}</span>
              <span class="mcsh-staff-pixels__bar-actions">
                <${Button} size="sm" variant="ghost" onClick=${discard} disabled=${busy}>Discard<//>
                <${Button} type="submit" size="sm" variant="accent" icon="save" loading=${busy}>Save tags<//>
              </span>
            </div>
          `}
        </form>
      `}
    </div>
  `;
}

/**
 * The Marketing tab: the tags editor, then the server side conversions and the
 * ad spend, each under a `StaffSection` of its own.
 */
export function MarketingSettings({ me }) {
  const tags = html`<${TagsEditor} me=${me} title="Tags and pixels" />`;
  return html`${tags}<${ConversionsSection} me=${me} /><${AdsSection} me=${me} />`;
}
