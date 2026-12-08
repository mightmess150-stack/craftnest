/**
 * Settings › Marketing › Conversions: the ad platforms the server sends each
 * purchase, renewal and sign-up to.
 *
 * `GET staff/marketing/conversions` answers `{ integrations }`, one entry for
 * each of the seven platforms whether or not it was ever set up. An entry
 * names its own form: `fields[]` (types `text`, `map`, `number`, `toggle`) and
 * `secret` (a text box, or an object of named values for X; null where the
 * platform takes none), so a field the API adds later gets a control without
 * a change here. Each platform is a panel that saves itself with
 * `PUT staff/marketing/conversions/{kind}`; the secret is write only, and a
 * 422 `{ detail, field }` names the control to focus.
 *
 * The model between the "the model" and "end of the model" comments is plain
 * functions that `tests/test_staff_marketing_panels_ui.py` runs in Node.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from './toast.js';
import { SkeletonRows } from './skeleton.js';
import { can } from '../lib/staff-view.js';
import {
  Button, Callout, CopyButton, EmptyState, Facts, Field, HelpTip, LoadError, Panel, StaffSection, StatusPill, TextInput, Toggle,
  ago, describe, humanize, needsRole, num, useStaffConfirm, when,
} from './staff-ui.js';

const html = htm.bind(h);

const PATH = 'staff/marketing/conversions';
const GUIDE = 'https://www.coritan.com/docs/organizations/conversions/';

// --- the model: plain functions, run in Node by tests/test_staff_marketing_panels_ui.py ---

/** The platforms in the order the API lists them; a kind the API adds later follows these. */
export const KIND_ORDER = ['ga4', 'google_ads', 'meta_capi', 'tiktok_events', 'microsoft_ads', 'reddit_ads', 'x_ads'];

/** Platforms with no test event: Google Ads and X would count it as a sale, and Microsoft Ads sends nothing. */
export const NO_TEST_KINDS = ['google_ads', 'microsoft_ads', 'x_ads'];

const TEXT_MAX = 100;
const SECRET_MAX = 2048;
const NUMBER_MAX = 100000;
const ACTION_WORDS = { purchase: 'Purchase', renewal: 'Renewal', sign_up: 'Sign-up', lead: 'Lead' };
const MAP_NOUNS = { labels: 'conversion label', events: 'event ID' };

export const clean = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

export const textOf = (value, fallback = '') => (typeof value === 'string' && value.trim() ? value : fallback);

export const isToggle = (field) => field?.type === 'toggle';
export const isMap = (field) => field?.type === 'map';
export const isNumber = (field) => field?.type === 'number';

export const mapKeys = (field) => (Array.isArray(field?.keys) ? field.keys.filter((k) => typeof k === 'string' && k) : []);

export const secretKeys = (secret) => (secret?.type === 'object' && Array.isArray(secret.keys) ? secret.keys.filter((k) => typeof k === 'string' && k) : []);

/** The word for one key of a map or a secret: "Purchase", "Sign-up", "Access token secret". */
export const keyLabel = (key) => ACTION_WORDS[key] || humanize(key);

/** A number field's range, read from its hint ("from 1 to 90"), which is how the API states it. */
export function rangeOf(field) {
  const found = /from (\d+) to (\d+)/.exec(textOf(field?.hint));
  return found ? { min: Number(found[1]), max: Number(found[2]) } : { min: 0, max: NUMBER_MAX };
}

/** What a field shows when it holds nothing: its example, which for a switch is the value it has when unset. */
export const placeholderOf = (field) => (isToggle(field) || field?.example == null || typeof field.example === 'object' ? '' : String(field.example));

