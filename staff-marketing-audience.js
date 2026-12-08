/**
 * What the Subscribers, Email flows and Reviews and announcements tabs of Marketing decide without drawing:
 * the queries they send, the bodies a save posts (only what changed), the sentence an API refusal becomes,
 * the word and pill for each status, and the CSV download that also reads the truncation header.
 *
 * The routes are `staff/marketing/subscribers`, `flows`, `reviews` and `announcements`. A refusal about one
 * input answers `422 { detail, field }` and `staffApi` keeps `field` on the error, so a tab can say it under
 * the control. `tests/test_staff_marketing_audience_ui.py` and `tests/js/staff-marketing-audience.test.mjs`
 * run this file in Node.
 */
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import { ApiError, ORG_SLUG } from '../api.js';
import { staffApi } from '../staff-api.js';
import { getStaffToken } from '../staff-auth.js';
import { humanize, num } from './staff-format.js';

// --- shared ---------------------------------------------------------------------------------------------

export const textOf = (value, fallback = '') => (typeof value === 'string' && value.trim() ? value : fallback);

/** A count the API sent, as a whole number from 0 up. */
export function countOf(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/**
 * A time the API sent as naive UTC (`2026-10-11T22:06:30`, which the leads and the suppression list do): a browser
 * reads it as local time, so it is marked UTC. A time that already has its offset is left alone.
 */
export function utcOf(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text) ? `${text.replace(' ', 'T')}Z` : value;
}

