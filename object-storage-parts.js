/**
 * Pieces the Object Storage pages share: the card, the brand's rates, the
 * labels a bucket carries, and the polling that follows a service while it is
 * being set up.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { formatApiError } from '../api.js';
import { useDisplayCurrency } from '../lib/display-currency.js';
import { Icon } from '../lib/icons.js';
import { showToast } from './toast.js';
import { useT } from '../lib/i18n.js';
import { isSettingUp, rateText, storageRead } from '../lib/object-storage-api.js';
import { useResource } from '../lib/panel-resource.js';

const html = htm.bind(h);

export function Card({ icon, title, children, hint }) {
  return html`
    <section class="mcsh-ips-card">
      <div class="mcsh-ips-card__head"><${Icon} name=${icon} size=${16} /><h2>${title}</h2></div>
      ${hint && html`<p class="mcsh-ips-card__hint">${hint}</p>`}
      ${children}
    </section>
  `;
}

/**
 * The brand's rates, one line each, for the rates the answer holds. With none
 * it draws nothing, so a catalogue that carries no price shows no price.
 */
export function RateList({ terms }) {
  const t = useT('account');
  useDisplayCurrency();
  if (!terms) return null;
  const { rates, currency } = terms;
  const rows = [
    ['storage_gb_month', t('objectStorage.rate.storage', { defaultValue: 'Storage, per GB for a month' })],
    ['class_a_million', t('objectStorage.rate.write', { defaultValue: 'Uploads and lists, per million requests' })],
    ['class_b_million', t('objectStorage.rate.read', { defaultValue: 'Downloads and reads, per million requests' })],
  ].filter(([key]) => rates[key] != null);
  const egress = rates.egress_gb;
  return html`
    <dl class="mcsh-os-rates">
      ${rows.map(([key, label]) => html`<div key=${key}><dt>${label}</dt><dd>${rateText(rates[key], currency)}</dd></div>`)}
      ${egress != null && html`
        <div>
          <dt>${t('objectStorage.rate.egress', { defaultValue: 'Data you download' })}</dt>
          <dd>${egress === 0 ? t('objectStorage.rate.noCharge', { defaultValue: 'No charge' }) : t('objectStorage.rate.perGb', { defaultValue: '{{price}} per GB', price: rateText(egress, currency) })}</dd>
        </div>
      `}
    </dl>
  `;
}

/** What each month includes free, when the brand names any: nothing is drawn for 0 or for no answer. */
export function FreeList({ terms }) {
  const t = useT('account');
  const free = terms?.free;
  const rows = free ? [
    ['storage_gb_month', t('objectStorage.free.storage', { defaultValue: 'Storage' }), (v) => t('objectStorage.free.gb', { defaultValue: '{{n}} GB for a month', n: v.toLocaleString() })],
    ['class_a', t('objectStorage.free.write', { defaultValue: 'Uploads and lists' }), (v) => v.toLocaleString()],
    ['class_b', t('objectStorage.free.read', { defaultValue: 'Downloads and reads' }), (v) => v.toLocaleString()],
  ].filter(([key]) => free[key] > 0) : [];
  if (rows.length === 0) return null;
  return html`
    <div class="mcsh-os-free">
      <h3>${t('objectStorage.free.title', { defaultValue: 'Free each month' })}</h3>
      <p class="mcsh-ips-card__hint">${t('objectStorage.free.hint', { defaultValue: 'Each month includes these amounts. We bill only what you use above them.' })}</p>
      <dl class="mcsh-os-rates">
        ${rows.map(([key, label, show]) => html`<div key=${key}><dt>${label}</dt><dd>${show(free[key])}</dd></div>`)}
      </dl>
    </div>
  `;
}

/** The regions a customer can put buckets in, or null while they load. */
export function useRegions(enabled = true) {
  const read = useResource(
    enabled ? storageRead.regions.key : 'storage:regions:none',
    enabled ? storageRead.regions.load : () => Promise.resolve({ regions: [] }),
    { words: () => 'failed' },
  );
  if (read.data) return read.data.regions || read.data.items || [];
  return read.error ? [] : null;
}