/** The entries as the panels list them: known platforms in `KIND_ORDER`, others after in the API's order, each with a usable form. */
export function sortedEntries(list) {
  const rows = Array.isArray(list) ? list.filter((e) => e && typeof e.kind === 'string' && e.kind) : [];
  const rank = (e) => {
    const i = KIND_ORDER.indexOf(e.kind);
    return i < 0 ? KIND_ORDER.length : i;
  };
  return rows
    .map((e, i) => ({ e, i }))
    .sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i)
    .map(({ e }) => ({
      ...e,
      name: textOf(e.name, e.kind),
      summary: textOf(e.summary),
      config: e.config && typeof e.config === 'object' ? e.config : {},
      fields: (Array.isArray(e.fields) ? e.fields : [])
        .filter((f) => f && typeof f.key === 'string' && f.key)
        .map((f) => ({ ...f, label: textOf(f.label, humanize(f.key)), hint: textOf(f.hint) })),
      secret: e.secret && typeof e.secret === 'object' ? { ...e.secret, label: textOf(e.secret.label, 'Secret'), hint: textOf(e.secret.hint) } : null,
    }));
}

/** What the form holds for an entry, keyed as the API names a control in a 422: `config.pixel_id`, `config.labels.purchase`, `secret.consumer_key`. */
export function draftOf(entry) {
  const draft = { enabled: Boolean(entry.enabled), test_mode: Boolean(entry.test_mode), secret: '' };
  entry.fields.forEach((field) => {
    const value = entry.config?.[field.key];
    if (isToggle(field)) draft[`config.${field.key}`] = value === undefined || value === null ? field.example === true : value === true;
    else if (isMap(field)) mapKeys(field).forEach((k) => { draft[`config.${field.key}.${k}`] = clean(value?.[k]); });
    else draft[`config.${field.key}`] = clean(value);
  });
  secretKeys(entry.secret).forEach((k) => { draft[`secret.${k}`] = ''; });
  return draft;
}

/** Every key a control of the entry's form can carry, for matching an error to a control. */
export function controlKeys(entry) {
  return new Set(Object.keys(draftOf(entry)));
}

const norm = (value) => (typeof value === 'boolean' ? value : clean(value));

/** The secret a save sends: the typed text, or X's four values as an object, or null when nothing was typed. */
export function secretOf(entry, draft) {
  const keys = secretKeys(entry.secret);
  if (!keys.length) return clean(draft.secret) || null;
  const typed = keys.filter((k) => clean(draft[`secret.${k}`]));
  return typed.length ? Object.fromEntries(keys.map((k) => [k, clean(draft[`secret.${k}`])])) : null;
}

/** The parts of an entry the form changed, as the footer says them: "on or off", "settings", "secret", "test mode". */
export function changeWords(entry, draft) {
  const was = draftOf(entry);
  const words = [];
  if (draft.enabled !== was.enabled) words.push('on or off');
  const settings = Object.keys(was).some((key) => key.startsWith('config.') && norm(draft[key]) !== norm(was[key]));
  if (settings) words.push('settings');
  if (secretOf(entry, draft) !== null) words.push('secret');
  if (draft.test_mode !== was.test_mode) words.push('test mode');
  return words;
}

