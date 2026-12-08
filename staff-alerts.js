/**
 * What the Alerts page reads aloud and sends: the phrase for a rule, the line
 * under it ("Checked 2m ago · reading 7 · last fired 1h ago"), the rule
 * editor's form as the API takes it, and the one event the shell listens to so
 * the bell follows a "Mark read".
 *
 * A kind (`GET staff/alerts/kinds`) is `{ kind, label, description, source,
 * params: [{ key, label, default, min, max, suffix, phrase }], min_role }`.
 * `phrase` is a fragment with `{value}`; a rule reads as its fragments in the
 * kind's order ("5 or more invoices unpaid more than 3 days past due").
 */
import { ago, num, when } from './staff-format.js';

/** The window event the page raises after it changes the unread count. `detail` is `{ unread }`. */
export const ALERTS_CHANGED = 'mcsh-staff-alerts-changed';

export const NAME_MAX = 120;
export const RECIPIENTS_MAX = 20;
export const COOLDOWN_MIN = 5;
export const COOLDOWN_MAX = 10080;
export const COOLDOWN_DEFAULT = 240;

/** Tell the shell the member's unread count is now `unread`, so the bell moves without a reload. */
export function announceUnread(unread) {
  const n = Number(unread);
  if (typeof window === 'undefined' || !Number.isFinite(n)) return;
  window.dispatchEvent(new CustomEvent(ALERTS_CHANGED, { detail: { unread: Math.max(0, Math.floor(n)) } }));
}

export const CHANNELS = [
  { key: 'in_app', label: 'In the bell', word: 'bell', icon: 'bell' },
  { key: 'email', label: 'Email', word: 'email', icon: 'mail' },
  { key: 'discord', label: 'Discord', word: 'Discord', icon: 'message-circle' },
];
const CHANNEL_BY_KEY = Object.fromEntries(CHANNELS.map((c) => [c.key, c]));

/** The channel as a sentence says it: "bell", "email", "Discord". Unknown words pass through. */
export const channelWord = (key) => CHANNEL_BY_KEY[key]?.word || String(key || '');

const asArray = (v) => (Array.isArray(v) ? v : []);
const upperFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The kind for a rule from the list the page loaded, or null. */
export const kindOf = (kinds, key) => asArray(kinds).find((k) => k && k.kind === key) || null;

/**
 * The words for what a rule watches: each parameter's `phrase` with its value
 * put in, joined by a space, first letter up. A kind this console has not
 * heard of (the list has not loaded, or the server is newer) reads as the
 * rule's numbers: "min 5 · days 3".
 */
export function phraseFor(kind, params) {
  const given = params && typeof params === 'object' ? params : {};
  const list = asArray(kind?.params);
  if (!list.length) {
    const parts = Object.entries(given).map(([k, v]) => `${k.replace(/_/g, ' ')} ${num(v)}`);
    return parts.join(' · ') || '—';
  }
  const parts = list.map((p) => {
    const raw = given[p.key] ?? p.default;
    const value = num(raw);
    const fragment = typeof p.phrase === 'string' && p.phrase.includes('{value}') ? p.phrase.replace(/\{value\}/g, value) : `${p.label || p.key} ${value}${p.suffix ? ` ${p.suffix}` : ''}`;
    return fragment.trim();
  });
  return upperFirst(parts.join(' '));
}

/** "Checked 2m ago · reading 7 · last fired 1h ago"; each part is left out when the rule has none. */
export function checkedLine(rule, now = Date.now()) {
  if (!rule) return '';
  const parts = [];
  parts.push(rule.last_checked_at ? `Checked ${ago(rule.last_checked_at, now)}` : 'Not checked yet');
  if (rule.last_value != null && rule.last_value !== '' && Number.isFinite(Number(rule.last_value))) parts.push(`reading ${num(rule.last_value)}`);
  parts.push(rule.last_fired_at ? `last fired ${ago(rule.last_fired_at, now)}` : 'never fired');
  return parts.join(' · ');
}

/** The exact time behind `checkedLine`, for its tooltip. */
export function checkedTitle(rule) {
  if (!rule) return '';
  return [
    rule.last_checked_at ? `Checked ${when(rule.last_checked_at)}` : '',
    rule.last_fired_at ? `Last fired ${when(rule.last_fired_at)}` : '',
  ].filter(Boolean).join(' · ');
}

// --- who may do what ---------------------------------------------------------------------------

const LEVEL_OF_ROLE = {
  readonly: 'readonly', support_tier1: 'tier1', support_tier2: 'tier2', support_tier3: 'support', support: 'support', billing: 'billing', admin: 'admin', owner: 'admin',
};

/** The `can()` level for a kind's `min_role`; a role this console does not know needs nothing. */
export const levelOfRole = (role) => LEVEL_OF_ROLE[String(role || '').toLowerCase()] || 'readonly';

// --- the editor's form --------------------------------------------------------------------------

/** A text field's `type=number` value as a whole number, or null when it is not one. */
export function wholeNumber(text) {
  if (text == null || text === '') return null;
  if (typeof text === 'number') return Number.isInteger(text) ? text : null;
  const clean = String(text).trim();
  return /^-?\d+$/.test(clean) ? Number(clean) : null;
}