/** "a, b and c": the names of what a save changed. */
export function wordList(words) {
  const list = (Array.isArray(words) ? words : []).filter(Boolean);
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** "about an hour": the window of a rate limit, from the seconds a 429 carries. Empty when the answer says none. */
export function waitPhrase(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return '';
  if (s < 90) return 'about a minute';
  const minutes = Math.round(s / 60);
  if (minutes < 60) return `about ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? 'about an hour' : `about ${hours} hours`;
}

/**
 * What a 429 says: the API's sentence with its "Try again later." made exact. The seconds are the length of the
 * limit's window, so the wait is at most that long: "Try again within about an hour."
 */
export function limitSentence(err, said) {
  const base = textOf(said, 'Too many requests for this action.').replace(/\s*Try again later\.?$/i, '').trim();
  const wait = waitPhrase(err?.detail?.retry_after_seconds);
  return wait ? `${base} Try again within ${wait}.` : `${base} Try again later.`;
}

/** The input a 422 names, when the form has it: the API's `field` is a bare name or `config.<name>`. */
export function fieldOf(err, names) {
  const raw = typeof err?.field === 'string' ? err.field : '';
  const field = raw.startsWith('config.') ? raw.slice(7) : raw;
  return names.includes(field) ? field : null;
}

/** `characters(412, 1800)` is "412 of 1,800 characters". */
export const characters = (used, max) => `${num(used)} of ${num(max)} characters`;

/** What each read answered last, by member and path, so a tab seen before draws at once and asks again behind it. */
const answers = new Map();
const answerKey = (path) => `${getStaffToken() || ''}|${path}`;

/**
 * One read that keeps its toolbar and its last answer on screen while it asks again. `path` carries the query, so
 * a new filter is a new path. A path read before draws its last answer in the first frame (the member's own, never
 * another's) and is asked again; a new path keeps the old answer, dimmed by the page, until its own lands. Answers
 * `{ data, error, status, loading, reload, set }`; `status` is the HTTP status of a refusal (403, 404) or 0, and
 * `error` is the error itself (read it with `describe`) or null.
 */
export function useRead(path) {
  const [state, setState] = useState(() => ({ data: answers.get(answerKey(path)) ?? null, error: null, status: 0, loading: true }));
  const run = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const load = useCallback(() => {
    run.current += 1;
    const id = run.current;
    const key = answerKey(path);
    setState((now) => ({ ...now, data: answers.get(key) ?? now.data, loading: true }));
    return staffApi.get(path).then((data) => {
      answers.set(key, data);
      if (alive.current && id === run.current) setState({ data, error: null, status: 0, loading: false });
    }).catch((err) => {
      if (alive.current && id === run.current) setState((now) => ({ data: now.data, error: err, status: err?.status || 0, loading: false }));
    });
  }, [path]);
  useEffect(() => { load(); }, [load]);
  const set = useCallback((data) => {
    answers.set(answerKey(path), data);
    setState((now) => ({ ...now, data, error: null, status: 0 }));
  }, [path]);
  return { ...state, reload: load, set };
}

// --- subscribers ----------------------------------------------------------------------------------------

export const LEAD_PAGE = 25;
export const LIST_PAGE = 10;
export const SEARCH_MAX = 254;
export const CONSENT_MAX = 300;
export const EXPORT_PATH = 'staff/marketing/subscribers/export.csv';
export const EXPORT_ROWS = 100000;

/** The address keys of the leads table and of the suppression list; each tab's own, so another tab's filters never read them. */
export const LEAD_FILTERS = { lead_q: '', lead_source: '', lead_consent: '', lead_offset: 0 };
export const LIST_FILTERS = { list_q: '', list_offset: 0 };

export const CONSENT_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'yes', label: 'Agreed' },
  { value: 'no', label: 'Did not agree' },
];

const page = (offset) => Math.max(0, Math.trunc(Number(offset)) || 0);

/** The query of the leads list: the filters the API takes, in the words it takes. */
export function leadQuery(filters, limit = LEAD_PAGE) {
  const params = new URLSearchParams({ limit: String(limit), offset: String(page(filters.lead_offset)) });
  const q = String(filters.lead_q || '').trim();
  const source = String(filters.lead_source || '').trim();
  if (q) params.set('q', q.slice(0, SEARCH_MAX));
  if (source) params.set('source', source.slice(0, 64));
  if (filters.lead_consent === 'yes') params.set('consent', 'true');
  if (filters.lead_consent === 'no') params.set('consent', 'false');
  return params.toString();
}

export function listQuery(filters, limit = LIST_PAGE) {
  const params = new URLSearchParams({ limit: String(limit), offset: String(page(filters.list_offset)) });
  const q = String(filters.list_q || '').trim();
  if (q) params.set('q', q.slice(0, SEARCH_MAX));
  return params.toString();
}

/** The leads answer with every field present: `{ rows, total, counts }`. */
export function leadsOf(answer) {
  const counts = answer && typeof answer.counts === 'object' && answer.counts ? answer.counts : {};
  return {
    rows: (Array.isArray(answer?.leads) ? answer.leads : []).filter((r) => r && typeof r === 'object' && r.id != null),
    total: countOf(answer?.total),
    counts: { leads: countOf(counts.leads), consenting_customers: countOf(counts.consenting_customers), suppressed: countOf(counts.suppressed) },
  };
}

export function suppressionsOf(answer) {
  return {
    rows: (Array.isArray(answer?.suppressions) ? answer.suppressions : []).filter((r) => r && typeof r === 'object' && r.id != null),
    total: countOf(answer?.total),
  };
}

/** The sources a lead came from, as the picker lists them: what was seen before, what this page holds and what the address names. */
export function sourcesOf(seen, rows, current) {
  const set = new Set((Array.isArray(seen) ? seen : []).filter(Boolean));
  (Array.isArray(rows) ? rows : []).forEach((r) => { if (textOf(r?.source)) set.add(r.source); });
  if (textOf(current)) set.add(current);
  return [...set].sort((a, b) => a.localeCompare(b));
}

export const consentPill = (lead) => (lead?.consent ? { status: 'active', label: 'Agreed' } : { status: 'declined', label: 'Did not agree' });

const REASONS = {
  unsubscribed: { status: 'withdrawn', label: 'Unsubscribed' },
  bounced: { status: 'failed', label: 'Bounced' },
  complained: { status: 'refused', label: 'Complained' },
  manual: { status: 'info', label: 'Manual' },
};
export const reasonPill = (reason) => REASONS[reason] || { status: 'draft', label: humanize(reason) || '—' };

const SUPPRESSION_SOURCES = { link: 'Unsubscribe link', account: 'Customer account', console: 'Console', api: 'API' };
export const suppressionSource = (source) => SUPPRESSION_SOURCES[source] || humanize(source) || '—';

export function settingsOf(data) {
  return {
    enabled: data?.enabled === true,
    turnstile: data?.turnstile !== false,
    consent_text: textOf(data?.consent_text),
    default_consent_text: textOf(data?.default_consent_text),
  };
}

export const settingsDraftOf = (settings) => ({ enabled: settings.enabled, turnstile: settings.turnstile, consent_text: settings.consent_text });

/** What the API stores for a typed consent text: an empty box falls back to the default words. */
const consentWords = (text, settings) => String(text || '').trim() || settings.default_consent_text;

/** What a save sends: only what differs from the saved settings. An empty consent text goes back to the default. */
export function settingsBody(settings, draft) {
  const body = {};
  if (draft.enabled !== settings.enabled) body.enabled = draft.enabled;
  if (draft.turnstile !== settings.turnstile) body.turnstile = draft.turnstile;
  if (consentWords(draft.consent_text, settings) !== settings.consent_text) body.consent_text = String(draft.consent_text || '').trim();
  return body;
}

export const settingsDirty = (settings, draft) => Object.keys(settingsBody(settings, draft)).length > 0;

export function settingsProblems(draft) {
  const out = {};
  if (String(draft.consent_text || '').trim().length > CONSENT_MAX) out.consent_text = `The consent text is at most ${CONSENT_MAX} characters.`;
  return out;
}

const SETTING_WORDS = { enabled: 'form switch', turnstile: 'Turnstile', consent_text: 'consent words' };
export const settingWords = (changed) => wordList((Array.isArray(changed) ? changed : []).map((key) => SETTING_WORDS[key] || humanize(key)));

/** Whether the file the API sent was cut at its row limit. */
export const truncatedOf = (headers) => String(headers?.get?.('X-Export-Truncated') || '').toLowerCase() === 'true';

const saveBlob = (blob, name) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/**
 * Fetch a file with the staff token and hand it to the browser, as the console's `downloadWithToken` does, and
 * answer `{ name, rows, truncated }` so the page can say how many addresses it holds and whether the list was
 * longer. A refusal throws an `ApiError`, so a 429 keeps its status and its `retry_after_seconds`. The parts a
 * test replaces are the fetch, the token, the organization and the saving.
 */
export async function downloadExport(path, fallbackName, { fetcher = (...args) => fetch(...args), token = getStaffToken(), slug = ORG_SLUG, save = saveBlob } = {}) {
  const res = await fetcher(`/api/v1/orgs/${slug}/${path}`, {
    headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache' },
    cache: 'no-store',
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.detail || body.message || 'Request failed');
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  const rows = Math.max(0, (await blob.text()).split('\n').filter(Boolean).length - 1);
  save(blob, name);
  return { name, rows, truncated: truncatedOf(res.headers) };
}

/** The address a suppression form sends, trimmed; the API checks the rest. */
export const addressBody = (email) => ({ email: String(email || '').trim(), reason: 'manual' });

export function addressProblem(email) {
  const text = String(email || '').trim();
  if (!text) return 'Enter the address that should get no marketing email.';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) return 'Enter a valid email address.';
  return '';
}

// --- email flows ----------------------------------------------------------------------------------------

export const FLOW_STATUSES = ['scheduled', 'sent', 'skipped', 'failed', 'canceled'];
export const LOG_PAGE = 25;
export const LOG_FILTERS = { log_flow: '', log_status: '', log_offset: 0 };
export const COUPON_MAX = 40;

const STATUS_PILLS = {
  scheduled: { status: 'queued', label: 'Scheduled' },
  sent: { status: 'sent', label: 'Sent' },
  skipped: { status: 'skipped', label: 'Skipped' },
  failed: { status: 'failed', label: 'Failed' },
  canceled: { status: 'canceled', label: 'Canceled' },
};
export const statusPill = (status) => STATUS_PILLS[status] || { status: 'draft', label: humanize(status) || '—' };

export const kindPill = (kind) => (kind === 'service' ? { status: 'info', label: 'Service' } : { status: 'draft', label: 'Marketing' });

/** A fixed length of every flow's counts, so a card never lacks one the API forgot to send. */
export function statsOf(stats) {
  const s = stats && typeof stats === 'object' ? stats : {};
  return { scheduled: countOf(s.scheduled), sent: countOf(s.sent), skipped: countOf(s.skipped), failed: countOf(s.failed), canceled: countOf(s.canceled), last_sent_at: s.last_sent_at || null };
}

/** A limit the API sent, or `fallback` when it sent none (a coupon field has no range, and `null` is not 0). */
const bound = (value, fallback) => (value == null || value === '' || !Number.isFinite(Number(value)) ? fallback : Number(value));

export function fieldsOf(list) {
  return (Array.isArray(list) ? list : []).filter((f) => f && typeof f.key === 'string' && f.key).map((f) => ({
    key: f.key,
    label: textOf(f.label, humanize(f.key)),
    kind: f.kind === 'coupon' ? 'coupon' : 'int',
    min: bound(f.min, 0),
    max: bound(f.max, 1000000),
    default: f.default ?? null,
    hint: textOf(f.hint),
  }));
}

/** The flows in the API's order, each with every part a card draws. */
export function flowsOf(answer) {
  return (Array.isArray(answer?.flows) ? answer.flows : []).filter((f) => f && typeof f.key === 'string' && f.key).map((f) => ({
    key: f.key,
    label: textOf(f.label, humanize(f.key)),
    kind: f.kind === 'service' ? 'service' : 'marketing',
    description: textOf(f.description),
    enabled: f.enabled === true,
    config: f.config && typeof f.config === 'object' ? f.config : {},
    fields: fieldsOf(f.fields),
    steps: Math.max(1, Array.isArray(f.template_slugs) ? f.template_slugs.length : 1),
    blocked: textOf(f.blocked) || null,
    stats: statsOf(f.stats),
  }));
}

/** The form's text for each setting: a number as its digits, a coupon as its code, nothing as an empty box. */
export function draftOf(flow) {
  return Object.fromEntries(flow.fields.map((f) => [f.key, flow.config[f.key] == null ? '' : String(flow.config[f.key])]));
}

/** The settings whose box differs from the saved value. */
export function changedKeys(flow, draft) {
  return flow.fields.filter((f) => String(draft[f.key] ?? '').trim() !== (flow.config[f.key] == null ? '' : String(flow.config[f.key]))).map((f) => f.key);
}

/** What a save sends: the changed settings only, a number as a number and an emptied coupon as `null`, which removes it. */
export function configBody(flow, draft) {
  const out = {};
  for (const key of changedKeys(flow, draft)) {
    const field = flow.fields.find((f) => f.key === key);
    const text = String(draft[key] ?? '').trim();
    if (field.kind === 'coupon') out[key] = text === '' ? null : text;
    else out[key] = Number(text);
  }
  return out;
}

/** What is wrong with a box before it is sent, in the API's own sentence. */
export function problemsOf(flow, draft) {
  const out = {};
  for (const f of flow.fields) {
    const text = String(draft[f.key] ?? '').trim();
    if (f.kind === 'int') {
      const n = Number(text);
      if (!/^\d+$/.test(text) || n < f.min || n > f.max) out[f.key] = `${f.label} must be a whole number from ${f.min} to ${f.max}.`;
    } else if (text.length > COUPON_MAX) {
      out[f.key] = `${f.label} must be a coupon code of at most ${COUPON_MAX} characters.`;
    }
  }
  return out;
}

/**
 * The query of the log. Until the flows are known (`flowKeys` is empty) any flow key of the right shape goes out
 * as typed; once they are known, a key that is not one of them is left off.
 */
export const logQuery = (filters, flowKeys, limit = LOG_PAGE) => {
  const params = new URLSearchParams({ limit: String(limit), offset: String(page(filters.log_offset)) });
  const flow = String(filters.log_flow || '');
  if (flowKeys.length ? flowKeys.includes(flow) : /^[a-z_]{1,40}$/.test(flow)) params.set('flow', flow);
  if (FLOW_STATUSES.includes(filters.log_status)) params.set('status', filters.log_status);
  return params.toString();
};

export function messagesOf(answer) {
  return {
    rows: (Array.isArray(answer?.messages) ? answer.messages : []).filter((r) => r && typeof r === 'object' && r.id != null),
    total: countOf(answer?.count),
  };
}

const LOG_WORDS = { unsubscribed: 'The address was added to the unsubscribe list.' };

/** The sentence beside a skipped, canceled or failed row. The API writes a sentence; one older word is spelled out. */
export const logReason = (error) => (typeof error === 'string' && error.trim() ? (LOG_WORDS[error.trim()] || error.trim()) : '');

export const stepWords = (flow) => Array.from({ length: flow.steps }, (_, i) => `Email ${i + 1}`);

export function testSentence(answer, flow) {
  const to = textOf(answer?.to);
  return `${flow.label} test sent${to ? ` to ${to}` : ' to your address'}. Its subject starts with [Test].`;
}

/** What the confirm before a flow starts says: who it reaches and how soon. */
export function turnOnBody(flow) {
  const who = flow.kind === 'service'
    ? 'It is about the customer\'s own order, so it needs no marketing consent.'
    : 'Only customers who agreed to marketing email get it, and a customer gets at most one flow email in 3 days.';
  return `We start emailing customers who qualify within ten minutes, and only the ones who qualify from then on. ${who}`;
}

// --- reviews --------------------------------------------------------------------------------------------

export const REVIEW_URL_MAX = 500;
export const REVIEW_FIELDS = [
  { key: 'min_account_age_days', label: 'Account age before asking', min: 0, max: 365, hint: 'Days. A newer account is not asked.' },
  { key: 'dismiss_days', label: 'Quiet after a dismissal', min: 1, max: 365, hint: 'Days. Customers who close the prompt are not asked again for this long.' },
];
const REVIEW_NAMES = ['enabled', 'review_url', 'min_account_age_days', 'dismiss_days'];
export const reviewFieldOf = (err) => fieldOf(err, REVIEW_NAMES);

export function reviewsOf(data) {
  const inv = data?.invitations && typeof data.invitations === 'object' ? data.invitations : {};
  return {
    enabled: data?.enabled === true,
    review_url: textOf(data?.review_url),
    min_account_age_days: countOf(data?.min_account_age_days),
    dismiss_days: countOf(data?.dismiss_days) || 30,
    invitations: {
      enabled: inv.enabled === true, scheduled: countOf(inv.scheduled), sent: countOf(inv.sent), skipped: countOf(inv.skipped), failed: countOf(inv.failed),
      last_sent_at: inv.last_sent_at || null,
    },
  };
}

export const reviewDraftOf = (saved) => ({
  enabled: saved.enabled, review_url: saved.review_url, min_account_age_days: String(saved.min_account_age_days), dismiss_days: String(saved.dismiss_days),
});

/** What a save sends: only what changed. An emptied link is `null`, which removes it. */
export function reviewBody(saved, draft) {
  const body = {};
  if (draft.enabled !== saved.enabled) body.enabled = draft.enabled;
  const url = String(draft.review_url || '').trim();
  if (url !== saved.review_url) body.review_url = url === '' ? null : url;
  for (const f of REVIEW_FIELDS) {
    const text = String(draft[f.key] ?? '').trim();
    if (text !== String(saved[f.key])) body[f.key] = Number(text);
  }
  return body;
}

export const reviewDirty = (saved, draft) => Object.keys(reviewBody(saved, draft)).length > 0;

/** What is wrong before a save is sent, by control, in the API's sentences. */
export function reviewProblems(draft) {
  const out = {};
  for (const f of REVIEW_FIELDS) {
    const text = String(draft[f.key] ?? '').trim();
    if (!/^\d+$/.test(text) || Number(text) < f.min || Number(text) > f.max) out[f.key] = `Enter a whole number of days from ${f.min} to ${f.max}.`;
  }
  if (String(draft.review_url || '').trim().length > REVIEW_URL_MAX) out.review_url = `The review link is at most ${REVIEW_URL_MAX} characters.`;
  return out;
}

const REVIEW_WORDS = { enabled: 'prompt switch', review_url: 'review link', min_account_age_days: 'account age', dismiss_days: 'quiet days' };
export const reviewWords = (changed) => wordList((Array.isArray(changed) ? changed : []).map((key) => REVIEW_WORDS[key] || humanize(key)));

// --- announcements --------------------------------------------------------------------------------------

export const LABEL_MAX = 80;
export const WEBHOOK_MAX = 500;
export const TITLE_MAX = 120;
export const CONTENT_MAX = 1800;
export const LINK_MAX = 500;
export const MESSAGE_MAX = 2000;
export const HISTORY_PAGE = 20;
export const HISTORY_MAX = 100;
export const WEBHOOK_START = 'https://discord.com/api/webhooks/';

export const settingsFieldOf = (err) => fieldOf(err, ['webhook_url', 'channel_label']);
export const postFieldOf = (err) => fieldOf(err, ['title', 'content', 'link', 'webhook_url']);

export function announceOf(data) {
  return { configured: data?.configured === true, channel_label: textOf(data?.channel_label), webhook_hint: textOf(data?.webhook_hint) };
}

export const announceDraftOf = (saved) => ({ channel_label: saved.channel_label, webhook_url: '' });

/** What a save sends: the channel name when it changed, and the webhook only when an address was typed. */
export function announceBody(saved, draft) {
  const body = {};
  if (String(draft.channel_label || '').trim() !== saved.channel_label) body.channel_label = String(draft.channel_label || '').trim();
  if (String(draft.webhook_url || '').trim()) body.webhook_url = String(draft.webhook_url).trim();
  return body;
}

/** The button's verb and object for what a save would do. */
export function announceSaveLabel(saved, body) {
  if ('webhook_url' in body) return 'channel_label' in body ? 'Save webhook and name' : (saved.configured ? 'Replace webhook' : 'Set webhook');
  return 'Save channel name';
}

export function announceProblems(draft) {
  const out = {};
  const url = String(draft.webhook_url || '').trim();
  if (url && !/^https:\/\//i.test(url)) out.webhook_url = `A Discord webhook address starts with ${WEBHOOK_START}.`;
  if (String(draft.channel_label || '').trim().length > LABEL_MAX) out.channel_label = `The channel name is at most ${LABEL_MAX} characters.`;
  return out;
}

export const emptyPost = () => ({ title: '', content: '', link: '' });

/**
 * The length of the one Discord message the API builds: a bold title, the text, then the link. The title's own
 * Markdown is made literal with a backslash, which is why a title with symbols counts for more than it shows.
 */
export function composedLength(form) {
  const title = String(form.title || '').trim();
  const content = String(form.content || '').trim();
  const link = String(form.link || '').trim();
  let text = content;
  if (title) text = `**${title.replace(/([\\*_~`|])/g, '\\$1')}**\n${text}`;
  if (link) text = `${text}\n\n${link}`;
  return text.length;
}

export function postProblems(form) {
  const out = {};
  const title = String(form.title || '').trim();
  const content = String(form.content || '').trim();
  const link = String(form.link || '').trim();
  if (!content) out.content = 'Write the message to post.';
  else if (content.length > CONTENT_MAX) out.content = `The message is at most ${num(CONTENT_MAX)} characters.`;
  if (title.length > TITLE_MAX) out.title = `The title is at most ${TITLE_MAX} characters.`;
  if (link) {
    if (!/^https:\/\/\S+$/i.test(link)) out.link = 'The link starts with https:// and holds no spaces.';
    else if (link.length > LINK_MAX) out.link = `The link is at most ${LINK_MAX} characters.`;
  }
  if (!out.content && !out.title && !out.link && composedLength(form) > MESSAGE_MAX) {
    out.content = `Discord takes ${num(MESSAGE_MAX)} characters in a message, and the title, text and link make ${num(composedLength(form))}.`;
  }
  return out;
}

export function postBody(form) {
  const body = { content: String(form.content || '').trim() };
  if (String(form.title || '').trim()) body.title = String(form.title).trim();
  if (String(form.link || '').trim()) body.link = String(form.link).trim();
  return body;
}

/** The channel as a sentence names it: the saved name, or a plain phrase when the brand left it blank. */
export const channelText = (label) => textOf(label, 'the Discord channel');

export function historyOf(answer) {
  return (Array.isArray(answer?.history) ? answer.history : []).filter((r) => r && typeof r === 'object' && r.id != null);
}

/** Who posted: a member's name, platform staff as Coritan staff, or a lone dash when the account is gone. */
export function actorText(entry) {
  const name = textOf(entry?.actor?.name);
  if (name) return name;
  return entry?.actor_type === 'admin' ? 'Coritan staff' : '—';
}

export const postPill = (status) => (status === 'posted' ? { status: 'sent', label: 'Posted' } : { status: 'failed', label: 'Failed' });