/** "settings and secret", "on or off, settings and secret". */
export function wordList(words) {
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** What a save sends: only what changed. A map is sent whole, an emptied text box as an empty string, an emptied number as null. */
export function bodyOf(entry, draft) {
  const was = draftOf(entry);
  const body = {};
  if (draft.enabled !== was.enabled) body.enabled = draft.enabled;
  if (draft.test_mode !== was.test_mode) body.test_mode = draft.test_mode;
  const config = {};
  entry.fields.forEach((field) => {
    if (isMap(field)) {
      const keys = mapKeys(field);
      const at = (k) => `config.${field.key}.${k}`;
      if (keys.some((k) => clean(draft[at(k)]) !== clean(was[at(k)]))) {
        config[field.key] = Object.fromEntries(keys.map((k) => [k, clean(draft[at(k)])]).filter(([, v]) => v));
      }
      return;
    }
    const key = `config.${field.key}`;
    if (norm(draft[key]) === norm(was[key])) return;
    if (isToggle(field)) config[field.key] = Boolean(draft[key]);
    else if (isNumber(field)) config[field.key] = clean(draft[key]) ? Number(clean(draft[key])) : null;
    else config[field.key] = clean(draft[key]);
  });
  if (Object.keys(config).length) body.config = config;
  const secret = secretOf(entry, draft);
  if (secret !== null) body.secret = secret;
  return body;
}

/** What is wrong with the form before it is sent, by control. The API checks every ID and label; this keeps to what it cannot say per field. */
export function checkDraft(entry, draft, replacing) {
  const out = {};
  entry.fields.filter(isNumber).forEach((field) => {
    const key = `config.${field.key}`;
    const text = clean(draft[key]);
    const { min, max } = rangeOf(field);
    if (text && (!/^\d+$/.test(text) || Number(text) < min || Number(text) > max)) out[key] = `Use a whole number from ${min} to ${max}.`;
  });
  const keys = secretKeys(entry.secret);
  if (keys.length && (replacing || !entry.secret_set) && keys.some((k) => clean(draft[`secret.${k}`]))) {
    keys.filter((k) => !clean(draft[`secret.${k}`])).forEach((k) => { out[`secret.${k}`] = 'Add all four values. The platform signs each request with every one.'; });
  }
  return out;
}

/** The control a 422 names, or null. `secret` on a platform with named secret values means its first one. */
export function fieldOfError(err, entry) {
  const named = err?.field ?? err?.body?.field ?? err?.data?.field;
  if (typeof named !== 'string') return null;
  const first = secretKeys(entry.secret)[0];
  if (named === 'secret' && first) return `secret.${first}`;
  return controlKeys(entry).has(named) ? named : null;
}

/** The API's sentence with its setting paths said as a person says them: "Set config.pixel_id" becomes "Set the Pixel ID". */
export function friendly(entry, text) {
  const nameOf = Object.fromEntries((entry?.fields || []).map((f) => [f.key, f.label]));
  const said = String(text || '').replace(/\b(config|secret)\.([a-z_]+)(?:\.([a-z_]+))?/g, (all, scope, key, sub, at) => {
    let noun = '';
    if (scope === 'secret') noun = `${humanize(key).toLowerCase()}`;
    else if (sub && MAP_NOUNS[key]) noun = `${ACTION_WORDS[sub] ? ACTION_WORDS[sub].toLowerCase() : sub} ${MAP_NOUNS[key]}`;
    else if (nameOf[key]) noun = nameOf[key];
    else return all;
    const phrase = `the ${noun}`;
    return at === 0 ? phrase[0].toUpperCase() + phrase.slice(1) : phrase;
  });
  return said;
}

/** The pill for a saved entry: on, in test mode or off. */
export function stateOf(entry) {
  if (!entry.enabled) return { status: 'draft', label: 'Off' };
  return entry.test_mode ? { status: 'info', label: 'Test mode' } : { status: 'live', label: 'On' };
}

/** "Sent for 87 of 92 paid orders · 94.6%", with a rate the API leaves null shown as a lone dash. */
export function coverageText(coverage) {
  const orders = Number(coverage?.orders);
  const sent = Number(coverage?.sent);
  if (!Number.isFinite(orders) || !Number.isFinite(sent)) return '';
  const rate = coverage.rate == null || !Number.isFinite(Number(coverage.rate)) ? '—' : `${(Number(coverage.rate) * 100).toFixed(1).replace(/\.0$/, '')}%`;
  return `Sent for ${num(sent)} of ${num(orders)} paid orders · ${rate}`;
}

// --- end of the model ---

const COVERAGE_HELP = 'First purchases paid in the last 30 days, and how many of them this platform was sent. Renewals, upgrades and free servers are not counted.';
const SECRET_HELP = 'A saved secret is never shown again. Replace it to change it.';

const ICONS = {
  ga4: 'bar-chart', google_ads: 'megaphone', meta_capi: 'users', tiktok_events: 'smartphone',
  microsoft_ads: 'monitor', reddit_ads: 'message-circle', x_ads: 'message-square',
};

const TEST_MODE_TEXT = {
  ga4: 'Events go to Google\u2019s validation endpoint, so nothing reaches your reports.',
  meta_capi: 'Every event goes out with the test event code, so it shows under Test events and not in live reporting.',
  tiktok_events: 'Every event goes out with the test event code, so it shows under Test events and not in live reporting.',
  reddit_ads: 'Every event goes out with Reddit\u2019s test flag, so nothing reaches live reporting.',
};

function testModeText(entry) {
  if (TEST_MODE_TEXT[entry.kind]) return TEST_MODE_TEXT[entry.kind];
  if (entry.kind === 'microsoft_ads') return 'While this is on, the file lists nothing.';
  return `${entry.name} has no test mode. While this is on, nothing is sent.`;
}

function lastDelivery(entry) {
  const last = entry.last_delivery;
  if (!last || typeof last !== 'object') return html`<span class="mcsh-quiet">Nothing sent yet</span>`;
  return html`
    <span class="mcsh-staff-conv__last">
      <${StatusPill} status=${last.status} size="sm" />
      <span title=${when(last.at)}>${humanize(last.event)} · ${ago(last.at)}</span>
      ${last.error && html`<span class="mcsh-staff-conv__error">${last.error}</span>`}
    </span>
  `;
}

function TestResult({ result }) {
  if (!result) return null;
  if (result.refused) return html`<${Callout} tone="warn" compact>${result.refused}<//>`;
  return html`
    <div class="mcsh-staff-conv__result" role="status">
      <span class="mcsh-staff-conv__result-line">
        <${StatusPill} status=${result.status} size="sm" />
        <span>${humanize(result.event || 'purchase')} test</span>
        ${result.http_status != null && html`<span class="mcsh-quiet mcsh-xs">HTTP ${result.http_status}</span>`}
      </span>
      ${result.error && html`<span class="mcsh-staff-conv__error">${result.error}</span>`}
    </div>
  `;
}

/** One platform: what it sent last, its form, and its own Save. */
function ConversionPanel({ entry, canEdit, noTest, onSaved, onNoTest }) {
  const [draft, setDraft] = useState(() => draftOf(entry));
  const [errors, setErrors] = useState({});
  const [panelError, setPanelError] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState(null);
  const [feedUrl, setFeedUrl] = useState('');
  const formRef = useRef(null);
  const seen = useRef(entry);
  const { confirm, modal } = useStaffConfirm();

  useEffect(() => {
    if (seen.current === entry) return;
    seen.current = entry;
    setDraft(draftOf(entry));
    setErrors({});
    setPanelError('');
    setReplacing(false);
  }, [entry]);

  const words = changeWords(entry, draft);
  const dirty = words.length > 0;
  const secret = entry.secret;
  const secrets = secretKeys(secret);
  const hasTest = !NO_TEST_KINDS.includes(entry.kind) && !noTest.has(entry.kind);
  const isFeed = entry.kind === 'microsoft_ads';
  const state = stateOf(entry);
  const reason = canEdit ? '' : needsRole('admin');
  const focusProblem = () => requestAnimationFrame(() => formRef.current?.querySelector('[aria-invalid="true"]')?.focus());

  const edit = (key, value) => {
    setDraft((now) => ({ ...now, [key]: value }));
    setErrors((now) => (now[key] ? { ...now, [key]: undefined } : now));
    setPanelError('');
  };
  const discard = () => {
    setDraft(draftOf(entry));
    setErrors({});
    setPanelError('');
    setReplacing(false);
  };
  const stopReplacing = () => {
    setDraft((now) => ({ ...now, secret: '', ...Object.fromEntries(secrets.map((k) => [`secret.${k}`, ''])) }));
    setErrors((now) => ({ ...now, secret: undefined, ...Object.fromEntries(secrets.map((k) => [`secret.${k}`, undefined])) }));
    setReplacing(false);
  };

  const refuse = (err, fallback) => {
    const field = fieldOfError(err, entry);
    const text = friendly(entry, describe(err));
    const visible = field && (!field.startsWith('secret') || replacing || !entry.secret_set);
    if (err?.status === 422 && field && visible) {
      setErrors({ [field]: text });
      focusProblem();
    } else if (err?.status === 422) {
      setPanelError(text);
    } else {
      showToast(`${fallback} · ${text}`, 'error');
    }
  };

  const take = (answer) => {
    const next = { ...entry, ...(answer?.integration && typeof answer.integration === 'object' ? answer.integration : {}) };
    const [fresh] = sortedEntries([next]);
    onSaved(fresh);
    setDraft(draftOf(fresh));
    setErrors({});
    setPanelError('');
    setReplacing(false);
    return fresh;
  };

  const submit = async (e) => {
    e?.preventDefault();
    if (!canEdit || !dirty || busy) return;
    const problems = checkDraft(entry, draft, replacing);
    setErrors(problems);
    if (Object.keys(problems).length) {
      focusProblem();
      return;
    }
    setBusy('save');
    try {
      const answer = await staffApi.put(`${PATH}/${entry.kind}`, bodyOf(entry, draft));
      const changed = Array.isArray(answer?.changed) ? answer.changed : [];
      take(answer);
      if (answer?.feed_url) setFeedUrl(answer.feed_url);
      setResult(null);
      let said = `${entry.name} updated`;
      if (changed.includes('enabled')) said = `${entry.name} turned ${draft.enabled ? 'on' : 'off'}`;
      else if (changed.length === 1 && changed[0] === 'secret') said = `${entry.name} secret saved`;
      showToast(said, 'success');
    } catch (err) {
      refuse(err, `Could not save ${entry.name}`);
    } finally {
      setBusy('');
    }
  };

  const clearSecret = async () => {
    const yes = await confirm({
      title: `Clear the ${entry.name} secret?`,
      body: html`<p>${entry.enabled ? `${entry.name} is turned off and stops sending until you save a new secret.` : 'Turning it on again needs a new secret.'}</p>`,
      confirmLabel: 'Clear secret',
      danger: true,
      icon: 'key',
    });
    if (!yes) return;
    setBusy('secret');
    try {
      take(await staffApi.put(`${PATH}/${entry.kind}`, entry.enabled ? { enabled: false, secret: '' } : { secret: '' }));
      showToast(`${entry.name} secret cleared`, 'success');
    } catch (err) {
      refuse(err, `Could not clear the ${entry.name} secret`);
    } finally {
      setBusy('');
    }
  };

  const sendTest = async () => {
    setBusy('test');
    setResult(null);
    setPanelError('');
    try {
      setResult(await staffApi.post(`${PATH}/${entry.kind}/test`));
    } catch (err) {
      if (err?.status === 422 && err?.field === 'kind') onNoTest(entry.kind);
      setResult({ refused: friendly(entry, describe(err)) });
    } finally {
      setBusy('');
    }
  };

  const replaceAddress = async () => {
    const yes = await confirm({
      title: 'Replace the file address?',
      body: html`<p>The old address stops working at once. Put the new one in the schedule in Microsoft Advertising, or the file stops updating.</p>`,
      confirmLabel: 'Replace address',
      phrase: 'replace address',
      danger: true,
      icon: 'refresh-cw',
    });
    if (!yes) return;
    setBusy('feed');
    try {
      const answer = await staffApi.post(`${PATH}/${entry.kind}/rotate-feed-token`);
      take(answer);
      setFeedUrl(answer?.feed_url || '');
      showToast(`${entry.name} file address replaced`, 'success');
    } catch (err) {
      showToast(`Could not replace the ${entry.name} file address · ${friendly(entry, describe(err))}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const control = (field) => {
    const key = `config.${field.key}`;
    if (isToggle(field)) {
      return html`<${Toggle} key=${key} label=${field.label} description=${field.hint} checked=${Boolean(draft[key])} disabled=${!canEdit} onChange=${(on) => edit(key, on)} />`;
    }
    if (isMap(field)) {
      return html`
        <fieldset key=${key} class="mcsh-staff-conv__map">
          <legend class="mcsh-staff-conv__legend">${field.label}${field.required && html`<span class="mcsh-staff-field__req" aria-hidden="true">*</span>`}</legend>
          <div class="mcsh-staff-conv__map-grid">
            ${mapKeys(field).map((k) => html`
              <${Field} key=${k} label=${keyLabel(k)} error=${errors[`${key}.${k}`]}>
                <${TextInput} mono value=${draft[`${key}.${k}`] ?? ''} placeholder=${placeholderOf(field)} maxlength=${TEXT_MAX} autocomplete="off" spellcheck=${false}
                  disabled=${!canEdit} onChange=${(text) => edit(`${key}.${k}`, text)} />
              <//>
            `)}
          </div>
          ${field.hint && html`<p class="mcsh-hint">${field.hint}</p>`}
        </fieldset>
      `;
    }
    if (isNumber(field)) {
      const { min, max } = rangeOf(field);
      return html`
        <${Field} key=${key} label=${field.label} hint=${field.hint} error=${errors[key]} optional=${!field.required} required=${Boolean(field.required)}>
          <${TextInput} type="number" mono min=${min} max=${max} step="1" maxlength=${String(max).length} value=${draft[key] ?? ''} placeholder=${placeholderOf(field)}
            disabled=${!canEdit} onChange=${(text) => edit(key, text)} />
        <//>
      `;
    }
    return html`
      <${Field} key=${key} label=${field.label} hint=${field.hint} error=${errors[key]} optional=${!field.required} required=${Boolean(field.required)}>
        <${TextInput} mono value=${draft[key] ?? ''} placeholder=${placeholderOf(field)} maxlength=${TEXT_MAX} autocomplete="off" spellcheck=${false}
          disabled=${!canEdit} onChange=${(text) => edit(key, text)} />
      <//>
    `;
  };

  const secretBlock = () => {
    if (!secret) return null;
    if (entry.secret_set && !replacing) {
      return html`
        <div class="mcsh-staff-conv__secret">
          <span class="mcsh-staff-conv__secret-name">${secret.label}</span>
          <span class="mcsh-staff-conv__saved">A secret is saved<${HelpTip} text=${SECRET_HELP} /></span>
          <span class="mcsh-staff-conv__secret-actions">
            <${Button} size="sm" variant="outline" disabledReason=${reason} disabled=${Boolean(busy)} onClick=${() => setReplacing(true)}>Replace<//>
            <${Button} size="sm" variant="ghost" icon="trash" disabledReason=${reason} disabled=${Boolean(busy)} loading=${busy === 'secret'} onClick=${clearSecret}>Clear…<//>
          </span>
        </div>
      `;
    }
    const cancel = entry.secret_set && html`<${Button} size="sm" variant="ghost" onClick=${stopReplacing}>Keep the saved secret<//>`;
    if (secrets.length) {
      return html`
        <fieldset class="mcsh-staff-conv__map">
          <legend class="mcsh-staff-conv__legend">${secret.label}${replacing && html`<span class="mcsh-staff-field__opt">replaces the saved secret</span>`}</legend>
          <div class="mcsh-staff-conv__map-grid">
            ${secrets.map((k) => html`
              <${Field} key=${k} label=${keyLabel(k)} error=${errors[`secret.${k}`]}>
                <${TextInput} type="password" mono value=${draft[`secret.${k}`] ?? ''} placeholder="Paste the value" maxlength=${SECRET_MAX} autocomplete="new-password" spellcheck=${false}
                  disabled=${!canEdit} onChange=${(text) => edit(`secret.${k}`, text)} />
              <//>
            `)}
          </div>
          ${secret.hint && html`<p class="mcsh-hint">${secret.hint}</p>`}
          ${cancel}
        </fieldset>
      `;
    }
    return html`
      <div class="mcsh-staff-conv__secret-edit">
        <${Field} label=${secret.label} hint=${secret.hint} error=${errors.secret} optional=${replacing}>
          <${TextInput} type="password" mono value=${draft.secret ?? ''} placeholder="Paste the secret" maxlength=${SECRET_MAX} autocomplete="new-password" spellcheck=${false}
            disabled=${!canEdit} onChange=${(text) => edit('secret', text)} />
        <//>
        ${cancel}
      </div>
    `;
  };

  const facts = [
    { label: 'Last delivery', value: lastDelivery(entry) },
    { label: 'Last 30 days', help: COVERAGE_HELP, value: coverageText(entry.coverage) || null },
  ];
  if (isFeed) {
    facts.push(
      { label: 'Last fetch', value: entry.last_fetch_at ? html`<span title=${when(entry.last_fetch_at)}>${ago(entry.last_fetch_at)}</span>` : 'Not fetched yet' },
      { label: 'Rows in the last file', value: entry.last_fetch_rows == null ? null : num(entry.last_fetch_rows) },
    );
  }

  const feedBlock = () => !isFeed ? null : html`
    <div class="mcsh-staff-conv__feed">
      <span class="mcsh-staff-conv__secret-name">File address</span>
      ${feedUrl && html`
        <${Callout} tone="warn" icon="alert-triangle" title="Copy this address now"
          actions=${html`<${Button} size="sm" variant="ghost" onClick=${() => setFeedUrl('')}>I copied it<//>`}>
          Put it in a schedule in Microsoft Advertising. It will not be shown again.
          <div class="mcsh-staff-conv__feed-url">
            <code class="mcsh-staff-conv__masked">${feedUrl}</code>
            <${CopyButton} value=${feedUrl} label="Copy the file address" />
          </div>
        <//>
      `}
      ${!feedUrl && (entry.feed_url_masked
        ? html`<code class="mcsh-staff-conv__masked" title=${entry.feed_url_masked}>${entry.feed_url_masked}</code>`
        : html`<p class="mcsh-quiet mcsh-sm">Turning this on makes the file address. It is shown once.</p>`)}
      ${entry.feed_url_masked && html`
        <span class="mcsh-staff-conv__secret-actions">
          <${Button} size="sm" variant="outline" icon="refresh-cw" disabledReason=${reason} disabled=${Boolean(busy)} loading=${busy === 'feed'} onClick=${replaceAddress}>Replace address…<//>
        </span>
      `}
    </div>
  `;

  return html`
    <form ref=${formRef} class="mcsh-staff-conv__card" noValidate onSubmit=${submit}>
      <${Panel} id=${`conversions-${entry.kind}`} icon=${ICONS[entry.kind] || 'send'} title=${entry.name} subtitle=${entry.summary}
        action=${html`<${StatusPill} status=${state.status} label=${state.label} size="sm" />`}
        footer=${html`
          <span class=${`mcsh-staff-conv__unsaved${dirty ? ' is-dirty' : ''}`}>${dirty ? `Unsaved changes: ${wordList(words)}` : (entry.updated_at ? `Saved ${ago(entry.updated_at)}` : 'Never saved')}</span>
          ${dirty && html`<${Button} size="sm" variant="ghost" onClick=${discard} disabled=${busy === 'save'}>Discard<//>`}
          ${dirty && html`<${Button} type="submit" size="sm" variant="accent" icon="save" loading=${busy === 'save'} disabledReason=${reason}>Save changes<//>`}
        `}
      >
        <${Facts} cols=${2} items=${facts} />
        ${panelError && html`<${Callout} tone="danger" compact>${panelError}<//>`}
        <${Toggle} label=${isFeed ? 'Serve the offline conversion file' : 'Send conversions'}
          description="It needs the required settings and, where there is one, the secret."
          checked=${draft.enabled} disabled=${!canEdit} onChange=${(on) => edit('enabled', on)} />
        ${entry.fields.filter((f) => !isToggle(f)).map(control)}
        ${secretBlock()}
        ${entry.fields.filter(isToggle).map(control)}
        <${Toggle} label="Test mode" description=${testModeText(entry)} checked=${draft.test_mode} disabled=${!canEdit} onChange=${(on) => edit('test_mode', on)} />
        ${feedBlock()}
        ${hasTest && html`
          <div class="mcsh-staff-conv__test">
            <${Button} size="sm" variant="outline" icon="send" loading=${busy === 'test'} disabled=${Boolean(busy) || dirty}
              disabledReason=${reason || (dirty ? 'Save your changes first. A test sends what is saved.' : '')} onClick=${sendTest}>Send test event<//>
            <${TestResult} result=${result} />
          </div>
        `}
      <//>
      ${modal}
    </form>
  `;
}

function SectionHead() {
  const toTags = () => {
    const target = document.getElementById('tags-ga4') || document.querySelector('[id^="tags-"]');
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  return html`
    <${StaffSection} icon="send" title="Conversions"
      description="Browsers can block tags, so the server also sends each purchase, renewal and sign-up to the platforms you turn on. A purchase carries its invoice number as the event ID, so a platform can match it with the browser's event."
      actions=${html`<${Button} size="sm" variant="ghost" icon="tag" onClick=${toTags}>Go to the browser tags<//>`} />
    <${Callout} tone="info" icon="shield-check"
      actions=${html`<${Button} size="sm" variant="ghost" icon="external-link" href=${GUIDE} external>Read the guide<//>`}>
      A platform gets a buyer's details only when the buyer allowed marketing cookies. When they did not, only Google Analytics 4 and Google Ads are told about the purchase, with no personal details, and Google Analytics 4 also needs the buyer to have allowed analytics.
    <//>
  `;
}

/**
 * The Conversions section of Settings › Marketing. `me` is the signed-in
 * member; only an admin and above changes anything, and a member whom the API
 * refuses reads the lock sentence.
 */
export function ConversionsSection({ me }) {
  const [state, setState] = useState({ rows: null, error: '', status: 0 });
  const [attempt, setAttempt] = useState(0);
  const [noTest, setNoTest] = useState(() => new Set());

  useEffect(() => {
    let alive = true;
    setState((now) => ({ ...now, error: '', status: 0 }));
    staffApi.get(PATH).then((data) => {
      if (alive) setState({ rows: sortedEntries(data?.integrations), error: '', status: 0 });
    }).catch((err) => {
      if (alive) setState({ rows: null, error: describe(err), status: err?.status || 0 });
    });
    return () => { alive = false; };
  }, [attempt]);

  const canEdit = Boolean(me) && can(me, 'admin');
  const rows = state.rows;
  const saved = (next) => setState((now) => ({ ...now, rows: (now.rows || []).map((row) => (row.kind === next.kind ? next : row)) }));
  const refuseTest = (kind) => setNoTest((now) => new Set([...now, kind]));

  if (state.status === 403) {
    return html`
      <div class="mcsh-staff-conv">
        <${StaffSection} icon="send" title="Conversions" />
        <${EmptyState} icon="lock" title="Admins change these" body="Only an admin can read or change conversions. Ask one of them for what you need." />
      </div>
    `;
  }
  if (state.status === 404) {
    return html`
      <div class="mcsh-staff-conv">
        <${StaffSection} icon="send" title="Conversions" />
        <${EmptyState} icon="send" title="Conversions are not available on this server" body="The server did not answer with conversion settings." />
      </div>
    `;
  }

  return html`
    <div class="mcsh-staff-conv">
      <${SectionHead} />
      ${rows && !canEdit && html`<${Callout} tone="muted" icon="lock" compact>${needsRole('admin')} to change conversions.<//>`}
      ${state.error && html`<${LoadError} message=${state.error} onRetry=${() => setAttempt((n) => n + 1)} />`}
      ${!rows && !state.error && html`
        <div class="mcsh-staff-conv__grid" aria-busy="true">
          ${[5, 5, 4, 4].map((n, i) => html`<${Panel} key=${i}><${SkeletonRows} rows=${n} height="2.75rem" panel=${false} /><//>`)}
        </div>
      `}
      ${rows && html`
        <div class="mcsh-staff-conv__grid">
          ${rows.map((entry) => html`
            <${ConversionPanel} key=${entry.kind} entry=${entry} canEdit=${canEdit} noTest=${noTest} onSaved=${saved} onNoTest=${refuseTest} />
          `)}
        </div>
      `}
    </div>
  `;
}
