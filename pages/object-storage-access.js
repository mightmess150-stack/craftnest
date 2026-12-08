/**
 * Access keys and usage for an Object Storage service.
 *
 * A key is the ID and secret an S3 client signs requests with. It is read or
 * read and write, and covers one bucket or every bucket on the account. The
 * secret is shown once, when the key is issued. Usage reads the hourly
 * measurements of stored bytes and the daily counts of requests.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { showToast } from '../components/toast.js';
import { Alert, CopyValue, EmptyState, ErrorState, Field, Modal, Spinner, StatusPill, useConfirm } from '../components/ui.js';
import { OverlayCancel } from '../components/presence.js';
import { Select } from '../components/select.js';
import { CodeBlock } from '../components/object-storage-parts.js';
import { bytes, relative, shortDate } from '../lib/format.js';
import { awsProfile, isActiveStatus, storageApi, storageRead } from '../lib/object-storage-api.js';
import { useResource } from '../lib/panel-resource.js';

const html = htm.bind(h);

const n = (v) => Number(v || 0).toLocaleString();

// ------------------------------------------------------------------ keys

function IssueKeyModal({ id, summary, buckets, onClose, onIssued }) {
  const t = useT('account');
  const tc = useT('common');
  const [label, setLabel] = useState('');
  const [mode, setMode] = useState('read_write');
  const [bucketId, setBucketId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [issued, setIssued] = useState(null);

  async function submit() {
    if (!label.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const body = { label: label.trim(), mode };
      if (bucketId) body.bucket_id = Number(bucketId);
      const key = await storageApi.issueKey(id, body);
      setIssued(key);
      onIssued();
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const modes = [
    ['read_write', t('objectStorage.keys.readWrite', { defaultValue: 'Read and write' }), t('objectStorage.keys.readWriteHint', { defaultValue: 'List, download, upload and delete objects.' })],
    ['read', t('objectStorage.keys.read', { defaultValue: 'Read only' }), t('objectStorage.keys.readHint', { defaultValue: 'List and download objects. The key cannot change anything.' })],
  ];
  const scopeOptions = [
    { value: '', label: t('objectStorage.keys.allBuckets', { defaultValue: 'All buckets on this account' }) },
    ...(buckets || []).map((b) => ({ value: String(b.id), label: b.name })),
  ];

  if (issued) {
    const endpoint = issued.endpoint || summary.endpoints?.[0]?.endpoint || summary.endpoint || '';
    const region = issued.region || summary.region || '';
    const profile = awsProfile({ accessKeyId: issued.access_key_id, secretKey: issued.secret_key, endpoint, region });
    return html`
      <${Modal} title=${t('objectStorage.keys.issuedTitle', { defaultValue: 'Save the secret key now' })} onClose=${onClose}
        footer=${html`<button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${onClose}>${t('objectStorage.keys.saved', { defaultValue: 'I have saved it' })}</button>`}>
        <div class="mcsh-stack">
          <${Alert} tone="warn">${t('objectStorage.keys.once', { defaultValue: 'We show the secret key once and do not store it. If you lose it, revoke the key and issue a new one.' })}<//>
          <dl class="mcsh-os-facts">
            <div><dt>${t('objectStorage.keys.keyId', { defaultValue: 'Access key ID' })}</dt><dd><${CopyValue} value=${issued.access_key_id} label=${t('objectStorage.keys.keyId', { defaultValue: 'Access key ID' })} /></dd></div>
            <div><dt>${t('objectStorage.keys.secret', { defaultValue: 'Secret key' })}</dt><dd><${CopyValue} value=${issued.secret_key} label=${t('objectStorage.keys.secret', { defaultValue: 'Secret key' })} /></dd></div>
            <div><dt>${t('objectStorage.overview.endpoint', { defaultValue: 'Endpoint' })}</dt><dd>${endpoint ? html`<${CopyValue} value=${endpoint} label=${t('objectStorage.overview.endpoint', { defaultValue: 'Endpoint' })} />` : '—'}</dd></div>
            <div><dt>${t('objectStorage.overview.region', { defaultValue: 'Region' })}</dt><dd>${String(region).toUpperCase() || '—'}</dd></div>
          </dl>
          ${issued.activation_note && html`<p class="mcsh-ips-card__hint">${issued.activation_note}</p>`}
          <${CodeBlock} code=${profile.credentials} label="~/.aws/credentials" />
          <${CodeBlock} code=${profile.config} label="~/.aws/config" />
        </div>
      <//>
    `;
  }

  const footer = html`
    <${OverlayCancel} class="mcsh-btn mcsh-btn-ghost">${tc('actions.cancel', { defaultValue: 'Cancel' })}<//>
    <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy || !label.trim()} onClick=${submit}>
      ${busy ? html`<${Spinner} size=${14} />` : t('objectStorage.keys.issue', { defaultValue: 'Create key' })}
    </button>
  `;
  return html`
    <${Modal} title=${t('objectStorage.keys.issueTitle', { defaultValue: 'Create an access key' })} onClose=${onClose} footer=${footer}>
      <div class="mcsh-stack">
        <${Field} label=${t('objectStorage.keys.label', { defaultValue: 'Label' })} id="mcsh-os-key-label"
          hint=${t('objectStorage.keys.labelHint', { defaultValue: 'Use it to tell keys apart in the list.' })}>
          <input id="mcsh-os-key-label" class="mcsh-input" maxlength="64" placeholder="deploy pipeline" autocomplete="off" autofocus
            value=${label} onInput=${(e) => setLabel(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') submit(); }} />
        <//>
        <fieldset class="mcsh-os-choices">
          <legend class="mcsh-ips-field__label">${t('objectStorage.keys.permissions', { defaultValue: 'Permissions' })}</legend>
          ${modes.map(([value, name, hint]) => html`
            <label key=${value} class=${`mcsh-os-choice${mode === value ? ' is-on' : ''}`}>
              <input type="radio" name="mcsh-os-mode" value=${value} checked=${mode === value} onChange=${() => setMode(value)} />
              <span><strong>${name}</strong><span class="mcsh-quiet mcsh-xs">${hint}</span></span>
            </label>`)}
        </fieldset>
        <div class="mcsh-ips-field">
          <span class="mcsh-ips-field__label">${t('objectStorage.keys.scope', { defaultValue: 'Scope' })}</span>
          <${Select} value=${bucketId} onChange=${(v) => setBucketId(String(v))} options=${scopeOptions} aria-label=${t('objectStorage.keys.scope', { defaultValue: 'Scope' })} />
          <p class="mcsh-ips-field__hint">${bucketId
            ? t('objectStorage.keys.scopeOne', { defaultValue: 'The key works on that bucket only.' })
            : t('objectStorage.keys.scopeAll', { defaultValue: 'The key works on every bucket with your prefix, including buckets you create later.' })}</p>
        </div>
        ${error && html`<${Alert} tone="error">${error}<//>`}
      </div>
    <//>
  `;
}

export function KeysTab({ id, summary, reload }) {
  const t = useT('account');
  const { confirm, modal } = useConfirm();
  const read = storageRead.keys(id);
  const { data, error: loadError, reload: load } = useResource(read.key, read.load, {
    words: (err) => formatApiError(err) || 'Could not load',
  });
  const keys = data ? data.keys : null;
  const buckets = data ? data.buckets : [];
  const error = data ? '' : loadError;
  const [issuing, setIssuing] = useState(false);
  const writable = isActiveStatus(summary.status);

  async function revoke(key) {
    const ok = await confirm({
      title: t('objectStorage.keys.revokeTitle', { defaultValue: 'Revoke {{label}}?', label: key.label }),
      body: t('objectStorage.keys.revokeBody', { defaultValue: 'We refuse requests signed with {{id}} within a couple of minutes. You cannot undo this. Create a new key instead.', id: key.access_key_id }),
      confirmLabel: t('objectStorage.keys.revoke', { defaultValue: 'Revoke key' }),
      danger: true,
    });
    if (!ok) return;
    try {
      await storageApi.revokeKey(id, key.id);
      showToast(t('objectStorage.keys.revoked', { defaultValue: '{{label}} revoked', label: key.label }));
      load();
      reload?.();
    } catch (err) {
      showToast(formatApiError(err), 'error');
    }
  }

  if (error) return html`<${ErrorState} message=${error} onRetry=${load} />`;
  if (!keys) return html`<div class="mcsh-skel mcsh-os-body--wait"></div>`;

  return html`
    <div>
      <div class="mcsh-os-bar">
        <p class="mcsh-quiet">${t('objectStorage.keys.lede', { defaultValue: 'Access keys let S3 clients and apps use this service.' })}</p>
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${!writable} onClick=${() => setIssuing(true)}>
          <${Icon} name="plus" size=${14} /> ${t('objectStorage.keys.issue', { defaultValue: 'Create key' })}
        </button>
      </div>
      ${!writable && html`<${Alert} tone="info">${t('objectStorage.keys.inactive', { defaultValue: 'You can create keys while the service is active.' })}<//>`}
      ${keys.length === 0 ? html`
        <${EmptyState} icon="key" title=${t('objectStorage.keys.none', { defaultValue: 'No access keys yet' })}>
          ${t('objectStorage.keys.noneHint', { defaultValue: 'Create a key to connect a client or an app.' })}
        <//>
      ` : html`
        <div class="mcsh-table-wrap"><table class="mcsh-table mcsh-os-table">
          <thead><tr>
            <th>${t('objectStorage.keys.col.key', { defaultValue: 'Key' })}</th>
            <th>${t('objectStorage.keys.scope', { defaultValue: 'Scope' })}</th>
            <th>${t('objectStorage.keys.permissions', { defaultValue: 'Permissions' })}</th>
            <th class="mcsh-os-when">${t('objectStorage.keys.col.used', { defaultValue: 'Last used' })}</th>
            <th class="mcsh-os-when">${t('objectStorage.keys.col.created', { defaultValue: 'Created' })}</th>
            <th></th>
          </tr></thead>
          <tbody>${keys.map((k) => html`
            <tr key=${k.id}>
              <td class="mcsh-os-name">
                <strong>${k.label}</strong>${k.is_active === false ? html` <${StatusPill} status="suspended" label=${t('objectStorage.keys.inactiveKey', { defaultValue: 'Inactive' })} />` : ''}
                <div class="mcsh-os-keyid"><${CopyValue} value=${k.access_key_id} label=${t('objectStorage.keys.keyId', { defaultValue: 'Access key ID' })} /></div>
              </td>
              <td data-label=${t('objectStorage.keys.scope', { defaultValue: 'Scope' })}>${k.bucket_name ? html`<span class="mcsh-mono mcsh-os-scope">${k.bucket_name}</span>` : t('objectStorage.keys.allShort', { defaultValue: 'All buckets' })}</td>
              <td data-label=${t('objectStorage.keys.permissions', { defaultValue: 'Permissions' })}><span class=${`mcsh-pill${k.mode === 'read' ? ' mcsh-pill--info' : ' mcsh-pill--accent'}`}>${k.mode === 'read' ? t('objectStorage.keys.read', { defaultValue: 'Read only' }) : t('objectStorage.keys.readWrite', { defaultValue: 'Read and write' })}</span></td>
              <td class="mcsh-os-when" data-label=${t('objectStorage.keys.col.used', { defaultValue: 'Last used' })}>${k.last_used_at ? relative(k.last_used_at) : t('objectStorage.keys.never', { defaultValue: 'Never' })}</td>
              <td class="mcsh-os-when" data-label=${t('objectStorage.keys.col.created', { defaultValue: 'Created' })}>${k.created_at ? shortDate(k.created_at) : '—'}</td>
              <td class="mcsh-os-act"><button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${() => revoke(k)}>${t('objectStorage.keys.revokeShort', { defaultValue: 'Revoke' })}</button></td>
            </tr>`)}
          </tbody>
        </table></div>
        <p class="mcsh-ips-card__hint mcsh-os-note">${t('objectStorage.keys.note', { defaultValue: 'We show the secret once, when you create the key. This page does not use your keys for its own uploads and downloads.' })}</p>
      `}
      ${issuing && html`<${IssueKeyModal} id=${id} summary=${summary} buckets=${buckets} onClose=${() => setIssuing(false)} onIssued=${() => { load(); reload?.(); }} />`}
      ${modal}
    </div>
  `;
}

// ----------------------------------------------------------------- usage

const WINDOWS = [7, 30, 90];

const MAX_BARS = 96;

/** Points thinned to what fits as bars: the tallest of each group stands for it. */
function thin(points, value) {
  if (points.length <= MAX_BARS) return points;
  const per = Math.ceil(points.length / MAX_BARS);
  const out = [];
  for (let i = 0; i < points.length; i += per) {
    out.push(points.slice(i, i + per).reduce((best, p) => (value(p) > value(best) ? p : best)));
  }
  return out;
}