/** Email addresses typed with commas, spaces or one per line: split, trimmed, without repeats. */
export function parseRecipients(text) {
  const seen = new Set();
  const out = [];
  for (const piece of String(text || '').split(/[\s,;]+/)) {
    const clean = piece.trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) { seen.add(key); out.push(clean); }
  }
  return out;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A new rule's form for `kind`, with the kind's defaults. */
export function emptyForm(kind) {
  const params = {};
  for (const p of asArray(kind?.params)) params[p.key] = String(p.default ?? '');
  return {
    name: kind?.label || '',
    kind: kind?.kind || '',
    params,
    channels: ['in_app'],
    recipients: '',
    discord: '',
    discordSet: false,
    replaceDiscord: false,
    cooldown: String(COOLDOWN_DEFAULT),
    enabled: true,
  };
}

/** An existing rule as the editor's form. The Discord address is never sent back, so the form only knows whether one is set. */
export function formFromRule(rule, kind) {
  const params = {};
  for (const p of asArray(kind?.params)) params[p.key] = String(rule?.params?.[p.key] ?? p.default ?? '');
  return {
    name: rule?.name || '',
    kind: rule?.kind || kind?.kind || '',
    params,
    channels: asArray(rule?.channels).filter((c) => CHANNEL_BY_KEY[c]),
    recipients: asArray(rule?.recipients).join('\n'),
    discord: '',
    discordSet: Boolean(rule?.discord_url_set),
    replaceDiscord: false,
    cooldown: String(rule?.cooldown_minutes ?? COOLDOWN_DEFAULT),
    enabled: rule?.enabled !== false,
  };
}

/**
 * What is wrong with the form, in the API's own words where it has them:
 * `{ name, params: { key: text }, channels, recipients, discord, cooldown }`;
 * an empty object means the form can be sent.
 */
export function formErrors(form, kind) {
  const errors = {};
  const name = String(form.name || '').trim();
  if (!name) errors.name = 'Give the alert a name.';
  else if (name.length > NAME_MAX) errors.name = `A name takes up to ${NAME_MAX} characters.`;
  const paramErrors = {};
  for (const p of asArray(kind?.params)) {
    const n = wholeNumber(form.params?.[p.key]);
    if (n == null) paramErrors[p.key] = `${p.label} must be a whole number.`;
    else if (n < p.min || n > p.max) paramErrors[p.key] = `${p.label} must be between ${num(p.min)} and ${num(p.max)}.`;
  }
  if (Object.keys(paramErrors).length) errors.params = paramErrors;
  const channels = asArray(form.channels);
  if (!channels.length) errors.channels = 'Pick at least one place for it to go.';
  const recipients = parseRecipients(form.recipients);
  if (recipients.length > RECIPIENTS_MAX) errors.recipients = `Up to ${RECIPIENTS_MAX} email addresses.`;
  else if (recipients.some((r) => !EMAIL.test(r))) errors.recipients = 'One of the email addresses is not valid.';
  else if (channels.includes('email') && !recipients.length) errors.recipients = 'Add at least one recipient to send this alert by email.';
  const discordNeeded = channels.includes('discord') && (!form.discordSet || form.replaceDiscord);
  if (discordNeeded && !String(form.discord || '').trim()) errors.discord = 'Add a Discord webhook address to send this alert to Discord.';
  const cooldown = wholeNumber(form.cooldown);
  if (cooldown == null || cooldown < COOLDOWN_MIN || cooldown > COOLDOWN_MAX) errors.cooldown = `Quiet time is ${num(COOLDOWN_MIN)} to ${num(COOLDOWN_MAX)} minutes.`;
  return errors;
}

/**
 * The request body for a rule. A Discord address is sent only when the member
 * typed one (a new rule, or a replacement); a rule that drops the channel
 * clears it with an empty value so the API forgets the address.
 */
export function ruleBody(form, kind) {
  const params = {};
  for (const p of asArray(kind?.params)) params[p.key] = wholeNumber(form.params?.[p.key]);
  const channels = CHANNELS.map((c) => c.key).filter((c) => asArray(form.channels).includes(c));
  const body = {
    name: String(form.name || '').trim(),
    kind: form.kind,
    params,
    channels,
    recipients: channels.includes('email') ? parseRecipients(form.recipients) : [],
    cooldown_minutes: wholeNumber(form.cooldown),
    enabled: Boolean(form.enabled),
  };
  const typed = String(form.discord || '').trim();
  if (channels.includes('discord') && typed && (!form.discordSet || form.replaceDiscord)) body.discord_url = typed;
  else if (!channels.includes('discord') && form.discordSet) body.discord_url = '';
  return body;
}

/** The toast after a test: "Firing now. Sent: bell, email." The API's own skipped reasons follow. */
export function testSummary(out) {
  const firing = Boolean(out?.firing);
  const sent = asArray(out?.sent).map(channelWord);
  const skipped = asArray(out?.skipped).map((s) => (s && typeof s === 'object' ? `${channelWord(s.channel)} (${s.reason || 'skipped'})` : String(s)));
  let text = `${firing ? 'Firing now' : 'Not firing now'}. Sent: ${sent.length ? sent.join(', ') : 'nowhere'}.`;
  if (skipped.length) text += ` Skipped: ${skipped.join(', ')}.`;
  return text;
}

/** A notification's severity as a `StatusPill` takes it: the status carries the tone, the label the word. */
export const SEVERITY = {
  info: { status: 'info', label: 'Info' },
  warning: { status: 'pending', label: 'Warning' },
  critical: { status: 'critical', label: 'Critical' },
};