export const regionId = (r) => r.location_id ?? r.id;

/** The sentence for a bucket name problem from `bucketNameProblem` or `firstBucketProblem`. */
export function problemText(t, problem) {
  if (!problem) return '';
  const words = {
    empty: t('objectStorage.nameProblem.empty', { defaultValue: 'Enter a bucket name' }),
    short: t('objectStorage.nameProblem.short', { defaultValue: 'Use at least {{n}} characters', n: problem.n }),
    long: t('objectStorage.nameProblem.long', { defaultValue: 'Use at most {{n}} characters', n: problem.n }),
    chars: t('objectStorage.nameProblem.chars', { defaultValue: 'Use lowercase letters, digits, hyphens and dots, and start and end with a letter or digit' }),
    next: t('objectStorage.nameProblem.next', { defaultValue: 'Dots and hyphens cannot sit next to each other' }),
    ip: t('objectStorage.nameProblem.ip', { defaultValue: 'Choose a name that does not look like an IP address' }),
  };
  return words[problem.key] || '';
}

/** Text to copy, in a block, with its own copy button. */
export function CodeBlock({ code, label }) {
  const t = useT('account');
  const tc = useT('common');
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setDone(true);
      setTimeout(() => setDone(false), 1600);
    } catch {
      showToast(tc('labels.clipboardBlocked'), 'error');
    }
  };
  return html`
    <div class="mcsh-os-code">
      <pre tabindex="0" aria-label=${label}><code>${code}</code></pre>
      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${copy}>
        <${Icon} name=${done ? 'check' : 'copy'} size=${13} />
        ${done ? t('objectStorage.copied', { defaultValue: 'Copied' }) : t('objectStorage.copy', { defaultValue: 'Copy' })}
      </button>
    </div>
  `;
}

/** Versioning, Object Lock, CORS and lifecycle as read-only labels. */
export function SettingLabels({ bucket }) {
  const t = useT('account');
  const labels = [];
  if (bucket.versioning === 'enabled') labels.push(['accent', t('objectStorage.setting.versioningOn', { defaultValue: 'Versioning on' })]);
  else if (bucket.versioning === 'suspended') labels.push(['warn', t('objectStorage.setting.versioningPaused', { defaultValue: 'Versioning paused' })]);
  if (bucket.object_lock?.enabled) labels.push(['info', t('objectStorage.setting.lock', { defaultValue: 'Object Lock' })]);
  if (Number(bucket.cors_rules) > 0) labels.push(['', t('objectStorage.setting.cors', { defaultValue: 'CORS rules: {{n}}', n: bucket.cors_rules })]);
  if (Number(bucket.lifecycle_rules) > 0) labels.push(['', t('objectStorage.setting.lifecycle', { defaultValue: 'Lifecycle rules: {{n}}', n: bucket.lifecycle_rules })]);
  if (labels.length === 0) return html`<span class="mcsh-quiet mcsh-xs">${t('objectStorage.setting.none', { defaultValue: 'No extra settings' })}</span>`;
  return html`<span class="mcsh-os-labels">${labels.map(([tone, text]) => html`<span key=${text} class=${`mcsh-pill${tone ? ` mcsh-pill--${tone}` : ''}`}>${text}</span>`)}</span>`;
}

/**
 * The service as the API last described it, read again every few seconds while
 * it is being set up so the page changes by itself when it becomes active. A
 * service seen before draws from the cache (`lib/panel-resource.js`).
 */
export function useServiceSummary(id) {
  const read = storageRead.summary(id);
  const { data, error, reload } = useResource(read.key, read.load, {
    words: (err) => formatApiError(err) || 'Could not load',
  });
  const settingUp = data ? isSettingUp(data.status) : false;
  useEffect(() => {
    if (!settingUp) return undefined;
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [settingUp, reload]);
  return { summary: data, error: data ? '' : error, reload };
}