/** One bar per point, scaled to the tallest; the title of each says what it is. */
function Bars({ points, value, tip, label, first, last }) {
  const peak = Math.max(1, ...points.map(value));
  const shown = thin(points, value);
  return html`
    <div class="mcsh-os-chart">
      <div class="mcsh-os-chart__plot" role="img" aria-label=${label}>
        ${shown.map((p, i) => html`<span key=${i} class="mcsh-os-chart__bar" style=${`height:${Math.max(2, (value(p) / peak) * 100)}%`} title=${tip(p)}></span>`)}
      </div>
      <div class="mcsh-os-chart__axis"><span>${first}</span><span>${last}</span></div>
    </div>
  `;
}

const dayText = (day) => {
  const date = new Date(`${String(day || '').slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

export function UsageTab({ id, summary }) {
  const t = useT('account');
  const [days, setDays] = useState(30);
  // A window that was read before draws at once; while another window is on
  // its way the last one stays up, so a press changes the page once.
  const read = storageRead.usage(id, days);
  const { data, error: loadError, reload: load } = useResource(read.key, read.load, {
    words: (err) => formatApiError(err) || 'Could not load',
  });
  const last = useRef(null);
  if (data) last.current = data;
  const shown = data || last.current;
  const usage = shown ? shown.usage : null;
  const requests = shown ? shown.requests : null;
  const error = shown ? '' : loadError;

  const picker = html`
    <div class="mcsh-os-bar">
      <p class="mcsh-quiet">${t('objectStorage.usage.lede', { defaultValue: 'We count storage and requests every hour. Your invoice shows what they cost.' })}</p>
      <div class="mcsh-os-windows" role="group" aria-label=${t('objectStorage.usage.window', { defaultValue: 'Time window' })}>
        ${WINDOWS.map((d) => html`<button key=${d} type="button" class=${`mcsh-btn mcsh-btn--sm ${d === days ? 'mcsh-btn-accent' : 'mcsh-btn-ghost'}`} aria-pressed=${d === days} onClick=${() => setDays(d)}>${t('objectStorage.usage.days', { defaultValue: '{{count}} days', count: d })}</button>`)}
      </div>
    </div>
  `;
  if (error) return html`<div>${picker}<${ErrorState} message=${error} onRetry=${load} /></div>`;
  if (!usage || !requests) return html`<div>${picker}<div class="mcsh-skel mcsh-os-body--wait"></div></div>`;

  const series = usage.series || [];
  const peak = series.reduce((m, p) => Math.max(m, Number(p.bytes) || 0), 0);
  const days_ = requests.series || [];
  const totals = requests.totals || {};
  const lastPoint = series[series.length - 1];
  const stat = (label, value) => html`<div class="mcsh-stat-card"><p class="mcsh-stat-card__label">${label}</p><p class="mcsh-stat-card__value">${value}</p></div>`;

  // The charts of a window are new boxes, keyed by the window their answer is
  // for: the bars of the window before them are replaced, not moved.
  return html`
    <div>
      ${picker}
      <div key=${shown.days}>
      <section class="mcsh-ips-card">
        <div class="mcsh-ips-card__head"><${Icon} name="hard-drive" size=${16} /><h2>${t('objectStorage.usage.stored', { defaultValue: 'Stored over time' })}</h2></div>
        ${series.length === 0 ? html`<p class="mcsh-quiet">${t('objectStorage.usage.noStored', { defaultValue: 'We have no measurements for this window yet.' })}</p>` : html`
          <${Bars} points=${series} value=${(p) => Number(p.bytes) || 0}
            tip=${(p) => `${shortDate(p.measured_at)}: ${bytes(p.bytes)}`} label=${t('objectStorage.usage.storedLabel', { defaultValue: 'Stored bytes over time' })}
            first=${shortDate(series[0].measured_at)} last=${shortDate(lastPoint.measured_at)} />
          <p class="mcsh-ips-card__hint">${t('objectStorage.usage.peak', { defaultValue: 'Peak {{peak}}, now {{now}} in {{count}} objects', peak: bytes(peak), now: bytes(summary.used_bytes), count: n(summary.object_count) })}</p>
        `}
      </section>
      <div class="mcsh-stat-grid mcsh-os-stats">
        ${stat(t('objectStorage.usage.classA', { defaultValue: 'Uploads and lists' }), n(totals.class_a))}
        ${stat(t('objectStorage.usage.classB', { defaultValue: 'Downloads and reads' }), n(totals.class_b))}
        ${stat(t('objectStorage.usage.bytesIn', { defaultValue: 'Uploaded' }), bytes(totals.bytes_in))}
        ${stat(t('objectStorage.usage.bytesOut', { defaultValue: 'Downloaded' }), bytes(totals.bytes_out))}
      </div>
      <section class="mcsh-ips-card">
        <div class="mcsh-ips-card__head"><${Icon} name="activity" size=${16} /><h2>${t('objectStorage.usage.requests', { defaultValue: 'Requests a day' })}</h2></div>
        ${days_.length === 0 ? html`<p class="mcsh-quiet">${t('objectStorage.usage.noRequests', { defaultValue: 'We counted no requests in this window.' })}</p>` : html`
          <div class="mcsh-os-pair">
            <div>
              <p class="mcsh-os-pair__head">${t('objectStorage.usage.classA', { defaultValue: 'Uploads and lists' })}</p>
              <${Bars} points=${days_} value=${(p) => Number(p.class_a) || 0} tip=${(p) => `${dayText(p.date)}: ${n(p.class_a)}`}
                label=${t('objectStorage.usage.classA', { defaultValue: 'Uploads and lists' })} first=${dayText(days_[0].date)} last=${dayText(days_[days_.length - 1].date)} />
            </div>
            <div>
              <p class="mcsh-os-pair__head">${t('objectStorage.usage.classB', { defaultValue: 'Downloads and reads' })}</p>
              <${Bars} points=${days_} value=${(p) => Number(p.class_b) || 0} tip=${(p) => `${dayText(p.date)}: ${n(p.class_b)}`}
                label=${t('objectStorage.usage.classB', { defaultValue: 'Downloads and reads' })} first=${dayText(days_[0].date)} last=${dayText(days_[days_.length - 1].date)} />
            </div>
          </div>
        `}
      </section>
      </div>
    </div>
  `;
}
